import { GlassView } from "expo-glass-effect";
import { useIsFocused } from "expo-router";
import { Button, Spinner, Typography } from "heroui-native";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import Mic from "lucide-react-native/icons/mic";
import Plus from "lucide-react-native/icons/plus";
import Reply from "lucide-react-native/icons/reply";
import Square from "lucide-react-native/icons/square";
import X from "lucide-react-native/icons/x";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Text as NativeText,
  Pressable,
  ScrollView,
  TextInput,
  type TextInputInstance,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cubicBezier,
  Easing,
  Extrapolation,
  interpolate,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import type { ChatBubbleMessage } from "@/features/chat/model/chat-messages";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";
import { haptics } from "@/shared/lib/haptics";
import { useReducedMotion } from "@/shared/lib/motion";
import { isAndroid } from "@/shared/lib/platform";
import { selectionColorProps } from "@/shared/lib/selection-color";
import { useText } from "@/shared/lib/text";
import { applyMarkdownListEdit, markdownListReturn } from "../model/composer-lists";
import {
  activeMentionTrigger,
  composerMentionItems,
  editMentionDraft,
  insertComposerMention,
  type MentionChannel,
  type MentionMember,
  type MentionSkill,
  parseMentionDraft,
  type WorkspaceTriggerQuery,
} from "../model/composer-mentions";
import { largePastedText } from "../model/composer-paste";
import { deleteComposerFiles } from "../model/composer-requests";
import { createComposerSendGate } from "../model/composer-send";
import { composerAction } from "../model/voice-dictation";
import { attachmentTypeLabel, shareLocalAttachment } from "./attachment-preview";
import { AttachmentPreviewSheet } from "./attachment-preview-sheet";
import { ChatMentionPicker } from "./chat-mention-picker";
import { ComposerAttachmentTile, localPreviewUri } from "./composer-attachment-tile";
import { ComposerPasteTarget, type PastedFiles } from "./composer-paste-target";
import type { ChatAttachments } from "./use-chat-attachments";
import type { VoiceMode } from "./use-voice-mode";

export type { MentionChannel, MentionMember, MentionSkill };

// The field grows to this many lines, then keeps its height and scrolls.
const MAX_INPUT_LINES = 5;
// Width the controls take from the row, the card's own text inset, and
// the gap between the card and the screen edge.
const ROW_CONTROL_INSET = 48;
const FIELD_INSET = 16;
const BAR_INSET = 16;
// The controls are 40 pt with a 4 pt inset, and one text line sits in the same
// box: a line plus 13 pt above and below.
const TOOLBAR_HEIGHT = 48;
const FIELD_VERTICAL_PADDING = 26;
// A 112 pt tile plus its 8 pt inset. Known, so the block can open and close.
const ATTACHMENT_BLOCK_HEIGHT = 120;
const SHAPE_DURATION = 120;
// Primary control box (`size-10`), compact secondary stop button (`size-9`),
// spacing between them, and toolbar edge padding.
const CONTROL_SIZE = 40;
const SECONDARY_STOP_SIZE = 36;
const SECONDARY_CONTROL_GAP = 6;
const FIELD_TRAILING_GAP = 6;
const TOOLBAR_PADDING = 8;

// The voice mode turns the composer into one round button of this size. Stop
// splits it: Cancel and Send come out of its sides, and it stays as Continue.
export const VOICE_BUTTON_SIZE = 64;
const VOICE_SIDE_SIZE = 56;
const VOICE_SIDE_GAP = 20;
const VOICE_SIDE_OFFSET = VOICE_BUTTON_SIZE / 2 + VOICE_SIDE_GAP + VOICE_SIDE_SIZE / 2;
const CARD_RADIUS = 24;
// The mic sits at the end of the toolbar. These move it to the centre of the
// round button, which is where the card's own shrinking takes it most of the way.
const VOICE_CONTROL_SHIFT_X = TOOLBAR_PADDING - (VOICE_BUTTON_SIZE - CONTROL_SIZE) / 2;
const VOICE_CONTROL_SHIFT_Y = -(VOICE_BUTTON_SIZE - TOOLBAR_HEIGHT) / 2;
// The glyph grows with the button instead of changing size, so the mic is the
// same drawing when the composer comes back.
const VOICE_CONTROL_SCALE = 1.15;
// The voice glyph and the fill switch with the stage on this timing.
const VOICE_FILL_DURATION = 220;
const VOICE_BARS = [0.55, 1, 0.75, 0.4] as const;

const AnimatedGlassView = Animated.createAnimatedComponent(GlassView);
const SHAPE_EASING = cubicBezier(0.23, 1, 0.32, 1);
const SHAPE_EASING_FN = Easing.bezier(0.23, 1, 0.32, 1);

interface ChatComposerProps {
  sendLabel?: string;
  action: ViewStyle["backgroundColor"];
  actionForeground: ViewStyle["backgroundColor"];
  agentName: string;
  /** Replaces "Ask {name}", such as while the composer answers a question. */
  placeholder?: string;
  mentionAgents: MobileAgent[];
  /** Human workspace members offered after `@` in channels. */
  mentionMembers?: readonly MentionMember[];
  /** Channels offered after `#` in channels. */
  mentionChannels?: readonly MentionChannel[];
  /** Offer `@channel` and `@here` under `@`. */
  mentionBroadcasts?: boolean;
  /** The skills of the chat's agent and the apps of its server. `@` offers them after the agents. */
  mentionSkills?: readonly MentionSkill[];
  /** A new value writes `@` in the field and offers the skills and apps alone, for the plus menu. */
  skillPickerVersion?: number;
  /** Tells the chat when the `@` list opens and closes, so that a drag in it does not move the keyboard. */
  onSuggestionsVisibleChange?: (visible: boolean) => void;
  bottomInset: number;
  disabled: boolean;
  draft: string;
  fallbackBackground: ViewStyle["backgroundColor"];
  foreground: ViewStyle["backgroundColor"];
  liquidGlassAvailable: boolean;
  muted: ViewStyle["backgroundColor"];
  raised: ViewStyle["backgroundColor"];
  onChangeDraft: (value: string) => void;
  onSend: (text: string) => void;
  /** Present only while a turn is running and the surface can stop it. */
  onStop?: () => void;
  /** 0 with the keyboard down, 1 with it up, and every value a swipe passes through. */
  keyboardProgress: SharedValue<number>;
  /** The attachment card is open on the plus, which then has to hold still. */
  menuOpen?: boolean;
  /** The card's open progress, so the plus can cross-fade against the card. */
  menuProgress?: SharedValue<number>;
  stopping?: boolean;
  /** Absent for a text-only composer: no plus, and a paste adds no file. */
  attachments?: ChatAttachments;
  sendRetryVersion: number;
  replyTarget: ChatBubbleMessage | null;
  replyFocusVersion: number;
  /** Focuses the field each time it changes after the first render, such as to type an answer. */
  focusVersion?: number;
  /** Focuses the field after another screen, such as Agent info > Skills, handed text to it. */
  handoffFocusVersion?: number;
  onCancelReply: () => void;
  /** Absent for a text-only composer: the control never dictates. */
  voice?: VoiceMode;
  /** The agent's colour for the filled voice controls, the glyph colour on it, and the glass tint. */
  voiceAccent?: { fill: string; glyph: string; tint: string };
}

const NO_FILES: ChatAttachments["items"] = [];
const NO_SKILLS: readonly MentionSkill[] = [];
const NO_MEMBERS: readonly MentionMember[] = [];
const NO_CHANNELS: readonly MentionChannel[] = [];

/** Bars that follow the microphone level, drawn in the listening voice button. */
function VoiceLevelBars({ level, color }: { level: SharedValue<number>; color: string }) {
  return (
    <View pointerEvents="none" style={{ flexDirection: "row", alignItems: "center", gap: 3, height: 24 }}>
      {VOICE_BARS.map((weight) => (
        <VoiceLevelBar key={weight} level={level} weight={weight} color={color} />
      ))}
    </View>
  );
}

function VoiceLevelBar({ level, weight, color }: { level: SharedValue<number>; weight: number; color: string }) {
  const reducedMotion = useReducedMotion();
  const style = useAnimatedStyle(() => ({
    height: reducedMotion ? 12 : 6 + 18 * Math.min(1, 0.12 + level.get() * weight * 1.4),
  }));
  return <Animated.View style={[{ width: 4, borderRadius: 2, backgroundColor: color }, style]} />;
}

/** How long a handoff focus keeps asking for the keyboard, and how often. */
const FOCUS_RETRY_MS = 1500;
const FOCUS_RETRY_INTERVAL_MS = 100;

function sameTriggerQuery(a: WorkspaceTriggerQuery | null, b: WorkspaceTriggerQuery | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.trigger === b.trigger && a.start === b.start && a.end === b.end && a.rawQuery === b.rawQuery;
}

const MENTION_TRIGGER_PATTERN = /(?:^|\s)([@#])([^@#\n\uFFFC]{0,60})$/u;

function activeMentionTriggerFromDraft(
  parsed: ReturnType<typeof parseMentionDraft>,
  displayCursor: number,
): WorkspaceTriggerQuery | null {
  if (displayCursor < 0) return null;
  const clamped = Math.min(displayCursor, parsed.text.length);
  const match = MENTION_TRIGGER_PATTERN.exec(parsed.text.slice(0, clamped));
  const rawTrigger = match?.[1];
  const rawQuery = match?.[2];
  if ((rawTrigger !== "@" && rawTrigger !== "#") || rawQuery === undefined) return null;
  const start = clamped - rawQuery.length - 1;
  if (parsed.mentions.some((mention) => start >= mention.start && start < mention.end)) return null;
  return {
    trigger: rawTrigger,
    start,
    end: clamped,
    query: rawQuery.toLocaleLowerCase(),
    rawQuery,
  };
}

function estimatePostEditCursor(previous: string, next: string, fallbackCursor: number): number {
  if (previous === next) return Math.min(fallbackCursor, next.length);
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start += 1;
  let prevEnd = previous.length;
  let nextEnd = next.length;
  while (prevEnd > start && nextEnd > start && previous[prevEnd - 1] === next[nextEnd - 1]) {
    prevEnd -= 1;
    nextEnd -= 1;
  }
  return nextEnd;
}

export const ChatComposer = memo(function ChatComposer({
  sendLabel,
  action,
  actionForeground,
  agentName,
  placeholder,
  mentionAgents,
  mentionMembers = NO_MEMBERS,
  mentionChannels = NO_CHANNELS,
  mentionBroadcasts = false,
  mentionSkills = NO_SKILLS,
  skillPickerVersion = 0,
  onSuggestionsVisibleChange,
  bottomInset,
  disabled,
  draft,
  fallbackBackground,
  foreground,
  liquidGlassAvailable,
  muted,
  raised,
  onChangeDraft,
  onSend,
  onStop,
  menuOpen = false,
  menuProgress,
  stopping = false,
  attachments,
  sendRetryVersion,
  replyTarget,
  replyFocusVersion,
  focusVersion = 0,
  handoffFocusVersion = 0,
  onCancelReply,
  voice,
  voiceAccent,
}: ChatComposerProps) {
  const { t, format, sourceText } = useText();
  // A text-only composer has no menu or voice motion of its own; these stay at rest.
  const still = useSharedValue(0);
  const menuMotion = menuProgress ?? still;
  const morph = voice?.presence ?? still;
  const voiceSplit = voice?.split ?? still;
  const files = attachments?.items ?? NO_FILES;
  const preparing = attachments?.preparing ?? false;
  const display = useMemo(() => parseMentionDraft(draft), [draft]);
  const displayText = display.text;
  const hasMentions = display.mentions.length > 0;
  const displaySpans = useMemo(() => {
    const counts = new Map<string, number>();
    return display.mentions.map((mention, index) => {
      const occurrence = counts.get(mention.wire) ?? 0;
      counts.set(mention.wire, occurrence + 1);
      return {
        key: `${mention.wire}#${occurrence}`,
        before: display.text.slice(index ? (display.mentions[index - 1]?.end ?? 0) : 0, mention.start),
        label: display.text.slice(mention.start, mention.end),
      };
    });
  }, [display]);
  const latestDisplayRef = useRef({ source: draft, parsed: display });
  // Store cursor in a ref so typing and selection moves never trigger React re-renders
  // unless an active `@` or `#` mention trigger actually opens, changes, or closes.
  const cursorRef = useRef(0);
  const [query, setQuery] = useState<WorkspaceTriggerQuery | null>(null);
  const syncMentionTrigger = useCallback(
    (source: string, nextCursor: number, parsed?: ReturnType<typeof parseMentionDraft>) => {
      setQuery((current) => {
        if (current === null && !source.includes("@") && !source.includes("#")) return current;
        const next = parsed
          ? activeMentionTriggerFromDraft(parsed, nextCursor)
          : latestDisplayRef.current.source === source
            ? activeMentionTriggerFromDraft(latestDisplayRef.current.parsed, nextCursor)
            : activeMentionTrigger(source, nextCursor);
        return sameTriggerQuery(current, next) ? current : next;
      });
    },
    [],
  );
  // The file whose preview is open. An ID, not a copy: a removed file closes its own preview.
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewItem = files.find((item) => item.id === previewId) ?? null;
  // Set by Use skill in the plus menu: the list under that `@` shows the skills alone.
  const [skillsOnly, setSkillsOnly] = useState(false);
  const hasQuery = query !== null;
  useEffect(() => {
    if (!hasQuery) setSkillsOnly(false);
  }, [hasQuery]);
  const mentionItems = useMemo(
    () =>
      composerMentionItems(query, {
        agents: mentionAgents,
        members: mentionMembers,
        channels: mentionChannels,
        skills: mentionSkills,
        broadcasts: mentionBroadcasts,
        skillsOnly,
      }),
    [query, mentionAgents, mentionMembers, mentionChannels, mentionSkills, mentionBroadcasts, skillsOnly],
  );
  // What the bar has to stay open for. A send takes the text and the files out of
  // the composer at once, so a draft is always a new one.
  const hasDraft = Boolean(draft.trim()) || files.length > 0;
  const inputRef = useRef<TextInputInstance>(null);
  const isFocused = useIsFocused();
  const latestTextRef = useRef(draft);
  const [sendGate] = useState(createComposerSendGate);
  // The chat owns the voice mode: its overlay covers the whole chat. The
  // composer only changes shape for it.
  const voiceOpen = voice !== undefined && voice.stage !== "closed";
  const focusedReplyVersion = useRef(0);
  useEffect(() => {
    if (isFocused && !disabled && replyTarget && focusedReplyVersion.current !== replyFocusVersion) {
      focusedReplyVersion.current = replyFocusVersion;
      inputRef.current?.focus();
    }
  }, [isFocused, disabled, replyTarget, replyFocusVersion]);
  const focusedVersion = useRef(focusVersion);
  useEffect(() => {
    if (isFocused && !disabled && focusedVersion.current !== focusVersion) {
      focusedVersion.current = focusVersion;
      inputRef.current?.focus();
    }
  }, [isFocused, disabled, focusVersion]);
  const focusedHandoffVersion = useRef(handoffFocusVersion);
  useEffect(() => {
    if (!isFocused || disabled || focusedHandoffVersion.current === handoffFocusVersion) return;
    focusedHandoffVersion.current = handoffFocusVersion;
    inputRef.current?.focus();
    // The request comes from a native sheet above this chat that is closing. iOS then refuses the
    // keyboard, or takes it back when the sheet is gone, so ask again until the field keeps it. A
    // blur by the user in this short time is not told apart and gets the keyboard back once.
    const started = Date.now();
    const retry = setInterval(() => {
      const input = inputRef.current;
      if (!input || Date.now() - started > FOCUS_RETRY_MS) clearInterval(retry);
      else if (!input.isFocused()) input.focus();
    }, FOCUS_RETRY_INTERVAL_MS);
    return () => clearInterval(retry);
  }, [isFocused, disabled, handoffFocusVersion]);
  // The copies are read as attachments in the same way as a share from another app, then deleted.
  const pasteFiles = ({ files: pasted, failed }: PastedFiles) => {
    if (!attachments) {
      deleteComposerFiles(pasted);
      return;
    }
    void attachments
      .addShared("", pasted, () => {})
      .finally(() => {
        deleteComposerFiles(pasted);
        if (failed === 0) return;
        void haptics.notification("error");
        showFailureAlert(
          undefined,
          "turn",
          t("mobile.chat.attachment.addFailed"),
          t("mobile.chat.attachment.unavailable"),
        );
      });
  };
  const pendingCursor = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pendingCursor.current === null) return;
    const position = Math.min(pendingCursor.current, displayText.length);
    pendingCursor.current = null;
    inputRef.current?.setNativeProps({ selection: { start: position, end: position } });
  }, [displayText]);
  const pickedSkillVersion = useRef(skillPickerVersion);
  useEffect(() => {
    if (pickedSkillVersion.current === skillPickerVersion) return;
    pickedSkillVersion.current = skillPickerVersion;
    // An `@` at the end, after a space, opens the list; the skills show alone until one is chosen.
    const source = latestTextRef.current;
    const next = source && !/\s$/u.test(source) ? `${source} @` : `${source}@`;
    latestTextRef.current = next;
    onChangeDraft(next);
    const position = parseMentionDraft(next).text.length;
    cursorRef.current = position;
    pendingCursor.current = position;
    syncMentionTrigger(next, position);
    setSkillsOnly(true);
    inputRef.current?.focus();
  }, [skillPickerVersion, onChangeDraft, syncMentionTrigger]);

  const { fontScale, width: windowWidth } = useWindowDimensions();
  const lineHeight = 22 * fontScale;
  const singleLineHeight = Math.max(TOOLBAR_HEIGHT, Math.ceil(lineHeight + FIELD_VERTICAL_PADDING));
  const maxInputHeight = Math.ceil(MAX_INPUT_LINES * lineHeight + FIELD_VERTICAL_PADDING);
  const attachmentsOpen = files.length > 0;
  const reducedMotion = useReducedMotion();
  const shapeDuration = reducedMotion ? 0 : SHAPE_DURATION;
  const placeholderText = placeholder ?? t("mobile.chat.composer.ask", { name: agentName });
  const cardWidth = windowWidth - BAR_INSET * 2;
  const leadingInset = attachments ? ROW_CONTROL_INSET : FIELD_INSET;

  const [focused, setFocused] = useState(false);
  const [openedFocused, setOpenedFocused] = useState(false);
  useEffect(() => {
    if (!menuOpen) setOpenedFocused(false);
  }, [menuOpen]);
  useEffect(() => {
    // Mounting the card resigns first responder somewhere in the native tree
    // and the keyboard leaves with it. Opening the card is not a reason to
    // close the keyboard, so take it back. This is a no-op when the input kept
    // it, which is why it is safe to run on every open.
    if (menuOpen && openedFocused) inputRef.current?.focus();
  }, [menuOpen, openedFocused]);

  const cardStyle = useAnimatedStyle(() => {
    const voiced = morph.get();
    return {
      width: cardWidth + (VOICE_BUTTON_SIZE - cardWidth) * voiced,
      borderRadius: CARD_RADIUS + (VOICE_BUTTON_SIZE / 2 - CARD_RADIUS) * voiced,
    };
  });
  const composerRowStyle = useAnimatedStyle(() => {
    const voiced = morph.get();
    const baseHeight = Math.min(singleLineHeight, VOICE_BUTTON_SIZE);
    return {
      minHeight: voiced === 0 ? singleLineHeight : baseHeight + (VOICE_BUTTON_SIZE - baseHeight) * voiced,
    };
  });
  const fieldFadeStyle = useAnimatedStyle(() => ({
    opacity: interpolate(morph.get(), [0, 0.4], [1, 0], Extrapolation.CLAMP),
  }));
  // In the voice mode the control rides on to the centre of the round button,
  // so the mic the user pressed is the button they speak with.
  const controlStyle = useAnimatedStyle(() => {
    const voiced = morph.get();
    return {
      transform: [
        { translateX: VOICE_CONTROL_SHIFT_X * voiced },
        { translateY: VOICE_CONTROL_SHIFT_Y * voiced },
        { scale: 1 + (VOICE_CONTROL_SCALE - 1) * voiced },
      ],
    };
  });
  // With Liquid Glass the round button stays glass, so the glow under it shows
  // through and spreads on it. Without glass the card is opaque, so the agent's
  // colour fills it while it listens. Continue is the card again.
  const voiceFilled = !liquidGlassAvailable && voiceAccent !== undefined;
  const listeningGlyph = voiceFilled && voiceAccent ? voiceAccent.glyph : String(foreground);
  const voiceFill = useSharedValue(0);
  const listening = voice?.stage === "listening" && !voice.exit;
  useEffect(() => {
    voiceFill.set(
      withTiming(listening ? 1 : 0, {
        duration: VOICE_FILL_DURATION,
        easing: SHAPE_EASING_FN,
        reduceMotion: ReduceMotion.System,
      }),
    );
  }, [listening, voiceFill]);
  const voiceFillStyle = useAnimatedStyle(() => ({ opacity: voiceFill.get() * morph.get() }));
  // Cancel and Send start behind the round button and come out of its sides.
  // Glass does not fade: iOS does not draw a glass effect under a parent with
  // an opacity below 1. The round button is glass too, so the two show through
  // it, and they are hidden while they are fully in.
  const sideOpacity = (open: number) => {
    "worklet";
    if (liquidGlassAvailable) return open > 0 ? 1 : 0;
    return interpolate(open, [0, 0.5], [0, 1], Extrapolation.CLAMP);
  };
  const cancelSideStyle = useAnimatedStyle(() => {
    const open = voiceSplit.get();
    return {
      opacity: sideOpacity(open),
      transform: [{ translateX: -VOICE_SIDE_OFFSET * open }, { scale: 0.5 + 0.5 * open }],
    };
  });
  const sendSideStyle = useAnimatedStyle(() => {
    const open = voiceSplit.get();
    return {
      opacity: sideOpacity(open),
      transform: [{ translateX: VOICE_SIDE_OFFSET * open }, { scale: 0.5 + 0.5 * open }],
    };
  });
  const plusStyle = useAnimatedStyle(() => {
    const voiced = morph.get();
    const width = cardWidth + (VOICE_BUTTON_SIZE - cardWidth) * voiced;
    return {
      opacity: interpolate(voiced, [0, 0.3], [1, 0], Extrapolation.CLAMP),
      transform: [{ translateX: (cardWidth - width) / 2 }],
    };
  });

  useLayoutEffect(() => {
    // Selecting a file is a draft edit even when TextInput never receives focus.
    if (files.length > 0) sendGate.edit();
  }, [files, sendGate]);

  useLayoutEffect(() => {
    if (sendRetryVersion > 0) sendGate.allowRetry();
  }, [sendGate, sendRetryVersion]);

  useEffect(() => {
    const externalChange = latestTextRef.current !== draft;
    latestTextRef.current = draft;
    latestDisplayRef.current = { source: draft, parsed: display };
    if (externalChange) syncMentionTrigger(draft, Math.min(cursorRef.current, display.text.length), display);
  }, [draft, display, syncMentionTrigger]);

  useEffect(() => {
    if (disabled) {
      sendGate.cancel();
      inputRef.current?.blur();
    }
  }, [disabled, sendGate]);

  const suggestionCount = mentionItems.length;
  // Android takes the focus from the field when its keyboard hides, which a drag in this list does, and
  // when the plus menu that asks for the skills closes. There the list stays while an `@` query is in
  // the text, and closes with a choice or the end of the query. iOS keeps the field focused for both.
  const suggestionsVisible = Boolean((focused || isAndroid) && query && suggestionCount > 0 && !disabled);
  useEffect(() => {
    onSuggestionsVisibleChange?.(suggestionsVisible);
  }, [onSuggestionsVisibleChange, suggestionsVisible]);
  const announcedSuggestions = useRef("");
  useEffect(() => {
    // The list opens and closes under the keyboard with no focus change, so a
    // screen reader gets no event. Announce the count, once per distinct query.
    const announcement = suggestionsVisible ? `${suggestionCount}:${query?.query ?? ""}` : "";
    if (announcedSuggestions.current === announcement) return;
    announcedSuggestions.current = announcement;
    if (!suggestionsVisible) return;
    AccessibilityInfo.announceForAccessibility(
      suggestionCount === 1 ? "1 teammate suggestion" : `${suggestionCount} teammate suggestions`,
    );
  }, [suggestionsVisible, suggestionCount, query?.query]);

  const busy = preparing;
  const attachmentsBlocked = disabled || preparing;
  const leadingBlocked = attachmentsBlocked;
  // The card covers this glyph and draws the same corner, so the two trade
  // places on one progress: the glyph is gone by the time the card is drawn,
  // and back on the frames the card fades out. Waiting for the card to
  // unmount left the corner empty for the whole length of its collapse.
  const plusGlyphStyle = useAnimatedStyle(() => ({
    opacity: interpolate(menuMotion.get(), [0, 0.2], [1, 0], Extrapolation.CLAMP) * (leadingBlocked ? 0.45 : 1),
  }));
  const attachmentAnchor = {
    left: BAR_INSET + TOOLBAR_PADDING,
    bottom: Math.max(bottomInset, 10) + 4,
    size: CONTROL_SIZE,
  };
  const control = composerAction({
    disabled,
    hasDraft,
    busy,
    canStop: Boolean(onStop),
    stopping,
    voiceAvailable: voice?.available ?? false,
  });
  const showSecondaryStop = !voiceOpen && Boolean(control.secondaryStop && onStop);
  const trailingInset = showSecondaryStop
    ? TOOLBAR_PADDING + CONTROL_SIZE + SECONDARY_CONTROL_GAP + SECONDARY_STOP_SIZE + FIELD_TRAILING_GAP
    : TOOLBAR_PADDING + CONTROL_SIZE + FIELD_TRAILING_GAP;

  function requestSend(): void {
    if (disabled || preparing) return;
    const action = sendGate.request();
    if (action === "blur") {
      if (inputRef.current?.isFocused()) {
        inputRef.current.blur();
      } else if (sendGate.commit()) {
        // Native focus was already lost without firing onEndEditing; commit directly instead of deadlocking.
        onSend(latestTextRef.current);
      }
    } else if (action === "send") {
      onSend(latestTextRef.current);
    }
  }

  function pressControl(): void {
    switch (control.mode) {
      case "stop":
        onStop?.();
        return;
      case "dictate":
        // The keyboard has no place in the voice mode, and the field is
        // read-only until it closes.
        inputRef.current?.blur();
        voice?.open();
        return;
      case "send":
        requestSend();
    }
  }

  const controlLabel = {
    send: sendLabel ?? t("mobile.chat.composer.send"),
    stop: t("mobile.chat.composer.stop", { name: agentName }),
    dictate: t("mobile.chat.composer.dictate"),
  }[control.mode];
  // The round button: Stop while it listens, Continue after.
  const voiceLabel =
    voice?.stage === "listening" ? t("mobile.chat.composer.stopDictation") : t("mobile.chat.voice.continue");
  // Stop is pressable while the recognizer starts too, and then closes the
  // voice mode. Continue waits until the chat can listen again.
  const voicePressable = voice !== undefined && !voice.exit && (voice.stage === "listening" || voice.canResume);
  // If the connection drops after speech was captured, allow submitting the
  // transcript into the offline outbox whenever the composer itself is enabled.
  const voiceCanSend =
    voice !== undefined && (voice.canSend || (!disabled && Boolean(voice.transcript.trim()) && voice.exit === null));
  const pressVoiceSend = voice?.canSend ? voice.send : voice?.queueSend;

  const focusInput = useCallback(() => {
    if (!disabled) inputRef.current?.focus();
  }, [disabled]);
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!disabled && !focused && !voiceOpen)
        .activeOffsetY(-16)
        .failOffsetY(16)
        .failOffsetX([-24, 24])
        .onEnd((event) => {
          if (event.translationY < -24 || event.velocityY < -250) scheduleOnRN(focusInput);
        }),
    [disabled, focused, focusInput, voiceOpen],
  );

  const handleSelectMention = useCallback(
    (item: Parameters<typeof insertComposerMention>[2]) => {
      if (!query) return;
      const { value, displayCursor } = insertComposerMention(latestTextRef.current, query, item);
      latestTextRef.current = value;
      onChangeDraft(value);
      cursorRef.current = displayCursor;
      pendingCursor.current = displayCursor;
      syncMentionTrigger(value, displayCursor);
      setSkillsOnly(false);
      inputRef.current?.focus();
    },
    [onChangeDraft, query, syncMentionTrigger],
  );

  return (
    <View>
      {suggestionsVisible && query ? (
        <ChatMentionPicker
          items={mentionItems}
          liquidGlassAvailable={liquidGlassAvailable}
          fallbackBackground={fallbackBackground}
          foreground={foreground}
          onSelect={handleSelectMention}
        />
      ) : null}
      <View
        pointerEvents="box-none"
        style={{
          alignItems: "center",
          paddingHorizontal: BAR_INSET,
          paddingTop: 8,
          paddingBottom: Math.max(bottomInset, 10),
        }}
      >
        {voiceOpen && voice ? (
          // Drawn before the card, so the two buttons come out from under it.
          <View
            pointerEvents={voice.stage === "review" && !voice.exit ? "box-none" : "none"}
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: Math.max(bottomInset, 10),
              height: VOICE_BUTTON_SIZE,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Animated.View style={[{ position: "absolute" }, cancelSideStyle]}>
              <GlassView
                glassEffectStyle={liquidGlassAvailable ? "regular" : "none"}
                style={{
                  width: VOICE_SIDE_SIZE,
                  height: VOICE_SIDE_SIZE,
                  borderRadius: VOICE_SIDE_SIZE / 2,
                  overflow: "hidden",
                  backgroundColor: liquidGlassAvailable ? "transparent" : fallbackBackground,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mobile.chat.composer.cancelDictation")}
                  className="flex-1 items-center justify-center"
                  onPress={voice.cancel}
                >
                  <X color={String(foreground)} size={24} strokeWidth={1.8} />
                </Pressable>
              </GlassView>
            </Animated.View>
            <Animated.View style={[{ position: "absolute" }, sendSideStyle]}>
              {liquidGlassAvailable ? (
                // Glass in the agent's colour. Without a send to make it is
                // plain glass, and only the glyph dims: an opacity on the glass
                // would stop iOS from drawing it.
                <GlassView
                  glassEffectStyle="regular"
                  tintColor={voiceCanSend ? voiceAccent?.tint : undefined}
                  style={{
                    width: VOICE_SIDE_SIZE,
                    height: VOICE_SIDE_SIZE,
                    borderRadius: VOICE_SIDE_SIZE / 2,
                    overflow: "hidden",
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={sendLabel ?? t("mobile.chat.composer.send")}
                    accessibilityState={{ disabled: !voiceCanSend }}
                    disabled={!voiceCanSend}
                    className="flex-1 items-center justify-center"
                    onPress={pressVoiceSend}
                  >
                    {/* The tint lets the glass and the glow through, so the glyph
                        takes the text colour, like Cancel and Continue. */}
                    <ArrowUp color={String(voiceCanSend ? foreground : muted)} size={24} strokeWidth={2.2} />
                  </Pressable>
                </GlassView>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={sendLabel ?? t("mobile.chat.composer.send")}
                  accessibilityState={{ disabled: !voiceCanSend }}
                  disabled={!voiceCanSend}
                  className="items-center justify-center rounded-full"
                  style={{
                    width: VOICE_SIDE_SIZE,
                    height: VOICE_SIDE_SIZE,
                    backgroundColor: voiceAccent?.fill ?? action,
                    opacity: voiceCanSend ? 1 : 0.45,
                  }}
                  onPress={pressVoiceSend}
                >
                  <ArrowUp color={voiceAccent?.glyph ?? String(actionForeground)} size={24} strokeWidth={2.2} />
                </Pressable>
              )}
            </Animated.View>
          </View>
        ) : null}
        <GestureDetector gesture={pan}>
          <AnimatedGlassView
            glassEffectStyle={liquidGlassAvailable ? "regular" : "none"}
            style={[
              {
                backgroundColor: liquidGlassAvailable ? "transparent" : fallbackBackground,
                borderCurve: "continuous",
                borderRadius: CARD_RADIUS,
                overflow: "hidden",
                opacity: disabled ? 0.45 : 1,
              },
              cardStyle,
            ]}
          >
            {voiceFilled && voiceAccent ? (
              <Animated.View
                pointerEvents="none"
                style={[{ position: "absolute", inset: 0, backgroundColor: voiceAccent.fill }, voiceFillStyle]}
              />
            ) : null}
            {/* The voice mode shows the reply above the spoken words instead. */}
            {replyTarget && !voiceOpen ? (
              <View className="flex-row items-center gap-2 pt-2 pl-4 pr-2">
                <Reply color={String(muted)} size={16} />
                <Typography.Paragraph numberOfLines={1} type="body-sm" className="flex-1 text-text-secondary">
                  {parseMentionDraft(replyTarget.body).text || t("mobile.chat.reply.attachment")}
                </Typography.Paragraph>
                <Button
                  isIconOnly
                  size="sm"
                  variant="ghost"
                  accessibilityLabel={t("mobile.chat.composer.cancelReply")}
                  onPress={() => {
                    void haptics.selection();
                    onCancelReply();
                  }}
                >
                  <X color={String(muted)} size={16} />
                </Button>
              </View>
            ) : null}
            <Animated.View
              style={{
                height: attachmentsOpen ? ATTACHMENT_BLOCK_HEIGHT : 0,
                overflow: "hidden",
                transitionProperty: "height",
                transitionDuration: shapeDuration,
                transitionTimingFunction: SHAPE_EASING,
              }}
            >
              {attachmentsOpen ? (
                <ScrollView
                  horizontal
                  keyboardShouldPersistTaps="handled"
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 8, paddingHorizontal: 8, paddingTop: 8 }}
                >
                  {files.map((item, index) => (
                    <ComposerAttachmentTile
                      key={item.id}
                      item={item}
                      index={index}
                      count={files.length}
                      disabled={preparing}
                      foreground={foreground}
                      raised={raised}
                      onPreview={() => {
                        void haptics.impact("soft");
                        setPreviewId(item.id);
                      }}
                      onRemove={() => {
                        void haptics.selection();
                        attachments?.remove(item.id);
                      }}
                    />
                  ))}
                </ScrollView>
              ) : null}
            </Animated.View>
            <Animated.View
              style={[
                {
                  justifyContent: "flex-end",
                  maxHeight: voiceOpen ? VOICE_BUTTON_SIZE : undefined,
                  overflow: voiceOpen ? "hidden" : "visible",
                },
                composerRowStyle,
              ]}
            >
              <Animated.View
                pointerEvents={voiceOpen ? "none" : "auto"}
                style={[
                  {
                    paddingLeft: leadingInset,
                    paddingRight: trailingInset,
                    minWidth: 0,
                  },
                  fieldFadeStyle,
                ]}
              >
                <View style={{ flexDirection: "row", minWidth: 0 }}>
                  <ComposerPasteTarget onPasteFiles={pasteFiles}>
                    <TextInput
                      ref={inputRef}
                      nativeID="chat-composer-input"
                      accessibilityLabel={t("mobile.chat.composer.messageAgent", { name: agentName })}
                      accessibilityState={{ disabled: disabled || voiceOpen }}
                      accessibilityElementsHidden={voiceOpen}
                      importantForAccessibility={voiceOpen ? "no-hide-descendants" : "auto"}
                      editable={!disabled && !voiceOpen}
                      showSoftInputOnFocus={!disabled && !voiceOpen}
                      className="min-w-0 font-sans text-foreground"
                      autoCorrect
                      autoCapitalize="sentences"
                      multiline
                      scrollEnabled
                      returnKeyType="default"
                      submitBehavior="newline"
                      placeholder={placeholderText}
                      placeholderTextColor={String(muted)}
                      value={hasMentions ? undefined : draft}
                      {...selectionColorProps(foreground)}
                      style={{
                        width: "100%",
                        minWidth: 0,
                        minHeight: singleLineHeight,
                        maxHeight: maxInputHeight,
                        fontSize: 16,
                        lineHeight: 22,
                        paddingTop: FIELD_VERTICAL_PADDING / 2,
                        paddingBottom: FIELD_VERTICAL_PADDING / 2,
                        textAlignVertical: "top",
                      }}
                      onSelectionChange={({ nativeEvent }) => {
                        const nextCursor =
                          nativeEvent.selection.start === nativeEvent.selection.end ? nativeEvent.selection.end : -1;
                        cursorRef.current = nextCursor;
                        syncMentionTrigger(latestTextRef.current, nextCursor);
                      }}
                      onFocus={() => {
                        sendGate.focus();
                        setFocused(true);
                      }}
                      onBlur={() => setFocused(false)}
                      onChangeText={(text) => {
                        sendGate.edit();
                        const source = latestTextRef.current;
                        const previous =
                          latestDisplayRef.current.source === source
                            ? latestDisplayRef.current.parsed.text
                            : parseMentionDraft(source).text;
                        // A text-only composer keeps a long paste as text: it has no file to turn it into.
                        const pasted = attachments ? largePastedText(previous, text) : null;
                        if (pasted && attachments) {
                          // Keep the pasted text until its attachment is durable. A failed write must not lose it.
                          const interimDraft = editMentionDraft(source, text);
                          const restoredDraft = editMentionDraft(source, pasted.draft);
                          const interimCursor = estimatePostEditCursor(previous, text, cursorRef.current);
                          const restoredCursor = estimatePostEditCursor(previous, pasted.draft, cursorRef.current);
                          cursorRef.current = interimCursor;
                          latestTextRef.current = interimDraft;
                          onChangeDraft(interimDraft);
                          syncMentionTrigger(interimDraft, interimCursor);
                          void Promise.resolve()
                            .then(() => attachments.pasteText(pasted.text, () => {}))
                            .then(() => {
                              if (latestTextRef.current !== interimDraft) return;
                              cursorRef.current = restoredCursor;
                              latestTextRef.current = restoredDraft;
                              onChangeDraft(restoredDraft);
                              syncMentionTrigger(restoredDraft, restoredCursor);
                            })
                            .catch((error) => {
                              void haptics.notification("error");
                              showFailureAlert(
                                error,
                                "turn",
                                t("mobile.chat.composer.pasteFailed"),
                                error instanceof Error ? sourceText(error.message) : t("mobile.chat.tryAgain"),
                              );
                            });
                          return;
                        }
                        const caret = cursorRef.current;
                        const listEdit = markdownListReturn(previous, text, caret);
                        const nextCursor = listEdit ? listEdit.caret : estimatePostEditCursor(previous, text, caret);
                        cursorRef.current = nextCursor;
                        if (listEdit) {
                          pendingCursor.current = listEdit.caret;
                        }
                        const next = listEdit
                          ? applyMarkdownListEdit(source, previous, caret, listEdit)
                          : editMentionDraft(source, text);
                        latestTextRef.current = next;
                        onChangeDraft(next);
                        syncMentionTrigger(next, nextCursor);
                      }}
                      onSubmitEditing={({ nativeEvent }) => {
                        if (!disabled && !preparing && sendGate.submit())
                          onSend(editMentionDraft(latestTextRef.current, nativeEvent.text));
                      }}
                      onEndEditing={({ nativeEvent: { text } }) => {
                        // Native editing can end before the send button's release event,
                        // while TextInput.isFocused() is still waiting for onBlur.
                        latestTextRef.current = editMentionDraft(latestTextRef.current, text);
                        if (sendGate.commit()) {
                          if (!disabled && !preparing) onSend(latestTextRef.current);
                          else sendGate.allowRetry();
                        }
                      }}
                    >
                      {hasMentions ? (
                        /* TextInput requires native text children for editable attributed text. */
                        <NativeText>
                          {displaySpans.map((span) => (
                            <NativeText key={span.key}>
                              {span.before}
                              <NativeText style={{ color: action }}>{span.label}</NativeText>
                            </NativeText>
                          ))}
                          {displayText.slice(display.mentions.at(-1)?.end ?? 0)}
                        </NativeText>
                      ) : undefined}
                    </TextInput>
                  </ComposerPasteTarget>
                </View>
              </Animated.View>
              <View
                pointerEvents="box-none"
                style={{
                  position: "absolute",
                  right: 0,
                  bottom: 0,
                  height: TOOLBAR_HEIGHT,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "flex-end",
                  gap: SECONDARY_CONTROL_GAP,
                  paddingHorizontal: TOOLBAR_PADDING,
                }}
              >
                {showSecondaryStop && control.secondaryStop && onStop ? (
                  <Pressable
                    accessibilityLabel={t("mobile.chat.composer.stop", { name: agentName })}
                    accessibilityRole="button"
                    accessibilityState={{
                      disabled: !control.secondaryStop.pressable,
                      busy: control.secondaryStop.spinner,
                    }}
                    disabled={!control.secondaryStop.pressable}
                    hitSlop={4}
                    className="size-9 items-center justify-center rounded-full"
                    style={{
                      backgroundColor: raised,
                      opacity: disabled || control.secondaryStop.pressable ? 1 : 0.45,
                    }}
                    onPress={onStop}
                  >
                    {control.secondaryStop.spinner ? (
                      <Spinner size="sm" color={String(foreground)} />
                    ) : (
                      <Square color={String(foreground)} fill={String(foreground)} size={12} strokeWidth={2} />
                    )}
                  </Pressable>
                ) : null}
                <Animated.View style={controlStyle}>
                  {voiceOpen && voice ? (
                    <Pressable
                      accessibilityLabel={voiceLabel}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: !voicePressable, busy: voice.phase === "starting" }}
                      disabled={!voicePressable}
                      // The round button is larger than the control, and all of it presses.
                      hitSlop={(VOICE_BUTTON_SIZE - CONTROL_SIZE * VOICE_CONTROL_SCALE) / 2}
                      className="size-10 items-center justify-center rounded-full"
                      onPress={voice.stage === "listening" ? voice.stop : voice.resume}
                    >
                      {voice.stage === "listening" ? (
                        voice.phase === "starting" ? (
                          <Spinner size="sm" color={listeningGlyph} />
                        ) : (
                          <VoiceLevelBars level={voice.level} color={listeningGlyph} />
                        )
                      ) : (
                        <Mic color={String(foreground)} size={21} strokeWidth={1.8} />
                      )}
                    </Pressable>
                  ) : (
                    <Pressable
                      accessibilityLabel={controlLabel}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: !control.pressable, busy: control.spinner }}
                      disabled={!control.pressable}
                      className="size-10 items-center justify-center rounded-full"
                      style={{
                        // Nothing to send reads as a bare glyph on the card, not as a
                        // filled control the user could press.
                        backgroundColor: control.primed ? action : "transparent",
                        // The card dims as a whole when the composer is disabled.
                        // Dim only this control for a state the card does not show.
                        opacity: disabled || control.pressable ? 1 : 0.45,
                      }}
                      onPress={pressControl}
                    >
                      {control.spinner ? (
                        <Spinner size="sm" color={String(actionForeground)} />
                      ) : control.mode === "stop" ? (
                        <Square
                          color={String(actionForeground)}
                          fill={String(actionForeground)}
                          size={14}
                          strokeWidth={2}
                        />
                      ) : control.mode === "dictate" ? (
                        <Mic color={String(foreground)} size={21} strokeWidth={1.8} />
                      ) : (
                        <ArrowUp
                          color={String(control.primed ? actionForeground : muted)}
                          size={21}
                          strokeWidth={2.2}
                        />
                      )}
                    </Pressable>
                  )}
                </Animated.View>
              </View>
            </Animated.View>
          </AnimatedGlassView>
        </GestureDetector>
        {/* Outside the glass container on purpose. A SwiftUI Menu anchored
            inside one makes iOS morph that container into the menu, which ate
            the whole composer whenever the card was no taller than the row. */}
        {attachments ? (
          <Animated.View
            // The plus fades out with the morph, and the voice mode has no attachments.
            pointerEvents={voiceOpen ? "none" : "box-none"}
            accessibilityElementsHidden={voiceOpen}
            importantForAccessibility={voiceOpen ? "no-hide-descendants" : "auto"}
            // Absolute insets here are measured from the bar's outer edge, so they
            // have to carry the bar's own padding to land on the card.
            style={[
              { position: "absolute", left: BAR_INSET + TOOLBAR_PADDING, bottom: Math.max(bottomInset, 10) + 4 },
              plusStyle,
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("mobile.chat.composer.addAttachment")}
              accessibilityState={{ disabled: leadingBlocked }}
              disabled={leadingBlocked}
              hitSlop={4}
              className="size-10 items-center justify-center rounded-full"
              onPress={() => {
                void haptics.selection();
                setOpenedFocused(focused);
                attachments?.openMenu(attachmentAnchor);
              }}
            >
              <Animated.View style={plusGlyphStyle}>
                <Plus color={String(foreground)} size={24} strokeWidth={1.8} />
              </Animated.View>
            </Pressable>
          </Animated.View>
        ) : null}
      </View>
      <AttachmentPreviewSheet
        preview={
          previewItem
            ? {
                name: previewItem.name,
                uri: localPreviewUri(previewItem),
                type: attachmentTypeLabel(previewItem.name, previewItem.mimeType, t),
                size: format.fileSize(previewItem.size),
              }
            : null
        }
        actions={
          previewItem
            ? [
                ...(localPreviewUri(previewItem)
                  ? []
                  : [{ label: t("common.open"), onPress: () => void shareLocalAttachment(previewItem) }]),
                {
                  label: t("mobile.chat.attachment.replace"),
                  disabled: preparing,
                  onPress: () => void attachments?.replace(previewItem.id),
                },
                {
                  label: t("common.remove"),
                  variant: "danger-soft" as const,
                  disabled: preparing,
                  onPress: () => attachments?.remove(previewItem.id),
                },
              ]
            : []
        }
        onClose={() => setPreviewId(null)}
      />
    </View>
  );
});

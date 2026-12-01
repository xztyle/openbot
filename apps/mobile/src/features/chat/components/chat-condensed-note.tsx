import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

interface ChatCondensedNoteProps {
  /** Whether the full uncondensed original text is currently shown. */
  showingOriginal: boolean;
  onToggle: () => void;
}

/** Compact "Condensed · Show original" toggle bar for host-condensed agent replies. */
export function ChatCondensedNote({ showingOriginal, onToggle }: ChatCondensedNoteProps) {
  const { t } = useText();
  const accentColor = useThemeColor("accent");
  const label = showingOriginal ? t("workspace.message.showCondensed") : t("workspace.message.showOriginal");
  const badge = showingOriginal ? t("workspace.message.original") : t("workspace.message.condensed");

  return (
    <View className="flex-row items-center gap-2 pt-1.5">
      <Typography.Paragraph type="body-xs" className="text-muted">
        {badge}
      </Typography.Paragraph>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: showingOriginal }}
        onPress={() => {
          void haptics.selection();
          onToggle();
        }}
        hitSlop={6}
        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
      >
        <Typography.Paragraph type="body-xs" className="font-medium" style={{ color: String(accentColor) }}>
          {label}
        </Typography.Paragraph>
      </Pressable>
    </View>
  );
}

interface ChatAgentNoteRowProps {
  from: string;
  to: readonly string[];
  summary: string;
  expandable: boolean;
  children?: ReactNode;
}

/** One-line collapsible summary for an inter-agent note (`agentNoteOf`). */
export function ChatAgentNoteRow({ from, to, summary, expandable, children }: ChatAgentNoteRowProps) {
  const { t, format } = useText();
  const mutedColor = useThemeColor("muted");
  const [expanded, setExpanded] = useState(false);

  const muted = String(mutedColor);
  const recipients = format.list([...to]);
  const line = t("workspace.message.agentNote.label", { from, to: recipients, summary });
  const actionLabel = expanded ? t("workspace.message.agentNote.hide") : t("workspace.message.agentNote.show");

  return (
    <View className="w-full max-w-full gap-1.5">
      <Pressable
        accessibilityRole={expandable ? "button" : "text"}
        accessibilityState={expandable ? { expanded } : undefined}
        accessibilityLabel={expandable ? `${line}. ${actionLabel}` : line}
        disabled={!expandable}
        onPress={() => {
          void haptics.selection();
          setExpanded((value) => !value);
        }}
        className="flex-row items-start gap-1.5 rounded-2xl bg-control/40 px-3 py-2"
        style={({ pressed }) => ({ opacity: expandable && pressed ? 0.65 : 1 })}
      >
        {expandable ? (
          <View className="pt-0.5">
            {expanded ? <ChevronDown size={14} color={muted} /> : <ChevronRight size={14} color={muted} />}
          </View>
        ) : null}
        <Typography.Paragraph
          type="body-xs"
          numberOfLines={expanded ? undefined : 2}
          className="min-w-0 flex-1 text-muted"
        >
          {line}
        </Typography.Paragraph>
      </Pressable>
      {expanded && children ? <View className="pl-2">{children}</View> : null}
    </View>
  );
}

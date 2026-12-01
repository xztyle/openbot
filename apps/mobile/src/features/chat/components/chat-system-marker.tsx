import type { MobileTextKey } from "@openbot/i18n/mobile";
import { Typography } from "heroui-native";
import Bell from "lucide-react-native/icons/bell";
import Blocks from "lucide-react-native/icons/blocks";
import Brain from "lucide-react-native/icons/brain";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CircleX from "lucide-react-native/icons/circle-x";
import Globe from "lucide-react-native/icons/globe";
import Hash from "lucide-react-native/icons/hash";
import Info from "lucide-react-native/icons/info";
import KeyRound from "lucide-react-native/icons/key-round";
import Mail from "lucide-react-native/icons/mail";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Sparkles from "lucide-react-native/icons/sparkles";
import Ticket from "lucide-react-native/icons/ticket";
import { View, type ViewStyle } from "react-native";
import { useCSSVariable } from "uniwind";
import type { SystemChatMarker } from "@/features/chat/model/chat-messages";
import { useText } from "@/shared/lib/text";

const NOTICE_KEYS = {
  "restart-resume": "mobile.chat.marker.notice.restartResume",
  "motion-event": "mobile.chat.marker.notice.motionEvent",
  "inbound-email": "mobile.chat.marker.notice.inboundMail",
  "operator-note": "mobile.chat.marker.notice.operatorNote",
} as const satisfies Record<Extract<SystemChatMarker, { kind: "system-notice" }>["notice"], MobileTextKey>;

const SKILL_KEYS = {
  created: "mobile.chat.marker.skill.created",
  revised: "mobile.chat.marker.skill.revised",
  installed: "mobile.chat.marker.skill.installed",
} as const satisfies Record<Extract<SystemChatMarker, { kind: "skill-lifecycle" }>["action"], MobileTextKey>;

export function ChatSystemMarkerRow({
  marker,
  muted,
}: {
  marker: SystemChatMarker;
  muted: ViewStyle["backgroundColor"];
}) {
  const { t, sourceText } = useText();
  const [success, danger] = useCSSVariable(["--openbot-success-text", "--openbot-danger-text"]);

  const describe = (): {
    Icon: typeof Info;
    label: string;
    detail?: string;
    tint?: string;
  } => {
    switch (marker.kind) {
      case "system-notice":
        return {
          Icon:
            marker.notice === "inbound-email"
              ? Mail
              : marker.notice === "motion-event"
                ? Ticket
                : marker.notice === "restart-resume"
                  ? RefreshCw
                  : Info,
          label: t(NOTICE_KEYS[marker.notice]),
        };
      case "model-switch":
        return { Icon: RefreshCw, label: sourceText(marker.text) };
      case "channel-change":
        return { Icon: Hash, label: sourceText(marker.text) };
      case "vault-change":
        return { Icon: KeyRound, label: sourceText(marker.text) };
      case "skill-lifecycle":
        return { Icon: Sparkles, label: t(SKILL_KEYS[marker.action]), detail: marker.skillName };
      case "marketplace-suggestion":
        return { Icon: Blocks, label: t("mobile.chat.marker.marketplaceSuggestion"), detail: marker.appId };
      case "mcp-sign-in":
        return { Icon: KeyRound, label: t("mobile.chat.marker.mcpSignIn") };
      case "event-check":
        return { Icon: Bell, label: t("mobile.chat.marker.eventCheck", { name: marker.name }) };
      case "memory-changes":
        return {
          Icon: Brain,
          label: marker.text.trim() ? sourceText(marker.text) : t("mobile.chat.marker.memoryChanges"),
        };
      case "hosted-site": {
        const failed = marker.status === "failed";
        const succeeded = marker.status === "succeeded";
        const key: MobileTextKey = failed
          ? "mobile.chat.marker.site.failed"
          : marker.status === "running"
            ? "mobile.chat.marker.site.working"
            : marker.action === "publish"
              ? "mobile.chat.marker.site.published"
              : marker.action === "replace"
                ? "mobile.chat.marker.site.updated"
                : "mobile.chat.marker.site.deleted";
        return {
          Icon: failed ? CircleX : succeeded ? CircleCheck : Globe,
          label: t(key),
          detail: marker.hostname ?? marker.title,
          tint: failed ? String(danger) : succeeded ? String(success) : undefined,
        };
      }
    }
  };

  const { Icon, label, detail, tint } = describe();
  const color = tint ?? String(muted);
  return (
    <View
      accessible
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      className="flex-row flex-wrap items-center justify-center gap-1.5 px-3 py-1.5"
    >
      <Icon size={15} color={color} strokeWidth={1.75} />
      <Typography.Paragraph type="body-xs" align="center" style={{ color: muted }}>
        {label}
      </Typography.Paragraph>
      {detail ? (
        <Typography.Paragraph type="body-xs" align="center" weight="medium" style={{ color: muted }}>
          {detail}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
}

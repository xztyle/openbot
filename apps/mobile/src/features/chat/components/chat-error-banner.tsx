import { Button, Typography } from "heroui-native";
import CircleX from "lucide-react-native/icons/circle-x";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useCSSVariable } from "uniwind";
import type { MobileConversationError } from "@/features/workspace/model/live-workspace-store";
import { useText } from "@/shared/lib/text";

/**
 * Plain-language banner for a failed turn (from `runtime-snapshot.failedTurns` or `turn-completed`)
 * or a provider/runtime `error` event. Technical provider text stays collapsed until tapped.
 */
export function ChatErrorBanner({
  error,
  failedTurnId,
  onDismissError,
  onAcknowledgeFailure,
}: {
  error: MobileConversationError | undefined;
  failedTurnId: string | undefined;
  onDismissError: () => void;
  onAcknowledgeFailure: (turnId: string) => void;
}) {
  const { t, errorMessage } = useText();
  const [danger] = useCSSVariable(["--openbot-danger-text"]);
  const [showDetails, setShowDetails] = useState(false);

  if (!error && !failedTurnId) return null;

  const plainMessage = error
    ? errorMessage(error.message, t("mobile.chat.failure.fallback"))
    : t("mobile.chat.failedTurn.banner");
  const technicalDetail = error
    ? [error.provider && error.model ? `${error.provider} · ${error.model}` : error.provider, error.message]
        .filter(Boolean)
        .join("\n")
    : null;

  return (
    <View
      accessible
      accessibilityRole="alert"
      className="mx-4 mt-2 gap-2 rounded-[22px] bg-control/60 px-4 py-3"
      style={{ borderCurve: "continuous" }}
    >
      <View className="flex-row items-start gap-2">
        <CircleX size={16} color={String(danger)} strokeWidth={2} style={{ marginTop: 2 }} />
        <View className="min-w-0 flex-1 gap-1">
          <Typography.Paragraph type="body-sm" weight="semibold" className="text-danger-text">
            {t("mobile.chat.error.title")}
          </Typography.Paragraph>
          <Typography.Paragraph type="body-xs" className="text-text-secondary">
            {plainMessage}
          </Typography.Paragraph>
        </View>
        <Button
          variant="ghost"
          size="sm"
          onPress={() => {
            if (error) onDismissError();
            if (failedTurnId) onAcknowledgeFailure(failedTurnId);
          }}
        >
          <Button.Label>{t(error ? "mobile.chat.error.dismiss" : "mobile.chat.failedTurn.acknowledge")}</Button.Label>
        </Button>
      </View>
      {technicalDetail ? (
        <View className="gap-1">
          <Pressable accessibilityRole="button" onPress={() => setShowDetails((current) => !current)}>
            <Typography.Paragraph type="body-xs" className="text-muted">
              {t("mobile.chat.error.technicalDetails")}
            </Typography.Paragraph>
          </Pressable>
          {showDetails ? (
            <Typography.Paragraph type="body-xs" selectable className="text-muted">
              {technicalDetail}
            </Typography.Paragraph>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

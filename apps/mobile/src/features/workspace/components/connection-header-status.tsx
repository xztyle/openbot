import { Typography } from "heroui-native";
import { View } from "react-native";

import { ConnectionStatusReveal } from "@/features/workspace/components/connection-status-reveal";
import { useLiveServerRecovery } from "@/features/workspace/context/server-recovery-countdown";
import { serverStatusLabel } from "@/features/workspace/model/server-status";
import type { MobileServer } from "@/features/workspace/model/workspace-types";
import { ErrorReference } from "@/shared/components/error-reference";
import { useText } from "@/shared/lib/text";

function StatusText({ server: shown }: { server: MobileServer }) {
  const { t, sourceText } = useText();
  const server = useLiveServerRecovery(shown);
  const title = serverStatusLabel(server, t);
  const detail = server.connectionMessage && sourceText(server.connectionMessage);
  const reference = server.connectionFailure?.reference ?? null;

  return (
    <View
      accessible
      accessibilityLabel={[title, detail, reference ? t("error.reference.label", { code: reference }) : null]
        .filter(Boolean)
        .join(". ")}
    >
      <Typography.Paragraph weight="semibold" numberOfLines={1} maxFontSizeMultiplier={1.2}>
        {title}
      </Typography.Paragraph>
      <View className="flex-row items-center">
        {reference ? (
          // The slot has room for one short line, and the message is cut there. The code is short.
          <ErrorReference reference={reference} numberOfLines={1} />
        ) : detail ? (
          <Typography.Paragraph
            type="body-xs"
            className="shrink text-text-secondary"
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {detail}
          </Typography.Paragraph>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Silent reconnect (owner rule): never shows a "Reconnecting" header bar. Surfaces only fatal
 * protocol/suspended errors that require user action.
 */
export function ConnectionHeaderStatus({ server }: { server: MobileServer | undefined }) {
  return (
    // Keep this native toolbar slot mounted: removing it would cut off the exit animation.
    <View className="justify-center" style={{ width: 164, height: 44 }}>
      <ConnectionStatusReveal value={server && server.state === "error" ? server : null}>
        {(displayed) => <StatusText server={displayed} />}
      </ConnectionStatusReveal>
    </View>
  );
}

import { Typography } from "heroui-native";
import { View } from "react-native";

import { ConnectionStatusReveal } from "@/features/workspace/components/connection-status-reveal";
import { useHostRestart, useProviderStatus } from "@/features/workspace/components/use-live-workspace";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { useLiveServerRecovery } from "@/features/workspace/context/server-recovery-countdown";
import type { HostRestartBannerState } from "@/features/workspace/model/live-workspace-store";
import { serverStatusLabel, showsOnline } from "@/features/workspace/model/server-status";
import type { MobileServer } from "@/features/workspace/model/workspace-types";
import { useText } from "@/shared/lib/text";

/** Quiet stale-data hint threshold: only hint while showing a local copy older than 5 minutes. */
const STALE_COPY_HINT_MS = 5 * 60_000;

function ConnectionStatusText({
  server: shown,
  note,
  hostRestart,
  providerBlocked,
  staleCopy,
}: {
  server: MobileServer;
  note: string | null;
  hostRestart: HostRestartBannerState | null;
  providerBlocked: boolean;
  staleCopy: boolean;
}) {
  const { t, sourceText } = useText();
  const server = useLiveServerRecovery(shown);
  const updating = hostRestart !== null;
  const title = updating
    ? hostRestart.state === "waiting"
      ? t("mobile.workspace.status.waitingRestart")
      : hostRestart.version
        ? t("mobile.workspace.status.updatingVersion", { version: hostRestart.version })
        : t("mobile.workspace.status.updating")
    : providerBlocked && showsOnline(server)
      ? t("mobile.workspace.status.providerBlocked")
      : staleCopy
        ? t("mobile.workspace.status.offline")
        : serverStatusLabel(server, t);
  const detail =
    updating || (providerBlocked && showsOnline(server)) || staleCopy
      ? null
      : server.connectionMessage && sourceText(server.connectionMessage);

  return (
    <View
      accessible
      accessibilityLabel={[title, detail, note].filter(Boolean).join(". ")}
      className="items-center px-5 pb-1 pt-1"
    >
      <View className="flex-row items-center justify-center">
        <Typography.Paragraph
          type="body-xs"
          className="shrink text-text-secondary"
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
        >
          {detail ? `${title} · ${detail}` : title}
        </Typography.Paragraph>
      </View>
      {note && !staleCopy ? (
        <Typography.Paragraph
          type="body-xs"
          align="center"
          className="text-muted"
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
        >
          {note}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
}

/**
 * Silent reconnect (owner rule): never shows a "Reconnecting" banner or bar.
 * Surfaces only host restart, provider block, fatal protocol errors, or a tiny quiet hint when
 * displayed cached data is old (> 5 min).
 */
export function ConnectionStatus({ server, note = null }: { server: MobileServer | undefined; note?: string | null }) {
  const hostRestart = useHostRestart(server?.id);
  const providerStatus = useProviderStatus(server?.id);
  const showingCopy = useMobileWorkspaceSelector((current) => current.showingCopy);
  const copySavedAt = useMobileWorkspaceSelector((current) => current.copySavedAt);
  const providerBlocked = providerStatus?.phase === "blocked";
  const fatalError = server?.state === "error";
  const staleCopy = Boolean(
    server &&
      showingCopy &&
      copySavedAt !== null &&
      Date.now() - copySavedAt >= STALE_COPY_HINT_MS &&
      !showsOnline(server),
  );
  const showBanner = Boolean(
    server && (hostRestart !== null || (providerBlocked && showsOnline(server)) || fatalError || staleCopy),
  );
  return (
    <ConnectionStatusReveal value={showBanner && server ? server : null} collapseOnHide>
      {(displayed) => (
        <ConnectionStatusText
          server={displayed}
          note={note}
          hostRestart={hostRestart}
          providerBlocked={providerBlocked}
          staleCopy={staleCopy}
        />
      )}
    </ConnectionStatusReveal>
  );
}

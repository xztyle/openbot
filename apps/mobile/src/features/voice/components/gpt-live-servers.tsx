import type { MobileTextKey } from "@openbot/i18n/mobile";
import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useState } from "react";
import { Alert } from "react-native";
import { useUniwind } from "uniwind";
import { useServerProviders } from "@/features/servers/model/use-server-providers";
import { SettingsRow } from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import type { MobileServer } from "@/features/workspace/model/workspace-types";
import { useText } from "@/shared/lib/text";

const AUTOMATIC_ACCOUNT = "automatic";

type GptLiveServerStatus = "ready" | "supported" | "offline" | "update" | "signIn";

const STATUS_TEXT: Record<GptLiveServerStatus, MobileTextKey> = {
  ready: "mobile.settings.voice.gptLive.status.ready",
  supported: "mobile.settings.voice.gptLive.status.supported",
  offline: "mobile.settings.voice.gptLive.status.offline",
  update: "mobile.settings.voice.gptLive.status.update",
  signIn: "mobile.settings.voice.gptLive.status.signIn",
};

export function GptLiveServerRows() {
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  return servers.map((server) => <GptLiveServerRow key={server.id} server={server} />);
}

function GptLiveServerRow({ server }: { server: MobileServer }) {
  const { t } = useText();
  const online = server.state === "online";
  const supported = useMobileWorkspaceSelector((current) => online && current.canUseLiveVoice(server.id));
  const { rows } = useServerProviders(server.id);
  const codex = supported ? rows.find((row) => row.id === "codex")?.status : undefined;
  const status: GptLiveServerStatus = !online
    ? "offline"
    : !supported
      ? "update"
      : !codex
        ? "supported"
        : codex.state === "sign-in-required" ||
            codex.state === "not-installed" ||
            (codex.state === "available" && codex.apiKeyInUse)
          ? "signIn"
          : codex.state === "available"
            ? "ready"
            : "supported";
  return (
    <SettingsRow
      supportingText={t(STATUS_TEXT[status])}
      trailing={status === "ready" ? <LiveVoiceAccountPicker serverId={server.id} /> : undefined}
      onPress={
        status === "signIn"
          ? () =>
              router.push({ pathname: "/server-settings/provider", params: { serverId: server.id, provider: "codex" } })
          : undefined
      }
    >
      <Typography.Paragraph numberOfLines={1}>{server.name}</Typography.Paragraph>
    </SettingsRow>
  );
}

function LiveVoiceAccountPicker({ serverId }: { serverId: string }) {
  const { t } = useText();
  const { theme } = useUniwind();
  const { admin, accounts: accountsQuery, refreshAccounts } = useServerProviders(serverId);
  const choose = admin?.setLiveVoiceAccount ?? null;
  const [saving, setSaving] = useState(false);
  const accounts = accountsQuery.data?.providers.find((entry) => entry.provider === "codex")?.accounts ?? [];
  const chosen = accountsQuery.data?.liveVoiceAccount ?? null;
  if (!choose || (accounts.length < 2 && chosen === null)) return null;
  const options = [
    { value: AUTOMATIC_ACCOUNT, label: t("mobile.settings.voice.gptLive.automatic") },
    ...accounts.map((account, index) => ({
      value: account.id,
      label: account.label || account.email || `${t("mobile.server.providers.account")} ${index + 1}`,
    })),
  ];
  return (
    <SettingsPicker
      value={chosen ?? AUTOMATIC_ACCOUNT}
      options={options}
      enabled={!saving}
      dark={isDarkTheme(theme)}
      label={t("mobile.settings.voice.gptLive.account")}
      onChange={(choice) => {
        setSaving(true);
        void choose(choice === AUTOMATIC_ACCOUNT ? null : choice)
          .then(refreshAccounts)
          .catch(() => Alert.alert(t("mobile.settings.saveFailed")))
          .finally(() => setSaving(false));
      }}
    />
  );
}

import type { HostProviderAccounts, ProviderAccountStatus } from "@openbot/contracts/ipc";
import { CLAUDE_API_KEY_ACCOUNT_ID } from "@openbot/contracts/team-protocol/claude-api-key-v1";
import { router, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useState } from "react";
import { TrailingValue } from "@/features/servers/components/trailing-value";
import { type ProviderRow, providerRows, providerStatusText } from "@/features/servers/model/provider-admin";
import { useServerProviders } from "@/features/servers/model/use-server-providers";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { haptics } from "@/shared/lib/haptics";
import { currentText, type MobileText, useText } from "@/shared/lib/text";

/** The status of a row, as the desktop Providers tab shows it. */
export function providerStatusLabel(row: ProviderRow, { t, format }: Pick<MobileText, "t" | "format">): string {
  const text = providerStatusText(row);
  return "percent" in text ? format.percent(Math.round(text.percent * 100) / 100) : t(text.key);
}

function accountDisplayName(
  account: ProviderAccountStatus,
  index: number,
  providerName: string,
  { t }: Pick<MobileText, "t">,
): string {
  if (account.id === CLAUDE_API_KEY_ACCOUNT_ID) return t("provider.account.apiKey");
  return (
    account.label ||
    account.email ||
    (index === 0 ? providerName : t("provider.account.numbered", { number: index + 1 }))
  );
}

function rowSupportingText(
  row: ProviderRow,
  hostAccounts: HostProviderAccounts | undefined,
  text: MobileText,
): string | undefined {
  const { t } = text;
  const providerAccounts = hostAccounts?.providers.find((entry) => entry.provider === row.id)?.accounts;
  const poolEntry = hostAccounts?.pools?.find((entry) => entry.provider === row.id);
  const pool = poolEntry?.pool;
  if (providerAccounts && providerAccounts.length > 1) {
    const countText = t("provider.account.count", { count: providerAccounts.length });
    const waiting = providerAccounts.filter(
      (account) => account.state === "signed-out" || account.state === "error",
    ).length;
    if (waiting > 0) return t("provider.settings.accountsWaiting", { count: waiting, accounts: countText });
    if (pool) {
      const poolText = t("provider.account.poolCount", { accounts: countText });
      const activeIndex = pool.inUse ? providerAccounts.findIndex((account) => account.id === pool.inUse) : -1;
      const activeAccount = activeIndex >= 0 ? providerAccounts[activeIndex] : undefined;
      if (activeAccount) {
        return t("provider.account.poolInUse", {
          pool: poolText,
          name: accountDisplayName(activeAccount, activeIndex, row.name, text),
        });
      }
      return poolText;
    }
    return countText;
  }
  return row.status?.email ?? undefined;
}

function isConnectedRow(row: ProviderRow): boolean {
  return row.status?.state === "available" || row.status?.connectionState === "connecting";
}

/**
 * Server settings > Providers: the AI providers of the computer that runs the server, for an owner or
 * admin of a host that serves `providers-v1`..`providers-v8`. Supports open provider IDs, API-key
 * providers, multi-account summaries, and subscription pool status.
 */
export function ServerProvidersScreen() {
  const text = useText();
  const { t, errorMessage } = text;
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const { available, admin, status, runtimes, accounts, rows, applyRuntimes } = useServerProviders(serverId);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<string | null>(null);
  if (!available || !status.data)
    return (
      <SettingsContent>
        <SettingsNote>
          {!available
            ? t("mobile.server.providers.unavailable")
            : status.isError
              ? errorMessage(status.error, t("mobile.server.providers.loadFailed"))
              : t("mobile.server.providers.loading")}
        </SettingsNote>
      </SettingsContent>
    );

  const connectedRows = rows.filter(isConnectedRow);
  const otherRows = rows.filter((row) => !isConnectedRow(row));

  const renderRow = (row: ProviderRow) => {
    const waiting = (accounts.data?.providers.find((entry) => entry.provider === row.id)?.accounts ?? []).some(
      (account) => account.state === "signed-out" || account.state === "error",
    );
    return (
      <SettingsRow
        key={row.id}
        supportingText={rowSupportingText(row, accounts.data, text)}
        trailing={
          <TrailingValue
            value={providerStatusLabel(row, text)}
            tone={waiting || row.status?.state === "error" || row.status?.state === "outdated" ? "warning" : undefined}
          />
        }
        onPress={() => router.push({ pathname: "/server-settings/provider", params: { serverId, provider: row.id } })}
      >
        <Typography.Paragraph numberOfLines={1}>{row.name}</Typography.Paragraph>
      </SettingsRow>
    );
  };

  return (
    <SettingsContent>
      {connectedRows.length > 0 ? (
        <SettingsSection
          title={t("provider.settings.connected")}
          footer={
            otherRows.length === 0
              ? runtimes.isError
                ? errorMessage(runtimes.error, t("mobile.server.providers.runtimesFailed"))
                : t("mobile.server.providers.description")
              : undefined
          }
        >
          {connectedRows.map(renderRow)}
        </SettingsSection>
      ) : null}
      {otherRows.length > 0 ? (
        <SettingsSection
          title={connectedRows.length > 0 ? t("provider.settings.other") : undefined}
          footer={
            runtimes.isError
              ? errorMessage(runtimes.error, t("mobile.server.providers.runtimesFailed"))
              : t("mobile.server.providers.description")
          }
        >
          {otherRows.map(renderRow)}
        </SettingsSection>
      ) : null}
      {/* Only a host that downloads runtimes has updates to check. */}
      {runtimes.data && admin ? (
        <SettingsSection footer={checkResult ?? undefined}>
          <SettingsRow
            disclosure={false}
            disabled={checking}
            onPress={() => {
              setChecking(true);
              setCheckResult(null);
              admin
                .checkUpdates()
                .then(async (snapshot) => {
                  await applyRuntimes(snapshot);
                  const found = providerRows(status.data, snapshot, admin.capabilities).filter((row) => row.updatable);
                  setCheckResult(
                    found.length > 0
                      ? currentText().t("mobile.server.providers.updatesFound", {
                          names: currentText().format.list(found.map((row) => row.name)),
                        })
                      : currentText().t("mobile.server.providers.allUpToDate"),
                  );
                  void haptics.notification("success");
                })
                .catch((cause: unknown) => {
                  setCheckResult(errorMessage(cause, t("mobile.server.providers.checkFailed")));
                  void haptics.notification("error");
                })
                .finally(() => setChecking(false));
            }}
          >
            <Typography.Paragraph className="text-accent">
              {t(checking ? "mobile.server.providers.checking" : "mobile.server.providers.checkUpdates")}
            </Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}
    </SettingsContent>
  );
}

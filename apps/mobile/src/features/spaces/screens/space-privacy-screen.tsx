import type { HandsFreeSettings, HandsFreeView } from "@openbot/contracts/hands-free";
import { hostHandsFreeCalls } from "@openbot/team-client/hands-free-port";
import { useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert } from "react-native";
import { useUniwind } from "uniwind";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";

function isMissingRoute(error: unknown): boolean {
  const reference = error instanceof Error && "reference" in error ? error.reference : undefined;
  return reference === "http/404";
}

/**
 * Privacy of one space, a row of its settings: keep it separate, and Hands-free (agents decide for the
 * owner). Only the owner changes anything. What a separate space may use is chosen in the Vault, where
 * each item says which space it belongs to; a row here goes there.
 */
export function SpacePrivacyScreen() {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const dark = isDarkTheme(theme);
  const params = useLocalSearchParams<{ serverId?: string; spaceId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const serverId = params.serverId || activeServer.id;
  const spaceId = params.spaceId ?? "";
  const server = servers.find((item) => item.id === serverId) ?? activeServer;
  const online = showsOnline(server);
  const isOwner = server.role === "owner";
  const calls = useMemo(() => hostHandsFreeCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  const [view, setView] = useState<HandsFreeView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);

  useEffect(() => {
    if (!online || !spaceId) return;
    let cancelled = false;
    setLoading(true);
    calls
      .get(spaceId)
      .then((next) => {
        if (!cancelled) setView(next);
      })
      .catch((failure: unknown) => {
        if (!cancelled)
          setError(
            isMissingRoute(failure) ? t("handsFree.unsupported") : errorMessage(failure, t("handsFree.saveFailed")),
          );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [calls, errorMessage, online, spaceId, t]);

  const run = useCallback(
    async (action: () => Promise<HandsFreeView>) => {
      if (lock.current) return false;
      lock.current = true;
      setBusy(true);
      setError(null);
      try {
        setView(await action());
        void haptics.notification("success");
        return true;
      } catch (failure) {
        void haptics.notification("error");
        setError(
          isMissingRoute(failure) ? t("handsFree.unsupported") : errorMessage(failure, t("handsFree.saveFailed")),
        );
        return false;
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
    [errorMessage, t],
  );

  const change = useCallback(
    (update: (settings: HandsFreeSettings) => HandsFreeSettings) => {
      if (!view) return;
      void run(() => calls.save(update({ ...view.settings })));
    },
    [calls, run, view],
  );

  const setHandsFree = (on: boolean) => {
    if (!on) {
      change((settings) => ({ ...settings, handsFree: false }));
      return;
    }
    const text = currentText();
    Alert.alert(text.t("handsFree.confirm.title"), text.t("handsFree.confirm.body"), [
      { text: text.t("common.cancel"), style: "cancel" },
      {
        text: text.t("handsFree.confirm.action"),
        style: "destructive",
        onPress: () => change((settings) => ({ ...settings, handsFree: true, isolated: true })),
      },
    ]);
  };

  const locked = !isOwner || busy;
  const settings = view?.settings;

  return (
    <SheetScrollView
      className="bg-sheet"
      contentContainerClassName="gap-6 px-4 pt-5 pb-safe-offset-5"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      {loading ? <ActivityIndicator accessibilityRole="progressbar" /> : null}
      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-1 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
      {!isOwner ? (
        <Typography.Paragraph type="body-xs" className="px-1 text-grouped-secondary">
          {t("handsFree.ownerOnly")}
        </Typography.Paragraph>
      ) : null}

      {view && settings ? (
        <>
          <SettingsSection footer={t("handsFree.separate.description")}>
            <SettingsRow disclosure={false}>
              <SettingsSwitch
                label={t("handsFree.separate.title")}
                value={settings.isolated}
                disabled={locked || settings.handsFree}
                dark={dark}
                onValueChange={(on) => change((current) => ({ ...current, isolated: on }))}
              />
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            footer={
              settings.handsFree
                ? `${t("handsFree.mode.on")}\n${view.topAgentName ? t("handsFree.mode.lead", { name: view.topAgentName }) : t("handsFree.mode.noLead")}`
                : `${t("handsFree.mode.description")}\n${view.topAgentName ? t("handsFree.mode.lead", { name: view.topAgentName }) : t("handsFree.mode.noLead")}`
            }
          >
            <SettingsRow disclosure={false}>
              <SettingsSwitch
                label={t("handsFree.mode.title")}
                value={settings.handsFree}
                disabled={locked}
                dark={dark}
                onValueChange={setHandsFree}
              />
            </SettingsRow>
          </SettingsSection>

          <SettingsSection footer={t("handsFree.check.description")}>
            <SettingsRow disclosure={false}>
              <SettingsSwitch
                label={t("handsFree.check.title")}
                value={settings.checkOutsideResearch !== false}
                disabled={locked}
                dark={dark}
                onValueChange={(on) => change((current) => ({ ...current, checkOutsideResearch: on }))}
              />
            </SettingsRow>
          </SettingsSection>

          {settings.isolated ? (
            <SettingsSection>
              <SettingsRow onPress={() => pushGuarded({ pathname: "/(app)/business/secrets", params: { serverId } })}>
                <Typography.Paragraph>{t("handsFree.vault.link")}</Typography.Paragraph>
              </SettingsRow>
            </SettingsSection>
          ) : null}
        </>
      ) : null}
    </SheetScrollView>
  );
}

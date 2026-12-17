import type { HandsFreeSettings, HandsFreeVaultItem, HandsFreeView } from "@openbot/contracts/hands-free";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostHandsFreeCalls } from "@openbot/team-client/hands-free-port";
import { useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { useUniwind } from "uniwind";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";

const KIND_TEXT = {
  login: "handsFree.vault.kind.login",
  card: "handsFree.vault.kind.card",
  contact: "handsFree.vault.kind.contact",
  key: "handsFree.vault.kind.key",
} as const satisfies Record<HandsFreeVaultItem["kind"], MobileTextKey>;

function isMissingRoute(error: unknown): boolean {
  const reference = error instanceof Error && "reference" in error ? error.reference : undefined;
  return reference === "http/404";
}

/**
 * Privacy and independence of one space: keep it separate, Hands-free (agents decide for the owner),
 * what the space may use, and its own Vault. Only the owner changes anything. The card number and
 * security code go to the host in one call and are never kept on the phone.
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
  const [addingCard, setAddingCard] = useState(false);
  const [card, setCard] = useState({ label: "", nameOnCard: "", number: "", securityCode: "", month: "", year: "" });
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
      const next = update({
        ...view.settings,
        allowedKeys: [...view.settings.allowedKeys],
        allowedConnectors: [...view.settings.allowedConnectors],
      });
      void run(() => calls.save(next));
    },
    [calls, run, view],
  );

  const toggleList = (list: string[], name: string, on: boolean) =>
    on ? [...new Set([...list, name])] : list.filter((item) => item !== name);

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

  const month = Number.parseInt(card.month, 10);
  const year = Number.parseInt(card.year, 10);
  const digits = card.number.replace(/[\s-]/g, "");
  const cardValid =
    /^\d{12,19}$/.test(digits) &&
    /^\d{0,4}$/.test(card.securityCode) &&
    month >= 1 &&
    month <= 12 &&
    year >= 2000 &&
    year <= 2200;

  const saveCard = async () => {
    if (!cardValid || !view) return;
    const ok = await run(() =>
      calls.addCard({
        spaceId,
        label: card.label.trim(),
        nameOnCard: card.nameOnCard.trim(),
        number: digits,
        securityCode: card.securityCode,
        expMonth: month,
        expYear: year,
      }),
    );
    if (ok) {
      setCard({ label: "", nameOnCard: "", number: "", securityCode: "", month: "", year: "" });
      setAddingCard(false);
    }
  };

  const confirmRemove = (item: HandsFreeVaultItem) => {
    const text = currentText();
    Alert.alert(item.name, undefined, [
      { text: text.t("common.cancel"), style: "cancel" },
      {
        text: text.t("handsFree.vault.remove"),
        style: "destructive",
        onPress: () => void run(() => calls.removeItem(spaceId, item.id)),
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

          {settings.isolated ? (
            <>
              <SettingsSection title={t("handsFree.shared.keys")} footer={t("handsFree.shared.description")}>
                {view.sharedKeys.length === 0 ? (
                  <SettingsRow disclosure={false}>
                    <Typography.Paragraph className="text-grouped-secondary">
                      {t("handsFree.shared.none")}
                    </Typography.Paragraph>
                  </SettingsRow>
                ) : (
                  view.sharedKeys.map((name) => (
                    <SettingsRow key={name} disclosure={false}>
                      <SettingsSwitch
                        label={name}
                        value={settings.allowedKeys.includes(name)}
                        disabled={locked}
                        dark={dark}
                        onValueChange={(on) =>
                          change((current) => ({ ...current, allowedKeys: toggleList(current.allowedKeys, name, on) }))
                        }
                      />
                    </SettingsRow>
                  ))
                )}
              </SettingsSection>

              <SettingsSection title={t("handsFree.shared.connections")}>
                {view.connectors.length === 0 ? (
                  <SettingsRow disclosure={false}>
                    <Typography.Paragraph className="text-grouped-secondary">
                      {t("handsFree.shared.none")}
                    </Typography.Paragraph>
                  </SettingsRow>
                ) : (
                  view.connectors.map((connector) => (
                    <SettingsRow key={connector.id} disclosure={false}>
                      <SettingsSwitch
                        label={connector.name}
                        value={settings.allowedConnectors.includes(connector.id)}
                        disabled={locked}
                        dark={dark}
                        onValueChange={(on) =>
                          change((current) => ({
                            ...current,
                            allowedConnectors: toggleList(current.allowedConnectors, connector.id, on),
                          }))
                        }
                      />
                    </SettingsRow>
                  ))
                )}
              </SettingsSection>
            </>
          ) : null}

          <SettingsSection title={t("handsFree.vault.title")} footer={t("handsFree.vault.description")}>
            {view.items.length === 0 ? (
              <SettingsRow disclosure={false}>
                <Typography.Paragraph className="text-grouped-secondary">
                  {t("handsFree.vault.empty")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : (
              view.items.map((item) => (
                <SettingsRow
                  key={item.id}
                  disclosure={false}
                  supportingText={[t(KIND_TEXT[item.kind]), item.detail].filter(Boolean).join(" · ")}
                  onPress={isOwner ? () => confirmRemove(item) : undefined}
                >
                  <Typography.Paragraph>{item.name}</Typography.Paragraph>
                </SettingsRow>
              ))
            )}
          </SettingsSection>

          {isOwner ? (
            view.vaultReady ? (
              addingCard ? (
                <View className="gap-3">
                  <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
                    {t("handsFree.vault.cardNote")}
                  </Typography.Paragraph>
                  <SheetFormField
                    label={t("handsFree.card.label")}
                    appearance="soft"
                    value={card.label}
                    onChangeText={(label) => setCard((current) => ({ ...current, label }))}
                  />
                  <SheetFormField
                    label={t("handsFree.card.nameOnCard")}
                    appearance="soft"
                    value={card.nameOnCard}
                    onChangeText={(nameOnCard) => setCard((current) => ({ ...current, nameOnCard }))}
                  />
                  <SheetFormField
                    label={t("handsFree.card.number")}
                    appearance="soft"
                    value={card.number}
                    secureTextEntry
                    autoCorrect={false}
                    autoCapitalize="none"
                    keyboardType="number-pad"
                    maxLength={23}
                    onChangeText={(number) => setCard((current) => ({ ...current, number }))}
                  />
                  <SheetFormField
                    label={t("handsFree.card.securityCode")}
                    appearance="soft"
                    value={card.securityCode}
                    secureTextEntry
                    autoCorrect={false}
                    autoCapitalize="none"
                    keyboardType="number-pad"
                    maxLength={4}
                    onChangeText={(securityCode) => setCard((current) => ({ ...current, securityCode }))}
                  />
                  <SheetFormField
                    label={t("handsFree.card.month")}
                    appearance="soft"
                    value={card.month}
                    keyboardType="number-pad"
                    maxLength={2}
                    onChangeText={(value) => setCard((current) => ({ ...current, month: value }))}
                  />
                  <SheetFormField
                    label={t("handsFree.card.year")}
                    appearance="soft"
                    value={card.year}
                    keyboardType="number-pad"
                    maxLength={4}
                    error={card.year.length === 4 && !cardValid ? t("handsFree.card.invalid") : undefined}
                    onChangeText={(value) => setCard((current) => ({ ...current, year: value }))}
                  />
                  <View className="flex-row gap-2">
                    <Button variant="primary" isDisabled={!cardValid || busy} onPress={() => void saveCard()}>
                      <Button.Label>{t("handsFree.card.save")}</Button.Label>
                    </Button>
                    <Button
                      variant="ghost"
                      isDisabled={busy}
                      onPress={() => {
                        setAddingCard(false);
                        setCard({ label: "", nameOnCard: "", number: "", securityCode: "", month: "", year: "" });
                      }}
                    >
                      <Button.Label>{t("common.cancel")}</Button.Label>
                    </Button>
                  </View>
                </View>
              ) : (
                <Button variant="secondary" isDisabled={busy} onPress={() => setAddingCard(true)}>
                  <Button.Label>{t("handsFree.vault.addCard")}</Button.Label>
                </Button>
              )
            ) : (
              <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
                {t("handsFree.vault.unavailable")}
              </Typography.Paragraph>
            )
          ) : null}
        </>
      ) : null}
    </SheetScrollView>
  );
}

import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  CUSTOM_PROVIDER_LIMITS,
  type CustomProviderHeader,
  type CustomProviderModel,
  type CustomProviderSummary,
  composedCustomModelId,
  type HostProviderAccounts,
  isAgentModel,
  isCustomProviderHeaderName,
  isCustomProviderId,
  isNewCustomProviderId,
  type ProviderAccountStatus,
  type SaveCustomProviderInput,
} from "@openbot/contracts/ipc";
import { CLAUDE_API_KEY_ACCOUNT_ID } from "@openbot/contracts/team-protocol/claude-api-key-v1";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import X from "lucide-react-native/icons/x";
import { useMemo, useRef, useState } from "react";
import { Alert, Modal, View } from "react-native";
import { KeyboardAwareScrollView, KeyboardProvider } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { TrailingValue } from "@/features/servers/components/trailing-value";
import {
  type ProviderAdmin,
  type ProviderRow,
  providerRows,
  providerStatusText,
} from "@/features/servers/model/provider-admin";
import { useServerProviders } from "@/features/servers/model/use-server-providers";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { currentText, type MobileText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

const StyledKeyboardAwareScrollView = withUniwind(KeyboardAwareScrollView);

const BASE_URL_PLACEHOLDER = "http://127.0.0.1:11434/v1";
const PROVIDER_ID_PLACEHOLDER = "ollama";
const MODEL_ID_PLACEHOLDER = "qwen3-coder:30b";

interface CustomModelRow extends CustomProviderModel {
  key: number;
}

interface CustomHeaderRow extends CustomProviderHeader {
  key: number;
}

interface CustomProviderDraft {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  models: CustomModelRow[];
  headers: CustomHeaderRow[];
}

let nextDraftRowKey = 1;
const allocRowKey = () => nextDraftRowKey++;

function slugifyProviderId(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, INPUT_LIMITS.identifier);
}

function emptyCustomDraft(): CustomProviderDraft {
  return {
    id: "",
    name: "",
    baseUrl: "",
    apiKey: "",
    models: [{ key: allocRowKey(), id: "", name: "" }],
    headers: [],
  };
}

function draftFromSummary(summary: CustomProviderSummary): CustomProviderDraft {
  return {
    id: summary.id,
    name: summary.name,
    baseUrl: summary.baseUrl,
    apiKey: "",
    models:
      summary.models.length > 0
        ? summary.models.map((model) => ({ key: allocRowKey(), id: model.id, name: model.name }))
        : [{ key: allocRowKey(), id: "", name: "" }],
    headers: [],
  };
}

function isValidEndpointUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > CUSTOM_PROVIDER_LIMITS.baseUrl) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

function buildCustomProviderInput(
  draft: CustomProviderDraft,
  editing: CustomProviderSummary | null,
  takenIds: ReadonlySet<string>,
): SaveCustomProviderInput | null {
  const id = editing ? editing.id : draft.id.trim();
  if (editing ? !isCustomProviderId(id) : !isNewCustomProviderId(id) || takenIds.has(id)) return null;
  const name = draft.name.trim();
  if (!name || name.length > INPUT_LIMITS.agentName) return null;
  const baseUrl = draft.baseUrl.trim();
  if (!isValidEndpointUrl(baseUrl)) return null;
  const apiKey = draft.apiKey.trim();
  // `providers-v1` has no update route that preserves omitted secrets; require re-entering the key
  // when replacing a keyed endpoint so editing never silently wipes a saved API key.
  if (editing?.hasApiKey && !apiKey) return null;
  if (apiKey.length > CUSTOM_PROVIDER_LIMITS.apiKey) return null;

  const filledModels = draft.models.filter((model) => model.id.trim() || model.name.trim());
  if (filledModels.length === 0 || filledModels.length > CUSTOM_PROVIDER_LIMITS.models) return null;
  const seenModels = new Set<string>();
  const models: CustomProviderModel[] = [];
  for (const model of filledModels) {
    const modelId = model.id.trim();
    const modelName = model.name.trim() || modelId;
    if (!modelId || seenModels.has(modelId)) return null;
    if (modelName.length > INPUT_LIMITS.modelName) return null;
    if (!isAgentModel(composedCustomModelId(id, modelId))) return null;
    seenModels.add(modelId);
    models.push({ id: modelId, name: modelName });
  }

  const filledHeaders = draft.headers.filter((header) => header.name.trim() || header.value.trim());
  if (filledHeaders.length > CUSTOM_PROVIDER_LIMITS.headers) return null;
  const seenHeaders = new Set<string>();
  const headers: CustomProviderHeader[] = [];
  for (const header of filledHeaders) {
    const headerName = header.name.trim();
    const headerValue = header.value.trim();
    if (!isCustomProviderHeaderName(headerName) || !headerValue) return null;
    const lowered = headerName.toLowerCase();
    if (seenHeaders.has(lowered)) return null;
    seenHeaders.add(lowered);
    headers.push({ name: headerName, value: headerValue });
  }

  return {
    id,
    name,
    baseUrl,
    apiKey: apiKey || null,
    models,
    headers,
  };
}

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
  const { available, admin, status, runtimes, accounts, rows, applyRuntimes, refreshStatus } =
    useServerProviders(serverId);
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
      {admin ? (
        <CustomProvidersSection serverId={serverId} admin={admin} onChanged={() => void refreshStatus()} />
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

/** OpenAI-compatible and local custom model endpoints on the host (`providers-v1`). */
function CustomProvidersSection({
  serverId,
  admin,
  onChanged,
}: {
  serverId: string;
  admin: ProviderAdmin;
  onChanged: () => void;
}) {
  const { t, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const muted = String(useThemeColor("muted"));
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.serverConnector(queryScope, serverId, "custom-providers");
  const customQuery = useQuery({
    queryKey,
    retry: false,
    staleTime: 0,
    queryFn: admin ? () => admin.listCustomProviders() : skipToken,
  });

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CustomProviderSummary | null>(null);
  const [draft, setDraft] = useState<CustomProviderDraft>(emptyCustomDraft);
  const [idEdited, setIdEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const providers = customQuery.data ?? [];
  const takenIds = useMemo(() => new Set(providers.map((item) => item.id)), [providers]);
  const builtInput = useMemo(() => buildCustomProviderInput(draft, editing, takenIds), [draft, editing, takenIds]);
  const busy = saving || deleting;

  function openAdd() {
    setEditing(null);
    setDraft(emptyCustomDraft());
    setIdEdited(false);
    setModalError(null);
    setModalOpen(true);
  }

  function openEdit(provider: CustomProviderSummary) {
    setEditing(provider);
    setDraft(draftFromSummary(provider));
    setIdEdited(true);
    setModalError(null);
    setModalOpen(true);
  }

  function closeModal() {
    if (busyRef.current) return;
    setModalOpen(false);
    setModalError(null);
  }

  async function saveProvider() {
    if (busyRef.current || !builtInput) return;
    busyRef.current = true;
    setSaving(true);
    setModalError(null);
    const targetEditing = editing;
    let deletedExisting = false;
    try {
      // The Team API has `customSave` and `customDelete` (no separate edit route), and `customSave`
      // rejects an existing ID. Clear `editing` as soon as delete commits so a retry after a save
      // failure runs as a clean save instead of attempting to delete the removed ID again.
      if (targetEditing) {
        const deleted = await admin.deleteCustomProvider({ id: targetEditing.id });
        deletedExisting = true;
        queryClient.setQueryData(queryKey, deleted.providers);
        setEditing(null);
        onChanged();
      }
      const result = await admin.saveCustomProvider(builtInput);
      queryClient.setQueryData(queryKey, result.providers);
      onChanged();
      void haptics.notification("success");
      setModalOpen(false);
    } catch (cause) {
      if (targetEditing || deletedExisting) {
        void queryClient.invalidateQueries({ queryKey, exact: true });
        onChanged();
      }
      setModalError(errorMessage(cause, t("mobile.server.providers.actionFailed")));
      void haptics.notification("error");
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  }

  function confirmDelete(provider: CustomProviderSummary) {
    if (busyRef.current) return;
    Alert.alert(t("provider.settings.removeTitle", { name: provider.name }), provider.baseUrl, [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("common.delete"),
        style: "destructive",
        onPress: () => {
          if (busyRef.current) return;
          busyRef.current = true;
          setDeleting(true);
          setModalError(null);
          admin
            .deleteCustomProvider({ id: provider.id })
            .then((result) => {
              queryClient.setQueryData(queryKey, result.providers);
              onChanged();
              void haptics.notification("success");
              setModalOpen(false);
            })
            .catch((cause: unknown) => {
              setModalError(errorMessage(cause, t("mobile.server.providers.actionFailed")));
              void haptics.notification("error");
            })
            .finally(() => {
              busyRef.current = false;
              setDeleting(false);
            });
        },
      },
    ]);
  }

  const updateModel = (index: number, patch: Partial<CustomProviderModel>) =>
    setDraft((current) => ({
      ...current,
      models: current.models.map((item, position) => (position === index ? { ...item, ...patch } : item)),
    }));

  const removeModel = (index: number) =>
    setDraft((current) => {
      const next = current.models.filter((_, position) => position !== index);
      return { ...current, models: next.length > 0 ? next : [{ key: allocRowKey(), id: "", name: "" }] };
    });

  const updateHeader = (index: number, patch: Partial<CustomProviderHeader>) =>
    setDraft((current) => ({
      ...current,
      headers: current.headers.map((item, position) => (position === index ? { ...item, ...patch } : item)),
    }));

  const removeHeader = (index: number) =>
    setDraft((current) => ({
      ...current,
      headers: current.headers.filter((_, position) => position !== index),
    }));

  const baseUrlInvalid = Boolean(draft.baseUrl.trim()) && !isValidEndpointUrl(draft.baseUrl);

  return (
    <>
      <SettingsSection
        title={t("provider.custom.name")}
        footer={
          customQuery.isError
            ? errorMessage(customQuery.error, t("mobile.server.providers.loadFailed"))
            : t("provider.picker.customEmpty")
        }
      >
        {customQuery.isPending && !customQuery.isError ? (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("mobile.server.providers.loading")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : providers.length > 0 ? (
          providers.map((provider) => (
            <SettingsRow
              key={provider.id}
              supportingText={t("provider.settings.endpointModels", {
                url: provider.baseUrl,
                count: provider.models.length,
              })}
              trailing={
                <TrailingValue
                  value={t(provider.hasApiKey ? "provider.settings.keySaved" : "provider.settings.noKey")}
                />
              }
              onPress={() => openEdit(provider)}
            >
              <Typography.Paragraph numberOfLines={1}>{provider.name}</Typography.Paragraph>
            </SettingsRow>
          ))
        ) : !customQuery.isError ? (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("provider.settings.noEndpoints")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
        <SettingsRow disclosure={false} onPress={openAdd}>
          <Typography.Paragraph className="text-accent">{t("provider.custom.addLabel")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      <Modal
        visible={modalOpen}
        animationType="slide"
        presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
        onRequestClose={closeModal}
      >
        <KeyboardProvider>
          <View className="flex-1 bg-sheet" style={{ paddingTop: isIOS ? 0 : insets.top }}>
            <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
              <Button variant="ghost" size="sm" isDisabled={busy} onPress={closeModal}>
                <Button.Label>{t("common.cancel")}</Button.Label>
              </Button>
              <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.barTitle}>
                {t(editing ? "common.edit" : "provider.custom.addLabel")}
              </Typography.Paragraph>
              <Button
                variant="primary"
                size="sm"
                isDisabled={busy || builtInput === null}
                onPress={() => void saveProvider()}
              >
                <Button.Label>{t(saving ? "common.saving" : "common.save")}</Button.Label>
              </Button>
            </View>

            {modalError ? (
              <View className="border-b border-grouped-border bg-sheet px-4 py-2.5">
                <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="text-danger-text">
                  {modalError}
                </Typography.Paragraph>
              </View>
            ) : null}

            <StyledKeyboardAwareScrollView
              className="flex-1"
              bottomOffset={24}
              disableScrollOnKeyboardHide
              contentContainerClassName="gap-5 px-4 pt-5"
              contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
            >
              <View className="gap-4">
                <SheetFormField
                  label={t("mobile.server.mcp.name")}
                  isRequired
                  placeholder={t("provider.custom.name")}
                  maxLength={INPUT_LIMITS.agentName}
                  editable={!busy}
                  value={draft.name}
                  onChangeText={(name) => {
                    setDraft((current) => ({
                      ...current,
                      name,
                      ...(editing || idEdited ? {} : { id: slugifyProviderId(name) }),
                    }));
                    setModalError(null);
                  }}
                />
                <SheetFormField
                  label={t("mcp.panel.key")}
                  isRequired
                  placeholder={PROVIDER_ID_PLACEHOLDER}
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={INPUT_LIMITS.identifier}
                  editable={!busy && editing === null}
                  value={draft.id}
                  onChangeText={(id) => {
                    setIdEdited(true);
                    setDraft((current) => ({ ...current, id }));
                    setModalError(null);
                  }}
                />
                <SheetFormField
                  label={t("mobile.server.mcp.url")}
                  isRequired
                  placeholder={BASE_URL_PLACEHOLDER}
                  autoCapitalize="none"
                  autoCorrect={false}
                  inputMode="url"
                  maxLength={CUSTOM_PROVIDER_LIMITS.baseUrl}
                  editable={!busy}
                  value={draft.baseUrl}
                  hint={baseUrlInvalid ? t("mobile.server.mcp.urlInvalid") : undefined}
                  onChangeText={(baseUrl) => {
                    setDraft((current) => ({ ...current, baseUrl }));
                    setModalError(null);
                  }}
                />
                <SheetFormField
                  label={t(
                    editing?.hasApiKey ? "mobile.server.providers.replaceKey" : "mobile.server.providers.apiKey",
                  )}
                  isRequired={editing?.hasApiKey === true}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  maxLength={CUSTOM_PROVIDER_LIMITS.apiKey}
                  editable={!busy}
                  value={draft.apiKey}
                  hint={
                    editing?.hasApiKey && !draft.apiKey.trim()
                      ? t("agentSettings.eventCheck.required")
                      : t("mobile.server.providers.keyHint")
                  }
                  onChangeText={(apiKey) => {
                    setDraft((current) => ({ ...current, apiKey }));
                    setModalError(null);
                  }}
                />
              </View>

              <SettingsSection title={t("mobile.agent.usage.models")}>
                {draft.models.map((model, index) => (
                  <View key={model.key} className="flex-row items-center pr-2">
                    <View className="min-w-0 flex-1 flex-row items-center">
                      <View className="min-w-0 flex-1">
                        <SheetFormField
                          hideLabel
                          appearance="soft"
                          label={t("provider.picker.model")}
                          placeholder={MODEL_ID_PLACEHOLDER}
                          autoCapitalize="none"
                          autoCorrect={false}
                          maxLength={INPUT_LIMITS.identifier}
                          editable={!busy}
                          value={model.id}
                          onChangeText={(id) => {
                            updateModel(index, { id });
                            setModalError(null);
                          }}
                        />
                      </View>
                      <View className="h-6 w-px bg-grouped-border" />
                      <View className="min-w-0 flex-1">
                        <SheetFormField
                          hideLabel
                          appearance="soft"
                          label={t("mobile.server.mcp.name")}
                          placeholder={t("mobile.server.mcp.name")}
                          autoCapitalize="none"
                          autoCorrect={false}
                          maxLength={INPUT_LIMITS.modelName}
                          editable={!busy}
                          value={model.name}
                          onChangeText={(name) => {
                            updateModel(index, { name });
                            setModalError(null);
                          }}
                        />
                      </View>
                    </View>
                    {draft.models.length > 1 ? (
                      <Button
                        isIconOnly
                        variant="ghost"
                        size="sm"
                        isDisabled={busy}
                        accessibilityLabel={t("common.remove")}
                        onPress={() => {
                          void haptics.selection();
                          removeModel(index);
                        }}
                      >
                        <X color={muted} size={18} />
                      </Button>
                    ) : null}
                  </View>
                ))}
                <SettingsRow
                  disclosure={false}
                  disabled={busy || draft.models.length >= CUSTOM_PROVIDER_LIMITS.models}
                  onPress={() =>
                    setDraft((current) => ({
                      ...current,
                      models: [...current.models, { key: allocRowKey(), id: "", name: "" }],
                    }))
                  }
                >
                  <Typography.Paragraph className="text-accent">{t("common.add")}</Typography.Paragraph>
                </SettingsRow>
              </SettingsSection>

              <SettingsSection title={t("mobile.server.mcp.headers")} footer={t("mobile.server.mcp.headersHint")}>
                {draft.headers.map((header, index) => (
                  <View key={header.key} className="flex-row items-center pr-2">
                    <View className="min-w-0 flex-1 flex-row items-center">
                      <View className="min-w-0 flex-1">
                        <SheetFormField
                          hideLabel
                          appearance="soft"
                          label={t("mobile.server.mcp.headerName", { position: index + 1 })}
                          placeholder={t("mobile.server.mcp.key")}
                          autoCapitalize="none"
                          autoCorrect={false}
                          maxLength={INPUT_LIMITS.mcpEnvName}
                          editable={!busy}
                          value={header.name}
                          onChangeText={(name) => {
                            updateHeader(index, { name });
                            setModalError(null);
                          }}
                        />
                      </View>
                      <View className="h-6 w-px bg-grouped-border" />
                      <View className="min-w-0 flex-1">
                        <SheetFormField
                          hideLabel
                          appearance="soft"
                          label={t("mobile.server.mcp.headerValue", { position: index + 1 })}
                          placeholder={t("mobile.server.mcp.value")}
                          autoCapitalize="none"
                          autoCorrect={false}
                          maxLength={INPUT_LIMITS.mcpHeaderValue}
                          editable={!busy}
                          value={header.value}
                          onChangeText={(value) => {
                            updateHeader(index, { value });
                            setModalError(null);
                          }}
                        />
                      </View>
                    </View>
                    <Button
                      isIconOnly
                      variant="ghost"
                      size="sm"
                      isDisabled={busy}
                      accessibilityLabel={t("mobile.server.mcp.removeHeader", { position: index + 1 })}
                      onPress={() => {
                        void haptics.selection();
                        removeHeader(index);
                      }}
                    >
                      <X color={muted} size={18} />
                    </Button>
                  </View>
                ))}
                <SettingsRow
                  disclosure={false}
                  disabled={busy || draft.headers.length >= CUSTOM_PROVIDER_LIMITS.headers}
                  onPress={() =>
                    setDraft((current) => ({
                      ...current,
                      headers: [...current.headers, { key: allocRowKey(), name: "", value: "" }],
                    }))
                  }
                >
                  <Typography.Paragraph className="text-accent">
                    {t("mobile.server.mcp.addHeader")}
                  </Typography.Paragraph>
                </SettingsRow>
              </SettingsSection>

              {editing ? (
                <SettingsSection>
                  <SettingsRow disclosure={false} disabled={busy} onPress={() => confirmDelete(editing)}>
                    <Typography.Paragraph className="text-danger-text">
                      {t(deleting ? "common.deleting" : "common.delete")}
                    </Typography.Paragraph>
                  </SettingsRow>
                </SettingsSection>
              ) : null}
            </StyledKeyboardAwareScrollView>
          </View>
        </KeyboardProvider>
      </Modal>
    </>
  );
}

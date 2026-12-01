import { canAdministerServer } from "@openbot/contracts/ipc";
import {
  AGENT_MAILBOX_MODES,
  AGENT_MAILBOX_NAME_LIMIT,
  type AgentMailbox,
  type AgentMailboxMode,
} from "@openbot/contracts/team-protocol/agent-mailboxes-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostMailboxesCalls } from "@openbot/team-client/host-feature-clients";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { Stack, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useMemo, useState } from "react";
import { Alert, View } from "react-native";
import { useUniwind } from "uniwind";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { TrailingValue } from "@/features/servers/components/trailing-value";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useMobileWorkspace, useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

const MODE_LABEL = {
  reply: "workspace.mailboxes.modeReply",
  "write-first": "workspace.mailboxes.modeWriteFirst",
} as const satisfies Record<AgentMailboxMode, MobileTextKey>;

const MODE_HINT = {
  reply: "workspace.mailboxes.modeReplyHint",
  "write-first": "workspace.mailboxes.modeWriteFirstHint",
} as const satisfies Record<AgentMailboxMode, MobileTextKey>;

interface MailboxDraft {
  id?: string;
  address: string;
  agentId: string;
  mode: AgentMailboxMode;
  displayName: string;
  ownerApprovesEverySend: boolean;
}

/**
 * Server settings › Connectors › Agent mailboxes (`agent-mailboxes-v1`):
 * list, configure, link the mail Worker, rotate mail secret, and bind addresses to agents.
 */
export function ServerMailboxesScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const { servers, agents } = useMobileWorkspace();
  const { teamApi, isForkHost } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const server = servers.find((candidate) => candidate.id === serverId);
  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const available = Boolean(server && showsOnline(server) && canAdministerServer(server.role) && isForkHost(serverId));
  const calls = useMemo(() => hostMailboxesCalls(() => teamApi(serverId)), [teamApi, serverId]);
  const queryKey = queryKeys.serverConnector(queryScope, serverId, "mailboxes");
  const mailboxesQuery = useQuery({
    queryKey,
    enabled: available,
    retry: false,
    queryFn: () => calls.state(),
  });

  const [draft, setDraft] = useState<MailboxDraft | null>(null);
  const [workerEditorOpen, setWorkerEditorOpen] = useState(false);
  const [workerUrlDraft, setWorkerUrlDraft] = useState("");
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  if (!server || !available)
    return (
      <SettingsContent>
        <Stack.Screen options={{ title: t("workspace.mailboxes.title") }} />
        <SettingsNote>{t(server ? "mobile.server.connectors.unavailable" : "mobile.server.unavailable")}</SettingsNote>
      </SettingsContent>
    );

  const state = mailboxesQuery.data;
  if (!state)
    return (
      <SettingsContent>
        <Stack.Screen options={{ title: t("workspace.mailboxes.title") }} />
        <SettingsNote>
          {mailboxesQuery.isError
            ? errorMessage(mailboxesQuery.error, t("workspace.mailboxes.failed"))
            : t("mobile.server.connectors.loading")}
        </SettingsNote>
      </SettingsContent>
    );

  const workerLinked = Boolean(state.workerUrl && state.hasSecret && state.inboxUrl);
  const when = (time: number) => format.date(new Date(time), { dateStyle: "medium", timeStyle: "short" });

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await action();
      void haptics.notification("success");
    } catch (cause) {
      setError(errorMessage(cause, t("workspace.mailboxes.failed")));
      void haptics.notification("error");
    } finally {
      setBusy(false);
    }
  }

  const copyValue = (value: string) =>
    void Clipboard.setStringAsync(value).then(
      () => {
        setNote(t("workspace.connections.copied"));
        void haptics.notification("success");
      },
      () => undefined,
    );

  const createSecret = () =>
    void run(async () => {
      const result = await calls.newSecret();
      queryClient.setQueryData(queryKey, result.state);
      setRevealedSecret(result.secret);
    });

  const requestNewSecret = () => {
    if (!state.hasSecret) {
      createSecret();
      return;
    }
    Alert.alert(t("workspace.mailboxes.replaceSecretTitle"), t("workspace.mailboxes.replaceSecretDescription"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("workspace.mailboxes.replaceSecret"), style: "destructive", onPress: createSecret },
    ]);
  };

  const saveWorker = () =>
    void run(async () => {
      const next = await calls.setWorker(workerUrlDraft.trim());
      queryClient.setQueryData(queryKey, next);
      setWorkerEditorOpen(false);
    });

  const openAdd = () => {
    setError(null);
    setNote(null);
    setDraft({
      address: "",
      agentId: serverAgents[0]?.id ?? "",
      mode: "reply",
      displayName: "",
      ownerApprovesEverySend: false,
    });
  };

  const openEdit = (mailbox: AgentMailbox) => {
    setError(null);
    setNote(null);
    setDraft({
      id: mailbox.id,
      address: mailbox.address,
      agentId: mailbox.agentId,
      mode: mailbox.mode,
      displayName: mailbox.displayName,
      ownerApprovesEverySend: mailbox.ownerApprovesEverySend,
    });
  };

  const saveMailbox = () => {
    if (!draft?.address.trim() || !draft.agentId) return;
    const savedAddress = draft.address.trim();
    void run(async () => {
      const next = await calls.save({
        ...(draft.id ? { id: draft.id } : {}),
        address: savedAddress,
        agentId: draft.agentId,
        mode: draft.mode,
        ownerApprovesEverySend: draft.ownerApprovesEverySend,
        ...(draft.displayName.trim() ? { displayName: draft.displayName.trim() } : {}),
      });
      queryClient.setQueryData(queryKey, next);
      setDraft(null);
      setNote(t("workspace.mailboxes.saved", { address: savedAddress }));
    });
  };

  const confirmRemove = (mailbox: AgentMailbox) =>
    Alert.alert(
      t("workspace.mailboxes.removeTitle"),
      t("workspace.mailboxes.removeDescription", { address: mailbox.address }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("workspace.mailboxes.remove"),
          style: "destructive",
          onPress: () =>
            void run(async () => {
              const next = await calls.remove(mailbox.id);
              queryClient.setQueryData(queryKey, next);
              if (draft?.id === mailbox.id) setDraft(null);
            }),
        },
      ],
    );

  const updateDraft = (patch: Partial<MailboxDraft>) =>
    setDraft((current) => (current ? { ...current, ...patch } : null));

  const modeOptions = AGENT_MAILBOX_MODES.map((value) => ({
    value,
    label: t(MODE_LABEL[value]),
  }));
  const agentOptions = serverAgents.map((agent) => ({ value: agent.id, label: agent.name }));

  const workerDescription = state.lastMailAt
    ? t("workspace.mailboxes.lastMail", {
        time: when(state.lastMailAt),
        status: String(state.lastStatus ?? ""),
      })
    : workerLinked
      ? t("workspace.mailboxes.noMailYet")
      : t("workspace.mailboxes.workerUnsetShort");

  return (
    <SettingsContent>
      <Stack.Screen options={{ title: t("workspace.mailboxes.title") }} />
      {error ? (
        <Typography.Paragraph accessibilityRole="alert" type="body-xs" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
      {note ? (
        <Typography.Paragraph type="body-xs" className="px-4 text-grouped-secondary">
          {note}
        </Typography.Paragraph>
      ) : null}

      <SettingsSection
        title={t("workspace.mailboxes.worker")}
        footer={
          !state.inboxUrl
            ? t("workspace.mailboxes.gatewayOff")
            : `${state.workerUrl ?? t("workspace.mailboxes.workerUnset")} · ${t(state.hasSecret ? "workspace.mailboxes.secretSet" : "workspace.mailboxes.secretUnset")}`
        }
      >
        <SettingsRow
          disclosure={false}
          supportingText={workerDescription}
          trailing={
            <TrailingValue
              value={t(workerLinked ? "workspace.mailboxes.statusOn" : "workspace.mailboxes.statusOff")}
              tone={workerLinked ? undefined : "warning"}
            />
          }
        >
          <Typography.Paragraph>{t("workspace.mailboxes.worker")}</Typography.Paragraph>
        </SettingsRow>
        {state.inboxUrl ? (
          <SettingsRow disclosure={false} onPress={() => copyValue(state.inboxUrl ?? "")}>
            <Typography.Paragraph className="text-accent">{t("workspace.mailboxes.copyInbox")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
        <SettingsRow
          disclosure={false}
          expanded={workerEditorOpen}
          disabled={busy}
          onPress={() => {
            setWorkerUrlDraft(state.workerUrl ?? "");
            setWorkerEditorOpen((current) => !current);
            setError(null);
          }}
        >
          <Typography.Paragraph className="text-accent">
            {t(workerEditorOpen ? "common.cancel" : "workspace.mailboxes.linkWorker")}
          </Typography.Paragraph>
        </SettingsRow>
        <SettingsRow disclosure={false} disabled={busy} onPress={requestNewSecret}>
          <Typography.Paragraph className="text-accent">{t("workspace.mailboxes.newSecret")}</Typography.Paragraph>
        </SettingsRow>
        <SettingsRow
          disclosure={false}
          disabled={busy || mailboxesQuery.isFetching}
          onPress={() => void mailboxesQuery.refetch()}
        >
          <Typography.Paragraph className="text-accent">{t("connector.googleFlow.checkAgain")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      {workerEditorOpen ? (
        <View className="gap-4">
          <SheetFormField
            label={t("workspace.mailboxes.workerUrl")}
            placeholder={t("workspace.mailboxes.workerUrlPlaceholder")}
            hint={t("workspace.mailboxes.linkWorkerDescription")}
            autoCapitalize="none"
            autoCorrect={false}
            inputMode="url"
            maxLength={2_048}
            editable={!busy}
            value={workerUrlDraft}
            onChangeText={setWorkerUrlDraft}
          />
          <SettingsSection>
            <SettingsRow disclosure={false} disabled={busy} onPress={saveWorker}>
              <Typography.Paragraph className="text-accent">{t("workspace.mailboxes.save")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </View>
      ) : null}

      {revealedSecret ? (
        <SettingsSection
          title={t("workspace.mailboxes.newSecretTitle")}
          footer={t("workspace.mailboxes.newSecretDescription")}
        >
          <SettingsRow
            disclosure={false}
            supportingText={t("workspace.mailboxes.secret")}
            trailing={
              <Typography.Paragraph className="text-accent">{t("workspace.mailboxes.copySecret")}</Typography.Paragraph>
            }
            onPress={() => copyValue(revealedSecret)}
          >
            <Typography.Paragraph selectable numberOfLines={3}>
              {revealedSecret}
            </Typography.Paragraph>
          </SettingsRow>
          <SettingsRow disclosure={false} onPress={() => setRevealedSecret(null)}>
            <Typography.Paragraph className="text-grouped-secondary">{t("common.close")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("workspace.mailboxes.title")} footer={t("workspace.mailboxes.description")}>
        {state.mailboxes.length === 0 ? (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("workspace.mailboxes.empty")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : (
          state.mailboxes.map((mailbox) => {
            const agent = serverAgents.find((candidate) => candidate.id === mailbox.agentId);
            const modeText = mailbox.ownerApprovesEverySend
              ? t("workspace.mailboxes.modeWithOwnerApproval", { mode: t(MODE_LABEL[mailbox.mode]) })
              : t(MODE_LABEL[mailbox.mode]);
            const line = t("workspace.mailboxes.line", {
              agent: agent?.name ?? mailbox.agentName,
              mode: modeText,
            });
            const stats = t("workspace.mailboxes.stats", {
              received: format.number(mailbox.received),
              sent: format.number(mailbox.sentToday),
            });
            return (
              <SettingsRow
                key={mailbox.id}
                disclosure={false}
                disabled={busy}
                supportingText={`${line} · ${stats}`}
                trailing={
                  <Typography.Paragraph className="text-accent">{t("workspace.mailboxes.edit")}</Typography.Paragraph>
                }
                onPress={() => openEdit(mailbox)}
              >
                <Typography.Paragraph numberOfLines={1}>{mailbox.address}</Typography.Paragraph>
              </SettingsRow>
            );
          })
        )}
        {serverAgents.length > 0 ? (
          <SettingsRow disclosure={false} disabled={busy} onPress={openAdd}>
            <Typography.Paragraph className="text-accent">{t("workspace.mailboxes.add")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>

      {draft ? (
        <View className="gap-4">
          <SettingsNote>{t("workspace.mailboxes.addDescription")}</SettingsNote>
          <SheetFormField
            label={t("workspace.mailboxes.address")}
            isRequired
            placeholder={t("workspace.mailboxes.addressPlaceholder")}
            autoCapitalize="none"
            autoCorrect={false}
            inputMode="email"
            maxLength={254}
            editable={!busy}
            value={draft.address}
            onChangeText={(address) => updateDraft({ address })}
          />
          <SettingsSection footer={t(MODE_HINT[draft.mode])}>
            {agentOptions.length > 0 ? (
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker<string>
                    value={
                      agentOptions.some((option) => option.value === draft.agentId)
                        ? draft.agentId
                        : (agentOptions[0]?.value ?? "")
                    }
                    options={agentOptions}
                    enabled={!busy}
                    dark={isDarkTheme(theme)}
                    label={t("workspace.mailboxes.agent")}
                    onChange={(agentId) => updateDraft({ agentId })}
                  />
                }
              >
                <Typography.Paragraph>{t("workspace.mailboxes.agent")}</Typography.Paragraph>
              </SettingsRow>
            ) : null}
            <SettingsRow
              disclosure={false}
              trailing={
                <SettingsPicker<AgentMailboxMode>
                  value={draft.mode}
                  options={modeOptions}
                  enabled={!busy}
                  dark={isDarkTheme(theme)}
                  label={t("workspace.mailboxes.mode")}
                  onChange={(mode) => updateDraft({ mode })}
                />
              }
            >
              <Typography.Paragraph>{t("workspace.mailboxes.mode")}</Typography.Paragraph>
            </SettingsRow>
            <SettingsRow supportingText={t("workspace.mailboxes.ownerApprovesEverySendHint")}>
              <SettingsSwitch
                value={draft.ownerApprovesEverySend}
                disabled={busy}
                label={t("workspace.mailboxes.ownerApprovesEverySend")}
                dark={isDarkTheme(theme)}
                onValueChange={(ownerApprovesEverySend) => updateDraft({ ownerApprovesEverySend })}
              />
            </SettingsRow>
          </SettingsSection>
          <SheetFormField
            label={t("workspace.mailboxes.displayName")}
            placeholder={t("workspace.mailboxes.displayNamePlaceholder")}
            maxLength={AGENT_MAILBOX_NAME_LIMIT}
            editable={!busy}
            value={draft.displayName}
            onChangeText={(displayName) => updateDraft({ displayName })}
          />
          <SettingsSection>
            <SettingsRow
              disclosure={false}
              disabled={busy || !draft.address.trim() || !draft.agentId}
              onPress={saveMailbox}
            >
              <Typography.Paragraph className="text-accent">{t("workspace.mailboxes.save")}</Typography.Paragraph>
            </SettingsRow>
            {draft.id ? (
              <SettingsRow
                disclosure={false}
                disabled={busy}
                onPress={() => {
                  const target = state.mailboxes.find((item) => item.id === draft.id);
                  if (target) confirmRemove(target);
                }}
              >
                <Typography.Paragraph className="text-danger-text">
                  {t("workspace.mailboxes.remove")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
            <SettingsRow disclosure={false} disabled={busy} onPress={() => setDraft(null)}>
              <Typography.Paragraph className="text-grouped-secondary">{t("common.cancel")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </View>
      ) : null}
    </SettingsContent>
  );
}

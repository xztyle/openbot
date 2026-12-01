import {
  addedLines,
  removedLines,
  type SettingsCheckpoint,
  type SettingsField,
  type SettingsFieldChange,
} from "@openbot/contracts/agent-learning";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostEfficiencyCalls } from "@openbot/team-client/efficiency-port";
import { useLocalSearchParams } from "expo-router";
import { Button, Spinner, Typography } from "heroui-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { SettingsNote, SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetScrollView } from "@/shared/components/sheet-scroll-view";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

const FIELD_TEXT = {
  name: "efficiency.history.field.name",
  title: "efficiency.history.field.title",
  instructions: "efficiency.history.field.instructions",
  provider: "efficiency.history.field.provider",
  model: "efficiency.history.field.model",
  reasoningEffort: "efficiency.history.field.reasoningEffort",
  modelPolicy: "efficiency.history.field.modelPolicy",
  playbookRole: "efficiency.history.field.playbookRole",
  access: "efficiency.history.field.access",
  computerUse: "efficiency.history.field.computerUse",
  backupModels: "efficiency.history.field.backupModels",
} as const satisfies Record<Exclude<SettingsField, "skill" | "playbook">, MobileTextKey>;

const TEXT_FIELDS = new Set<SettingsField>(["instructions", "skill", "playbook"]);

/**
 * Agent settings history & rollback + "Forget this chat" danger section inside the agent info sheet.
 */
export function AgentHistoryScreen() {
  const { t, format, errorMessage } = useText();
  const params = useLocalSearchParams<{ agentId: string; serverId?: string }>();
  const agentId = Array.isArray(params.agentId) ? params.agentId[0] : params.agentId;
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  const agents = useMobileWorkspaceSelector((current) => current.agents);
  const actions = useMobileWorkspaceActions();

  const paramServerId = Array.isArray(params.serverId) ? params.serverId[0] : params.serverId;
  const hostId = paramServerId ?? activeServer.id;
  const host = servers.find((candidate) => candidate.id === hostId);
  const agent = agents.find((candidate) => candidate.id === agentId && candidate.serverId === hostId);
  const available = Boolean(agent && showsOnline(host));

  const [checkpoints, setCheckpoints] = useState<SettingsCheckpoint[] | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [historyNote, setHistoryNote] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const [forgetting, setForgetting] = useState(false);
  const [forgetNote, setForgetNote] = useState<string | null>(null);
  const [forgetError, setForgetError] = useState<string | null>(null);

  const loadSeq = useRef(0);

  const agentNameById = useMemo(
    () => new Map(agents.filter((entry) => entry.serverId === hostId).map((entry) => [entry.id, entry.name])),
    [agents, hostId],
  );

  const calls = useCallback(() => hostEfficiencyCalls(() => actions.teamApi(hostId)), [actions, hostId]);

  const loadHistory = useCallback(async () => {
    if (!agentId || !available) return;
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const list = await calls().settingsHistory(agentId);
      if (seq !== loadSeq.current) return;
      setCheckpoints(list);
    } catch (cause) {
      if (seq === loadSeq.current) {
        setLoadError(errorMessage(cause, t("efficiency.view.loadFailed")));
      }
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [agentId, available, calls, errorMessage, t]);

  useEffect(() => {
    setCheckpoints(null);
    setExpandedId(null);
    setHistoryNote(null);
    setHistoryError(null);
    setForgetNote(null);
    setForgetError(null);
    if (available) void loadHistory();
  }, [available, loadHistory]);

  const authorLabel = useCallback(
    (checkpoint: SettingsCheckpoint): string => {
      if (checkpoint.rollbackOf) return t("efficiency.history.rollbackOf");
      if (checkpoint.author.kind === "agent") {
        const name = checkpoint.author.agentId
          ? (agentNameById.get(checkpoint.author.agentId) ?? t("workspace.member.aiTitle"))
          : t("workspace.member.aiTitle");
        return t("efficiency.history.by.agent", { agent: name });
      }
      if (checkpoint.author.kind === "improver") return t("efficiency.history.by.improver");
      return t("efficiency.history.by.owner");
    },
    [agentNameById, t],
  );

  const fieldLabel = useCallback(
    (change: SettingsFieldChange): string => {
      if (change.field === "skill") return t("efficiency.history.field.skill", { name: change.label ?? "" });
      if (change.field === "playbook") return t("efficiency.history.field.playbook", { name: change.label ?? "" });
      return t(FIELD_TEXT[change.field]);
    },
    [t],
  );

  const formatDiff = useCallback(
    (change: SettingsFieldChange): string => {
      if (TEXT_FIELDS.has(change.field)) {
        const lines = [
          ...removedLines(change.before, change.after).map((line) => `- ${line}`),
          ...addedLines(change.before, change.after).map((line) => `+ ${line}`),
        ];
        if (lines.length > 0) return lines.join("\n");
      }
      return `${change.before ?? t("efficiency.history.unset")} → ${change.after ?? t("efficiency.history.unset")}`;
    },
    [t],
  );

  const executeRollback = useCallback(
    async (checkpoint: SettingsCheckpoint) => {
      if (rollingBackId || !available) return;
      setRollingBackId(checkpoint.id);
      setHistoryError(null);
      setHistoryNote(null);
      try {
        await calls().rollback(checkpoint.id);
        void haptics.notification("success");
        setHistoryNote(t("efficiency.history.rolledBack"));
        await Promise.allSettled([loadHistory(), actions.refreshServer(hostId)]);
      } catch (cause) {
        void haptics.notification("error");
        setHistoryError(errorMessage(cause, t("efficiency.history.rollbackFailed")));
      } finally {
        setRollingBackId(null);
      }
    },
    [actions, available, calls, errorMessage, hostId, loadHistory, rollingBackId, t],
  );

  const confirmRollback = useCallback(
    (checkpoint: SettingsCheckpoint) => {
      const fields = checkpoint.changes.map(fieldLabel).join(", ");
      const when = format.date(Date.parse(checkpoint.at), { dateStyle: "medium", timeStyle: "short" });
      Alert.alert(t("efficiency.history.rollback"), `${fields}\n${authorLabel(checkpoint)} · ${when}`, [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("efficiency.history.rollback"),
          style: "destructive",
          onPress: () => void executeRollback(checkpoint),
        },
      ]);
    },
    [authorLabel, executeRollback, fieldLabel, format, t],
  );

  const executeForgetConfirmed = useCallback(async () => {
    if (!agentId || forgetting) return;
    setForgetting(true);
    setForgetError(null);
    setForgetNote(null);
    try {
      const done = await calls().forgetConversation(agentId, true);
      actions.conversationStore.remove(agentId);
      void haptics.notification("success");
      setForgetNote(t("efficiency.learning.forgotten", { count: done.forgotten }));
    } catch (cause) {
      void haptics.notification("error");
      setForgetError(errorMessage(cause, t("efficiency.learning.forgetFailed")));
    } finally {
      setForgetting(false);
    }
  }, [actions.conversationStore, agentId, calls, errorMessage, forgetting, t]);

  const handleForgetPress = useCallback(async () => {
    if (!agentId || !available || forgetting) return;
    setForgetting(true);
    setForgetError(null);
    setForgetNote(null);
    try {
      const preview = await calls().forgetConversation(agentId, false);
      const items = [...preview.memories.map((entry) => entry.text), ...preview.facts.map((entry) => entry.text)];
      if (items.length === 0) {
        setForgetNote(t("efficiency.learning.forgetNothing"));
        return;
      }
      const previewLines = items
        .slice(0, 6)
        .map((item) => `• ${item}`)
        .join("\n");
      const previewBody = `${t("agentSettings.memory.forgetConsequence")}\n\n${previewLines}`;
      Alert.alert(t("agentSettings.memory.forgetTitle"), previewBody, [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("efficiency.learning.forgetConfirm", { count: items.length }),
          style: "destructive",
          onPress: () => void executeForgetConfirmed(),
        },
      ]);
    } catch (cause) {
      void haptics.notification("error");
      setForgetError(errorMessage(cause, t("efficiency.learning.forgetFailed")));
    } finally {
      setForgetting(false);
    }
  }, [agentId, available, calls, errorMessage, executeForgetConfirmed, forgetting, t]);

  if (!agent) {
    return (
      <SheetScrollView className="bg-sheet" contentContainerClassName="p-5 pb-safe-offset-5">
        <Typography.Paragraph>
          {t(host?.initialConnectionPending ? "mobile.agent.edit.loading" : "mobile.agent.edit.gone")}
        </Typography.Paragraph>
      </SheetScrollView>
    );
  }

  return (
    <SheetScrollView
      className="bg-sheet"
      contentContainerClassName="gap-6 px-5 pb-safe-offset-5 pt-5"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      {!available ? (
        <Typography.Paragraph className="text-text-secondary">
          {t("mobile.agent.edit.unavailable")}
        </Typography.Paragraph>
      ) : null}

      <SettingsSection title={t("efficiency.history.title")} footer={t("agentSettings.group.historyDescription")}>
        {loading && checkpoints === null ? (
          <SettingsRow>
            <View className="flex-row items-center gap-3">
              <Spinner size="sm" />
              <Typography.Paragraph className="text-muted">{t("agentSettings.history.loading")}</Typography.Paragraph>
            </View>
          </SettingsRow>
        ) : loadError ? (
          <SettingsRow
            trailing={
              <Button variant="ghost" size="sm" onPress={() => void loadHistory()}>
                <Button.Label>{t("common.retry")}</Button.Label>
              </Button>
            }
          >
            <Typography.Paragraph className="text-danger-text" style={typeScale.caption}>
              {loadError}
            </Typography.Paragraph>
          </SettingsRow>
        ) : !checkpoints || checkpoints.length === 0 ? (
          <SettingsRow>
            <Typography.Paragraph className="text-muted">{t("efficiency.history.empty")}</Typography.Paragraph>
          </SettingsRow>
        ) : (
          checkpoints.map((checkpoint) => {
            const expanded = expandedId === checkpoint.id;
            const fieldsSummary = checkpoint.changes.map(fieldLabel).join(", ");
            const timestamp = format.date(Date.parse(checkpoint.at), { dateStyle: "medium", timeStyle: "short" });
            return (
              <SettingsRow key={checkpoint.id}>
                <View className="gap-2.5">
                  <View className="gap-0.5">
                    <Typography.Paragraph weight="semibold" style={typeScale.body}>
                      {fieldsSummary}
                    </Typography.Paragraph>
                    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                      {`${authorLabel(checkpoint)} · ${timestamp}`}
                    </Typography.Paragraph>
                  </View>

                  {expanded ? (
                    <View className="gap-2 rounded-xl bg-background/70 p-3">
                      {checkpoint.changes.map((change) => (
                        <View
                          key={`${checkpoint.id}-${change.field}-${change.ref ?? ""}-${change.label ?? ""}`}
                          className="gap-0.5"
                        >
                          <Typography.Paragraph weight="medium" className="text-muted" style={typeScale.small}>
                            {fieldLabel(change)}
                          </Typography.Paragraph>
                          <Typography.Paragraph style={typeScale.caption}>{formatDiff(change)}</Typography.Paragraph>
                        </View>
                      ))}
                    </View>
                  ) : null}

                  <View className="flex-row flex-wrap items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onPress={() => {
                        void haptics.selection();
                        setExpandedId((current) => (current === checkpoint.id ? null : checkpoint.id));
                      }}
                    >
                      <Button.Label>{t("efficiency.history.show")}</Button.Label>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      isDisabled={!available || rollingBackId !== null}
                      onPress={() => confirmRollback(checkpoint)}
                    >
                      <Button.Label>{t("efficiency.history.rollback")}</Button.Label>
                    </Button>
                  </View>
                </View>
              </SettingsRow>
            );
          })
        )}

        {historyNote ? <SettingsNote>{historyNote}</SettingsNote> : null}
        {historyError ? (
          <View className="px-4 pb-3">
            <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
              {historyError}
            </Typography.Paragraph>
          </View>
        ) : null}
      </SettingsSection>

      <SettingsSection title={t("agentSettings.memory.forget")} footer={t("efficiency.learning.forgetHint")}>
        <SettingsRow
          disclosure={false}
          disabled={!available || forgetting}
          onPress={() => void handleForgetPress()}
          trailing={forgetting ? <Spinner size="sm" /> : undefined}
        >
          <Typography.Paragraph weight="medium" className="text-danger-text">
            {t("agentSettings.memory.forgetButton")}
          </Typography.Paragraph>
        </SettingsRow>
        {forgetNote ? <SettingsNote>{forgetNote}</SettingsNote> : null}
        {forgetError ? (
          <View className="px-4 pb-3">
            <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
              {forgetError}
            </Typography.Paragraph>
          </View>
        ) : null}
      </SettingsSection>
    </SheetScrollView>
  );
}

import { canAdministerServer } from "@openbot/contracts/ipc";
import type { AgentMailReadThread } from "@openbot/contracts/team-protocol/agent-mail-read-v1";
import { hostMailReadCalls } from "@openbot/team-client/host-feature-clients";
import { useQuery } from "@tanstack/react-query";
import { Stack, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ArrowDownLeft from "lucide-react-native/icons/arrow-down-left";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import { useMemo, useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { useSpaceMailboxes } from "@/features/spaces/model/use-space-mailboxes";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { showsOnline } from "@/features/workspace/model/server-status";
import { pushGuarded } from "@/shared/lib/app-navigation";
import { isAndroid } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

/** How often the open screen reads the mailbox again. */
const REFRESH_MS = 60_000;

/**
 * The inbox of the space's mailboxes, read only: the conversations of one mailbox, with a search over
 * the other party, the subject and the text. A conversation opens on its own screen. Only the owner
 * and the admins see it, and reading never marks mail read for the agent.
 */
export function MailScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const [foreground, muted] = useThemeColor(["foreground", "muted"]);
  const params = useLocalSearchParams<{ serverId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const serverId = params.serverId || activeServer.id;
  const server = servers.find((item) => item.id === serverId) ?? activeServer;
  const queryScope = useQueryScope();
  const forkHost = useIsForkHost(serverId);
  const allowed = showsOnline(server) && canAdministerServer(server.role) && forkHost;
  const spaces = useServerSpaces(serverId);
  const mailboxes = useSpaceMailboxes(serverId, spaces.available ? spaces.currentSpaceId : null, allowed);
  const calls = useMemo(() => hostMailReadCalls(() => actions.teamApi(serverId)), [actions, serverId]);

  const [picked, setPicked] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const mailbox = mailboxes?.find((item) => item.id === picked) ?? mailboxes?.[0];
  const query = search.trim();
  const list = useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, `mail:${mailbox?.id ?? ""}:${query}`),
    enabled: allowed && Boolean(mailbox),
    retry: false,
    refetchInterval: REFRESH_MS,
    queryFn: () => calls.list({ mailboxId: mailbox?.id ?? "", ...(query ? { query } : {}) }),
  });

  if (!allowed || (mailboxes !== null && mailboxes.length === 0) || !mailbox) {
    return (
      <View className="flex-1 items-center justify-center bg-background px-8">
        {mailboxes === null && allowed ? (
          <ActivityIndicator />
        ) : (
          <Typography.Paragraph align="center" className="text-muted">
            {t("agentMail.empty")}
          </Typography.Paragraph>
        )}
      </View>
    );
  }

  return (
    <ScrollView
      className="flex-1 bg-background"
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-5 px-4 pt-4"
      contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
      refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} />}
    >
      <Stack.SearchBar
        placeholder={t("agentMail.search")}
        autoCapitalize="none"
        hideWhenScrolling={false}
        hideNavigationBar={false}
        {...(isAndroid
          ? { headerIconColor: String(foreground), textColor: String(foreground), hintTextColor: String(muted) }
          : {})}
        onChangeText={(event) => setSearch(event.nativeEvent.text)}
        onCancelButtonPress={() => setSearch("")}
        onClose={() => setSearch("")}
      />
      <SettingsSection>
        {mailboxes && mailboxes.length > 1 ? (
          <SettingsRow
            disclosure={false}
            trailing={
              <SettingsPicker
                value={mailbox.id}
                label={t("agentMail.mailbox")}
                enabled
                dark={isDarkTheme(theme)}
                options={mailboxes.map((item) => ({ value: item.id, label: item.address }))}
                onChange={setPicked}
              />
            }
          >
            <Typography.Paragraph>{t("agentMail.mailbox")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
        <SettingsRow
          value={mailbox.agentName}
          onPress={() =>
            pushGuarded({ pathname: "/agent-info/[agentId]", params: { agentId: mailbox.agentId, serverId } })
          }
          accessibilityLabel={t("agentMail.openAgent", { agent: mailbox.agentName })}
        >
          <Typography.Paragraph>{mailbox.address}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      {list.isError && !list.data ? (
        <View className="items-center gap-3 py-6">
          <Typography.Paragraph accessibilityRole="alert" align="center" className="text-danger-text">
            {errorMessage(list.error, t("agentMail.loadFailed"))}
          </Typography.Paragraph>
          <Button variant="secondary" size="sm" onPress={() => void list.refetch()}>
            <Button.Label>{t("common.retry")}</Button.Label>
          </Button>
        </View>
      ) : !list.data ? (
        <ActivityIndicator />
      ) : list.data.threads.length === 0 ? (
        <View className="items-center gap-1 px-6 py-8">
          <Typography.Paragraph weight="semibold" align="center">
            {query ? t("agentMail.noMatch") : t("agentMail.empty")}
          </Typography.Paragraph>
          <Typography.Paragraph align="center" className="text-muted" style={typeScale.caption}>
            {query ? t("agentMail.noMatchHint") : t("agentMail.emptyHint")}
          </Typography.Paragraph>
        </View>
      ) : (
        <SettingsSection title={t("agentMail.total", { count: list.data.total })}>
          {list.data.threads.map((thread) => (
            <ThreadRow
              key={thread.id}
              thread={thread}
              time={format.date(thread.lastAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
              iconColor={String(muted)}
              onPress={() =>
                pushGuarded({
                  pathname: "/business/mail-thread",
                  params: { serverId, threadId: thread.id },
                })
              }
            />
          ))}
        </SettingsSection>
      )}
    </ScrollView>
  );
}

function ThreadRow({
  thread,
  time,
  iconColor,
  onPress,
}: {
  thread: AgentMailReadThread;
  time: string;
  iconColor: string;
  onPress: () => void;
}) {
  const { t } = useText();
  const Direction = thread.lastDirection === "out" ? ArrowUpRight : ArrowDownLeft;
  return (
    <SettingsRow
      onPress={onPress}
      leading={<Direction size={19} color={iconColor} strokeWidth={1.8} />}
      supportingText={[thread.subject || t("agentMail.noSubject"), thread.snippet].filter(Boolean).join("\n")}
      trailing={
        <View className="items-end gap-0.5">
          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {time}
          </Typography.Paragraph>
          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {t("agentMail.count", { count: thread.messages })}
          </Typography.Paragraph>
        </View>
      }
    >
      <Typography.Paragraph weight="semibold" numberOfLines={1}>
        {thread.peer}
      </Typography.Paragraph>
    </SettingsRow>
  );
}

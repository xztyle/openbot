import { canAdministerServer } from "@openbot/contracts/ipc";
import type { AgentMailReadMessage } from "@openbot/contracts/team-protocol/agent-mail-read-v1";
import { hostMailReadCalls } from "@openbot/team-client/host-feature-clients";
import { useQuery } from "@tanstack/react-query";
import { Stack, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Paperclip from "lucide-react-native/icons/paperclip";
import ShieldAlert from "lucide-react-native/icons/shield-alert";
import { useMemo } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import {
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { showsOnline } from "@/features/workspace/model/server-status";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

/** How often the open conversation is read again. */
const REFRESH_MS = 60_000;

/**
 * One conversation of a mailbox, read only, oldest message first. The text is shown as plain text:
 * links are text and nothing is loaded from the mail. Received mail is marked as coming from outside.
 */
export function MailThreadScreen() {
  const { t, format, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const warning = String(useThemeColor("warning"));
  const muted = String(useThemeColor("muted"));
  const params = useLocalSearchParams<{ serverId?: string; threadId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const serverId = params.serverId || activeServer.id;
  const threadId = params.threadId ?? "";
  const server = servers.find((item) => item.id === serverId) ?? activeServer;
  const queryScope = useQueryScope();
  const forkHost = useIsForkHost(serverId);
  const allowed = showsOnline(server) && canAdministerServer(server.role) && forkHost;
  const calls = useMemo(() => hostMailReadCalls(() => actions.teamApi(serverId)), [actions, serverId]);
  const thread = useQuery({
    queryKey: queryKeys.serverConnector(queryScope, serverId, `mail-thread:${threadId}`),
    enabled: allowed && threadId !== "",
    retry: false,
    refetchInterval: REFRESH_MS,
    queryFn: () => calls.read(threadId),
  });

  if (thread.isError && !thread.data) {
    return (
      <View className="flex-1 items-center justify-center gap-3 bg-background px-8">
        <Typography.Paragraph accessibilityRole="alert" align="center" className="text-danger-text">
          {errorMessage(thread.error, t("agentMail.threadFailed"))}
        </Typography.Paragraph>
        <Button variant="secondary" size="sm" onPress={() => void thread.refetch()}>
          <Button.Label>{t("common.retry")}</Button.Label>
        </Button>
      </View>
    );
  }
  if (!thread.data) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <ActivityIndicator />
      </View>
    );
  }
  const { thread: head, messageList, mailbox } = thread.data;
  return (
    <ScrollView
      className="flex-1 bg-background"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-4 px-4 pt-4"
      contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
    >
      <Stack.Screen options={{ title: head.subject || t("agentMail.noSubject") }} />
      <View className="gap-1">
        <Typography.Paragraph weight="bold" style={typeScale.body}>
          {head.subject || t("agentMail.noSubject")}
        </Typography.Paragraph>
        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
          {head.peer} · {t("agentMail.count", { count: head.messages })} · {mailbox.address}
        </Typography.Paragraph>
      </View>
      {head.olderDropped ? (
        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
          {messageList.length === 0 ? t("agentMail.olderDroppedEmpty") : t("agentMail.olderDropped")}
        </Typography.Paragraph>
      ) : null}
      {messageList.map((message) => (
        <MessageCard
          // A message has no id; its time, direction and size identify it within a thread.
          key={`${message.at}:${message.direction}:${message.text.length}`}
          message={message}
          time={format.date(message.at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
          warningColor={warning}
          mutedColor={muted}
        />
      ))}
      <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
        {t("agentMail.links")}
      </Typography.Paragraph>
    </ScrollView>
  );
}

function MessageCard({
  message,
  time,
  warningColor,
  mutedColor,
}: {
  message: AgentMailReadMessage;
  time: string;
  warningColor: string;
  mutedColor: string;
}) {
  const { t } = useText();
  return (
    <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
      <View className="flex-row items-start justify-between gap-3">
        <View className="min-w-0 flex-1 gap-0.5">
          <Typography.Paragraph style={typeScale.caption}>
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("agentMail.from")}{" "}
            </Typography.Paragraph>
            {message.from}
          </Typography.Paragraph>
          <Typography.Paragraph style={typeScale.caption}>
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("agentMail.to")}{" "}
            </Typography.Paragraph>
            {message.to}
          </Typography.Paragraph>
        </View>
        <View className="items-end gap-0.5">
          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {time}
          </Typography.Paragraph>
          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {message.direction === "in" ? t("agentMail.outside") : t("agentMail.sent")}
          </Typography.Paragraph>
        </View>
      </View>
      {message.senderUnconfirmed ? (
        <View className="flex-row items-start gap-2">
          <ShieldAlert size={16} color={warningColor} strokeWidth={1.8} />
          <Typography.Paragraph className="flex-1 text-warning-text" style={typeScale.small}>
            {t("agentMail.unconfirmed")}
          </Typography.Paragraph>
        </View>
      ) : null}
      {/* Plain text: a stranger's mail is never rendered as HTML, and no link in it is opened. */}
      <Typography.Paragraph selectable>{message.text || t("agentMail.noText")}</Typography.Paragraph>
      {message.truncated ? (
        <Typography.Paragraph className="text-muted" style={typeScale.small}>
          {t("agentMail.truncated")}
        </Typography.Paragraph>
      ) : null}
      {message.attachments.length > 0 ? (
        <View className="gap-1 border-t border-grouped-border pt-2">
          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {t("agentMail.attachments")}
          </Typography.Paragraph>
          {message.attachments.map((file) => (
            <View key={file.name} className="flex-row items-center gap-2">
              <Paperclip size={14} color={mutedColor} strokeWidth={1.8} />
              <Typography.Paragraph className="flex-1" style={typeScale.caption}>
                {file.name}
              </Typography.Paragraph>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

import type { OwnerHeldItem } from "@openbot/contracts/team-protocol/owner-away-v1";
import type { OwnerAwayHeldAnswerInput } from "@openbot/team-client/owner-away";
import { parseWorkspaceDeepLink } from "@openbot/team-client/workspace-location";
import { Button, Input, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Clock3 from "lucide-react-native/icons/clock-3";
import ExternalLink from "lucide-react-native/icons/external-link";
import Send from "lucide-react-native/icons/send";
import { useMemo, useRef, useState } from "react";
import { Alert, Linking, View } from "react-native";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { useChannels } from "@/features/channels/components/use-channels";
import { applyWorkspaceTargetContext, navigateToWorkspaceTarget } from "@/features/links/model/incoming-links";
import type { OwnerAwayHandle } from "@/features/owner-away/model/use-owner-away";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { markAgentDmOpened } from "@/features/workspace/screens/workspace-chat-tab-screen";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

interface WhenBackSectionProps {
  serverId: string;
  ownerAway: OwnerAwayHandle;
}

/**
 * Native "When you're back" section showing requests held by agents while the owner was in quiet
 * hours or focus mode, with inline answer buttons, text replies, and external links.
 */
export function WhenBackSection({ serverId, ownerAway }: WhenBackSectionProps) {
  const { t } = useText();
  const muted = String(useThemeColor("muted"));
  const agents = useMobileWorkspaceSelector((workspace) => workspace.agents);
  const spaces = useServerSpaces(serverId);
  const channelsState = useChannels(serverId);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const channelsById = useMemo(
    () => new Map(channelsState.channels.map((channel) => [channel.id, channel])),
    [channelsState.channels],
  );
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);

  const held = useMemo(() => {
    const list = ownerAway.state?.held ?? [];
    return list.filter((item) =>
      item.channelId ? membership.channelInCurrent(item.channelId) : membership.agentInCurrent(item.agentId),
    );
  }, [membership, ownerAway.state?.held]);

  if (!ownerAway.supported || held.length === 0) return null;

  return (
    <View className="gap-3">
      <View className="flex-row items-center gap-2 px-1">
        <Clock3 size={16} color={muted} strokeWidth={2} />
        <Typography.Heading type="h4">{t("workspace.away.count", { count: held.length })}</Typography.Heading>
      </View>

      <View className="gap-3">
        {held.map((item) => {
          const agent = agentsById.get(item.agentId);
          const channel = item.channelId ? channelsById.get(item.channelId) : undefined;
          return (
            <WhenBackCard
              key={item.id}
              serverId={serverId}
              item={item}
              agent={agent}
              where={channel ? t("workspace.activity.in", { channel: channel.name }) : undefined}
              onAnswer={ownerAway.answerHeld}
              onRefresh={ownerAway.refresh}
            />
          );
        })}
      </View>
    </View>
  );
}

function WhenBackCard({
  serverId,
  item,
  agent,
  where,
  onAnswer,
  onRefresh,
}: {
  serverId: string;
  item: OwnerHeldItem;
  agent: MobileAgent | undefined;
  where: string | undefined;
  onAnswer: (itemId: string, answer: OwnerAwayHeldAnswerInput) => Promise<unknown>;
  onRefresh: () => Promise<unknown>;
}) {
  const { t, format } = useText();
  const readWorkspace = useMobileWorkspaceReader();
  const foreground = String(useThemeColor("foreground"));
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [replyText, setReplyText] = useState("");

  const agentName = agent?.name ?? t("mobile.workspace.needsYou.unknownAgent");

  const submitAnswer = (value: OwnerAwayHeldAnswerInput) => {
    if (busyRef.current || busy) return;
    busyRef.current = true;
    setBusy(true);
    void haptics.impact("light");
    void onAnswer(item.id, value)
      .then(() => {
        setReplyText("");
        void haptics.notification("success");
      })
      .catch(() => {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workspace.away.title"), text.t("workspace.away.answerFailed"));
        void onRefresh().catch(() => undefined);
      })
      .finally(() => {
        busyRef.current = false;
        setBusy(false);
      });
  };

  const submitReply = () => {
    const trimmed = replyText.trim();
    if (!trimmed) return;
    submitAnswer(item.kind === "approval" ? { decision: "approve", text: trimmed } : { text: trimmed });
  };

  const openUrl = (url: string) => {
    void haptics.impact("soft");
    const target = parseWorkspaceDeepLink(url);
    if (target) {
      const targetWithHost = target.hostId ? target : { ...target, hostId: serverId };
      const resolvedServerId = applyWorkspaceTargetContext(targetWithHost, readWorkspace());
      if (targetWithHost.kind === "agent") {
        markAgentDmOpened(resolvedServerId, targetWithHost.agentId);
      } else if (targetWithHost.kind === "dm" && targetWithHost.agentId) {
        markAgentDmOpened(resolvedServerId, targetWithHost.agentId);
      }
      navigateToWorkspaceTarget(targetWithHost, resolvedServerId, "in-app");
      return;
    }
    void Linking.openURL(url).catch(() => {
      const text = currentText();
      Alert.alert(text.t("mobile.chat.markdown.linkFailedTitle"), text.t("mobile.chat.markdown.linkFailedMessage"));
    });
  };

  return (
    <View className="gap-3 rounded-grouped bg-grouped p-3.5" style={{ borderCurve: "continuous" }}>
      <View className="flex-row items-start gap-3">
        {agent ? (
          <BloubAvatar
            agentId={agent.id}
            serverId={agent.serverId}
            hue={agent.avatarHue}
            seed={agent.avatarSeed}
            size={36}
            animateIdle={false}
          />
        ) : null}
        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
            <Typography.Paragraph weight="semibold" numberOfLines={1} style={typeScale.small}>
              {agentName}
            </Typography.Paragraph>
            {where ? (
              <Typography.Paragraph className="text-muted" numberOfLines={1} style={typeScale.caption}>
                {where}
              </Typography.Paragraph>
            ) : null}
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {formatUpdatedAt(new Date(item.createdAt).toISOString(), format)}
            </Typography.Paragraph>
          </View>
          <Typography.Paragraph weight="medium" style={typeScale.body}>
            {item.title}
          </Typography.Paragraph>
          {item.detail ? (
            <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
              {item.detail}
            </Typography.Paragraph>
          ) : null}
        </View>
      </View>

      <View className="flex-row flex-wrap items-center gap-2">
        {item.url ? (
          <Button variant="secondary" size="sm" isDisabled={busy} onPress={() => openUrl(item.url ?? "")}>
            <ExternalLink size={14} color={foreground} strokeWidth={2} />
            <Button.Label>{t("workspace.away.openPage")}</Button.Label>
          </Button>
        ) : null}

        {item.kind === "question"
          ? (item.options ?? []).map((option) => (
              <Button
                key={option}
                variant="secondary"
                size="sm"
                isDisabled={busy}
                onPress={() => submitAnswer({ choice: option })}
              >
                <Button.Label>{option}</Button.Label>
              </Button>
            ))
          : null}

        {item.kind === "approval" ? (
          <>
            <Button variant="primary" size="sm" isDisabled={busy} onPress={() => submitAnswer({ decision: "approve" })}>
              <Button.Label>{t("workspace.away.approve")}</Button.Label>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              isDisabled={busy}
              onPress={() => submitAnswer({ decision: "decline" })}
            >
              <Button.Label>{t("workspace.away.decline")}</Button.Label>
            </Button>
          </>
        ) : null}

        {item.kind === "takeover" ? (
          <>
            <Button variant="primary" size="sm" isDisabled={busy} onPress={() => submitAnswer({ decision: "done" })}>
              <Button.Label>{t("workspace.away.done")}</Button.Label>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              isDisabled={busy}
              onPress={() => submitAnswer({ decision: "decline" })}
            >
              <Button.Label>{t("workspace.away.cannot")}</Button.Label>
            </Button>
          </>
        ) : null}

        <Button variant="ghost" size="sm" isDisabled={busy} onPress={() => submitAnswer({ decision: "dismiss" })}>
          <Button.Label>{t(item.kind === "fyi" ? "workspace.away.gotIt" : "workspace.away.dismiss")}</Button.Label>
        </Button>
      </View>

      {item.kind !== "fyi" ? (
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1">
            <Input
              value={replyText}
              maxLength={2000}
              editable={!busy}
              placeholder={t(
                item.kind === "question" ? "workspace.away.answerPlaceholder" : "workspace.away.notePlaceholder",
              )}
              accessibilityLabel={t("workspace.away.answerLabel", { name: agentName })}
              returnKeyType="send"
              onChangeText={setReplyText}
              onSubmitEditing={submitReply}
              className="min-h-10 rounded-xl bg-background px-3 font-sans text-body"
            />
          </View>
          <Button
            variant="secondary"
            size="sm"
            isIconOnly
            isDisabled={busy || !replyText.trim()}
            accessibilityLabel={t("workspace.away.send")}
            onPress={submitReply}
          >
            <Send size={15} color={foreground} strokeWidth={2} />
          </Button>
        </View>
      ) : null}
    </View>
  );
}

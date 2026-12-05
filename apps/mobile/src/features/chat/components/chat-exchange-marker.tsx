import type { AgentExchangeSummary } from "@openbot/contracts/ipc";
import type { MobileTranslate } from "@openbot/i18n/mobile";
import * as Clipboard from "expo-clipboard";
import { Link, router } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ArrowLeftRight from "lucide-react-native/icons/arrow-left-right";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import Copy from "lucide-react-native/icons/copy";
import Maximize2 from "lucide-react-native/icons/maximize-2";
import MessageCircle from "lucide-react-native/icons/message-circle";
import Paperclip from "lucide-react-native/icons/paperclip";
import X from "lucide-react-native/icons/x";
import { useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { ChatLinkPressable } from "@/features/agents/components/chat-link-pressable";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { shareLocalAttachment } from "@/features/chat/components/attachment-preview";
import { ChatMarkdown } from "@/features/chat/components/chat-markdown";
import type { ChatMessage, ExchangeGroup, ExchangeMarker } from "@/features/chat/model/chat-messages";
import { useRemoteChatContent } from "@/features/servers/model/use-remote-chat-content";
import { type MobileAgent, useMobileWorkspaceReader } from "@/features/workspace/context/mobile-workspace-context";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

type RoutingMarker = Extract<ChatMessage, { kind: "channel-routing" }>;

const PREVIEW_CHAR_LIMIT = 280;

interface MarkerContext {
  agents: MobileAgent[];
  agentsById: ReadonlyMap<string, MobileAgent>;
  muted: ViewStyle["backgroundColor"];
  serverId?: string;
  onOpenDetail?: (message: ExchangeMarker) => void;
}

/**
 * Matches the desktop marker. An absent mark means a request: that is what a host older than the
 * mark reports, and what every message stored before it meant.
 */
function exchangeLabel(exchange: AgentExchangeSummary, t: MobileTranslate) {
  if (exchange.expectsReply === false)
    return exchange.direction === "outgoing"
      ? t("mobile.chat.exchange.informed")
      : t("mobile.chat.exchange.updateFrom");
  return exchange.direction === "outgoing" ? t("mobile.chat.exchange.messaged") : t("mobile.chat.exchange.messageFrom");
}

function exchangeAgentIds(exchange: AgentExchangeSummary) {
  return exchange.direction === "incoming" ? [exchange.senderAgentId] : exchange.recipientAgentIds;
}

function truncatedPreview(body: string): { text: string; truncated: boolean } {
  const trimmed = body.trim();
  if (trimmed.length <= PREVIEW_CHAR_LIMIT) return { text: trimmed, truncated: false };
  return { text: `${trimmed.slice(0, PREVIEW_CHAR_LIMIT).trimEnd()}…`, truncated: true };
}

/** One message to or from other agents, or a channel routing. */
export function ChatExchangeMarker({
  message,
  agents,
  agentsById,
  muted,
  serverId,
  onOpenDetail,
}: MarkerContext & { message: ExchangeMarker | RoutingMarker }) {
  const { t, format } = useText();
  const [foreground, border] = useThemeColor(["foreground", "border"]);
  const workspace = useMobileWorkspaceReader();
  const [open, setOpen] = useState(false);

  const label =
    message.kind === "channel-routing"
      ? message.event.action === "assigned"
        ? t("mobile.chat.exchange.assignedTo")
        : t("mobile.chat.exchange.continuingWith")
      : exchangeLabel(message.exchange, t);
  const ids = message.kind === "channel-routing" ? [message.event.agentId] : exchangeAgentIds(message.exchange);
  const resolvedParticipants: MobileAgent[] = [];
  const badges = ids.map((id) => {
    const legacyName =
      message.kind === "channel-routing" && message.event.agentId === null ? message.event.agentName : null;
    const legacyMatches = legacyName ? agents.filter((agent) => agent.name === legacyName) : [];
    const participant = id ? agentsById.get(id) : legacyMatches.length === 1 ? legacyMatches[0] : undefined;
    if (participant) resolvedParticipants.push(participant);
    const badge = (
      <AgentBadge
        key={id ?? legacyName}
        agent={participant}
        name={
          participant?.name ??
          (message.kind === "channel-routing"
            ? (legacyName ?? t("mobile.chat.exchange.unavailableAgent"))
            : t("mobile.chat.exchange.unknownAgent"))
        }
        muted={muted}
      />
    );
    return participant ? (
      <Link key={participant.id} href={{ pathname: "/chat/[agentId]", params: { agentId: participant.id } }} asChild>
        <ChatLinkPressable
          accessibilityRole="link"
          accessibilityLabel={t("mobile.chat.exchange.openChat", { name: participant.name })}
        >
          {badge}
        </ChatLinkPressable>
      </Link>
    ) : (
      <View key={id ?? legacyName}>{badge}</View>
    );
  });

  const resolvedServerId = serverId ?? resolvedParticipants[0]?.serverId;
  const forkHost = resolvedServerId ? workspace().isForkHost(resolvedServerId) : false;
  const primaryParticipant = resolvedParticipants[0];

  const previewCard =
    message.kind === "exchange" && open ? (
      <ExchangePreviewCard
        message={message}
        agents={agents}
        foreground={foreground}
        muted={muted}
        border={border}
        serverId={resolvedServerId}
        forkHost={forkHost}
        primaryParticipant={primaryParticipant}
        format={format}
        onExpand={
          onOpenDetail
            ? () => {
                void haptics.selection();
                onOpenDetail(message);
              }
            : undefined
        }
      />
    ) : null;

  // Like desktop, a message to several agents names how many, and opens to list them.
  if (badges.length > 1) {
    const agentCount = t("mobile.chat.exchange.agentCount", { count: badges.length });
    return (
      <View className="w-full items-center gap-2 py-2">
        <View className="flex-row flex-wrap items-center justify-center gap-2">
          <Typography.Paragraph type="body-sm" style={{ color: muted }}>
            {label}
          </Typography.Paragraph>
          <AgentsToggle
            agents={ids.map((id) => (id ? agentsById.get(id) : undefined))}
            label={agentCount}
            accessibilityLabel={agentCount}
            open={open}
            onToggle={() => setOpen((value) => !value)}
            muted={muted}
          />
        </View>
        {open ? <View className="flex-row flex-wrap items-center justify-center gap-2">{badges}</View> : null}
        {previewCard}
      </View>
    );
  }

  if (message.kind === "exchange") {
    return (
      <View className="w-full items-center gap-2 py-2">
        <View className="flex-row flex-wrap items-center justify-center gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={label}
            hitSlop={8}
            onPress={() => {
              void haptics.selection();
              setOpen((value) => !value);
            }}
            className="flex-row items-center gap-1"
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
          >
            <Typography.Paragraph type="body-sm" style={{ color: muted }}>
              {label}
            </Typography.Paragraph>
            <ChevronDown
              size={14}
              color={String(muted)}
              strokeWidth={2}
              style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}
            />
          </Pressable>
          {badges}
        </View>
        {previewCard}
      </View>
    );
  }

  return (
    <View className="flex-row flex-wrap items-center justify-center gap-2 py-2">
      <Typography.Paragraph type="body-sm" style={{ color: muted }}>
        {label}
      </Typography.Paragraph>
      {badges}
    </View>
  );
}

/**
 * Consecutive messages to and from other agents, drawn as one row as on desktop. The row names how
 * many messages and agents there are, and opens to show each message's own marker.
 */
export function ChatExchangeGroup({
  group,
  agents,
  agentsById,
  muted,
  serverId,
  onOpenDetail,
}: MarkerContext & { group: ExchangeGroup }) {
  const { t } = useText();
  const [open, setOpen] = useState(false);
  const ids = [...new Set(group.exchanges.flatMap(({ exchange }) => exchangeAgentIds(exchange)))];
  const participants = ids.map((id) => agentsById.get(id));
  const count = group.exchanges.length;
  const agentsLabel =
    ids.length === 1
      ? (participants[0]?.name ?? t("mobile.chat.exchange.unknownAgent"))
      : t("mobile.chat.exchange.agentCount", { count: ids.length });
  return (
    <View className="w-full items-center py-2">
      <View className="flex-row flex-wrap items-center justify-center gap-2">
        <Typography.Paragraph type="body-sm" style={{ color: muted }}>
          {t("mobile.chat.exchange.group", { count })}
        </Typography.Paragraph>
        <AgentsToggle
          agents={participants}
          label={agentsLabel}
          accessibilityLabel={t(open ? "mobile.chat.exchange.hideMessages" : "mobile.chat.exchange.showMessages", {
            count,
            agents: agentsLabel,
          })}
          open={open}
          onToggle={() => setOpen((value) => !value)}
          muted={muted}
        />
      </View>
      {open
        ? group.exchanges.map((item) => (
            <ChatExchangeMarker
              key={item.id}
              message={item}
              agents={agents}
              agentsById={agentsById}
              muted={muted}
              serverId={serverId}
              onOpenDetail={onOpenDetail}
            />
          ))
        : null}
    </View>
  );
}

function ExchangePreviewCard({
  message,
  agents,
  foreground,
  muted,
  border,
  serverId,
  forkHost,
  primaryParticipant,
  format,
  onExpand,
}: {
  message: ExchangeMarker;
  agents: MobileAgent[];
  foreground: ViewStyle["backgroundColor"];
  muted: ViewStyle["backgroundColor"];
  border: ViewStyle["backgroundColor"];
  serverId: string | undefined;
  forkHost: boolean;
  primaryParticipant: MobileAgent | undefined;
  format: ReturnType<typeof useText>["format"];
  onExpand?: () => void;
}) {
  const { t } = useText();
  const remoteContent = useRemoteChatContent(serverId);
  const preview = truncatedPreview(message.body);
  const attachments = message.attachments ?? [];
  const attachmentCount = attachments.length;
  const hasDetail = Boolean(preview.text) || attachmentCount > 0;
  const timestamp = message.createdAt
    ? format.date(new Date(message.createdAt), { dateStyle: "medium", timeStyle: "short" })
    : null;

  return (
    <View
      className="w-full gap-2.5 rounded-2xl border bg-control/35 p-3"
      style={{ borderColor: border, borderCurve: "continuous" }}
    >
      {timestamp || attachmentCount > 0 ? (
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          {timestamp ? (
            <Typography.Paragraph type="body-xs" style={{ color: muted }}>
              {timestamp}
            </Typography.Paragraph>
          ) : null}
          {attachmentCount > 0 ? (
            <View className="flex-row items-center gap-1">
              <Paperclip size={12} color={String(muted)} strokeWidth={2} />
              <Typography.Paragraph type="body-xs" style={{ color: muted }}>
                {t("workspace.agentTalk.files", { count: attachmentCount })}
              </Typography.Paragraph>
            </View>
          ) : null}
        </View>
      ) : null}

      {preview.text ? (
        <View>
          <ChatMarkdown
            body={preview.text}
            color={foreground}
            compact
            finished
            selectable={false}
            animationEnabled={false}
            agents={agents}
            serverId={serverId}
            agentId={message.exchange.senderAgentId}
            remoteContent={remoteContent}
          />
        </View>
      ) : attachmentCount > 0 ? (
        <View className="gap-1">
          {attachments.slice(0, 3).map((attachment) => (
            <View key={attachment.id} className="flex-row items-center gap-1.5">
              <Paperclip size={13} color={String(muted)} strokeWidth={2} />
              <Typography.Paragraph type="body-sm" numberOfLines={1} className="min-w-0 flex-1 text-foreground">
                {attachment.name}
              </Typography.Paragraph>
            </View>
          ))}
        </View>
      ) : null}

      <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
        {hasDetail && onExpand ? (
          <Button size="sm" variant="tertiary" onPress={onExpand}>
            <Maximize2 size={13} color={String(foreground)} strokeWidth={2} />
            <Button.Label>{t("workspace.message.showMore")}</Button.Label>
          </Button>
        ) : null}
        {primaryParticipant ? (
          <Button
            size="sm"
            variant="secondary"
            accessibilityLabel={t("mobile.chat.exchange.openChat", { name: primaryParticipant.name })}
            onPress={() => {
              void haptics.selection();
              router.push({ pathname: "/chat/[agentId]", params: { agentId: primaryParticipant.id } });
            }}
          >
            <MessageCircle size={13} color={String(foreground)} strokeWidth={2} />
            <Button.Label>{t("mobile.marketplace.agent.openChat")}</Button.Label>
          </Button>
        ) : null}
        {forkHost && serverId ? (
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              void haptics.selection();
              router.push({
                pathname: "/business/between-agents",
                params: primaryParticipant ? { serverId, agentId: primaryParticipant.id } : { serverId },
              });
            }}
          >
            <ArrowLeftRight size={13} color={String(muted)} strokeWidth={2} />
            <Button.Label>{t("workspace.view.agents")}</Button.Label>
          </Button>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Full-screen detail modal for one inter-agent exchange message. Hoisted to `ChatMessageList` so
 * scrolling, windowing, or collapsing the originating row never unmounts an open modal.
 */
export function ExchangeDetailModal({
  message,
  agents,
  agentsById,
  serverId,
  onClose,
}: {
  message: ExchangeMarker;
  agents: MobileAgent[];
  agentsById: ReadonlyMap<string, MobileAgent>;
  serverId: string | undefined;
  onClose: () => void;
}) {
  const { t, format, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const workspace = useMobileWorkspaceReader();
  const [foreground, muted, border, background] = useThemeColor(["foreground", "muted", "border", "background"]);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openingAttachmentsRef = useRef(new Set<string>());
  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const label = exchangeLabel(message.exchange, t);
  const counterpartIds = exchangeAgentIds(message.exchange);
  const counterparts = counterpartIds.flatMap((id) => {
    const agent = agentsById.get(id);
    return agent ? [agent] : [];
  });
  const resolvedServerId = serverId ?? counterparts[0]?.serverId;
  const remoteContent = useRemoteChatContent(resolvedServerId);
  const forkHost = resolvedServerId ? workspace().isForkHost(resolvedServerId) : false;

  const sender = agentsById.get(message.exchange.senderAgentId);
  const recipients = message.exchange.recipientAgentIds.map((id) => agentsById.get(id));
  const attachments = message.attachments ?? [];
  const attachmentCount = attachments.length;
  const timestamp = message.createdAt
    ? format.date(new Date(message.createdAt), { dateStyle: "medium", timeStyle: "short" })
    : null;
  const bodyText = message.body.trim();

  const handleCopy = () => {
    if (!bodyText) return;
    void Clipboard.setStringAsync(bodyText)
      .then(() => {
        void haptics.notification("success");
        setCopied(true);
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopied(false), 1_600);
      })
      .catch((error: unknown) => {
        void haptics.notification("error");
        showFailureAlert(error, "turn", t("mobile.chat.message.copyFailed"), t("mobile.chat.copyFailedMessage"));
      });
  };

  const handleOpenAttachment = (attachmentId: string) => {
    if (!resolvedServerId || openingAttachmentsRef.current.has(attachmentId)) return;
    openingAttachmentsRef.current.add(attachmentId);
    void haptics.selection();
    void (async () => {
      try {
        const downloaded = await workspace().downloadAttachment(resolvedServerId, attachmentId);
        await shareLocalAttachment(downloaded);
      } catch (error: unknown) {
        void haptics.notification("error");
        showFailureAlert(
          error,
          "turn",
          t("mobile.chat.attachment.openFailed"),
          errorMessage(error, t("mobile.chat.tryAgain")),
        );
      } finally {
        openingAttachmentsRef.current.delete(attachmentId);
      }
    })();
  };

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View
        className="flex-1"
        style={{
          backgroundColor: background,
          paddingTop: Platform.OS === "android" ? insets.top : 0,
          paddingBottom: Math.max(insets.bottom, 16),
        }}
      >
        <View
          className="flex-row items-center justify-between gap-3 border-b px-4 py-3"
          style={{ borderBottomColor: border }}
        >
          <Typography.Heading type="h5" numberOfLines={1} className="min-w-0 flex-1">
            {label}
          </Typography.Heading>
          <View className="flex-row items-center gap-1">
            {bodyText ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={copied ? t("mobile.chat.message.copied") : t("mobile.chat.message.copy")}
                hitSlop={8}
                onPress={handleCopy}
                className="size-9 items-center justify-center rounded-full"
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
              >
                {copied ? (
                  <Check size={18} color={String(foreground)} strokeWidth={2} />
                ) : (
                  <Copy size={18} color={String(muted)} strokeWidth={2} />
                )}
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              hitSlop={8}
              onPress={() => {
                void haptics.selection();
                onClose();
              }}
              className="size-9 items-center justify-center rounded-full"
              style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
            >
              <X size={20} color={String(foreground)} strokeWidth={2} />
            </Pressable>
          </View>
        </View>

        <ScrollView className="flex-1" contentContainerClassName="gap-4 px-4 py-4" showsVerticalScrollIndicator={false}>
          <View className="gap-1.5 rounded-2xl bg-control/40 p-3" style={{ borderCurve: "continuous" }}>
            <View className="flex-row flex-wrap items-center gap-2">
              <AgentBadge
                agent={sender}
                name={sender?.name ?? t("mobile.chat.exchange.unknownAgent")}
                muted={foreground}
              />
              <ArrowRight size={14} color={String(muted)} strokeWidth={2} />
              {recipients.map((recipient, index) => (
                <AgentBadge
                  key={message.exchange.recipientAgentIds[index] ?? String(index)}
                  agent={recipient}
                  name={recipient?.name ?? t("mobile.chat.exchange.unknownAgent")}
                  muted={foreground}
                />
              ))}
            </View>
            {timestamp || attachmentCount > 0 ? (
              <View className="flex-row flex-wrap items-center gap-3">
                {timestamp ? (
                  <Typography.Paragraph type="body-xs" style={{ color: muted }}>
                    {timestamp}
                  </Typography.Paragraph>
                ) : null}
                {attachmentCount > 0 ? (
                  <View className="flex-row items-center gap-1">
                    <Paperclip size={12} color={String(muted)} strokeWidth={2} />
                    <Typography.Paragraph type="body-xs" style={{ color: muted }}>
                      {t("workspace.agentTalk.files", { count: attachmentCount })}
                    </Typography.Paragraph>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>

          {bodyText ? (
            <ChatMarkdown
              body={bodyText}
              color={foreground}
              finished
              selectable
              animationEnabled={false}
              agents={agents}
              serverId={resolvedServerId}
              agentId={message.exchange.senderAgentId}
              remoteContent={remoteContent}
            />
          ) : null}

          {attachmentCount > 0 ? (
            <View className="gap-2">
              {attachments.map((attachment) =>
                resolvedServerId ? (
                  <Pressable
                    key={attachment.id}
                    accessibilityRole="button"
                    accessibilityLabel={t("mobile.chat.attachment.openOrSave", { name: attachment.name })}
                    onPress={() => handleOpenAttachment(attachment.id)}
                    className="flex-row items-center gap-2.5 rounded-2xl border bg-control/35 px-3 py-2.5"
                    style={({ pressed }) => ({
                      borderColor: border,
                      borderCurve: "continuous",
                      opacity: pressed ? 0.65 : 1,
                    })}
                  >
                    <Paperclip size={15} color={String(muted)} strokeWidth={2} />
                    <Typography.Paragraph type="body-sm" numberOfLines={1} className="min-w-0 flex-1 text-foreground">
                      {attachment.name}
                    </Typography.Paragraph>
                  </Pressable>
                ) : (
                  <View
                    key={attachment.id}
                    className="flex-row items-center gap-2.5 rounded-2xl border bg-control/35 px-3 py-2.5"
                    style={{ borderColor: border, borderCurve: "continuous" }}
                  >
                    <Paperclip size={15} color={String(muted)} strokeWidth={2} />
                    <Typography.Paragraph type="body-sm" numberOfLines={1} className="min-w-0 flex-1 text-foreground">
                      {attachment.name}
                    </Typography.Paragraph>
                  </View>
                ),
              )}
            </View>
          ) : null}

          {!bodyText && attachmentCount === 0 ? (
            <Typography.Paragraph type="body-sm" className="text-muted">
              {t("mobile.chat.reply.unavailable")}
            </Typography.Paragraph>
          ) : null}
        </ScrollView>

        {counterparts.length > 0 || (forkHost && resolvedServerId) ? (
          <View className="flex-row flex-wrap items-center gap-2 border-t px-4 pt-3" style={{ borderTopColor: border }}>
            {counterparts.map((agent) => (
              <Button
                key={agent.id}
                size="sm"
                variant="secondary"
                accessibilityLabel={t("mobile.chat.exchange.openChat", { name: agent.name })}
                onPress={() => {
                  void haptics.selection();
                  onClose();
                  router.push({ pathname: "/chat/[agentId]", params: { agentId: agent.id } });
                }}
              >
                <MessageCircle size={14} color={String(foreground)} strokeWidth={2} />
                <Button.Label>
                  {counterparts.length > 1
                    ? t("mobile.chat.exchange.openChat", { name: agent.name })
                    : t("mobile.marketplace.agent.openChat")}
                </Button.Label>
              </Button>
            ))}
            {forkHost && resolvedServerId ? (
              <Button
                size="sm"
                variant="ghost"
                onPress={() => {
                  void haptics.selection();
                  onClose();
                  router.push({
                    pathname: "/business/between-agents",
                    params: counterparts[0]
                      ? { serverId: resolvedServerId, agentId: counterparts[0].id }
                      : { serverId: resolvedServerId },
                  });
                }}
              >
                <ArrowLeftRight size={14} color={String(muted)} strokeWidth={2} />
                <Button.Label>{t("workspace.view.agents")}</Button.Label>
              </Button>
            ) : null}
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

function AgentBadge({
  agent,
  name,
  muted,
}: {
  agent: MobileAgent | undefined;
  name: string;
  muted: ViewStyle["backgroundColor"];
}) {
  return (
    <View className="flex-row items-center gap-1">
      {agent ? <AgentThumbnail agent={agent} /> : null}
      <Typography.Paragraph type="body-sm" style={{ color: muted }}>
        {name}
      </Typography.Paragraph>
    </View>
  );
}

function AgentThumbnail({ agent }: { agent: MobileAgent }) {
  return (
    <BloubAvatarThumbnail
      agentId={agent.id}
      serverId={agent.serverId}
      hue={agent.avatarHue}
      seed={agent.avatarSeed}
      size={22}
    />
  );
}

/** The avatars of up to three agents, as on desktop, and a label that opens the list under the row. */
function AgentsToggle({
  agents,
  label,
  accessibilityLabel,
  open,
  onToggle,
  muted,
}: {
  agents: (MobileAgent | undefined)[];
  label: string;
  accessibilityLabel: string;
  open: boolean;
  onToggle: () => void;
  muted: ViewStyle["backgroundColor"];
}) {
  const shown = agents.filter((agent) => agent !== undefined).slice(0, 3);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={accessibilityLabel}
      hitSlop={8}
      onPress={() => {
        void haptics.selection();
        onToggle();
      }}
      className="flex-row items-center gap-1"
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      {shown.length ? (
        <View className="flex-row">
          {shown.map((agent, index) => (
            <View key={agent.id} style={index ? { marginLeft: -8 } : undefined}>
              <AgentThumbnail agent={agent} />
            </View>
          ))}
        </View>
      ) : null}
      <Typography.Paragraph type="body-sm" style={{ color: muted }}>
        {label}
      </Typography.Paragraph>
      <ChevronDown
        size={14}
        color={String(muted)}
        strokeWidth={2}
        style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}
      />
    </Pressable>
  );
}

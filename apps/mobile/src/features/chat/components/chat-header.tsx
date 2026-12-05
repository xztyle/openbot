import { type WorkspaceFleetTicket, workspaceNotifyLevel } from "@openbot/contracts/ipc";
import { agentDmConversationId } from "@openbot/team-client/workspace-sidebar-state";
import { useQuery } from "@tanstack/react-query";
import { GlassContainer, GlassView } from "expo-glass-effect";
import { Link } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import Bell from "lucide-react-native/icons/bell";
import BellOff from "lucide-react-native/icons/bell-off";
import Globe from "lucide-react-native/icons/globe";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { memo, type ReactNode, useEffect, useMemo } from "react";
import { Pressable, View, type ViewStyle } from "react-native";
import { useUniwind } from "uniwind";
import { AgentPinAvatar } from "@/features/agents/components/agent-pin-avatar";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { useBrowserFeature } from "@/features/browser/components/use-browser-feature";
import { ChannelAvatar } from "@/features/channels/components/channel-avatar";
import { ChatGlassIconButton } from "@/features/chat/components/chat-glass-icon-button";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { TicketChip } from "@/features/workspace/components/ticket-chip";
import { useServerSidebar } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { SheetScrollEdgeEffect } from "@/shared/components/sheet-scroll-edge-effect";
import { pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";
import type { ChatTarget } from "../model/chat-target";

/** Extra vertical clearance added below the header bar when a Motion ticket chip is visible. */
export const CHAT_HEADER_TICKET_EXTRA_HEIGHT = 36;

interface ChatHeaderProps {
  target: ChatTarget;
  fallbackBackground: ViewStyle["backgroundColor"];
  foreground: ViewStyle["backgroundColor"];
  liquidGlassAvailable: boolean;
  topInset: number;
  onBack: () => void;
  /** A channel task needs the user: the header shows the button that opens the channel actions. */
  needsAction?: boolean;
  /**
   * The member whose browser the browser button of a channel opens, the tab of its request, and the
   * members whose browser the browser screen can switch to. Null hides the button.
   */
  channelBrowser?: { agentId: string; agentIds: readonly string[]; tabId?: string } | null;
  /** Something covers the header, such as the voice mode, so screen readers skip it. */
  accessibilityHidden?: boolean;
  /** Shown next to the avatar in place of the agent's name, such as a task title. */
  title?: string;
  /** Shown before the title with a dot between them, such as "Task". */
  kicker?: string;
  /** Takes the place of the browser button, such as the actions of a task. */
  trailing?: ReactNode;
  /** Optional active Motion ticket for this agent; fetched from workspace fleet when omitted on agent DMs. */
  ticket?: WorkspaceFleetTicket | null;
  /** Notifies the parent when the active ticket chip appears or disappears so list clearance updates. */
  onActiveTicketChange?: (hasTicket: boolean) => void;
}

export const ChatHeader = memo(function ChatHeader({
  target,
  fallbackBackground,
  foreground,
  liquidGlassAvailable,
  topInset,
  onBack,
  needsAction = false,
  channelBrowser = null,
  accessibilityHidden = false,
  title,
  kicker,
  trailing,
  ticket,
  onActiveTicketChange,
}: ChatHeaderProps) {
  const { t } = useText();
  const { theme } = useUniwind();
  const [warning, muted] = useThemeColor(["warning", "muted"]);
  const { sidebarStore, channelsApi } = useMobileWorkspaceActions();
  const sidebar = useServerSidebar(target.serverId);
  const disconnected = useMobileWorkspaceSelector(
    (current) => !current.servers.some((server) => server.id === target.serverId && showsOnline(server)),
  );
  const forkHost = useIsForkHost(target.serverId);
  const fleetQuery = useQuery({
    queryKey: ["workspace-fleet", target.serverId],
    queryFn: () => channelsApi(target.serverId).workspaceFleet({}),
    enabled: target.kind === "agent" && forkHost && !disconnected && ticket === undefined,
    staleTime: 15_000,
    retry: false,
  });
  const activeTicket =
    target.kind === "agent"
      ? (ticket ?? fleetQuery.data?.agents.find((entry) => entry.agentId === target.id)?.currentTicket ?? null)
      : null;
  const hasActiveTicket = Boolean(activeTicket);
  useEffect(() => {
    onActiveTicketChange?.(hasActiveTicket);
  }, [hasActiveTicket, onActiveTicketChange]);
  const conversationId = target.kind === "channel" ? target.id : agentDmConversationId(target.id);
  const notifyLevel = workspaceNotifyLevel(sidebar.prefs, conversationId);
  const bellShown = trailing === undefined && forkHost && !disconnected;
  const bellActions = useMemo<MenuAction[]>(() => {
    const actions: MenuAction[] = [
      {
        id: "default",
        title: t("workspace.header.notifyDefault"),
        image: "bell",
        state: notifyLevel === null ? "on" : "off",
      },
      {
        id: "all",
        title: t("workspace.header.notifyAll"),
        image: "bell.badge",
        state: notifyLevel === "all" ? "on" : "off",
      },
      {
        id: "mentions",
        title: t("workspace.header.notifyMentions"),
        image: "bell",
        state: notifyLevel === "mentions" ? "on" : "off",
      },
      {
        id: "nothing",
        title: t("workspace.header.notifyNothing"),
        image: "bell.slash",
        state: notifyLevel === "nothing" ? "on" : "off",
      },
    ];
    return actions;
  }, [notifyLevel, t]);
  const handleBellAction = (eventId: string) => {
    void haptics.selection();
    if (eventId === "default") sidebarStore.setNotifyLevel(target.serverId, conversationId, null);
    else if (eventId === "all") sidebarStore.setNotifyLevel(target.serverId, conversationId, "all");
    else if (eventId === "mentions") sidebarStore.setNotifyLevel(target.serverId, conversationId, "mentions");
    else if (eventId === "nothing") sidebarStore.setNotifyLevel(target.serverId, conversationId, "nothing");
  };
  const browserView = useMobileWorkspaceSelector((current) => current.browserViewSupport(target.serverId).view);
  const browserAllowed = useBrowserFeature();
  // A channel opens the browser of one member: the browser is the browser of an agent.
  const browserAgent =
    target.kind === "agent" ? { agentId: target.id, agentIds: [], tabId: undefined } : channelBrowser;
  const browserShown =
    trailing === undefined && browserAllowed && !disconnected && browserView && Boolean(browserAgent);
  const members = useMemo(
    () => new Map(target.kind === "channel" ? target.members.map((member) => [member.id, member]) : []),
    [target],
  );
  const iconColor = String(foreground);
  const edgeEffectStyle = useMemo<ViewStyle>(
    () => ({
      height: topInset + (hasActiveTicket ? 96 + CHAT_HEADER_TICKET_EXTRA_HEIGHT : 84),
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
      zIndex: 10,
    }),
    [topInset, hasActiveTicket],
  );
  const titlePillStyle: ViewStyle = {
    alignItems: "center",
    alignSelf: "stretch",
    backgroundColor: liquidGlassAvailable ? "transparent" : fallbackBackground,
    borderCurve: "continuous",
    borderRadius: 24,
    flexDirection: "row",
    // A kicker and a title need the width up to the trailing button.
    maxWidth: kicker ? undefined : 220,
    flexShrink: 1,
    overflow: "hidden",
  };
  const titlePillContent = (
    <Pressable
      className="min-w-0 shrink flex-row items-center gap-2 self-stretch pr-4 pl-2.5"
      accessibilityRole="button"
      accessibilityLabel={t("mobile.chat.header.info", { name: target.name })}
      style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
      onPress={() => {
        void haptics.impact("soft");
        if (target.kind === "channel")
          pushGuarded(
            {
              pathname: "/channel-info/[channelId]",
              params: { channelId: target.id, serverId: target.serverId },
            },
            `sheet:channel-info:${target.id}`,
          );
        else
          pushGuarded(
            {
              pathname: "/agent-info/[agentId]",
              params: { agentId: target.id, serverId: target.serverId },
            },
            `sheet:agent-info:${target.id}`,
          );
      }}
    >
      <Link.AppleZoomTarget>
        {target.kind === "channel" ? (
          <View collapsable={false}>
            <ChannelAvatar
              channel={{ members: target.members.map((member) => ({ agentId: member.id })) }}
              agents={members}
              size={28}
              disconnected={disconnected}
            />
          </View>
        ) : (
          <AgentPinAvatar agentId={target.id} location="chat" size={28}>
            <BloubAvatar
              agentId={target.id}
              serverId={target.serverId}
              hue={target.avatarHue}
              seed={target.avatarSeed}
              size={28}
            />
          </AgentPinAvatar>
        )}
      </Link.AppleZoomTarget>
      {kicker ? (
        <>
          <Typography.Paragraph className="font-semibold" numberOfLines={1} style={typeScale.rowTitle}>
            {kicker}
          </Typography.Paragraph>
          <View className="size-1 rounded-full bg-muted" />
        </>
      ) : null}
      <Typography.Paragraph className="font-semibold min-w-0 shrink" numberOfLines={1} style={typeScale.rowTitle}>
        {title ?? target.name}
      </Typography.Paragraph>
    </Pressable>
  );
  const leadingClusterContent = (
    <>
      <ChatGlassIconButton
        accessibilityLabel={t("common.back")}
        fallbackBackground={fallbackBackground}
        liquidGlassAvailable={liquidGlassAvailable}
        onPress={() => {
          void haptics.impact("soft");
          onBack();
        }}
      >
        <ArrowLeft color={iconColor} size={24} strokeWidth={2} />
      </ChatGlassIconButton>

      {liquidGlassAvailable ? (
        <GlassView glassEffectStyle="regular" isInteractive style={titlePillStyle}>
          {titlePillContent}
        </GlassView>
      ) : (
        <View style={titlePillStyle}>{titlePillContent}</View>
      )}
    </>
  );
  const bellSurfaceStyle: ViewStyle = {
    alignItems: "center",
    backgroundColor: liquidGlassAvailable ? "transparent" : fallbackBackground,
    borderCurve: "continuous",
    borderRadius: 24,
    height: 48,
    justifyContent: "center",
    overflow: "hidden",
    width: 48,
  };
  const bellIcon = (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={t("workspace.header.notifications", { name: target.name })}
      className="size-12 items-center justify-center"
    >
      {notifyLevel === "nothing" ? (
        <BellOff color={String(muted)} size={21} strokeWidth={2} />
      ) : (
        <Bell color={iconColor} size={21} strokeWidth={2} />
      )}
    </View>
  );

  return (
    <>
      <View
        className="absolute inset-x-0 z-20 gap-1.5 px-4"
        pointerEvents="box-none"
        accessibilityElementsHidden={accessibilityHidden}
        importantForAccessibility={accessibilityHidden ? "no-hide-descendants" : "auto"}
        style={{ top: topInset + 8 }}
      >
        {/* Keep the flex-1 spacer outside GlassContainer: Expo's iOS GlassContainer wraps children in
            a UIVisualEffectView that intercepts hits across empty space even with box-none. */}
        <View pointerEvents="box-none" style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
          {liquidGlassAvailable ? (
            <GlassContainer
              pointerEvents="box-none"
              spacing={8}
              style={{ alignItems: "center", flexDirection: "row", flexShrink: 1, gap: 8, minWidth: 0 }}
            >
              {leadingClusterContent}
            </GlassContainer>
          ) : (
            <View
              pointerEvents="box-none"
              style={{ alignItems: "center", flexDirection: "row", flexShrink: 1, gap: 8, minWidth: 0 }}
            >
              {leadingClusterContent}
            </View>
          )}

          <View className="flex-1" pointerEvents="none" />
          {trailing !== undefined ? (
            trailing
          ) : (
            <View pointerEvents="box-none" className="flex-row items-center gap-2">
              {target.kind === "channel" && needsAction ? (
                <ChatGlassIconButton
                  accessibilityLabel={t("mobile.chat.header.actionsNeeded")}
                  fallbackBackground={fallbackBackground}
                  liquidGlassAvailable={liquidGlassAvailable}
                  onPress={() => {
                    void haptics.impact("soft");
                    pushGuarded(
                      {
                        pathname: "/channel-actions/[channelId]",
                        params: { channelId: target.id, serverId: target.serverId },
                      },
                      `sheet:channel-actions:${target.id}`,
                    );
                  }}
                >
                  <TriangleAlert color={String(warning)} size={24} strokeWidth={2.5} />
                </ChatGlassIconButton>
              ) : null}
              {bellShown ? (
                <MenuView
                  colorScheme={isDarkTheme(theme) ? "dark" : "light"}
                  actions={bellActions}
                  onPressAction={({ nativeEvent }) => handleBellAction(nativeEvent.event)}
                >
                  {liquidGlassAvailable ? (
                    <GlassView glassEffectStyle="regular" isInteractive style={bellSurfaceStyle}>
                      {bellIcon}
                    </GlassView>
                  ) : (
                    <View style={bellSurfaceStyle}>{bellIcon}</View>
                  )}
                </MenuView>
              ) : null}
              {browserShown && browserAgent ? (
                <ChatGlassIconButton
                  accessibilityLabel={t("mobile.browser.open")}
                  fallbackBackground={fallbackBackground}
                  liquidGlassAvailable={liquidGlassAvailable}
                  onPress={() => {
                    void haptics.impact("soft");
                    pushGuarded(
                      {
                        pathname: "/browser/[agentId]",
                        params: {
                          agentId: browserAgent.agentId,
                          serverId: target.serverId,
                          ...(browserAgent.tabId ? { tabId: browserAgent.tabId } : {}),
                          ...(browserAgent.agentIds.length > 1 ? { agentIds: browserAgent.agentIds.join(",") } : {}),
                        },
                      },
                      `browser:${browserAgent.agentId}`,
                    );
                  }}
                >
                  <Globe color={iconColor} size={24} strokeWidth={2} />
                </ChatGlassIconButton>
              ) : null}
            </View>
          )}
        </View>
        {activeTicket ? (
          <View className="pl-14 pt-0.5" pointerEvents="box-none">
            <TicketChip ticket={activeTicket} />
          </View>
        ) : null}
      </View>
      <SheetScrollEdgeEffect opaqueTop style={edgeEffectStyle} />
    </>
  );
});

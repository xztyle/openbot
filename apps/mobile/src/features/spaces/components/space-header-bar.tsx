import { canAdministerServer } from "@openbot/contracts/ipc";
import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Layers3 from "lucide-react-native/icons/layers";
import Plus from "lucide-react-native/icons/plus";
import Search from "lucide-react-native/icons/search";
import { type ReactNode, useMemo } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { useChannels } from "@/features/channels/components/use-channels";
import { requestHomeSearch } from "@/features/search/model/home-search-request";
import { useAppDrawer } from "@/features/servers/components/app-drawer-shell";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { SpaceBadge } from "@/features/spaces/components/space-badge";
import { useServerSpaces, useSpaceUnreadSummary } from "@/features/workspace/components/use-workspace-spaces";
import { useIsForkHost, useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { pushGuarded } from "@/shared/lib/app-navigation";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

interface SpaceHeaderBarProps {
  /** Overrides default quick-search behavior (defaults to opening home search on the Chat tab). */
  onSearch?: () => void;
  /** When provided, tapping `+` invokes this directly instead of opening the create menu. */
  onAdd?: () => void;
  /** Accessibility label for the `+` button when `onAdd` is provided. */
  addAccessibilityLabel?: string;
  /** Optional overflow actions rendered in a trailing `MenuView` button. */
  overflowActions?: MenuAction[];
  onOverflowAction?: (actionId: string) => void;
  overflowAccessibilityLabel?: string;
  /** Optional custom trailing content rendered before the overflow button. */
  trailing?: ReactNode;
}

/**
 * Shared top bar for NativeTabs screens: server drawer trigger, Space switcher pill with "elsewhere"
 * unread badge/dot, quick search button, and contextual `+` creation menu.
 */
export function SpaceHeaderBar({
  onSearch,
  onAdd,
  addAccessibilityLabel,
  overflowActions,
  onOverflowAction,
  overflowAccessibilityLabel,
  trailing,
}: SpaceHeaderBarProps) {
  const { t } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const { openDrawer } = useAppDrawer();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const showingCopy = useMobileWorkspaceSelector((current) => current.showingCopy);
  const copySavedAt = useMobileWorkspaceSelector((current) => current.copySavedAt);
  const spaces = useServerSpaces(activeServer.id);
  const unreadSummary = useSpaceUnreadSummary(activeServer.id);
  const channels = useChannels(activeServer.id);
  const [foreground, muted] = useThemeColor(["foreground", "muted"]);
  const iconColor = String(foreground);
  const mutedColor = String(muted);

  const online = showsOnline(activeServer);
  const showQuietStaleDot =
    activeServer.state === "error" ||
    (!online && showingCopy && copySavedAt !== null && Date.now() - copySavedAt >= 5 * 60_000);
  const forkHost = useIsForkHost(activeServer.id);
  const isAdmin = canAdministerServer(activeServer.role);
  const currentSpace = spaces.data.spaces.find((space) => space.id === spaces.currentSpaceId) ?? spaces.data.spaces[0];
  const spaceLabel = spaces.available && currentSpace ? currentSpace.name : activeServer.name;
  const switcherEnabled = spaces.available || (forkHost && isAdmin);

  const createActions = useMemo<MenuAction[]>(() => {
    const actions: MenuAction[] = [{ id: "add-agent", title: t("workspace.sidebar.addAgent"), image: "person.2" }];
    if (channels.supported) {
      actions.push({
        id: "add-channel",
        title: t("workspace.app.menu.createChannel"),
        image: "bubble.left.and.bubble.right",
      });
    }
    if (isAdmin) {
      actions.push({
        id: "add-teammates",
        title: t("workspace.sidebar.addTeammates"),
        image: "person.badge.plus",
      });
    }
    if (forkHost && isAdmin) {
      actions.push({ id: "add-space", title: t("workspace.spaces.create"), image: "folder.badge.plus" });
    }
    return actions;
  }, [channels.supported, forkHost, isAdmin, t]);

  const handleCreateAction = (eventId: string) => {
    void haptics.impact("soft");
    if (eventId === "add-agent") pushGuarded("/add-agent");
    else if (eventId === "add-channel")
      pushGuarded({ pathname: "/add-channel", params: { serverId: activeServer.id } });
    else if (eventId === "add-teammates")
      pushGuarded({ pathname: "/server-settings/invite", params: { serverId: activeServer.id } });
    else if (eventId === "add-space")
      pushGuarded({ pathname: "/space-switcher/edit", params: { serverId: activeServer.id } });
  };

  const handleSearchPress = () => {
    void haptics.impact("soft");
    if (onSearch) {
      onSearch();
      return;
    }
    if (forkHost) {
      pushGuarded({ pathname: "/workspace-search", params: { serverId: activeServer.id } });
      return;
    }
    router.navigate("/(app)/(tabs)/chat");
    requestHomeSearch();
  };

  const handleSpacePress = () => {
    void haptics.impact("soft");
    if (switcherEnabled) {
      pushGuarded("/space-switcher");
    } else {
      openDrawer();
    }
  };

  const elsewhereLabel =
    unreadSummary.elsewhereMentions > 0
      ? t("workspace.spaces.buttonMentions", { name: spaceLabel, count: unreadSummary.elsewhereMentions })
      : unreadSummary.elsewhereUnread
        ? t("workspace.spaces.buttonUnread", { name: spaceLabel })
        : spaceLabel;

  return (
    <View
      className="border-b border-grouped-border/60 bg-background px-3 pb-2.5"
      style={{ paddingTop: insets.top + 8 }}
    >
      <View className="min-h-10 flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.agent.home.openServers")}
            onPress={() => {
              void haptics.impact("soft");
              openDrawer();
            }}
            hitSlop={6}
            className="size-10 items-center justify-center rounded-full bg-control/80"
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
          >
            <Layers3 size={19} color={iconColor} strokeWidth={2} />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={switcherEnabled ? `${t("workspace.phone.switch")}: ${elsewhereLabel}` : spaceLabel}
            onPress={handleSpacePress}
            className="min-w-0 shrink flex-row items-center gap-2 rounded-full bg-control/80 py-1.5 pr-3 pl-1.5"
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            <SpaceBadge
              name={spaceLabel}
              icon={spaces.available ? (currentSpace?.icon ?? null) : null}
              hue={spaces.available ? (currentSpace?.hue ?? null) : null}
              size={26}
            />
            <Typography.Paragraph className="shrink font-semibold" numberOfLines={1} style={typeScale.body}>
              {spaceLabel}
            </Typography.Paragraph>
            {spaces.available && unreadSummary.elsewhereMentions > 0 ? (
              <View className="min-w-5 items-center justify-center rounded-full bg-accent px-1.5 py-0.5">
                <Typography.Paragraph
                  weight="semibold"
                  className="text-accent-foreground"
                  style={{ fontSize: 11, lineHeight: 13 }}
                >
                  {unreadSummary.elsewhereMentions > 99 ? "99+" : String(unreadSummary.elsewhereMentions)}
                </Typography.Paragraph>
              </View>
            ) : spaces.available && unreadSummary.elsewhereUnread ? (
              <View className="size-2 rounded-full bg-accent" />
            ) : null}
            {showQuietStaleDot ? <View className="size-2 rounded-full bg-warning" /> : null}
            <ChevronDown size={15} color={mutedColor} strokeWidth={2.2} />
          </Pressable>
        </View>

        <View className="shrink-0 flex-row items-center gap-1.5">
          {trailing}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("common.search")}
            onPress={handleSearchPress}
            hitSlop={6}
            className="size-10 items-center justify-center rounded-full bg-control/80"
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
          >
            <Search size={18} color={iconColor} strokeWidth={2} />
          </Pressable>

          {onAdd ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={addAccessibilityLabel ?? t("common.add")}
              onPress={() => {
                void haptics.impact("soft");
                onAdd();
              }}
              hitSlop={6}
              className="size-10 items-center justify-center rounded-full bg-control/80"
              style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
            >
              <Plus size={20} color={iconColor} strokeWidth={2.2} />
            </Pressable>
          ) : (
            <MenuView
              colorScheme={isDarkTheme(theme) ? "dark" : "light"}
              actions={createActions}
              onPressAction={({ nativeEvent }) => handleCreateAction(nativeEvent.event)}
            >
              <View
                accessible
                accessibilityRole="button"
                accessibilityLabel={t("workspace.phone.create")}
                className="size-10 items-center justify-center rounded-full bg-control/80"
              >
                <Plus size={20} color={iconColor} strokeWidth={2.2} />
              </View>
            </MenuView>
          )}

          {overflowActions && overflowActions.length > 0 && onOverflowAction ? (
            <MenuView
              colorScheme={isDarkTheme(theme) ? "dark" : "light"}
              actions={overflowActions}
              onPressAction={({ nativeEvent }) => onOverflowAction(nativeEvent.event)}
            >
              <View
                accessible
                accessibilityRole="button"
                accessibilityLabel={overflowAccessibilityLabel ?? t("mobile.agent.home.chatOptions")}
                className="size-10 items-center justify-center rounded-full bg-control/80"
              >
                <Ellipsis size={19} color={iconColor} strokeWidth={2} />
              </View>
            </MenuView>
          ) : null}
        </View>
      </View>
    </View>
  );
}

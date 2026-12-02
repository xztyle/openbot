import { router } from "expo-router";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Moon from "lucide-react-native/icons/moon";
import { useMemo } from "react";
import { Alert, View } from "react-native";
import { useUniwind } from "uniwind";
import type { OwnerAwayHandle } from "@/features/owner-away/model/use-owner-away";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

interface FocusMenuProps {
  serverId: string;
  ownerAway: OwnerAwayHandle;
  /** Compact header icon button (stays icon-only with an active accent indicator). Defaults to `true`. */
  compact?: boolean;
}

/**
 * Native focus & quiet-hours menu button for Today and header chrome.
 * Offers 1 hour focus, until tomorrow, end focus, and quiet hours settings.
 */
export function FocusMenu({ serverId, ownerAway, compact = true }: FocusMenuProps) {
  const { t, format } = useText();
  const { theme } = useUniwind();
  const [foreground, accent] = useThemeColor(["foreground", "accent"]);
  const iconColor = String(foreground);
  const accentColor = String(accent);

  const quiet = ownerAway.state?.quiet ?? null;
  const isFocus = quiet?.kind === "focus";
  const untilLabel = quiet ? format.date(quiet.until, { hour: "numeric", minute: "2-digit" }) : null;
  const label = quiet
    ? t(isFocus ? "workspace.away.focusUntil" : "workspace.away.quietUntil", { time: untilLabel ?? "" })
    : t("workspace.away.focus");

  const actions = useMemo<MenuAction[]>(() => {
    const items: MenuAction[] = [
      { id: "focus-hour", title: t("workspace.away.focusHour"), image: "moon" },
      { id: "focus-tomorrow", title: t("workspace.away.focusTomorrow"), image: "sun.max" },
    ];
    if (isFocus) {
      items.push({ id: "focus-off", title: t("workspace.away.focusOff"), image: "xmark" });
    }
    items.push({ id: "settings", title: t("workspace.away.settings"), image: "gearshape" });
    return items;
  }, [isFocus, t]);

  if (!ownerAway.supported) return null;

  const handleAction = (actionId: string) => {
    void haptics.impact("soft");
    if (actionId === "settings") {
      router.push({ pathname: "/owner-away-settings", params: { serverId } });
      return;
    }
    const run =
      actionId === "focus-hour"
        ? () => ownerAway.focusForMinutes(60)
        : actionId === "focus-tomorrow"
          ? () => ownerAway.focusUntilTomorrow()
          : actionId === "focus-off"
            ? () => ownerAway.endFocus()
            : null;
    if (!run) return;
    void run()
      .then(() => {
        void haptics.notification("success");
      })
      .catch(() => {
        void haptics.notification("error");
        const text = currentText();
        Alert.alert(text.t("workspace.away.focus"), text.t("workspace.away.focusFailed"));
      });
  };

  const showText = !compact;

  return (
    <MenuView
      colorScheme={isDarkTheme(theme) ? "dark" : "light"}
      actions={actions}
      onPressAction={({ nativeEvent }) => handleAction(nativeEvent.event)}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={label}
        className={
          showText
            ? "min-h-10 flex-row items-center gap-1.5 rounded-full bg-control/80 px-3 py-1.5"
            : quiet
              ? "relative size-10 items-center justify-center rounded-full border border-accent/60 bg-accent/15"
              : "size-10 items-center justify-center rounded-full bg-control/80"
        }
      >
        <Moon size={17} color={quiet ? accentColor : iconColor} strokeWidth={2} />
        {!showText && quiet ? <View className="absolute top-1.5 right-1.5 size-2 rounded-full bg-accent" /> : null}
        {showText ? (
          <Typography.Paragraph
            weight="medium"
            numberOfLines={1}
            className={quiet ? "text-accent-text" : "text-foreground"}
            style={typeScale.caption}
          >
            {label}
          </Typography.Paragraph>
        ) : null}
      </View>
    </MenuView>
  );
}

import { Stack } from "expo-router/stack";
import { useThemeColor } from "heroui-native/hooks";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import { Pressable, View } from "react-native";
import { useUniwind } from "uniwind";
import { androidBackOptions } from "@/shared/components/android-header-button";
import { ChromeGlassSheen } from "@/shared/components/chrome-glass-sheen";
import { themeHeaderFontOptions } from "@/shared/lib/app-font";
import { backGuarded, HOME_TAB_ROUTE } from "@/shared/lib/app-navigation";
import { useChromeGlass } from "@/shared/lib/chrome-glass";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

const ICON_RIPPLE = { borderless: true, radius: 20 } as const;

function BusinessRootBackButton() {
  const { t } = useText();
  const foreground = String(useThemeColor("foreground"));
  const glass = useChromeGlass();

  const handlePress = () => {
    void haptics.impact("soft");
    backGuarded(HOME_TAB_ROUTE);
  };

  if (isAndroid) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("common.back")}
        android_ripple={ICON_RIPPLE}
        className="size-12 items-center justify-center rounded-full"
        onPress={handlePress}
      >
        <View className="size-10 items-center justify-center overflow-hidden rounded-full" style={glass}>
          <ChromeGlassSheen />
          <ArrowLeft color={foreground} size={22} strokeWidth={2} />
        </View>
      </Pressable>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("common.back")}
      hitSlop={10}
      className="size-9 items-center justify-center"
      style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
      onPress={handlePress}
    >
      <ChevronLeft color={foreground} size={24} strokeWidth={2.2} />
    </Pressable>
  );
}

export default function BusinessStackLayout() {
  const { t } = useText();
  const { theme } = useUniwind();
  const background = useThemeColor("background");

  return (
    <Stack
      screenOptions={(props) => {
        const isRoot = props.navigation.getState().routes[0]?.key === props.route.key;
        return {
          ...androidBackOptions(props, { glass: true }),
          ...(isRoot ? { headerLeft: () => <BusinessRootBackButton /> } : {}),
          headerBackButtonDisplayMode: "minimal",
          ...themeHeaderFontOptions(theme),
          headerShadowVisible: false,
          headerTransparent: isIOS,
          fullScreenGestureEnabled: true,
          contentStyle: { backgroundColor: background },
        };
      }}
    >
      <Stack.Screen name="money" dangerouslySingular options={{ title: t("workspace.view.money") }} />
      <Stack.Screen name="loops" dangerouslySingular options={{ title: t("workspace.view.loops") }} />
      <Stack.Screen name="fleet" dangerouslySingular options={{ title: t("workspace.view.fleet") }} />
      <Stack.Screen name="org" dangerouslySingular options={{ title: t("workspace.view.org") }} />
      <Stack.Screen name="reviews" dangerouslySingular options={{ title: t("efficiency.view.weekly") }} />
      <Stack.Screen name="knowledge" dangerouslySingular options={{ title: t("workspace.knowledge.title") }} />
      <Stack.Screen name="artifacts" dangerouslySingular options={{ title: t("workspace.view.artifacts") }} />
      <Stack.Screen name="between-agents" dangerouslySingular options={{ title: t("workspace.view.agents") }} />
      <Stack.Screen name="portfolio" dangerouslySingular options={{ title: t("portfolio.title") }} />
      <Stack.Screen name="trust" dangerouslySingular options={{ title: t("trust.title") }} />
      <Stack.Screen name="untrusted" dangerouslySingular options={{ title: t("agentSettings.trust.restricted") }} />
      <Stack.Screen name="workflows" dangerouslySingular options={{ title: t("workflow.canvas.switcher.label") }} />
      <Stack.Screen name="secrets" dangerouslySingular options={{ title: t("workspace.view.secrets") }} />
      <Stack.Screen name="wallet" dangerouslySingular options={{ title: t("workspace.view.wallet") }} />
      <Stack.Screen name="mail" dangerouslySingular options={{ title: t("workspace.view.mail") }} />
      <Stack.Screen name="mail-thread" options={{ title: t("workspace.view.mail") }} />
    </Stack>
  );
}

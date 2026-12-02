import { router } from "expo-router";
import { Stack } from "expo-router/stack";
import { useThemeColor } from "heroui-native/hooks";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import { Pressable, View } from "react-native";
import { androidBackOptions } from "@/shared/components/android-header-button";
import { ChromeGlassSheen } from "@/shared/components/chrome-glass-sheen";
import { headerFontOptions } from "@/shared/lib/app-font";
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
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(app)/(tabs)/chat");
    }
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
  const background = useThemeColor("background");

  return (
    <Stack
      screenOptions={(props) => {
        const isRoot = props.navigation.getState().routes[0]?.key === props.route.key;
        return {
          ...androidBackOptions(props, { glass: true }),
          ...(isRoot ? { headerLeft: () => <BusinessRootBackButton /> } : {}),
          headerBackButtonDisplayMode: "minimal",
          ...headerFontOptions,
          headerShadowVisible: false,
          headerTransparent: isIOS,
          contentStyle: { backgroundColor: background },
        };
      }}
    >
      <Stack.Screen name="money" options={{ title: t("workspace.view.money") }} />
      <Stack.Screen name="loops" options={{ title: t("workspace.view.loops") }} />
      <Stack.Screen name="fleet" options={{ title: t("workspace.view.fleet") }} />
      <Stack.Screen name="org" options={{ title: t("workspace.view.org") }} />
      <Stack.Screen name="reviews" options={{ title: t("efficiency.view.weekly") }} />
      <Stack.Screen name="knowledge" options={{ title: t("workspace.knowledge.title") }} />
      <Stack.Screen name="artifacts" options={{ title: t("workspace.view.artifacts") }} />
      <Stack.Screen name="between-agents" options={{ title: t("workspace.view.agents") }} />
      <Stack.Screen name="portfolio" options={{ title: t("portfolio.title") }} />
      <Stack.Screen name="trust" options={{ title: t("trust.title") }} />
      <Stack.Screen name="untrusted" options={{ title: t("agentSettings.trust.restricted") }} />
      <Stack.Screen name="workflows" options={{ title: t("workflow.canvas.switcher.label") }} />
      <Stack.Screen name="secrets" options={{ title: t("workspace.view.secrets") }} />
    </Stack>
  );
}

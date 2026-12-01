import { Stack } from "expo-router/stack";
import { useThemeColor } from "heroui-native/hooks";
import { androidBackOptions } from "@/shared/components/android-header-button";
import { headerFontOptions } from "@/shared/lib/app-font";
import { isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

export default function BusinessStackLayout() {
  const { t } = useText();
  const background = useThemeColor("background");

  return (
    <Stack
      screenOptions={(props) => ({
        ...androidBackOptions(props, { glass: true }),
        headerBackButtonDisplayMode: "minimal",
        ...headerFontOptions,
        headerShadowVisible: false,
        headerTransparent: isIOS,
        contentStyle: { backgroundColor: background },
      })}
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

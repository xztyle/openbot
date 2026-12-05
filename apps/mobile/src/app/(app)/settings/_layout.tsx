import { Stack } from "expo-router/stack";
import { useCSSVariable } from "uniwind";
import { androidBackOptions } from "@/shared/components/android-header-button";
import { headerFontOptions } from "@/shared/lib/app-font";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { sheetBackHaptics } from "@/shared/lib/sheet-back-haptics";
import { sheetHeaderInsetOptions } from "@/shared/lib/sheet-header";
import { useText } from "@/shared/lib/text";

export const unstable_settings = { anchor: "index" };

export default function SettingsLayout() {
  const { t } = useText();
  const background = String(useCSSVariable("--openbot-bg-sheet"));
  return (
    <Stack
      screenListeners={sheetBackHaptics}
      screenOptions={(props) => ({
        ...androidBackOptions(props),
        ...sheetHeaderInsetOptions,
        presentation: "card",
        headerBackButtonDisplayMode: "minimal",
        ...headerFontOptions,
        headerShadowVisible: false,
        headerTransparent: isIOS,
        headerStyle: { backgroundColor: isIOS ? "transparent" : background },
        headerBlurEffect: "none",
        scrollEdgeEffects: { top: "hidden", bottom: "soft" },
        contentStyle: { backgroundColor: background },
      })}
    >
      <Stack.Screen name="index" options={{ title: t("mobile.app.route.settings") }} />
      <Stack.Screen name="profile" options={{ title: t("mobile.app.route.profile") }} />
      <Stack.Screen name="appearance" options={{ title: t("mobile.settings.appearance.title") }} />
      <Stack.Screen name="animations" options={{ title: t("mobile.settings.animations.title") }} />
      <Stack.Screen name="language" options={{ title: t("mobile.settings.language.title") }} />
      <Stack.Screen name="voice" options={{ title: t("mobile.settings.voice.title") }} />
      <Stack.Screen name="voice-models" options={{ title: t("mobile.settings.voice.recognition.title") }} />
      <Stack.Screen name="voice-languages" options={{ title: t("mobile.settings.voice.languages.title") }} />
      <Stack.Screen name="voice-choice" options={{ title: t("mobile.settings.voice.voice") }} />
      <Stack.Screen name="elevenlabs" options={{ title: t("mobile.settings.voice.elevenLabs.title") }} />
      <Stack.Screen name="groq" options={{ title: t("mobile.settings.voice.groq.title") }} />
      <Stack.Screen name="voice-model-setup" options={{ title: t("mobile.settings.voice.title") }} />
      <Stack.Screen name="voice-profile" options={{ title: t("mobile.settings.voice.profile.title") }} />
      <Stack.Screen
        name="voice-carplay"
        options={{
          title: t(isAndroid ? "mobile.settings.voice.carPlay.androidTitle" : "mobile.settings.voice.carPlay.title"),
        }}
      />
      <Stack.Screen name="elevenlabs-key" options={{ title: t("mobile.settings.voice.elevenLabs.key") }} />
      <Stack.Screen name="voice-server" options={{ title: t("mobile.settings.voice.server.title") }} />
      <Stack.Screen name="shortcuts" options={{ title: t("mobile.settings.shortcuts.title") }} />
      <Stack.Screen name="shortcut-agent" options={{ title: t("mobile.settings.shortcuts.agent") }} />
      <Stack.Screen name="haptics" options={{ title: t("mobile.settings.feedback.haptics") }} />
      <Stack.Screen name="notifications" options={{ title: t("mobile.settings.notifications.title") }} />
      <Stack.Screen name="notification-exception" options={{ title: t("mobile.settings.notifications.title") }} />
      <Stack.Screen name="notification-sound" options={{ title: t("mobile.settings.notifications.sound") }} />
      <Stack.Screen name="privacy" options={{ title: t("mobile.settings.privacy.title") }} />
      <Stack.Screen name="app-lock" options={{ title: t("mobile.appLock.title") }} />
      <Stack.Screen name="app-lock-pin" options={{ title: t("mobile.appLock.pinSetup.title") }} />
      <Stack.Screen name="sessions" options={{ title: t("mobile.app.route.accountSessions") }} />
      <Stack.Screen name="about" options={{ title: t("mobile.app.route.about") }} />
      <Stack.Screen name="support" options={{ title: t("mobile.app.route.support") }} />
      <Stack.Screen name="hidden-chats" options={{ title: t("mobile.app.route.hiddenChats") }} />
      <Stack.Screen name="crop-photo" options={{ title: t("mobile.app.route.cropPhoto") }} />
    </Stack>
  );
}

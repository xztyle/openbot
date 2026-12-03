import { ATELIER_SYMBOL_PALETTE, atelierSymbolSvg } from "@openbot/brand/atelier-symbol-paths";
import type { Brand } from "@openbot/brand/faces";
import { useMemo } from "react";
import { Pressable } from "react-native";
import Animated from "react-native-reanimated";
import { SvgXml } from "react-native-svg";
import { useUniwind } from "uniwind";

import { type AppLogoAnimation, useAppLogoMotion } from "@/features/auth/components/use-app-logo-motion";
import { atelierBrandFromTheme, isDarkTheme } from "@/features/settings/model/appearance";
import { useText } from "@/shared/lib/text";

export interface AppLogoProps {
  animation?: AppLogoAnimation;
  interactive?: boolean;
  size?: number;
  /** Optional workspace brand override; defaults to the active Uniwind Atelier theme (`craft`). */
  theme?: Brand;
}

const DEFAULT_LOGO_SIZE = 64;

export function AppLogo({ animation = "none", interactive = false, size = DEFAULT_LOGO_SIZE, theme }: AppLogoProps) {
  const { t } = useText();
  const { theme: uniwindTheme } = useUniwind();
  const brand = theme ?? atelierBrandFromTheme(uniwindTheme);
  const dark = isDarkTheme(uniwindTheme);
  const colors = ATELIER_SYMBOL_PALETTE[brand][dark ? "dark" : "light"];
  const xml = useMemo(() => atelierSymbolSvg(brand, colors), [brand, colors]);
  const { handlePressIn, logoAnimatedStyle } = useAppLogoMotion({ animation });

  const logo = (
    <Animated.View
      style={[{ height: size, width: size }, logoAnimatedStyle]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <SvgXml xml={xml} width={size} height={size} accessibilityElementsHidden accessible={false} />
    </Animated.View>
  );

  if (!interactive) return logo;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("mobile.auth.logo.animate")}
      accessibilityHint={t("mobile.auth.logo.animateHint")}
      onPressIn={handlePressIn}
      pressRetentionOffset={12}
    >
      {logo}
    </Pressable>
  );
}

import type { WorkspaceTheme } from "@openbot/contracts/ipc";
import type { DefaultTheme } from "expo-router/react-navigation";
import { isIOS } from "@/shared/lib/platform";

/**
 * The app font, as on desktop and web. The expo-font plugin in app.json embeds it as one family, so
 * `fontWeight` picks the face. A build without the files falls back to the system font.
 */
export const APP_FONT = "Inter";

export type AtelierThemeFontKey = "default" | WorkspaceTheme;

export interface AtelierThemeFontSet {
  display: string;
  ui: string;
  mono: string;
  displayWeight: "600" | "700" | "800";
  largeTitleWeight: "700" | "800";
}

const NATIVE_SERIF_FONT = isIOS ? "Georgia" : "serif";
const NATIVE_MONO_FONT = isIOS ? "Menlo" : "monospace";

/**
 * Per-theme native typography bindings. Uses bundled Inter plus native platform serif and monospace
 * faces so each Atelier theme has distinct typography without downloading external font binaries.
 */
export const ATELIER_THEME_FONTS = {
  default: {
    display: APP_FONT,
    ui: APP_FONT,
    mono: NATIVE_MONO_FONT,
    displayWeight: "600",
    largeTitleWeight: "700",
  },
  craft: {
    display: NATIVE_SERIF_FONT,
    ui: APP_FONT,
    mono: NATIVE_MONO_FONT,
    displayWeight: "600",
    largeTitleWeight: "700",
  },
  modern: {
    display: APP_FONT,
    ui: APP_FONT,
    mono: NATIVE_MONO_FONT,
    displayWeight: "600",
    largeTitleWeight: "700",
  },
  riso: {
    display: APP_FONT,
    ui: APP_FONT,
    mono: NATIVE_MONO_FONT,
    displayWeight: "800",
    largeTitleWeight: "800",
  },
} as const satisfies Record<AtelierThemeFontKey, AtelierThemeFontSet>;

/** Extracts the Atelier theme family key from a Uniwind theme name such as `craft-dark`. */
export function atelierThemeFontKey(theme: string): AtelierThemeFontKey {
  if (theme.startsWith("craft-")) return "craft";
  if (theme.startsWith("modern-")) return "modern";
  if (theme.startsWith("riso-")) return "riso";
  return "default";
}

/**
 * React Navigation fonts with the weights of its default theme. Native header titles, back titles and
 * toolbar labels read them.
 */
export const navigationFonts = {
  regular: { fontFamily: APP_FONT, fontWeight: "400" },
  medium: { fontFamily: APP_FONT, fontWeight: "500" },
  bold: { fontFamily: APP_FONT, fontWeight: "600" },
  heavy: { fontFamily: APP_FONT, fontWeight: "700" },
} as const satisfies typeof DefaultTheme.fonts;

/** React Navigation font set for the active Uniwind theme. */
export function themeNavigationFonts(theme: string): typeof DefaultTheme.fonts {
  const fonts = ATELIER_THEME_FONTS[atelierThemeFontKey(theme)];
  return {
    regular: { fontFamily: fonts.ui, fontWeight: "400" },
    medium: { fontFamily: fonts.ui, fontWeight: "500" },
    bold: { fontFamily: fonts.display, fontWeight: fonts.displayWeight },
    heavy: { fontFamily: fonts.display, fontWeight: fonts.largeTitleWeight },
  };
}

/**
 * The header title font on iOS. Expo Router 58 gives Liquid Glass headers the system font and does not
 * read `navigationFonts`, so a screen that sets `headerTitleStyle` adds this font. Android headers
 * still read the theme fonts.
 */
export const headerTitleFont = isIOS ? navigationFonts.bold : {};

/** Stack `screenOptions` that keep the app font in iOS headers, with the weights of `navigationFonts`. */
export const headerFontOptions = isIOS
  ? {
      headerTitleStyle: headerTitleFont,
      headerLargeTitleStyle: navigationFonts.heavy,
      headerBackTitleStyle: { fontFamily: APP_FONT },
    }
  : {};

/** Theme-aware Stack `screenOptions` for iOS headers (display serif for Craft, heavy for Riso, Inter for Modern/default). */
export function themeHeaderFontOptions(theme: string) {
  if (!isIOS) return {};
  const fonts = ATELIER_THEME_FONTS[atelierThemeFontKey(theme)];
  return {
    headerTitleStyle: { fontFamily: fonts.display, fontWeight: fonts.displayWeight },
    headerLargeTitleStyle: { fontFamily: fonts.display, fontWeight: fonts.largeTitleWeight },
    headerBackTitleStyle: { fontFamily: fonts.ui },
  };
}

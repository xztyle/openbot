import type { Brand } from "@openbot/brand/faces";
import type { WorkspaceTheme } from "@openbot/contracts/ipc";
import * as SecureStore from "expo-secure-store";
import { Appearance as RNAppearance } from "react-native";
import { Uniwind } from "uniwind";
import { create } from "zustand";

export type Appearance = "system" | "light" | "dark";
export type AtelierThemeId = WorkspaceTheme;
export type NativeThemeName =
  | "system"
  | "light"
  | "dark"
  | "craft-light"
  | "craft-dark"
  | "modern-light"
  | "modern-dark"
  | "riso-light"
  | "riso-dark";

export const DEFAULT_ATELIER_THEME: AtelierThemeId = "craft";

const key = "openbot.mobile.appearance.v1";

export const useAppearance = create<{
  value: Appearance;
  workspaceTheme: AtelierThemeId | null;
  ready: boolean;
  saving: boolean;
}>(() => ({
  value: "system",
  workspaceTheme: DEFAULT_ATELIER_THEME,
  ready: false,
  saving: false,
}));

/** Returns true for the dark theme and every Atelier dark variant (`*-dark`). */
export function isDarkTheme(theme: string): boolean {
  return theme === "dark" || theme.endsWith("-dark");
}

/** Extracts the active Atelier workspace brand from a Uniwind theme name, defaulting to `"craft"`. */
export function atelierBrandFromTheme(themeName: string): Brand {
  if (themeName.startsWith("modern-")) return "modern";
  if (themeName.startsWith("riso-")) return "riso";
  return DEFAULT_ATELIER_THEME;
}

/**
 * Resolves the Uniwind theme name from the user's light/dark preference, the device color scheme,
 * and the active server's Atelier workspace theme (defaulting to Craft Studio before connect).
 */
export function resolveNativeThemeName(
  schemePreference: Appearance,
  systemScheme: "light" | "dark" | null | undefined,
  workspaceTheme: AtelierThemeId | null,
): NativeThemeName {
  const brand = workspaceTheme ?? DEFAULT_ATELIER_THEME;
  const effective = schemePreference === "system" ? (systemScheme === "dark" ? "dark" : "light") : schemePreference;
  return `${brand}-${effective}`;
}

function normalizeSystemScheme(scheme: string | null | undefined): "light" | "dark" | null {
  return scheme === "light" || scheme === "dark" ? scheme : null;
}

function applyResolvedTheme(
  schemePreference: Appearance,
  workspaceTheme: AtelierThemeId | null,
  systemScheme?: string | null,
): void {
  const effectiveSystem = normalizeSystemScheme(systemScheme ?? RNAppearance.getColorScheme());
  Uniwind.setTheme(resolveNativeThemeName(schemePreference, effectiveSystem, workspaceTheme));
}

let systemSchemeListenerInstalled = false;

function ensureSystemSchemeListener(): void {
  if (systemSchemeListenerInstalled || typeof RNAppearance?.addChangeListener !== "function") return;
  systemSchemeListenerInstalled = true;
  RNAppearance.addChangeListener(({ colorScheme }) => {
    const { value, workspaceTheme } = useAppearance.getState();
    if (value !== "system") return;
    applyResolvedTheme(value, workspaceTheme, colorScheme);
  });
}

export function setWorkspaceTheme(workspaceTheme: AtelierThemeId | null): void {
  ensureSystemSchemeListener();
  const next = workspaceTheme ?? DEFAULT_ATELIER_THEME;
  const current = useAppearance.getState();
  if (current.workspaceTheme === next) return;
  useAppearance.setState({ workspaceTheme: next });
  applyResolvedTheme(current.value, next);
}

export function hydrateAppearanceSync(): boolean {
  if (useAppearance.getState().ready) return true;
  ensureSystemSchemeListener();
  try {
    const stored = SecureStore.getItem(key);
    const value = stored === "light" || stored === "dark" ? stored : "system";
    useAppearance.setState({ value, ready: true });
    applyResolvedTheme(value, useAppearance.getState().workspaceTheme);
    return true;
  } catch {
    return false;
  }
}

export async function loadAppearance(): Promise<void> {
  if (useAppearance.getState().ready) return;
  ensureSystemSchemeListener();
  try {
    const stored = await SecureStore.getItemAsync(key);
    const value = stored === "light" || stored === "dark" ? stored : "system";
    useAppearance.setState({ value });
    applyResolvedTheme(value, useAppearance.getState().workspaceTheme);
  } finally {
    useAppearance.setState({ ready: true });
  }
}

export async function saveAppearance(value: Appearance): Promise<void> {
  const previous = useAppearance.getState();
  if (!previous.ready || previous.saving) return;
  ensureSystemSchemeListener();
  // Apply immediately so the native picker and theme switch without snapping back during persistence.
  useAppearance.setState({ value, saving: true });
  applyResolvedTheme(value, previous.workspaceTheme);
  try {
    await SecureStore.setItemAsync(key, value);
  } catch (error) {
    useAppearance.setState({ value: previous.value });
    applyResolvedTheme(previous.value, useAppearance.getState().workspaceTheme);
    throw error;
  } finally {
    useAppearance.setState({ saving: false });
  }
}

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

const key = "openbot.mobile.appearance.v1";

export const useAppearance = create<{
  value: Appearance;
  workspaceTheme: AtelierThemeId | null;
  ready: boolean;
  saving: boolean;
}>(() => ({
  value: "system",
  workspaceTheme: null,
  ready: false,
  saving: false,
}));

/** Returns true for the classic dark theme and every Atelier dark variant (`*-dark`). */
export function isDarkTheme(theme: string): boolean {
  return theme === "dark" || theme.endsWith("-dark");
}

/**
 * Resolves the Uniwind theme name from the user's light/dark preference, the device color scheme,
 * and the active server's Atelier workspace theme (`null` on classic hosts).
 */
export function resolveNativeThemeName(
  schemePreference: Appearance,
  systemScheme: "light" | "dark" | null | undefined,
  workspaceTheme: AtelierThemeId | null,
): NativeThemeName {
  if (workspaceTheme === null) return schemePreference;
  const effective = schemePreference === "system" ? (systemScheme === "dark" ? "dark" : "light") : schemePreference;
  return `${workspaceTheme}-${effective}`;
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
    if (value !== "system" || workspaceTheme === null) return;
    applyResolvedTheme(value, workspaceTheme, colorScheme);
  });
}

export function setWorkspaceTheme(workspaceTheme: AtelierThemeId | null): void {
  ensureSystemSchemeListener();
  const current = useAppearance.getState();
  if (current.workspaceTheme === workspaceTheme) return;
  useAppearance.setState({ workspaceTheme });
  applyResolvedTheme(current.value, workspaceTheme);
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
  if (!useAppearance.getState().ready || useAppearance.getState().saving) return;
  ensureSystemSchemeListener();
  useAppearance.setState({ saving: true });
  try {
    await SecureStore.setItemAsync(key, value);
    useAppearance.setState({ value });
    applyResolvedTheme(value, useAppearance.getState().workspaceTheme);
  } finally {
    useAppearance.setState({ saving: false });
  }
}

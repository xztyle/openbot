import { focusManager, QueryClient } from "@tanstack/react-query";
import { AppState, type AppStateStatus, Platform } from "react-native";

let focusManagerInstalled = false;

/** Wires TanStack Query focus state to React Native AppState so backgrounding pauses refetch intervals. */
export function installQueryFocusManager(): void {
  if (focusManagerInstalled || Platform.OS === "web") return;
  focusManagerInstalled = true;
  focusManager.setEventListener((setFocused) => {
    const apply = (status: AppStateStatus) => {
      setFocused(status === "active");
    };
    setFocused(AppState.currentState === "active");
    const subscription = AppState.addEventListener("change", apply);
    return () => subscription.remove();
  });
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 2,
      staleTime: 30_000,
    },
    mutations: {
      retry: 0,
    },
  },
});

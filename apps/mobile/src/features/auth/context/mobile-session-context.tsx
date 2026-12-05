import { createRemoteAccountRefresh, runTeamEffect } from "@openbot/team-client";
import { Effect } from "effect";
import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import { mobileAnalytics } from "@/features/analytics/mobile-analytics";
import { loadAnalyticsPreference } from "@/features/analytics/preference";
import { forgetAppLockAndSignOut } from "@/features/app-lock/model/app-lock";
import {
  logoutMobileSession,
  type MobileProfileChange,
  type MobileSession,
  MobileSessionExpiredError,
  readMobileSession,
  readMobileSessionSync,
  registerMobileSessionExpiredHandler,
  retryMobileSessionRevocations,
  updateMobileProfile,
  validateMobileSession,
} from "@/features/auth/api/mobile-auth";
import { cancelNeedsYouReminders } from "@/features/needs-you/model/needs-you-reminders";
import { clearPushNotificationInbox } from "@/features/push-notifications/push-notification-inbox";
import { deleteAgentAvatars } from "@/features/workspace/model/agent-avatar-cache";
import { clearCachedDirectUrls, clearCachedSignalUrls } from "@/features/workspace/model/native-webrtc";
import { type QueryScope, queryKeys } from "@/features/workspace/model/query-keys";
import { clearMobileWorkspaceCopy } from "@/features/workspace/model/workspace-copy";
import { queryClient } from "@/shared/lib/query-client";
import { untilForeground } from "@/shared/lib/until-foreground";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

import { resolveSessionValidation } from "./session-validation";

interface MobileSessionContextValue {
  loading: boolean;
  session: MobileSession | null;
  sessionScope: number;
  refreshProfile: () => Promise<void>;
  handleSessionError: (error: unknown, initiatingSession: MobileSession) => void;
  connect: (session: MobileSession) => void;
  signOut: () => Promise<void>;
  updateProfile: (change: MobileProfileChange) => Promise<void>;
}

const MobileSessionContext = createContext<MobileSessionContextValue | null>(null);

export function MobileSessionProvider({ children }: PropsWithChildren) {
  const [initialRead] = useState(() => readMobileSessionSync());
  const [sessionState, setSessionState] = useState<MobileSession | null | undefined>(() =>
    initialRead.resolved ? initialRead.session : undefined,
  );
  const sessionRef = useRef<MobileSession | null>(initialRead.resolved ? initialRead.session : null);
  const sessionScope = useRef(0);
  const foreground = useAppForeground();
  const foregroundRef = useRef(foreground);
  foregroundRef.current = foreground;
  const validation = useRef<ReturnType<typeof createRemoteAccountRefresh> | null>(null);
  const refreshProfileRef = useRef<() => Promise<void>>(async () => undefined);
  const refreshProfile = useCallback(() => refreshProfileRef.current(), []);

  useEffect(() => {
    if (initialRead.resolved && initialRead.session) {
      mobileAnalytics.setUser(initialRead.session.user);
    }
  }, [initialRead]);

  const applySession = useCallback((session: MobileSession | null, localCleanupDone: boolean) => {
    if (sessionRef.current?.sessionToken !== session?.sessionToken || sessionRef.current?.apiUrl !== session?.apiUrl) {
      sessionScope.current += 1;
      queryClient.removeQueries({ queryKey: queryKeys.accountSessions() });
      // The hosted server plans keep the last answer for the life of the app; a new session drops it.
      queryClient.removeQueries({ queryKey: queryKeys.hostedServerPlans() });
    }
    mobileAnalytics.setUser(session?.user ?? null);
    // A signed-out phone shows no workspace of the last account at the next start.
    if (session === null && sessionRef.current !== null) {
      clearMobileWorkspaceCopy(null);
      clearPushNotificationInbox();
      clearCachedSignalUrls();
      clearCachedDirectUrls();
      if (!localCleanupDone) {
        // Clear App Lock PIN/config, cached avatars, and reminders on remote 401 expiration too.
        void forgetAppLockAndSignOut(async () => undefined).catch(() => undefined);
        deleteAgentAvatars();
        void cancelNeedsYouReminders().catch(() => undefined);
      }
    }
    sessionRef.current = session;
    setSessionState(session);
  }, []);

  const setCurrentSession = useCallback(
    (session: MobileSession | null) => applySession(session, false),
    [applySession],
  );

  const handleSessionError = useCallback(
    (error: unknown, initiatingSession: MobileSession) => {
      if (
        error instanceof MobileSessionExpiredError &&
        sessionRef.current?.sessionToken === initiatingSession.sessionToken &&
        sessionRef.current?.apiUrl === initiatingSession.apiUrl
      )
        setCurrentSession(null);
    },
    [setCurrentSession],
  );

  useEffect(
    () =>
      registerMobileSessionExpiredHandler((expiredSession) => {
        if (
          sessionRef.current?.sessionToken === expiredSession.sessionToken &&
          sessionRef.current?.apiUrl === expiredSession.apiUrl
        ) {
          setCurrentSession(null);
        }
      }),
    [setCurrentSession],
  );

  useEffect(() => {
    let active = true;
    const scope = sessionScope.current;
    void untilForeground().then(loadAnalyticsPreference);
    if (initialRead.resolved) return () => undefined;
    let resolved = false;
    let inFlight = false;
    let retryQueued = false;
    // A start in the background or before Keychain unlock can fail to read the stored session.
    // Keep sessionState undefined (loading) and retry on each transition to "active" until a read succeeds.
    const attemptRead = () => {
      if (!active || resolved || scope !== sessionScope.current) return;
      if (inFlight) {
        retryQueued = true;
        return;
      }
      inFlight = true;
      void readMobileSession()
        .then((stored) => {
          resolved = true;
          subscription.remove();
          if (active && scope === sessionScope.current) setCurrentSession(stored);
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
          if (retryQueued && active && !resolved && scope === sessionScope.current) {
            retryQueued = false;
            attemptRead();
          }
        });
    };
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") attemptRead();
    });
    attemptRead();
    return () => {
      active = false;
      subscription.remove();
    };
  }, [initialRead.resolved, setCurrentSession]);

  const credentialToken = sessionState?.sessionToken;
  const credentialApiUrl = sessionState?.apiUrl;
  useEffect(() => {
    if (!credentialToken || !credentialApiUrl) return;
    let active = true;
    const controller = createRemoteAccountRefresh(() =>
      Effect.tryPromise(async () => {
        const current = sessionRef.current;
        if (!current) return;
        await validateMobileSession(current, (validated) => {
          if (!active) return;
          const next = resolveSessionValidation(sessionRef.current, current, validated);
          if (next !== sessionRef.current) setCurrentSession(next);
        });
      }),
    );
    validation.current = controller;
    refreshProfileRef.current = () => {
      controller.invalidate();
      return runTeamEffect(controller.refresh()).catch(() => undefined);
    };
    controller.setActive(foregroundRef.current);
    return () => {
      active = false;
      controller.dispose();
      validation.current = null;
      refreshProfileRef.current = async () => undefined;
    };
  }, [credentialToken, credentialApiUrl, setCurrentSession]);

  useEffect(() => {
    validation.current?.setActive(foreground);
    if (foreground) void retryMobileSessionRevocations();
  }, [foreground]);

  const signOut = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    await mobileAnalytics.operation("account_sign_out", {}, () => logoutMobileSession(current));
    // Clear App Lock PIN and config so the next account on this device does not inherit the old lock.
    await forgetAppLockAndSignOut(async () => undefined);
    deleteAgentAvatars();
    // A signed-out phone has no Needs you items: their reminders go with the session.
    void cancelNeedsYouReminders().catch(() => undefined);
    if (sessionRef.current?.sessionToken === current.sessionToken && sessionRef.current?.apiUrl === current.apiUrl) {
      applySession(null, true);
    }
  }, [applySession]);

  const updateProfile = useCallback(
    async (change: MobileProfileChange) => {
      const current = sessionRef.current;
      if (!current) throw new MobileSessionExpiredError();
      try {
        await updateMobileProfile(current, change, (updated) => {
          const next = resolveSessionValidation(sessionRef.current, current, updated);
          if (next !== sessionRef.current) setCurrentSession(next);
        });
      } catch (error) {
        handleSessionError(error, current);
        throw error;
      }
    },
    [handleSessionError, setCurrentSession],
  );

  const value = useMemo<MobileSessionContextValue>(
    () => ({
      loading: sessionState === undefined,
      session: sessionState ?? null,
      sessionScope: sessionScope.current,
      refreshProfile,
      handleSessionError,
      connect: setCurrentSession,
      signOut,
      updateProfile,
    }),
    [sessionState, setCurrentSession, signOut, updateProfile, handleSessionError, refreshProfile],
  );

  return <MobileSessionContext.Provider value={value}>{children}</MobileSessionContext.Provider>;
}

export function useMobileSession(): MobileSessionContextValue {
  const value = useContext(MobileSessionContext);
  if (!value) throw new Error("useMobileSession must be used within MobileSessionProvider.");
  return value;
}

/** The account part of the query keys (`queryKeys`). */
export function useQueryScope(): QueryScope {
  const { session, sessionScope } = useMobileSession();
  const apiUrl = session?.apiUrl;
  const userId = session?.user.id;
  return useMemo<QueryScope>(() => [apiUrl, userId, sessionScope], [apiUrl, userId, sessionScope]);
}

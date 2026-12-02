import { type McpServerConfig, type McpSignInState, relayCallbackQuery } from "@openbot/contracts/ipc";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Blocks from "lucide-react-native/icons/blocks";
import Check from "lucide-react-native/icons/check";
import Lock from "lucide-react-native/icons/lock";
import { useEffect, useRef, useState } from "react";
import { Linking, TextInput, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { relayPage } from "@/features/servers/model/provider-admin";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { haptics } from "@/shared/lib/haptics";
import { selectionColorProps } from "@/shared/lib/selection-color";
import { useText } from "@/shared/lib/text";

const RELAY_POLL_MS = 1_000;

type RelayState =
  | { phase: "idle" }
  | { phase: "waiting"; flowId: string }
  | { phase: "signIn"; flowId: string; url: string; state: string | null; paste: boolean };

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, RELAY_POLL_MS));

function serverAddress(config: McpServerConfig): string {
  if (config.transport !== "http") return config.command;
  try {
    const parsed = new URL(config.url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return config.url;
  }
}

/**
 * An MCP server an agent saved that waits for the user's sign-in. Sign in runs the relayed OAuth
 * flow when the host advertises `sign-in-relay-v1` (or opens the MCP server page / shows desktop
 * guidance otherwise); Continue tells the agent to test the server again.
 */
export function McpSignInChatCard({
  mcpServerId,
  serverId,
  canSend,
  onSendMessage,
}: {
  mcpServerId: string;
  serverId: string;
  canSend: boolean;
  onSendMessage?: (text: string) => void;
}) {
  const { t, sourceText, errorMessage } = useText();
  const canManage = useMobileWorkspaceSelector((workspace) => workspace.canManageMcpServers(serverId));
  const canRelay = useMobileWorkspaceSelector((workspace) => workspace.canRelayMcpSignIn(serverId));
  const { listMcpServers, listMcpSignIns, mcpSignInRelay } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const [foreground, muted] = useThemeColor(["foreground", "muted"]);
  const [successText] = useCSSVariable(["--openbot-success-text"]);
  const listKey = queryKeys.mcpServers(queryScope, serverId);
  const signInsKey = queryKeys.mcpSignIns(queryScope, serverId);
  const list = useQuery({
    queryKey: listKey,
    enabled: canManage,
    retry: false,
    queryFn: () => listMcpServers(serverId),
  });
  const signIns = useQuery({
    queryKey: signInsKey,
    enabled: canManage,
    retry: false,
    queryFn: () => listMcpSignIns(serverId).catch((): McpSignInState[] => []),
  });

  const [sent, setSent] = useState(false);
  const [relayedSignedIn, setRelayedSignedIn] = useState(false);
  const [starting, setStarting] = useState(false);
  const [submittingPaste, setSubmittingPaste] = useState(false);
  const [relayState, setRelayState] = useState<RelayState>({ phase: "idle" });
  const [pasteAddress, setPasteAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const activeFlow = useRef<string | null>(null);
  const busyRef = useRef(false);
  const cancelledStartRef = useRef(false);
  const pasteBusyRef = useRef(false);
  const sentRef = useRef(false);
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
      const flowId = activeFlow.current;
      if (flowId)
        void mcpSignInRelay(serverId)
          .cancel(flowId)
          .catch(() => undefined);
    },
    [mcpSignInRelay, serverId],
  );

  if (!canManage) {
    return (
      <View
        className="w-full max-w-[88%] self-start gap-2 rounded-[26px] bg-control/60 px-4 py-3"
        style={{ borderCurve: "continuous" }}
      >
        <View className="flex-row items-center gap-2">
          <Blocks color={String(muted)} size={16} strokeWidth={2} />
          <Typography.Paragraph weight="semibold" className="min-w-0 flex-1">
            {t("mobile.chat.marker.mcpSignIn")}
          </Typography.Paragraph>
        </View>
        <View className="flex-row items-start gap-1.5">
          <Lock color={String(muted)} size={13} strokeWidth={2} style={{ marginTop: 2 }} />
          <Typography.Paragraph type="body-xs" className="min-w-0 flex-1 text-text-secondary">
            {t("mobile.chat.mcpSignIn.unavailableGeneric")}
          </Typography.Paragraph>
        </View>
      </View>
    );
  }

  const config = list.data?.find((candidate) => candidate.id === mcpServerId);
  if (!config) return null;

  const signedIn =
    relayedSignedIn ||
    (config.transport === "http" &&
      Boolean(signIns.data?.some((state) => state.mcpServerId === config.id && state.signedIn)));
  const canRelayConfig = canRelay && config.transport === "http";
  const working = starting || relayState.phase === "waiting";
  const signingIn = relayState.phase === "signIn" ? relayState : null;

  async function startSignIn(target: McpServerConfig) {
    if (busyRef.current || activeFlow.current !== null || relayState.phase !== "idle") return;
    busyRef.current = true;
    cancelledStartRef.current = false;
    setStarting(true);
    void haptics.selection();
    setError(null);
    setPasteAddress("");
    const relay = mcpSignInRelay(serverId);
    let flowId: string;
    try {
      flowId = await relay.start(target);
    } catch (cause) {
      busyRef.current = false;
      if (!mounted.current) return;
      setStarting(false);
      void haptics.notification("error");
      setRelayState({ phase: "idle" });
      setError(errorMessage(cause, t("mobile.chat.mcpSignIn.signInFailed")));
      return;
    }
    busyRef.current = false;
    if (!mounted.current || cancelledStartRef.current) {
      if (mounted.current) setStarting(false);
      await relay.cancel(flowId).catch(() => undefined);
      return;
    }
    activeFlow.current = flowId;
    setStarting(false);
    setRelayState({ phase: "waiting", flowId });
    try {
      let opened = false;
      while (mounted.current && activeFlow.current === flowId) {
        const status = await relay.status(flowId);
        if (!mounted.current || activeFlow.current !== flowId) return;
        if (status.result) {
          activeFlow.current = null;
          setRelayState({ phase: "idle" });
          if (status.result.error) throw new Error(sourceText(status.result.error));
          setRelayedSignedIn(true);
          void queryClient.invalidateQueries({ queryKey: signInsKey });
          void haptics.notification("success");
          return;
        }
        if (!opened && status.authorizeUrl) {
          const page = relayPage(status.authorizeUrl);
          if ("error" in page) throw new Error(t(page.error));
          opened = true;
          setRelayState({ phase: "signIn", flowId, url: page.url, state: page.state, paste: page.paste });
          await Linking.openURL(page.url).catch(() => setError(t("mobile.marketplace.app.openFailed")));
        }
        await pause();
      }
    } catch (cause) {
      if (activeFlow.current === flowId) {
        activeFlow.current = null;
        await relay.cancel(flowId).catch(() => undefined);
      }
      if (!mounted.current) return;
      void haptics.notification("error");
      setRelayState({ phase: "idle" });
      setError(errorMessage(cause, t("mobile.chat.mcpSignIn.signInFailed")));
    }
  }

  async function cancelSignIn() {
    cancelledStartRef.current = true;
    const flowId = activeFlow.current;
    activeFlow.current = null;
    setStarting(false);
    setRelayState({ phase: "idle" });
    setPasteAddress("");
    setError(null);
    void haptics.selection();
    if (flowId)
      await mcpSignInRelay(serverId)
        .cancel(flowId)
        .catch(() => undefined);
  }

  async function submitPaste() {
    if (pasteBusyRef.current || relayState.phase !== "signIn") return;
    const query = relayCallbackQuery(pasteAddress, relayState.state);
    if (query === null) {
      setError(t("mobile.marketplace.app.pasteInvalid"));
      return;
    }
    pasteBusyRef.current = true;
    setSubmittingPaste(true);
    setError(null);
    void haptics.selection();
    try {
      await mcpSignInRelay(serverId).complete(relayState.flowId, query);
    } catch (cause: unknown) {
      void haptics.notification("error");
      if (mounted.current) setError(errorMessage(cause, t("mobile.chat.mcpSignIn.signInFailed")));
    } finally {
      pasteBusyRef.current = false;
      if (mounted.current) setSubmittingPaste(false);
    }
  }

  return (
    <View
      className="w-full max-w-[88%] self-start gap-2.5 rounded-[26px] bg-control/60 px-4 py-3"
      style={{ borderCurve: "continuous" }}
      accessibilityState={{ busy: working }}
    >
      <View className="flex-row items-center gap-2.5">
        <View className="size-8 items-center justify-center rounded-xl bg-control">
          <Blocks color={String(foreground)} size={16} strokeWidth={2} />
        </View>
        <View className="min-w-0 flex-1">
          <Typography.Paragraph weight="semibold" numberOfLines={1} accessibilityRole="header">
            {config.name}
          </Typography.Paragraph>
          <Typography.Paragraph type="body-xs" className="text-muted" numberOfLines={1}>
            {serverAddress(config)}
          </Typography.Paragraph>
        </View>
      </View>

      {sent ? (
        <View className="flex-row items-center gap-1.5">
          <Check color={String(successText)} size={15} strokeWidth={2.4} />
          <Typography.Paragraph type="body-sm" weight="medium" className="text-success-text">
            {t("mcp.status.signedIn")}
          </Typography.Paragraph>
        </View>
      ) : signedIn ? (
        <View className="flex-row flex-wrap gap-2">
          {onSendMessage ? (
            <Button
              size="sm"
              isDisabled={!canSend || sent}
              accessibilityLabel={t("mobile.chat.mcpSignIn.continueNamed", { name: config.name })}
              onPress={() => {
                if (sentRef.current || !canSend) return;
                sentRef.current = true;
                void haptics.selection();
                onSendMessage(t("mobile.chat.mcpSignIn.message", { name: config.name }));
                setSent(true);
              }}
            >
              <Button.Label>{t("mobile.chat.mcpSignIn.continue")}</Button.Label>
            </Button>
          ) : null}
        </View>
      ) : signingIn ? (
        <View className="gap-2">
          {signingIn.paste ? (
            <>
              <Typography.Paragraph type="body-xs" className="text-text-secondary">
                {t("mobile.marketplace.app.pasteHint")}
              </Typography.Paragraph>
              <TextInput
                value={pasteAddress}
                onChangeText={setPasteAddress}
                autoCapitalize="none"
                autoCorrect={false}
                inputMode="url"
                placeholder={t("mobile.marketplace.app.pasteLabel")}
                placeholderTextColor={String(muted)}
                accessibilityLabel={t("mobile.marketplace.app.pasteLabel")}
                {...selectionColorProps(String(foreground))}
                className="min-h-10 rounded-2xl bg-control px-3 py-2 font-sans text-[15px]"
                style={{ color: String(foreground) }}
              />
            </>
          ) : null}
          <View className="flex-row flex-wrap gap-2">
            {signingIn.paste ? (
              <Button size="sm" isDisabled={submittingPaste || !pasteAddress.trim()} onPress={() => void submitPaste()}>
                <Button.Label>{t("mcp.signIn.relaySend")}</Button.Label>
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  void haptics.selection();
                  void Linking.openURL(signingIn.url).catch(() => setError(t("mobile.marketplace.app.openFailed")));
                }}
              >
                <Button.Label>{t("mobile.marketplace.app.openAgain")}</Button.Label>
              </Button>
            )}
            <Button size="sm" variant="tertiary" onPress={() => void cancelSignIn()}>
              <Button.Label>{t("common.cancel")}</Button.Label>
            </Button>
          </View>
        </View>
      ) : canRelayConfig ? (
        <View className="flex-row flex-wrap gap-2">
          <Button
            size="sm"
            isDisabled={working}
            accessibilityLabel={t("mcp.panel.signInTo", { name: config.name })}
            onPress={() => void startSignIn(config)}
          >
            {working ? <Spinner size="sm" color={String(foreground)} /> : null}
            <Button.Label>{working ? t("mobile.marketplace.app.waiting") : t("mcp.panel.signIn")}</Button.Label>
          </Button>
          {working ? (
            <Button size="sm" variant="tertiary" onPress={() => void cancelSignIn()}>
              <Button.Label>{t("common.cancel")}</Button.Label>
            </Button>
          ) : null}
        </View>
      ) : (
        <View className="gap-2">
          <View className="flex-row items-start gap-1.5">
            <Lock color={String(muted)} size={13} strokeWidth={2} style={{ marginTop: 2 }} />
            <Typography.Paragraph type="body-xs" className="min-w-0 flex-1 text-text-secondary">
              {t("mobile.chat.mcpSignIn.unavailable", { name: config.name })}
            </Typography.Paragraph>
          </View>
          <View className="flex-row">
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => {
                void haptics.selection();
                router.push({ pathname: "/server-settings/mcp-server", params: { serverId, mcpServerId: config.id } });
              }}
            >
              <Button.Label>{t("mobile.chat.mcpSignIn.openSettings")}</Button.Label>
            </Button>
          </View>
        </View>
      )}

      {error ? (
        <Typography.Paragraph type="body-xs" className="text-danger-text" accessibilityRole="alert">
          {error}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
}

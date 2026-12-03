import type { WorkspaceStep, WorkspaceStepKind, WorkspaceSteps } from "@openbot/contracts/ipc";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import type { LucideIcon } from "lucide-react-native";
import Brain from "lucide-react-native/icons/brain";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CircleX from "lucide-react-native/icons/circle-x";
import Code from "lucide-react-native/icons/code";
import FileText from "lucide-react-native/icons/file-text";
import Globe from "lucide-react-native/icons/globe";
import Search from "lucide-react-native/icons/search";
import Settings2 from "lucide-react-native/icons/settings-2";
import Sparkles from "lucide-react-native/icons/sparkles";
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";
import { useHistoryShown } from "@/features/chat/components/use-history-shown";
import { useListSettled } from "@/features/chat/components/use-list-settled";
import { useMobileWorkspaceReader } from "@/features/workspace/context/mobile-workspace-context";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { useScreenFocusedWhile } from "@/shared/lib/use-screen-focused-while";

const STEP_ICONS: Record<WorkspaceStepKind, LucideIcon> = {
  search: Search,
  browse: Globe,
  tool: Settings2,
  shell: Code,
  file: FileText,
  skill: Sparkles,
  think: Brain,
};

/** Wait this long after a non-streaming row settles before fetching its steps so fast scrolling skips it. */
const STEP_FETCH_SETTLE_MS = 250;
/** Cap concurrent background step fetches so opening or scrolling a channel does not flood the host. */
const MAX_CONCURRENT_STEP_FETCHES = 2;

const unsupportedStepsServers = new Set<string>();
const unsupportedListeners = new Set<() => void>();

function subscribeUnsupported(listener: () => void): () => void {
  unsupportedListeners.add(listener);
  return () => {
    unsupportedListeners.delete(listener);
  };
}

function markStepsUnsupported(serverId: string): void {
  if (unsupportedStepsServers.has(serverId)) return;
  unsupportedStepsServers.add(serverId);
  for (const listener of unsupportedListeners) listener();
}

function isUnsupportedStepsError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const reference = "reference" in error ? error.reference : undefined;
  return reference === "http/404" || reference === "http/403";
}

interface QueuedStepSlot {
  grant: () => void;
  cancel: () => void;
}

let activeStepFetches = 0;
const queuedStepSlots: QueuedStepSlot[] = [];

function releaseStepFetchSlot(): void {
  activeStepFetches = Math.max(0, activeStepFetches - 1);
  // LIFO order prioritizes the most recently mounted visible rows.
  const next = queuedStepSlots.pop();
  if (next) {
    activeStepFetches += 1;
    next.grant();
  }
}

function withStepFetchSlot<T>(
  signal: AbortSignal | undefined,
  isMounted: () => boolean,
  run: () => Promise<T>,
): Promise<T> {
  if (signal?.aborted || !isMounted()) {
    return Promise.reject(new Error("aborted"));
  }
  if (activeStepFetches < MAX_CONCURRENT_STEP_FETCHES) {
    activeStepFetches += 1;
    return run().finally(releaseStepFetchSlot);
  }
  return new Promise<T>((resolve, reject) => {
    const slot: QueuedStepSlot = {
      grant: () => {
        signal?.removeEventListener("abort", onAbort);
        if (signal?.aborted || !isMounted()) {
          releaseStepFetchSlot();
          reject(new Error("aborted"));
          return;
        }
        void run().then(resolve, reject).finally(releaseStepFetchSlot);
      },
      cancel: () => {
        signal?.removeEventListener("abort", onAbort);
        reject(new Error("aborted"));
      },
    };
    const onAbort = () => {
      const index = queuedStepSlots.indexOf(slot);
      if (index >= 0) {
        queuedStepSlots.splice(index, 1);
        slot.cancel();
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    queuedStepSlots.push(slot);
  });
}

function formatDuration(durationMs: number, t: ReturnType<typeof useText>["t"]): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) return t("workspace.duration.seconds", { seconds: totalSeconds });
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return t("workspace.duration.minutes", { minutes: totalMinutes, seconds: totalSeconds % 60 });
  }
  const hours = Math.floor(totalMinutes / 60);
  return t("workspace.duration.hours", { hours, minutes: totalMinutes % 60 });
}

interface ChannelStepTrailProps {
  serverId: string;
  channelId: string;
  messageId: string;
  streaming?: boolean;
  enabled?: boolean;
}

/** Collapsible live step trail ("N steps · 12s") attached under an agent channel message. */
export const ChannelStepTrail = memo(function ChannelStepTrail({
  serverId,
  channelId,
  messageId,
  streaming = false,
  enabled = true,
}: ChannelStepTrailProps) {
  const { t } = useText();
  const readWorkspace = useMobileWorkspaceReader();
  const queryClient = useQueryClient();
  const settled = useListSettled();
  const historyShown = useHistoryShown();
  const [mutedColor, dangerColor] = useThemeColor(["muted", "danger"]);
  const [choice, setChoice] = useState<boolean | null>(null);
  const hostUnsupported = useSyncExternalStore(subscribeUnsupported, () => unsupportedStepsServers.has(serverId));
  const queryKey = useMemo(
    () => ["workspace-steps", serverId, channelId, messageId] as const,
    [serverId, channelId, messageId],
  );
  const [ready, setReady] = useState(
    () => streaming || queryClient.getQueryData<WorkspaceSteps | null>(queryKey) !== undefined,
  );
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const eligible = enabled && !hostUnsupported && readWorkspace().isForkHost(serverId);
  const focused = useScreenFocusedWhile(eligible && (streaming || !ready));

  useEffect(() => {
    if (streaming) {
      setReady(true);
      return;
    }
    if (ready || !eligible || !settled || !historyShown || !focused) return;
    if (queryClient.getQueryData<WorkspaceSteps | null>(queryKey) !== undefined) {
      setReady(true);
      return;
    }
    const timer = setTimeout(() => setReady(true), STEP_FETCH_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [streaming, ready, eligible, settled, historyShown, focused, queryClient, queryKey]);

  const query = useQuery<WorkspaceSteps | null>({
    queryKey,
    enabled: eligible && ready,
    retry: false,
    staleTime: streaming ? 0 : Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: streaming,
    refetchInterval: streaming && focused ? 1_500 : false,
    queryFn: async ({ signal }) => {
      const fetchSteps = async (): Promise<WorkspaceSteps | null> => {
        if (unsupportedStepsServers.has(serverId)) return null;
        try {
          return await readWorkspace().channelsApi(serverId).workspaceSteps({ channelId, messageId });
        } catch (error: unknown) {
          if (isUnsupportedStepsError(error)) markStepsUnsupported(serverId);
          return null;
        }
      };
      if (streaming) return fetchSteps();
      return withStepFetchSlot(signal, () => mountedRef.current, fetchSteps);
    },
  });

  // Re-fetch once when a streaming message completes so final step statuses settle.
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (wasStreaming.current && !streaming && eligible) {
      void query.refetch();
    }
    wasStreaming.current = streaming;
  }, [streaming, eligible, query.refetch]);

  const data = query.data;
  if (!data || data.total === 0 || data.steps.length === 0) return null;

  const isStreaming = streaming || data.streaming;
  const open = choice ?? isStreaming;
  const failedCount = data.steps.filter((step) => step.status === "failed").length;
  const countLabel = t("workspace.steps.count", { count: data.total });
  const timeLabel = data.durationMs > 0 ? formatDuration(data.durationMs, t) : null;
  const summary = isStreaming
    ? timeLabel
      ? t("workspace.steps.workingFor", { steps: countLabel, time: timeLabel })
      : t("workspace.steps.working", { steps: countLabel })
    : timeLabel
      ? t("workspace.steps.summary", { steps: countLabel, time: timeLabel })
      : countLabel;

  const muted = String(mutedColor);
  const danger = String(dangerColor);

  return (
    <View className="w-full max-w-full gap-1.5 pt-0.5">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={summary}
        onPress={() => {
          void haptics.selection();
          setChoice(!open);
        }}
        className="flex-row items-center gap-1.5 self-start rounded-full bg-control/50 px-2.5 py-1"
        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
      >
        {isStreaming ? (
          <Spinner size="sm" color={muted} />
        ) : open ? (
          <ChevronDown size={14} color={muted} />
        ) : (
          <ChevronRight size={14} color={muted} />
        )}
        <Typography.Paragraph type="body-xs" className="text-muted">
          {summary}
        </Typography.Paragraph>
        {failedCount > 0 ? (
          <Typography.Paragraph type="body-xs" className="text-danger-text">
            {t("workspace.steps.failed", { count: failedCount })}
          </Typography.Paragraph>
        ) : null}
      </Pressable>

      {open ? (
        <View className="gap-1.5 rounded-2xl border border-border bg-control/30 px-3 py-2">
          {data.steps.map((step) => (
            <StepRow key={step.id} step={step} muted={muted} danger={danger} />
          ))}
        </View>
      ) : null}
    </View>
  );
});

function StepRow({ step, muted, danger }: { step: WorkspaceStep; muted: string; danger: string }) {
  const { t } = useText();
  const Icon = STEP_ICONS[step.kind];
  const durationLabel =
    step.durationMs !== undefined && step.durationMs > 0 && step.status !== "running"
      ? formatDuration(step.durationMs, t)
      : null;

  return (
    <View className="flex-row items-start gap-2">
      <View className="h-5 w-4 items-center justify-center">
        {step.status === "running" ? (
          <Spinner size="sm" color={muted} />
        ) : step.status === "failed" ? (
          <CircleX size={14} color={danger} />
        ) : (
          <Icon size={14} color={muted} />
        )}
      </View>
      <View className="min-w-0 flex-1">
        <Typography.Paragraph type="body-xs" numberOfLines={2} className="text-foreground">
          {step.label}
        </Typography.Paragraph>
        {step.detail ? (
          <Typography.Paragraph type="body-xs" numberOfLines={2} className="text-muted">
            {step.detail}
          </Typography.Paragraph>
        ) : null}
      </View>
      {durationLabel ? (
        <Typography.Paragraph type="body-xs" className="text-muted" style={{ fontVariant: ["tabular-nums"] }}>
          {durationLabel}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
}

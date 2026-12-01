import type { WorkspaceStep, WorkspaceStepKind, WorkspaceSteps } from "@openbot/contracts/ipc";
import { useQuery } from "@tanstack/react-query";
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
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useMobileWorkspaceReader } from "@/features/workspace/context/mobile-workspace-context";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

const STEP_ICONS: Record<WorkspaceStepKind, LucideIcon> = {
  search: Search,
  browse: Globe,
  tool: Settings2,
  shell: Code,
  file: FileText,
  skill: Sparkles,
  think: Brain,
};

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
export function ChannelStepTrail({
  serverId,
  channelId,
  messageId,
  streaming = false,
  enabled = true,
}: ChannelStepTrailProps) {
  const { t } = useText();
  const readWorkspace = useMobileWorkspaceReader();
  const [mutedColor, dangerColor] = useThemeColor(["muted", "danger"]);
  const [choice, setChoice] = useState<boolean | null>(null);

  const query = useQuery<WorkspaceSteps | null>({
    queryKey: ["workspace-steps", serverId, channelId, messageId],
    enabled: enabled && readWorkspace().isForkHost(serverId),
    retry: false,
    staleTime: streaming ? 0 : 60_000,
    refetchInterval: streaming ? 1_500 : false,
    queryFn: async () => {
      try {
        return await readWorkspace().channelsApi(serverId).workspaceSteps({ channelId, messageId });
      } catch {
        return null;
      }
    },
  });

  // Re-fetch once when a streaming message completes so final step statuses settle.
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (wasStreaming.current && !streaming) {
      void query.refetch();
    }
    wasStreaming.current = streaming;
  }, [streaming, query.refetch]);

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
}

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

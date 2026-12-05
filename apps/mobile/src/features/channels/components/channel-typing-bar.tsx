import type { ChannelMessage, ChannelTask, ChannelTypingEntry } from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import {
  type ActiveChannelAgentWorkState,
  agentRunsToStop,
  buildTaskThreadIndex,
  formatTypingSummary,
  resolveChannelAgentStates,
  resolveChannelTypingHumans,
  taskBelongsToPlace,
} from "@openbot/team-client/workspace-agent-work";
import { type ChannelDirectory, memberById } from "@openbot/team-client/workspace-channel-model";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Square from "lucide-react-native/icons/square";
import { memo, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import type { MobileAgent } from "@/features/workspace/model/workspace-types";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

interface ChannelTypingBarProps {
  typingEntries: readonly ChannelTypingEntry[] | undefined;
  threadRootId: string | null;
  messages: readonly ChannelMessage[];
  allMessages?: readonly (readonly ChannelMessage[] | undefined)[];
  tasks: readonly ChannelTask[];
  leadAgentId: string | null;
  directory: ChannelDirectory;
  agentsById: ReadonlyMap<string, MobileAgent>;
  stoppingAgentIds?: ReadonlySet<string>;
  onStopAgent?: (agentId: string, taskIds: string[]) => void;
}

function agentStateMessageKey(
  state: ActiveChannelAgentWorkState,
):
  | "workspace.typing.thinking"
  | "workspace.typing.working"
  | "workspace.typing.routing"
  | "workspace.typing.waiting"
  | "workspace.typing.one" {
  switch (state) {
    case "thinking":
      return "workspace.typing.thinking";
    case "routing":
      return "workspace.typing.routing";
    case "waiting":
      return "workspace.typing.waiting";
    case "working":
      return "workspace.typing.working";
    case "typing":
      return "workspace.typing.one";
  }
}

/** Live indicator bar above the channel composer showing typing people and thinking/working/routing agents. */
export const ChannelTypingBar = memo(function ChannelTypingBar({
  typingEntries,
  threadRootId,
  messages,
  allMessages,
  tasks,
  leadAgentId,
  directory,
  agentsById,
  stoppingAgentIds,
  onStopAgent,
}: ChannelTypingBarProps) {
  const { t, format } = useText();
  const [mutedColor, foregroundColor] = useThemeColor(["muted", "foreground"]);
  const [groupOpen, setGroupOpen] = useState(false);

  const agentStates = useMemo(
    () =>
      resolveChannelAgentStates({
        typingEntries,
        threadRootId,
        messages,
        allMessages,
        tasks,
        leadAgentId,
      }),
    [typingEntries, threadRootId, messages, allMessages, tasks, leadAgentId],
  );

  const humanSummary = useMemo(() => {
    const ids = resolveChannelTypingHumans(typingEntries, threadRootId, directory.isReader);
    const names = ids.map((id) => memberById(directory, id).name);
    return formatTypingSummary(names, {
      one: (name) => t("workspace.typing.one", { name }),
      many: (formattedNames) => t("workspace.typing.many", { names: formattedNames }),
      several: () => t("workspace.typing.several" satisfies MobileTextKey),
      formatList: (list) => format.list([...list]),
    });
  }, [typingEntries, threadRootId, directory, t, format]);

  if (agentStates.length === 0 && !humanSummary) return null;

  const muted = String(mutedColor);
  const foreground = String(foregroundColor);
  const grouped = agentStates.length >= 2;
  const visibleAgents = grouped && !groupOpen ? [] : agentStates;

  return (
    <View className="gap-1.5 px-4 pb-1.5" accessibilityLiveRegion="polite">
      {grouped ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: groupOpen }}
          onPress={() => {
            void haptics.selection();
            setGroupOpen((open) => !open);
          }}
          className="flex-row items-center gap-2 self-start rounded-full bg-control/70 px-3 py-1.5"
        >
          <View className="flex-row items-center">
            {agentStates.slice(0, 4).map((entry, index) => {
              const agent = agentsById.get(entry.agentId);
              return (
                <View key={entry.agentId} style={index > 0 ? { marginLeft: -6 } : undefined}>
                  <BloubAvatarThumbnail
                    agentId={agent?.id}
                    serverId={agent?.serverId}
                    seed={agent?.avatarSeed ?? entry.agentId}
                    hue={agent?.avatarHue ?? null}
                    size={18}
                  />
                </View>
              );
            })}
          </View>
          <Typography.Paragraph type="body-xs" className="text-foreground">
            {t("workspace.typing.agentsWorking", { count: agentStates.length })}
          </Typography.Paragraph>
          {groupOpen ? <ChevronDown size={14} color={muted} /> : <ChevronRight size={14} color={muted} />}
        </Pressable>
      ) : null}

      {visibleAgents.map((entry) => {
        const agent = agentsById.get(entry.agentId);
        const name = agent?.name ?? memberById(directory, entry.agentId).name;
        const canStop =
          entry.stoppable &&
          Boolean(onStopAgent) &&
          tasks.some(
            (task) =>
              task.ownerAgentId === entry.agentId &&
              (task.state === "queued" || task.state === "running" || task.state === "waiting"),
          );
        const stopping = stoppingAgentIds?.has(entry.agentId) ?? false;
        return (
          <View key={entry.agentId} className="flex-row items-center gap-2">
            <BloubAvatarThumbnail
              agentId={agent?.id}
              serverId={agent?.serverId}
              seed={agent?.avatarSeed ?? entry.agentId}
              hue={agent?.avatarHue ?? null}
              size={18}
            />
            <Typography.Paragraph type="body-xs" numberOfLines={1} className="min-w-0 flex-1 text-muted">
              {t(agentStateMessageKey(entry.state), { name })}
            </Typography.Paragraph>
            {canStop && onStopAgent ? (
              <Button
                variant="tertiary"
                size="sm"
                className="h-7 min-w-0 flex-row items-center gap-1 rounded-full px-2.5"
                isDisabled={stopping}
                accessibilityLabel={t(stopping ? "workspace.typing.stoppingLabel" : "workspace.typing.stopLabel", {
                  name,
                })}
                onPress={() => {
                  const threadIndex = buildTaskThreadIndex(tasks, [...(allMessages ?? []), messages]);
                  const stopTaskIds = agentRunsToStop(tasks, entry.agentId, (task) =>
                    taskBelongsToPlace(task, threadRootId, threadIndex),
                  );
                  if (stopTaskIds.length === 0) return;
                  void haptics.impact("soft");
                  onStopAgent(entry.agentId, stopTaskIds);
                }}
              >
                {stopping ? (
                  <Spinner size="sm" color={foreground} />
                ) : (
                  <Square size={10} color={foreground} fill={foreground} />
                )}
                <Button.Label className="text-xs">
                  {t(stopping ? "workspace.typing.stopping" : "workspace.typing.stop")}
                </Button.Label>
              </Button>
            ) : null}
          </View>
        );
      })}

      {humanSummary ? (
        <Typography.Paragraph type="body-xs" numberOfLines={1} className="text-muted">
          {humanSummary}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
});

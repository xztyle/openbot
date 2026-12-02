import type {
  WorkspaceAgentExchangeMessage,
  WorkspaceAgentPair,
  WorkspaceArtifactKind,
  WorkspaceArtifactRecord,
} from "@openbot/contracts/ipc";
import { workspaceArtifactThumbnailRoute } from "@openbot/contracts/team-protocol/workspace-fleet-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { decodeHostFileDownload, hostFileCalls } from "@openbot/team-client/host-feature-clients";
import { MOBILE_ATTACHMENT_BYTES } from "@openbot/team-client/remote-peer";
import { useQuery } from "@tanstack/react-query";
import { File, Paths } from "expo-file-system";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import * as Sharing from "expo-sharing";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import AppWindow from "lucide-react-native/icons/app-window";
import ArrowLeftRight from "lucide-react-native/icons/arrow-left-right";
import ExternalLink from "lucide-react-native/icons/external-link";
import FileIcon from "lucide-react-native/icons/file";
import FileText from "lucide-react-native/icons/file-text";
import Globe from "lucide-react-native/icons/globe";
import Hash from "lucide-react-native/icons/hash";
import LayoutDashboard from "lucide-react-native/icons/layout-dashboard";
import Presentation from "lucide-react-native/icons/presentation";
import Share2 from "lucide-react-native/icons/share-2";
import X from "lucide-react-native/icons/x";
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BloubAvatar } from "@/features/agents/components/bloub-avatar";
import { UsageSegments } from "@/features/agents/components/usage-segments";
import { useChannels } from "@/features/channels/components/use-channels";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

export type ArtifactsScreenTab = "artifacts" | "between-agents";

const ALL_CHANNELS = "__all__";

const ARTIFACT_KIND_LABEL = {
  website: "workspace.artifact.kind.website",
  app: "workspace.artifact.kind.app",
  doc: "workspace.artifact.kind.doc",
  deck: "workspace.artifact.kind.deck",
  dashboard: "workspace.artifact.kind.dashboard",
  file: "workspace.artifact.kind.file",
} as const satisfies Record<WorkspaceArtifactKind, MobileTextKey>;

function pairKey(pair: WorkspaceAgentPair): string {
  return `${pair.agentIds[0]}|${pair.agentIds[1]}`;
}

function ArtifactKindIcon({ kind, size, color }: { kind: WorkspaceArtifactKind; size: number; color: string }) {
  switch (kind) {
    case "website":
      return <Globe size={size} color={color} strokeWidth={1.8} />;
    case "app":
      return <AppWindow size={size} color={color} strokeWidth={1.8} />;
    case "doc":
      return <FileText size={size} color={color} strokeWidth={1.8} />;
    case "deck":
      return <Presentation size={size} color={color} strokeWidth={1.8} />;
    case "dashboard":
      return <LayoutDashboard size={size} color={color} strokeWidth={1.8} />;
    case "file":
      return <FileIcon size={size} color={color} strokeWidth={1.8} />;
  }
}

function useArtifactThumbnailUri(serverId: string, artifact: WorkspaceArtifactRecord, enabled: boolean) {
  const actions = useMobileWorkspaceActions();
  const hasHostThumbnail = Boolean(artifact.thumbnailVersion);
  const hasFile = Boolean(artifact.file);
  const shouldFetch = enabled && !artifact.thumbnailUrl && (hasHostThumbnail || hasFile);

  const query = useQuery({
    queryKey: [
      "business-artifact-thumb",
      serverId,
      artifact.id,
      artifact.thumbnailVersion ?? "",
      artifact.file?.id ?? "",
    ],
    enabled: shouldFetch,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async (): Promise<string | null> => {
      if (artifact.thumbnailVersion) {
        const queryParams = new URLSearchParams({ v: artifact.thumbnailVersion });
        const file = await actions.teamApi(serverId)(
          "GET",
          `${workspaceArtifactThumbnailRoute(artifact.id)}?${queryParams.toString()}`,
          decodeHostFileDownload,
        );
        return `data:${file.mimeType};base64,${file.base64}`;
      }
      if (artifact.file) {
        const fileCalls = hostFileCalls(() => actions.teamApi(serverId));
        try {
          const thumb = await fileCalls.attachmentRendition(artifact.file.id, "thumbnail");
          return `data:${thumb.mimeType};base64,${thumb.base64}`;
        } catch {
          if (artifact.file.mimeType.startsWith("image/") && artifact.file.size <= MOBILE_ATTACHMENT_BYTES) {
            const downloaded = await actions.downloadAttachment(serverId, artifact.file.id);
            return `data:${downloaded.mimeType};base64,${downloaded.base64}`;
          }
          return null;
        }
      }
      return null;
    },
  });

  return artifact.thumbnailUrl ?? query.data ?? null;
}

/**
 * Combined Artifacts gallery and read-only Between agents screen.
 * Supports `initialTab` so `/business/between-agents` opens directly to Between agents.
 */
export function ArtifactsScreen({ initialTab = "artifacts" }: { initialTab?: ArtifactsScreenTab }) {
  const { t, format } = useText();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string; agentId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const agents = useMobileWorkspaceSelector((state) => state.agents);

  const serverId = typeof params.serverId === "string" && params.serverId ? params.serverId : activeServer.id;
  const paramAgentId = Array.isArray(params.agentId) ? params.agentId[0] : params.agentId;
  const server = servers.find((item) => item.id === serverId);
  const online = Boolean(server && showsOnline(server));
  const forkHost = useIsForkHost(serverId);
  const available = online && forkHost;

  const spaces = useServerSpaces(serverId);
  const channelsState = useChannels(serverId);
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);

  const [tab, setTab] = useState<ArtifactsScreenTab>(initialTab);
  const [selectedChannelId, setSelectedChannelId] = useState<string>(ALL_CHANNELS);
  const [filterAgentId, setFilterAgentId] = useState<string | null>(() => paramAgentId || null);
  const [selectedArtifact, setSelectedArtifact] = useState<WorkspaceArtifactRecord | null>(null);
  const [selectedPair, setSelectedPair] = useState<WorkspaceAgentPair | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setFilterAgentId(paramAgentId || null);
  }, [paramAgentId]);

  const [foreground, muted] = useThemeColor(["foreground", "muted"]);
  const fgColor = String(foreground);
  const mutedColor = String(muted);

  const serverAgents = useMemo(() => agents.filter((agent) => agent.serverId === serverId), [agents, serverId]);
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const channelsById = useMemo(
    () => new Map(channelsState.channels.map((channel) => [channel.id, channel])),
    [channelsState.channels],
  );

  // --- Artifacts state ---
  const [artifacts, setArtifacts] = useState<WorkspaceArtifactRecord[] | null>(null);
  const [artifactsError, setArtifactsError] = useState<string | null>(null);
  const artifactsSeqRef = useRef(0);

  const loadArtifacts = useCallback(async () => {
    if (!available) return;
    const seq = ++artifactsSeqRef.current;
    setArtifactsError(null);
    try {
      const result = await actions.channelsApi(serverId).workspaceArtifacts({ limit: 100 });
      if (seq !== artifactsSeqRef.current) return;
      setArtifacts(result.artifacts);
    } catch {
      if (seq !== artifactsSeqRef.current) return;
      setArtifacts((prev) => prev ?? []);
      setArtifactsError(currentText().t("files.list.loadFailed"));
    }
  }, [actions, available, serverId]);

  // --- Between agents state ---
  const [pairs, setPairs] = useState<WorkspaceAgentPair[] | null>(null);
  const [pairsError, setPairsError] = useState<string | null>(null);
  const pairsSeqRef = useRef(0);

  const loadPairs = useCallback(async () => {
    if (!available) return;
    const seq = ++pairsSeqRef.current;
    setPairsError(null);
    try {
      const result = await actions.channelsApi(serverId).workspaceAgentPairs({
        limit: 100,
        ...(filterAgentId ? { agentId: filterAgentId } : {}),
      });
      if (seq !== pairsSeqRef.current) return;
      setPairs(result.pairs);
    } catch {
      if (seq !== pairsSeqRef.current) return;
      setPairs((prev) => prev ?? []);
      setPairsError(currentText().t("workspace.agentTalk.loadFailed"));
    }
  }, [actions, available, filterAgentId, serverId]);

  // Reset stale server-scoped lists and filters when switching servers.
  useEffect(() => {
    void serverId;
    artifactsSeqRef.current += 1;
    pairsSeqRef.current += 1;
    setArtifacts(null);
    setArtifactsError(null);
    setPairs(null);
    setPairsError(null);
    setSelectedChannelId(ALL_CHANNELS);
    setSelectedArtifact(null);
    setSelectedPair(null);
  }, [serverId]);

  // Reset channel filter when switching spaces so stale channels do not empty the gallery.
  useEffect(() => {
    void spaces.currentSpaceId;
    setSelectedChannelId(ALL_CHANNELS);
  }, [spaces.currentSpaceId]);

  // Reload pairs from the host when the agent filter changes.
  useEffect(() => {
    void filterAgentId;
    pairsSeqRef.current += 1;
    setPairs(null);
    setPairsError(null);
  }, [filterAgentId]);

  useEffect(() => {
    if (!available) return;
    if (tab === "artifacts" && artifacts === null) {
      void loadArtifacts();
    } else if (tab === "between-agents" && pairs === null) {
      void loadPairs();
    }
  }, [artifacts, available, loadArtifacts, loadPairs, pairs, tab]);

  const onRefresh = useCallback(async () => {
    if (!available) return;
    setRefreshing(true);
    try {
      if (tab === "artifacts") {
        await loadArtifacts();
      } else {
        await loadPairs();
      }
    } finally {
      setRefreshing(false);
    }
  }, [available, loadArtifacts, loadPairs, tab]);

  const spaceArtifacts = useMemo(() => {
    if (!artifacts) return [];
    return artifacts.filter((artifact) => {
      if (artifact.channelId) return membership.channelInCurrent(artifact.channelId);
      if (artifact.agentId) return membership.agentInCurrent(artifact.agentId);
      return true;
    });
  }, [artifacts, membership]);

  const channelOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const artifact of spaceArtifacts) {
      if (!artifact.channelId || seen.has(artifact.channelId)) continue;
      const channel = channelsById.get(artifact.channelId);
      if (channel) seen.set(artifact.channelId, channel.name);
    }
    return [...seen.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [channelsById, spaceArtifacts]);

  const filteredArtifacts = useMemo(() => {
    if (selectedChannelId === ALL_CHANNELS) return spaceArtifacts;
    return spaceArtifacts.filter((artifact) => artifact.channelId === selectedChannelId);
  }, [selectedChannelId, spaceArtifacts]);

  const artifactRows = useMemo(() => {
    const rows: [WorkspaceArtifactRecord, WorkspaceArtifactRecord | null][] = [];
    for (let index = 0; index < filteredArtifacts.length; index += 2) {
      const first = filteredArtifacts[index];
      if (!first) continue;
      rows.push([first, filteredArtifacts[index + 1] ?? null]);
    }
    return rows;
  }, [filteredArtifacts]);

  const spacePairs = useMemo(() => {
    if (!pairs) return [];
    return pairs.filter((pair) => pair.agentIds.every((id) => membership.agentInCurrent(id)));
  }, [membership, pairs]);

  const filteredPairs = useMemo(() => {
    if (!filterAgentId) return spacePairs;
    return spacePairs.filter((pair) => pair.agentIds.includes(filterAgentId));
  }, [filterAgentId, spacePairs]);

  const segmentOptions = useMemo(
    () => [
      { value: "artifacts" as const, label: t("workspace.view.artifacts") },
      { value: "between-agents" as const, label: t("workspace.view.agents") },
    ],
    [t],
  );

  const agentName = useCallback(
    (id: string) => agentsById.get(id)?.name ?? t("mobile.workspace.needsYou.unknownAgent"),
    [agentsById, t],
  );

  const unavailableMessage = !server
    ? t("mobile.server.unavailable")
    : !online
      ? t("mobile.browser.status.offline")
      : !forkHost
        ? t("error.team.workspaceUnsupported")
        : null;

  return (
    <View className="flex-1 bg-background">
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        refreshControl={
          available ? <RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} /> : undefined
        }
      >
        <UsageSegments options={segmentOptions} value={tab} onChange={setTab} />

        {unavailableMessage ? (
          <View className="rounded-grouped bg-grouped px-5 py-8" style={{ borderCurve: "continuous" }}>
            <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.preview}>
              {unavailableMessage}
            </Typography.Paragraph>
          </View>
        ) : tab === "artifacts" ? (
          <View className="gap-4">
            {channelOptions.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerClassName="flex-row items-center gap-2"
              >
                <FilterPill
                  label={t("workspace.artifacts.any")}
                  selected={selectedChannelId === ALL_CHANNELS}
                  onPress={() => setSelectedChannelId(ALL_CHANNELS)}
                />
                {channelOptions.map((channel) => (
                  <FilterPill
                    key={channel.id}
                    label={`#${channel.name}`}
                    selected={selectedChannelId === channel.id}
                    onPress={() => setSelectedChannelId(channel.id)}
                  />
                ))}
              </ScrollView>
            ) : null}

            {artifactsError ? (
              <ErrorBanner message={artifactsError} onRetry={() => void loadArtifacts()} />
            ) : artifacts === null ? (
              <LoadingBlock />
            ) : filteredArtifacts.length === 0 ? (
              <View className="items-center gap-2.5 rounded-grouped bg-grouped px-6 py-8">
                <LayoutDashboard size={28} color={mutedColor} strokeWidth={1.6} />
                <Typography.Paragraph weight="semibold" align="center">
                  {selectedChannelId !== ALL_CHANNELS
                    ? t("workspace.artifacts.noMatch")
                    : t("workspace.artifacts.emptyTitle")}
                </Typography.Paragraph>
                {selectedChannelId !== ALL_CHANNELS ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onPress={() => {
                      void haptics.selection();
                      setSelectedChannelId(ALL_CHANNELS);
                    }}
                  >
                    <Button.Label>{t("workspace.artifacts.clear")}</Button.Label>
                  </Button>
                ) : (
                  <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
                    {t("workspace.artifacts.emptyText")}
                  </Typography.Paragraph>
                )}
              </View>
            ) : (
              <View className="gap-3">
                {artifactRows.map(([left, right]) => (
                  <View key={left.id} className="flex-row gap-3">
                    <ArtifactGridCard
                      serverId={serverId}
                      artifact={left}
                      agent={left.agentId ? agentsById.get(left.agentId) : undefined}
                      channelName={left.channelId ? channelsById.get(left.channelId)?.name : undefined}
                      online={online}
                      onPress={() => {
                        void haptics.impact("soft");
                        setSelectedArtifact(left);
                      }}
                    />
                    {right ? (
                      <ArtifactGridCard
                        serverId={serverId}
                        artifact={right}
                        agent={right.agentId ? agentsById.get(right.agentId) : undefined}
                        channelName={right.channelId ? channelsById.get(right.channelId)?.name : undefined}
                        online={online}
                        onPress={() => {
                          void haptics.impact("soft");
                          setSelectedArtifact(right);
                        }}
                      />
                    ) : (
                      <View className="flex-1" />
                    )}
                  </View>
                ))}
              </View>
            )}
          </View>
        ) : (
          <View className="gap-3">
            <Typography.Paragraph className="px-1 text-muted" style={typeScale.small}>
              {t("workspace.agentTalk.description")}
            </Typography.Paragraph>

            {filterAgentId ? (
              <View className="flex-row flex-wrap items-center gap-2">
                <View className="flex-row items-center gap-1.5 rounded-full bg-accent/15 px-3 py-1">
                  <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.caption}>
                    {t("workspace.agentTalk.filter", { name: agentName(filterAgentId) })}
                  </Typography.Paragraph>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("workspace.agentTalk.clear")}
                    hitSlop={8}
                    onPress={() => {
                      void haptics.selection();
                      setFilterAgentId(null);
                    }}
                    style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                  >
                    <X size={13} color={fgColor} strokeWidth={2} />
                  </Pressable>
                </View>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    void haptics.selection();
                    setFilterAgentId(null);
                  }}
                  style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                >
                  <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.caption}>
                    {t("workspace.agentTalk.clear")}
                  </Typography.Paragraph>
                </Pressable>
              </View>
            ) : null}

            {pairsError ? (
              <ErrorBanner message={pairsError} onRetry={() => void loadPairs()} />
            ) : pairs === null ? (
              <LoadingBlock />
            ) : filteredPairs.length === 0 ? (
              <View className="items-center gap-2.5 rounded-grouped bg-grouped px-6 py-8">
                <ArrowLeftRight size={28} color={mutedColor} strokeWidth={1.6} />
                <Typography.Paragraph weight="semibold" align="center">
                  {t("workspace.agentTalk.empty")}
                </Typography.Paragraph>
                {filterAgentId ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onPress={() => {
                      void haptics.selection();
                      setFilterAgentId(null);
                    }}
                  >
                    <Button.Label>{t("workspace.agentTalk.clear")}</Button.Label>
                  </Button>
                ) : (
                  <Typography.Paragraph align="center" className="text-muted" style={typeScale.small}>
                    {t("workspace.agentTalk.emptyHint")}
                  </Typography.Paragraph>
                )}
              </View>
            ) : (
              <View className="gap-2.5">
                {filteredPairs.map((pair) => {
                  const first = agentsById.get(pair.agentIds[0]);
                  const second = agentsById.get(pair.agentIds[1]);
                  const firstName = agentName(pair.agentIds[0]);
                  const secondName = agentName(pair.agentIds[1]);
                  const lastSender = agentName(pair.lastSenderId);
                  return (
                    <Pressable
                      key={pairKey(pair)}
                      accessibilityRole="button"
                      onPress={() => {
                        void haptics.impact("soft");
                        setSelectedPair(pair);
                      }}
                      className="flex-row items-center gap-3 rounded-grouped bg-grouped px-3.5 py-3"
                      style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1, borderCurve: "continuous" })}
                    >
                      <View className="flex-row items-center">
                        {first ? (
                          <BloubAvatar
                            agentId={first.id}
                            serverId={first.serverId}
                            hue={first.avatarHue}
                            seed={first.avatarSeed}
                            size={30}
                            animateIdle={false}
                          />
                        ) : (
                          <View className="size-7 items-center justify-center rounded-full bg-control">
                            <ArrowLeftRight size={14} color={fgColor} />
                          </View>
                        )}
                        {second ? (
                          <View className="-ml-2">
                            <BloubAvatar
                              agentId={second.id}
                              serverId={second.serverId}
                              hue={second.avatarHue}
                              seed={second.avatarSeed}
                              size={30}
                              animateIdle={false}
                            />
                          </View>
                        ) : null}
                      </View>
                      <View className="min-w-0 flex-1 gap-0.5">
                        <View className="flex-row items-baseline justify-between gap-2">
                          <Typography.Paragraph
                            weight="semibold"
                            numberOfLines={1}
                            className="min-w-0 flex-1"
                            style={typeScale.small}
                          >
                            {t("workspace.agentTalk.pair", { first: firstName, second: secondName })}
                          </Typography.Paragraph>
                          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                            {formatUpdatedAt(new Date(pair.lastAt).toISOString(), format)}
                          </Typography.Paragraph>
                        </View>
                        <Typography.Paragraph numberOfLines={2} className="text-text-secondary" style={typeScale.small}>
                          {`${lastSender}: ${pair.lastText}`}
                        </Typography.Paragraph>
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {t("workspace.agentTalk.count", { count: pair.count })}
                        </Typography.Paragraph>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
        )}
      </ScrollView>

      {selectedArtifact ? (
        <ArtifactPreviewModal
          serverId={serverId}
          artifact={selectedArtifact}
          agent={selectedArtifact.agentId ? agentsById.get(selectedArtifact.agentId) : undefined}
          channelName={selectedArtifact.channelId ? channelsById.get(selectedArtifact.channelId)?.name : undefined}
          online={online}
          onClose={() => setSelectedArtifact(null)}
        />
      ) : null}

      {selectedPair ? (
        <AgentExchangeModal
          serverId={serverId}
          pair={selectedPair}
          agentsById={agentsById}
          onClose={() => setSelectedPair(null)}
        />
      ) : null}
    </View>
  );
}

function FilterPill({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={() => {
        void haptics.selection();
        onPress();
      }}
      className={selected ? "rounded-full bg-accent px-3.5 py-1.5" : "rounded-full bg-grouped px-3.5 py-1.5"}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
    >
      <Typography.Paragraph
        weight={selected ? "semibold" : "medium"}
        className={selected ? "text-accent-foreground" : "text-foreground"}
        style={typeScale.caption}
      >
        {label}
      </Typography.Paragraph>
    </Pressable>
  );
}

function ArtifactGridCard({
  serverId,
  artifact,
  agent,
  channelName,
  online,
  onPress,
}: {
  serverId: string;
  artifact: WorkspaceArtifactRecord;
  agent: MobileAgent | undefined;
  channelName: string | undefined;
  online: boolean;
  onPress: () => void;
}) {
  const { t, format } = useText();
  const mutedColor = String(useThemeColor("muted"));
  const thumbUri = useArtifactThumbnailUri(serverId, artifact, online);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("workspace.artifact.label", {
        kind: t(ARTIFACT_KIND_LABEL[artifact.kind]),
        title: artifact.title,
      })}
      onPress={onPress}
      className="flex-1 overflow-hidden rounded-grouped bg-grouped"
      style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1, borderCurve: "continuous" })}
    >
      <View className="h-28 w-full items-center justify-center bg-control">
        {thumbUri ? (
          <Image
            source={thumbUri}
            contentFit="cover"
            transition={150}
            accessibilityLabel={artifact.title}
            style={{ width: "100%", height: "100%" }}
          />
        ) : (
          <ArtifactKindIcon kind={artifact.kind} size={28} color={mutedColor} />
        )}
      </View>
      <View className="gap-1.5 p-3">
        <Typography.Paragraph weight="semibold" numberOfLines={2} style={typeScale.small}>
          {artifact.title}
        </Typography.Paragraph>
        <View className="flex-row items-center gap-1.5">
          {agent ? (
            <BloubAvatar
              agentId={agent.id}
              serverId={agent.serverId}
              hue={agent.avatarHue}
              seed={agent.avatarSeed}
              size={16}
              animateIdle={false}
            />
          ) : null}
          <Typography.Paragraph numberOfLines={1} className="min-w-0 flex-1 text-muted" style={typeScale.caption}>
            {channelName ? `#${channelName}` : (agent?.name ?? t(ARTIFACT_KIND_LABEL[artifact.kind]))}
          </Typography.Paragraph>
        </View>
        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
          {formatUpdatedAt(new Date(artifact.updatedAt).toISOString(), format)}
        </Typography.Paragraph>
      </View>
    </Pressable>
  );
}

function ArtifactPreviewModal({
  serverId,
  artifact,
  agent,
  channelName,
  online,
  onClose,
}: {
  serverId: string;
  artifact: WorkspaceArtifactRecord;
  agent: MobileAgent | undefined;
  channelName: string | undefined;
  online: boolean;
  onClose: () => void;
}) {
  const { t, format, sourceText } = useText();
  const insets = useSafeAreaInsets();
  const actions = useMobileWorkspaceActions();
  const [foreground, muted, accentForeground] = useThemeColor(["foreground", "muted", "accent-foreground"]);
  const fgColor = String(foreground);
  const mutedColor = String(muted);
  const accentFgColor = String(accentForeground);
  const thumbUri = useArtifactThumbnailUri(serverId, artifact, online);
  const [sharing, setSharing] = useState(false);

  const openUrl = useCallback(() => {
    if (!artifact.url) return;
    void haptics.impact("soft");
    void Linking.openURL(artifact.url).catch(() => {
      const text = currentText();
      Alert.alert(text.t("mobile.chat.markdown.linkFailedTitle"), text.t("mobile.chat.markdown.linkFailedMessage"));
    });
  }, [artifact.url]);

  const shareArtifact = useCallback(async () => {
    if (sharing) return;
    void haptics.impact("soft");
    if (artifact.url && !artifact.file) {
      try {
        await Share.share({ message: artifact.url, url: artifact.url, title: artifact.title });
      } catch {
        // User cancelled or system share failed quietly.
      }
      return;
    }
    if (!artifact.file) return;
    setSharing(true);
    let tempFile: File | null = null;
    try {
      if (!(await Sharing.isAvailableAsync())) {
        throw new Error(t("mobile.chat.attachment.sharingUnavailable"));
      }
      const downloaded = await actions.downloadAttachment(serverId, artifact.file.id);
      const safeName = artifact.file.name.replace(/[/\\\p{Cc}]/gu, "_");
      tempFile = new File(Paths.cache, `${Date.now()}-${safeName}`);
      tempFile.writeSync(downloaded.base64, { encoding: "base64" });
      await Sharing.shareAsync(tempFile.uri, {
        mimeType: downloaded.mimeType,
        dialogTitle: artifact.file.name,
      });
    } catch (error) {
      void haptics.notification("error");
      Alert.alert(
        t("mobile.chat.attachment.openFailed"),
        error instanceof Error ? sourceText(error.message) : t("mobile.chat.tryAgain"),
      );
    } finally {
      if (tempFile?.exists) tempFile.delete();
      setSharing(false);
    }
  }, [actions, artifact.file, artifact.title, artifact.url, serverId, sharing, sourceText, t]);

  const openSource = useCallback(() => {
    void haptics.impact("soft");
    onClose();
    if (artifact.channelId) {
      actions.spacesStore.followConversation(serverId, { channelId: artifact.channelId });
      router.push({ pathname: "/channel/[channelId]", params: { channelId: artifact.channelId, serverId } });
      return;
    }
    if (artifact.agentId) {
      actions.spacesStore.followConversation(serverId, { agentId: artifact.agentId });
      router.push({ pathname: "/chat/[agentId]", params: { agentId: artifact.agentId } });
    }
  }, [actions.spacesStore, artifact.agentId, artifact.channelId, onClose, serverId]);

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
      onRequestClose={onClose}
    >
      <View
        className="flex-1 bg-background"
        style={{ paddingTop: isIOS ? 0 : insets.top, paddingBottom: insets.bottom + 16 }}
      >
        <View className="flex-row items-center justify-between gap-3 border-b border-grouped-border px-4 py-3.5">
          <Typography.Heading type="h4" numberOfLines={1} className="min-w-0 flex-1">
            {t(ARTIFACT_KIND_LABEL[artifact.kind])}
          </Typography.Heading>
          <Button variant="ghost" size="sm" isIconOnly accessibilityLabel={t("common.close")} onPress={onClose}>
            <X size={18} color={fgColor} strokeWidth={2} />
          </Button>
        </View>

        <ScrollView className="flex-1" contentContainerClassName="gap-4 p-4">
          <View
            className="h-52 w-full items-center justify-center overflow-hidden rounded-grouped bg-control"
            style={{ borderCurve: "continuous" }}
          >
            {thumbUri ? (
              <Image
                source={thumbUri}
                contentFit="contain"
                transition={150}
                accessibilityLabel={artifact.title}
                style={{ width: "100%", height: "100%" }}
              />
            ) : (
              <ArtifactKindIcon kind={artifact.kind} size={44} color={mutedColor} />
            )}
          </View>

          <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
            <Typography.Heading type="h4">{artifact.title}</Typography.Heading>
            {artifact.description ? (
              <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
                {artifact.description}
              </Typography.Paragraph>
            ) : null}
            <View className="gap-1 pt-1">
              {agent ? (
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {t("workspace.artifact.by", { name: agent.name })}
                </Typography.Paragraph>
              ) : null}
              {channelName ? (
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {`#${channelName}`}
                </Typography.Paragraph>
              ) : null}
              {artifact.file ? (
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {`${artifact.file.name} · ${format.fileSize(artifact.file.size)}`}
                </Typography.Paragraph>
              ) : null}
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {format.date(artifact.updatedAt, { dateStyle: "medium", timeStyle: "short" })}
              </Typography.Paragraph>
            </View>
          </View>

          <View className="gap-2.5">
            {artifact.url ? (
              <Button variant="primary" onPress={openUrl}>
                <ExternalLink size={16} color={accentFgColor} strokeWidth={2} />
                <Button.Label>{t("workspace.artifact.open")}</Button.Label>
              </Button>
            ) : null}

            {artifact.file || artifact.url ? (
              <Button variant="secondary" isDisabled={sharing} onPress={() => void shareArtifact()}>
                <Share2 size={16} color={fgColor} strokeWidth={2} />
                <Button.Label>{sharing ? t("common.loading") : t("mobile.chat.preview.share")}</Button.Label>
              </Button>
            ) : null}

            {artifact.channelId ? (
              <Button variant="secondary" onPress={openSource}>
                <Hash size={16} color={fgColor} strokeWidth={2} />
                <Button.Label>{channelName ? `#${channelName}` : t("workspace.artifact.open")}</Button.Label>
              </Button>
            ) : artifact.agentId ? (
              <Button variant="secondary" onPress={openSource}>
                <Button.Label>{t("workspace.org.openChat")}</Button.Label>
              </Button>
            ) : null}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

function AgentExchangeModal({
  serverId,
  pair,
  agentsById,
  onClose,
}: {
  serverId: string;
  pair: WorkspaceAgentPair;
  agentsById: ReadonlyMap<string, MobileAgent>;
  onClose: () => void;
}) {
  const { t, format } = useText();
  const insets = useSafeAreaInsets();
  const actions = useMobileWorkspaceActions();
  const fgColor = String(useThemeColor("foreground"));

  const [messages, setMessages] = useState<WorkspaceAgentExchangeMessage[] | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedBefore, setFailedBefore] = useState<number | undefined>(undefined);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollToEndPendingRef = useRef(true);

  const agentName = useCallback(
    (id: string) => agentsById.get(id)?.name ?? t("mobile.workspace.needsYou.unknownAgent"),
    [agentsById, t],
  );

  const openSenderChat = useCallback(
    (agentId: string) => {
      void haptics.impact("soft");
      onClose();
      actions.spacesStore.followConversation(serverId, { agentId });
      router.push({ pathname: "/chat/[agentId]", params: { agentId } });
    },
    [actions.spacesStore, onClose, serverId],
  );

  const loadExchange = useCallback(
    async (before?: number) => {
      if (before !== undefined) scrollToEndPendingRef.current = false;
      setLoading(true);
      setError(null);
      setFailedBefore(undefined);
      try {
        const result = await actions.channelsApi(serverId).workspaceAgentExchange({
          agentIds: [pair.agentIds[0], pair.agentIds[1]],
          ...(before === undefined ? {} : { before }),
        });
        setMessages((current) => (before === undefined ? result.messages : [...result.messages, ...(current ?? [])]));
        setHasOlder(result.hasOlder);
      } catch {
        setError(currentText().t("workspace.agentTalk.loadFailed"));
        setFailedBefore(before);
        if (before === undefined) setMessages([]);
      } finally {
        setLoading(false);
      }
    },
    [actions, pair.agentIds, serverId],
  );

  useEffect(() => {
    scrollToEndPendingRef.current = true;
    void loadExchange();
  }, [loadExchange]);

  const title = t("workspace.agentTalk.pair", {
    first: agentName(pair.agentIds[0]),
    second: agentName(pair.agentIds[1]),
  });

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
      onRequestClose={onClose}
    >
      <View
        className="flex-1 bg-background"
        style={{ paddingTop: isIOS ? 0 : insets.top, paddingBottom: insets.bottom + 16 }}
      >
        <View className="flex-row items-center justify-between gap-3 border-b border-grouped-border px-4 py-3.5">
          <View className="min-w-0 flex-1 gap-0.5">
            <Typography.Heading type="h4" numberOfLines={1}>
              {title}
            </Typography.Heading>
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("workspace.agentTalk.count", { count: pair.count })}
            </Typography.Paragraph>
          </View>
          <Button variant="ghost" size="sm" isIconOnly accessibilityLabel={t("common.close")} onPress={onClose}>
            <X size={18} color={fgColor} strokeWidth={2} />
          </Button>
        </View>

        <ScrollView
          ref={scrollRef}
          className="flex-1"
          contentContainerClassName="gap-3 p-4"
          onContentSizeChange={() => {
            if (scrollToEndPendingRef.current && messages && messages.length > 0) {
              scrollToEndPendingRef.current = false;
              scrollRef.current?.scrollToEnd({ animated: false });
            }
          }}
        >
          {hasOlder ? (
            <Button
              variant="secondary"
              size="sm"
              isDisabled={loading}
              onPress={() => {
                const oldest = messages?.[0]?.createdAt;
                if (oldest !== undefined) void loadExchange(oldest);
              }}
            >
              <Button.Label>{loading ? t("common.loading") : t("workspace.agentTalk.older")}</Button.Label>
            </Button>
          ) : null}

          {error && messages && messages.length > 0 ? (
            <ErrorBanner message={error} onRetry={() => void loadExchange(failedBefore)} />
          ) : null}

          {error && (!messages || messages.length === 0) ? (
            <ErrorBanner message={error} onRetry={() => void loadExchange(failedBefore)} />
          ) : messages === null ? (
            <LoadingBlock />
          ) : messages.length === 0 ? (
            <Typography.Paragraph align="center" className="py-8 text-muted" style={typeScale.small}>
              {t("workspace.agentTalk.empty")}
            </Typography.Paragraph>
          ) : (
            messages.map((message) => {
              const sender = agentsById.get(message.senderAgentId);
              const others = message.recipientAgentIds.filter((id) => !pair.agentIds.includes(id));
              return (
                <View
                  key={message.id}
                  className="gap-1.5 rounded-grouped bg-grouped p-3.5"
                  style={{ borderCurve: "continuous" }}
                >
                  <View className="flex-row items-center gap-2">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("mobile.workspace.needsYou.openChat", {
                        name: agentName(message.senderAgentId),
                      })}
                      onPress={() => openSenderChat(message.senderAgentId)}
                      className="min-w-0 flex-1 flex-row items-center gap-2"
                      style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                    >
                      {sender ? (
                        <BloubAvatar
                          agentId={sender.id}
                          serverId={sender.serverId}
                          hue={sender.avatarHue}
                          seed={sender.avatarSeed}
                          size={24}
                          animateIdle={false}
                        />
                      ) : null}
                      <Typography.Paragraph
                        weight="semibold"
                        numberOfLines={1}
                        className="min-w-0 flex-1 text-accent-text"
                        style={typeScale.small}
                      >
                        {agentName(message.senderAgentId)}
                      </Typography.Paragraph>
                    </Pressable>
                    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                      {format.date(message.createdAt, { dateStyle: "short", timeStyle: "short" })}
                    </Typography.Paragraph>
                  </View>
                  {others.length > 0 ? (
                    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                      {t("workspace.agentTalk.alsoTo", { names: others.map(agentName).join(", ") })}
                    </Typography.Paragraph>
                  ) : null}
                  <Typography.Paragraph selectable style={typeScale.small}>
                    {message.text}
                  </Typography.Paragraph>
                  {message.truncated ? (
                    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                      {t("workspace.agentTalk.truncated")}
                    </Typography.Paragraph>
                  ) : null}
                  {message.attachmentCount ? (
                    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                      {t("workspace.agentTalk.files", { count: message.attachmentCount })}
                    </Typography.Paragraph>
                  ) : null}
                </View>
              );
            })
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

function LoadingBlock() {
  return (
    <View className="items-center justify-center py-10">
      <ActivityIndicator />
    </View>
  );
}

function ErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useText();
  return (
    <View className="items-center gap-3 rounded-grouped bg-grouped px-5 py-6" style={{ borderCurve: "continuous" }}>
      <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.small}>
        {message}
      </Typography.Paragraph>
      <Button variant="secondary" size="sm" onPress={onRetry}>
        <Button.Label>{t("common.retry")}</Button.Label>
      </Button>
    </View>
  );
}

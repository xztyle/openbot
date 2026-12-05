import { attachmentMimeTypeForName } from "@openbot/contracts/attachment-files";
import {
  type AttachmentSummary,
  WORKSPACE_ARTIFACT_KINDS,
  type WorkspaceAgentExchangeMessage,
  type WorkspaceAgentPair,
  type WorkspaceArtifactFile,
  type WorkspaceArtifactKind,
  type WorkspaceArtifactRecord,
} from "@openbot/contracts/ipc";
import { workspaceArtifactThumbnailRoute } from "@openbot/contracts/team-protocol/workspace-fleet-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { decodeHostFileDownload, hostFileCalls } from "@openbot/team-client/host-feature-clients";
import { MOBILE_ATTACHMENT_BYTES } from "@openbot/team-client/remote-peer";
import { useQuery } from "@tanstack/react-query";
import { File } from "expo-file-system";
import { Image } from "expo-image";
import { Stack, useLocalSearchParams } from "expo-router";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import AppWindow from "lucide-react-native/icons/app-window";
import ArrowLeftRight from "lucide-react-native/icons/arrow-left-right";
import ExternalLink from "lucide-react-native/icons/external-link";
import Eye from "lucide-react-native/icons/eye";
import FileIcon from "lucide-react-native/icons/file";
import FileText from "lucide-react-native/icons/file-text";
import Globe from "lucide-react-native/icons/globe";
import Hash from "lucide-react-native/icons/hash";
import LayoutDashboard from "lucide-react-native/icons/layout-dashboard";
import Presentation from "lucide-react-native/icons/presentation";
import Share2 from "lucide-react-native/icons/share-2";
import X from "lucide-react-native/icons/x";
import {
  type ComponentRef,
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  View,
} from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { UsageSegments } from "@/features/agents/components/usage-segments";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useChannels } from "@/features/channels/components/use-channels";
import { shareLocalAttachment, useAttachmentFile } from "@/features/chat/components/attachment-preview";
import { isViewableImage } from "@/features/chat/components/chat-image-viewer";
import { ImageViewer, type ImageViewerPage } from "@/features/chat/components/image-viewer";
import { mediaFile, writeMediaFileAsync } from "@/features/chat/components/use-media-file";
import {
  attachmentCodeLanguage,
  attachmentPreviewKind,
  PREVIEW_TEXT_LIMIT,
} from "@/features/chat/model/attachment-file-preview";
import { type CodePreviewEntry, storeCodePreview } from "@/features/chat/model/code-preview-store";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { openAgentChat, openChannelChat, pushGuarded } from "@/shared/lib/app-navigation";
import { formatUpdatedAt } from "@/shared/lib/format-updated-at";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

export type ArtifactsScreenTab = "artifacts" | "between-agents";

const ALL_CHANNELS = "__all__";
const ALL_KINDS = "__all__";
const ALL_AGENTS = "__all__";
/** Delay after closing a React Native Modal on iOS before presenting another modal or Share sheet. */
const IOS_MODAL_DISMISS_MS = 350;

const PLACEHOLDER_IMAGE_ATTACHMENT: AttachmentSummary = {
  id: "artifact-image-placeholder",
  name: "Image",
  size: 0,
  kind: "image",
  mimeType: "image/png",
  previewKind: "image",
  previewUrl: null,
};

type ArtifactFilePreviewMode = "image" | "code" | null;

function artifactFileAttachment(file: WorkspaceArtifactFile): AttachmentSummary {
  const rawMime = file.mimeType.trim();
  const inferredMime =
    !rawMime || rawMime === "application/octet-stream"
      ? /\.html?$/iu.test(file.name)
        ? "text/html"
        : attachmentMimeTypeForName(file.name)
      : rawMime;
  const mimeType = inferredMime || "application/octet-stream";
  const isImage = mimeType.startsWith("image/") && mimeType !== "image/svg+xml";
  const previewKind = isImage
    ? "image"
    : mimeType === "application/pdf"
      ? "pdf"
      : mimeType.startsWith("text/") ||
          mimeType === "application/json" ||
          mimeType === "message/rfc822" ||
          /\.(md|markdown)$/iu.test(file.name)
        ? "text"
        : "none";
  return {
    id: file.id,
    name: file.name,
    size: file.size,
    kind: isImage ? "image" : "file",
    mimeType,
    previewKind,
    previewUrl: null,
  };
}

function artifactFilePreviewMode(file: WorkspaceArtifactFile | undefined): ArtifactFilePreviewMode {
  if (!file || file.size > MOBILE_ATTACHMENT_BYTES) return null;
  const attachment = artifactFileAttachment(file);
  if (isViewableImage(attachment)) return "image";
  return attachmentPreviewKind(attachment) !== null ? "code" : null;
}

function waitForIosModalDismiss(): Promise<void> {
  if (!isIOS) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, IOS_MODAL_DISMISS_MS);
  });
}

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

interface OpeningArtifactStore {
  getId: () => string | null;
  subscribe: (listener: () => void) => () => void;
}

const OpeningArtifactContext = createContext<OpeningArtifactStore | null>(null);

function useIsArtifactOpening(artifactId: string): boolean {
  const store = useContext(OpeningArtifactContext);
  const subscribe = useCallback(
    (onStoreChange: () => void) => (store ? store.subscribe(onStoreChange) : () => undefined),
    [store],
  );
  const getSnapshot = useCallback(() => (store ? store.getId() === artifactId : false), [artifactId, store]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function artifactThumbnailRecyclingKey(artifact: WorkspaceArtifactRecord): string {
  return `${artifact.id}:${artifact.thumbnailVersion ?? artifact.file?.id ?? ""}`;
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
          // Do not download full-resolution image attachments into React Query base64 cache for grid thumbnails.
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
  const { t, sourceText } = useText();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    serverId?: string;
    agentId?: string;
    channelId?: string;
    artifactId?: string;
  }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const agents = useMobileWorkspaceSelector((state) => state.agents);

  const serverId = typeof params.serverId === "string" && params.serverId ? params.serverId : activeServer.id;
  const paramAgentId = Array.isArray(params.agentId) ? params.agentId[0] : params.agentId;
  const paramChannelId = Array.isArray(params.channelId) ? params.channelId[0] : params.channelId;
  const paramArtifactId = Array.isArray(params.artifactId) ? params.artifactId[0] : params.artifactId;
  const server = servers.find((item) => item.id === serverId);
  const online = Boolean(server && showsOnline(server));
  const forkHost = useIsForkHost(serverId);
  const available = online && forkHost;

  const spaces = useServerSpaces(serverId);
  const channelsState = useChannels(serverId);
  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);

  const [tab, setTab] = useState<ArtifactsScreenTab>(initialTab);
  const [selectedChannelId, setSelectedChannelId] = useState<string>(() => paramChannelId || ALL_CHANNELS);
  const [selectedKind, setSelectedKind] = useState<WorkspaceArtifactKind | typeof ALL_KINDS>(ALL_KINDS);
  const [selectedAgentId, setSelectedAgentId] = useState<string>(() =>
    initialTab === "artifacts" && paramAgentId ? paramAgentId : ALL_AGENTS,
  );
  const [filterAgentId, setFilterAgentId] = useState<string | null>(() => paramAgentId || null);
  const [selectedArtifact, setSelectedArtifact] = useState<WorkspaceArtifactRecord | null>(null);
  const [viewingImages, setViewingImages] = useState<{ pages: ImageViewerPage[]; index: number } | null>(null);
  const [openingArtifactId, setOpeningArtifactId] = useState<string | null>(null);
  const openingArtifactIdRef = useRef<string | null>(null);
  const openingListenersRef = useRef(new Set<() => void>());
  const setOpeningArtifact = useCallback((next: string | null | ((current: string | null) => string | null)) => {
    const resolved = typeof next === "function" ? next(openingArtifactIdRef.current) : next;
    if (resolved !== openingArtifactIdRef.current) {
      openingArtifactIdRef.current = resolved;
      for (const listener of [...openingListenersRef.current]) listener();
    }
    setOpeningArtifactId(resolved);
  }, []);
  const openingArtifactStore = useMemo<OpeningArtifactStore>(
    () => ({
      getId: () => openingArtifactIdRef.current,
      subscribe: (listener) => {
        openingListenersRef.current.add(listener);
        return () => {
          openingListenersRef.current.delete(listener);
        };
      },
    }),
    [],
  );
  const [sharingArtifact, setSharingArtifact] = useState(false);
  const [selectedPair, setSelectedPair] = useState<WorkspaceAgentPair | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const mountedRef = useRef(true);
  const openingRef = useRef(false);
  const sharingRef = useRef(false);
  const prevServerIdRef = useRef(serverId);
  const prevSpaceIdRef = useRef(spaces.currentSpaceId);
  const prevParamChannelIdRef = useRef(paramChannelId);
  const handledArtifactParamRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setFilterAgentId(paramAgentId || null);
    if (initialTab === "artifacts") {
      setSelectedAgentId(paramAgentId || ALL_AGENTS);
    }
  }, [initialTab, paramAgentId]);

  useEffect(() => {
    setSelectedChannelId(paramChannelId || ALL_CHANNELS);
    if (paramChannelId && prevParamChannelIdRef.current !== paramChannelId) {
      artifactsSeqRef.current += 1;
      setArtifacts(null);
    }
    prevParamChannelIdRef.current = paramChannelId;
  }, [paramChannelId]);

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
      const api = actions.channelsApi(serverId);
      const [allResult, scopedResult] = paramChannelId
        ? await Promise.all([
            api.workspaceArtifacts({ limit: 100 }),
            api.workspaceArtifacts({ channelId: paramChannelId, limit: 100 }),
          ])
        : [await api.workspaceArtifacts({ limit: 100 }), null];
      if (seq !== artifactsSeqRef.current) return;
      if (!scopedResult) {
        setArtifacts(allResult.artifacts);
        return;
      }
      const byId = new Map<string, WorkspaceArtifactRecord>();
      for (const item of allResult.artifacts) byId.set(item.id, item);
      for (const item of scopedResult.artifacts) byId.set(item.id, item);
      setArtifacts([...byId.values()].sort((left, right) => right.updatedAt - left.updatedAt));
    } catch {
      if (seq !== artifactsSeqRef.current) return;
      setArtifacts((prev) => prev ?? []);
      setArtifactsError(currentText().t("files.list.loadFailed"));
    }
  }, [actions, available, paramChannelId, serverId]);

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
    if (prevServerIdRef.current === serverId) return;
    prevServerIdRef.current = serverId;
    artifactsSeqRef.current += 1;
    pairsSeqRef.current += 1;
    handledArtifactParamRef.current = null;
    setArtifacts(null);
    setArtifactsError(null);
    setPairs(null);
    setPairsError(null);
    setSelectedChannelId(paramChannelId || ALL_CHANNELS);
    setSelectedKind(ALL_KINDS);
    setSelectedAgentId(ALL_AGENTS);
    setSelectedArtifact(null);
    setViewingImages(null);
    setSelectedPair(null);
  }, [paramChannelId, serverId]);

  // Reset filters when switching spaces so stale channels or agents do not empty the gallery.
  useEffect(() => {
    if (prevSpaceIdRef.current === spaces.currentSpaceId) return;
    prevSpaceIdRef.current = spaces.currentSpaceId;
    setSelectedChannelId(ALL_CHANNELS);
    setSelectedKind(ALL_KINDS);
    setSelectedAgentId(ALL_AGENTS);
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

  // Open an artifact requested via route params once loaded (e.g., non-previewable file from Today).
  useEffect(() => {
    if (!paramArtifactId || !artifacts || handledArtifactParamRef.current === paramArtifactId) return;
    const match = artifacts.find((item) => item.id === paramArtifactId);
    if (!match) return;
    handledArtifactParamRef.current = paramArtifactId;
    setSelectedArtifact(match);
  }, [artifacts, paramArtifactId]);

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

  const agentName = useCallback(
    (id: string) => agentsById.get(id)?.name ?? t("mobile.workspace.needsYou.unknownAgent"),
    [agentsById, t],
  );

  const spaceArtifacts = useMemo(() => {
    if (!artifacts) return [];
    return artifacts.filter((artifact) => {
      if (selectedChannelId !== ALL_CHANNELS && artifact.channelId === selectedChannelId) return true;
      if (artifact.channelId) return membership.channelInCurrent(artifact.channelId);
      if (artifact.agentId) return membership.agentInCurrent(artifact.agentId);
      return true;
    });
  }, [artifacts, membership, selectedChannelId]);

  const kindOptions = useMemo(() => {
    const present = new Set<WorkspaceArtifactKind>();
    for (const artifact of spaceArtifacts) present.add(artifact.kind);
    return WORKSPACE_ARTIFACT_KINDS.filter((kind) => present.has(kind) || selectedKind === kind);
  }, [selectedKind, spaceArtifacts]);

  const channelOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const artifact of spaceArtifacts) {
      if (!artifact.channelId || seen.has(artifact.channelId)) continue;
      const channel = channelsById.get(artifact.channelId);
      if (channel) seen.set(artifact.channelId, channel.name);
    }
    if (selectedChannelId !== ALL_CHANNELS && !seen.has(selectedChannelId)) {
      const selected = channelsById.get(selectedChannelId);
      if (selected) seen.set(selectedChannelId, selected.name);
    }
    return [...seen.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [channelsById, selectedChannelId, spaceArtifacts]);

  const agentOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const artifact of spaceArtifacts) {
      if (!artifact.agentId || seen.has(artifact.agentId)) continue;
      seen.set(artifact.agentId, agentName(artifact.agentId));
    }
    if (selectedAgentId !== ALL_AGENTS && !seen.has(selectedAgentId)) {
      seen.set(selectedAgentId, agentName(selectedAgentId));
    }
    return [...seen.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [agentName, selectedAgentId, spaceArtifacts]);

  const hasActiveFilters =
    selectedChannelId !== ALL_CHANNELS || selectedKind !== ALL_KINDS || selectedAgentId !== ALL_AGENTS;

  const clearArtifactFilters = useCallback(() => {
    setSelectedChannelId(ALL_CHANNELS);
    setSelectedKind(ALL_KINDS);
    setSelectedAgentId(ALL_AGENTS);
  }, []);

  const filteredArtifacts = useMemo(() => {
    if (!hasActiveFilters) return spaceArtifacts;
    return spaceArtifacts.filter(
      (artifact) =>
        (selectedChannelId === ALL_CHANNELS || artifact.channelId === selectedChannelId) &&
        (selectedKind === ALL_KINDS || artifact.kind === selectedKind) &&
        (selectedAgentId === ALL_AGENTS || artifact.agentId === selectedAgentId),
    );
  }, [hasActiveFilters, selectedAgentId, selectedChannelId, selectedKind, spaceArtifacts]);

  const artifactRows = useMemo(() => {
    const rows: [WorkspaceArtifactRecord, WorkspaceArtifactRecord | undefined][] = [];
    for (let index = 0; index < filteredArtifacts.length; index += 2) {
      const first = filteredArtifacts[index];
      if (!first) continue;
      rows.push([first, filteredArtifacts[index + 1]]);
    }
    return rows;
  }, [filteredArtifacts]);

  const resolveLocalArtifactFile = useCallback(
    async (attachment: AttachmentSummary): Promise<string> => {
      if (attachment.size > MOBILE_ATTACHMENT_BYTES) {
        throw new Error(t("mobile.chat.attachment.tooLargeForMobile"));
      }
      const existing = mediaFile(serverId, attachment);
      if (existing.exists && existing.size === attachment.size) return existing.uri;
      const downloaded = await actions.downloadAttachment(serverId, attachment.id);
      return writeMediaFileAsync(serverId, attachment, downloaded.base64);
    },
    [actions, serverId, t],
  );

  const openImageArtifact = useCallback(
    async (artifact: WorkspaceArtifactRecord, options?: { fromModal?: boolean }) => {
      if (!artifact.file) return;
      const targetAttachment = artifactFileAttachment(artifact.file);
      if (!isViewableImage(targetAttachment)) return;
      const galleryImages = filteredArtifacts.flatMap((item) => {
        if (!item.file) return [];
        const candidate = artifactFileAttachment(item.file);
        return isViewableImage(candidate) ? [candidate] : [];
      });
      const list = galleryImages.some((img) => img.id === targetAttachment.id) ? galleryImages : [targetAttachment];
      const pages: ImageViewerPage[] = list.map((attachment) => ({
        key: attachment.id,
        attachment,
        origin: null,
        originRadius: 0,
      }));
      const index = Math.max(
        0,
        pages.findIndex((page) => page.key === targetAttachment.id),
      );
      if (options?.fromModal) {
        setSelectedArtifact(null);
        await waitForIosModalDismiss();
        if (!mountedRef.current) return;
      }
      setViewingImages({ pages, index });
    },
    [filteredArtifacts],
  );

  const openCodeArtifact = useCallback(
    async (artifact: WorkspaceArtifactRecord, options?: { fromModal?: boolean }) => {
      if (!artifact.file || openingRef.current) return;
      const attachment = artifactFileAttachment(artifact.file);
      const kind = attachment.size > MOBILE_ATTACHMENT_BYTES ? null : attachmentPreviewKind(attachment);
      if (!kind) return;
      openingRef.current = true;
      setOpeningArtifact(artifact.id);
      try {
        const uri = await resolveLocalArtifactFile(attachment);
        const entry: CodePreviewEntry = {
          kind,
          source: "",
          file: { uri, name: attachment.name, mimeType: attachment.mimeType },
        };
        if (kind === "html") {
          entry.source = await new File(uri).text();
          entry.language = "html";
        } else if (kind === "markdown" || kind === "text") {
          const text = await new File(uri).text();
          entry.source = text.slice(0, PREVIEW_TEXT_LIMIT);
          entry.truncated = text.length > PREVIEW_TEXT_LIMIT;
          entry.language = kind === "markdown" ? "markdown" : attachmentCodeLanguage(attachment.name);
        }
        if (!mountedRef.current) return;
        if (options?.fromModal) {
          setSelectedArtifact(null);
          await waitForIosModalDismiss();
          if (!mountedRef.current) return;
        }
        const previewId = storeCodePreview(entry);
        pushGuarded({ pathname: "/code-preview/[previewId]", params: { previewId } });
      } catch (error) {
        if (!mountedRef.current) return;
        void haptics.notification("error");
        showFailureAlert(
          error,
          "turn",
          t("mobile.chat.attachment.openFailed"),
          error instanceof Error ? sourceText(error.message) : t("mobile.chat.tryAgain"),
        );
      } finally {
        openingRef.current = false;
        if (mountedRef.current) {
          setOpeningArtifact((current) => (current === artifact.id ? null : current));
        }
      }
    },
    [resolveLocalArtifactFile, setOpeningArtifact, sourceText, t],
  );

  const openFilePreview = useCallback(
    (artifact: WorkspaceArtifactRecord, options?: { fromModal?: boolean }) => {
      const mode = artifactFilePreviewMode(artifact.file);
      if (mode === "image") {
        void openImageArtifact(artifact, options);
        return true;
      }
      if (mode === "code") {
        void openCodeArtifact(artifact, options);
        return true;
      }
      return false;
    },
    [openCodeArtifact, openImageArtifact],
  );

  const handlePressArtifact = useCallback(
    (artifact: WorkspaceArtifactRecord) => {
      void haptics.impact("soft");
      if (openFilePreview(artifact)) return;
      setSelectedArtifact(artifact);
    },
    [openFilePreview],
  );

  const shareArtifactFromModal = useCallback(
    async (artifact: WorkspaceArtifactRecord) => {
      if (sharingRef.current) return;
      void haptics.impact("soft");
      if (artifact.url && !artifact.file) {
        setSelectedArtifact(null);
        await waitForIosModalDismiss();
        if (!mountedRef.current) return;
        try {
          await Share.share({ message: artifact.url, url: artifact.url, title: artifact.title });
        } catch {
          // User cancelled or system share failed quietly.
        }
        return;
      }
      if (!artifact.file) return;
      sharingRef.current = true;
      setSharingArtifact(true);
      try {
        const attachment = artifactFileAttachment(artifact.file);
        const uri = await resolveLocalArtifactFile(attachment);
        if (!mountedRef.current) return;
        setSelectedArtifact(null);
        await waitForIosModalDismiss();
        if (!mountedRef.current) return;
        await shareLocalAttachment({ uri, name: attachment.name, mimeType: attachment.mimeType });
      } catch (error) {
        if (!mountedRef.current) return;
        void haptics.notification("error");
        showFailureAlert(
          error,
          "turn",
          t("mobile.chat.attachment.openFailed"),
          error instanceof Error ? sourceText(error.message) : t("mobile.chat.tryAgain"),
        );
      } finally {
        sharingRef.current = false;
        if (mountedRef.current) setSharingArtifact(false);
      }
    },
    [resolveLocalArtifactFile, sourceText, t],
  );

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

  const unavailableMessage = !server
    ? t("mobile.server.unavailable")
    : !online
      ? t("mobile.browser.status.offline")
      : !forkHost
        ? t("error.team.workspaceUnsupported")
        : null;

  const screenTitle = tab === "between-agents" ? t("workspace.view.agents") : t("workspace.view.artifacts");

  const handleLongPressArtifact = useCallback((artifact: WorkspaceArtifactRecord) => {
    void haptics.impact("soft");
    setSelectedArtifact(artifact);
  }, []);

  const handleSelectPair = useCallback((pair: WorkspaceAgentPair) => {
    void haptics.impact("soft");
    setSelectedPair(pair);
  }, []);

  const artifactRowKeyExtractor = useCallback(
    ([left]: readonly [WorkspaceArtifactRecord, WorkspaceArtifactRecord | undefined]) => left.id,
    [],
  );

  const renderArtifactRow = useCallback(
    ({ item: [left, right] }: { item: readonly [WorkspaceArtifactRecord, WorkspaceArtifactRecord | undefined] }) => (
      <View className="flex-row gap-3">
        <ArtifactGridCard
          serverId={serverId}
          artifact={left}
          agent={left.agentId ? agentsById.get(left.agentId) : undefined}
          channelName={left.channelId ? channelsById.get(left.channelId)?.name : undefined}
          online={online}
          onPress={handlePressArtifact}
          onLongPress={handleLongPressArtifact}
        />
        {right ? (
          <ArtifactGridCard
            serverId={serverId}
            artifact={right}
            agent={right.agentId ? agentsById.get(right.agentId) : undefined}
            channelName={right.channelId ? channelsById.get(right.channelId)?.name : undefined}
            online={online}
            onPress={handlePressArtifact}
            onLongPress={handleLongPressArtifact}
          />
        ) : (
          <View className="flex-1" />
        )}
      </View>
    ),
    [agentsById, channelsById, handleLongPressArtifact, handlePressArtifact, online, serverId],
  );

  const pairKeyExtractor = useCallback((pair: WorkspaceAgentPair) => pairKey(pair), []);

  const renderPairRow = useCallback(
    ({ item }: { item: WorkspaceAgentPair }) => (
      <AgentPairRow
        pair={item}
        first={agentsById.get(item.agentIds[0])}
        second={agentsById.get(item.agentIds[1])}
        firstName={agentName(item.agentIds[0])}
        secondName={agentName(item.agentIds[1])}
        lastSender={agentName(item.lastSenderId)}
        fgColor={fgColor}
        onSelect={handleSelectPair}
      />
    ),
    [agentName, agentsById, fgColor, handleSelectPair],
  );

  const canRenderArtifactList = !unavailableMessage && tab === "artifacts" && !artifactsError && artifacts !== null;
  const canRenderPairsList = !unavailableMessage && tab === "between-agents" && !pairsError && pairs !== null;

  const artifactsHeader = (
    <View className="gap-4 pb-4">
      <UsageSegments options={segmentOptions} value={tab} onChange={setTab} />
      {kindOptions.length > 0 || channelOptions.length > 0 || agentOptions.length > 0 || hasActiveFilters ? (
        <View className="gap-2">
          {kindOptions.length > 0 ? (
            <FilterRow
              label={t("workspace.artifacts.kind")}
              anyLabel={t("workspace.artifacts.any")}
              selectedId={selectedKind}
              allId={ALL_KINDS}
              options={kindOptions.map((kind) => ({ id: kind, label: t(ARTIFACT_KIND_LABEL[kind]) }))}
              onSelect={setSelectedKind}
            />
          ) : null}
          {channelOptions.length > 0 ? (
            <FilterRow
              label={t("workspace.artifacts.channel")}
              anyLabel={t("workspace.artifacts.any")}
              selectedId={selectedChannelId}
              allId={ALL_CHANNELS}
              options={channelOptions.map((channel) => ({ id: channel.id, label: `#${channel.name}` }))}
              onSelect={setSelectedChannelId}
            />
          ) : null}
          {agentOptions.length > 0 ? (
            <FilterRow
              label={t("workspace.artifacts.agent")}
              anyLabel={t("workspace.artifacts.any")}
              selectedId={selectedAgentId}
              allId={ALL_AGENTS}
              options={agentOptions.map((agent) => ({ id: agent.id, label: agent.name }))}
              onSelect={setSelectedAgentId}
            />
          ) : null}
          {hasActiveFilters && filteredArtifacts.length > 0 ? (
            <View className="flex-row items-center justify-end px-1">
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void haptics.selection();
                  clearArtifactFilters();
                }}
                style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
              >
                <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.caption}>
                  {t("workspace.artifacts.clear")}
                </Typography.Paragraph>
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );

  const pairsHeader = (
    <View className="gap-4 pb-3">
      <UsageSegments options={segmentOptions} value={tab} onChange={setTab} />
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
      </View>
    </View>
  );

  return (
    <OpeningArtifactContext value={openingArtifactStore}>
      <View className="flex-1 bg-background">
        <Stack.Screen options={{ title: screenTitle }} />
        {canRenderArtifactList ? (
          <FlatList
            className="flex-1"
            data={artifactRows}
            keyExtractor={artifactRowKeyExtractor}
            renderItem={renderArtifactRow}
            ItemSeparatorComponent={ArtifactGridSeparator}
            ListHeaderComponent={artifactsHeader}
            ListEmptyComponent={
              <View className="items-center gap-2.5 rounded-grouped bg-grouped px-6 py-8">
                <LayoutDashboard size={28} color={mutedColor} strokeWidth={1.6} />
                <Typography.Paragraph weight="semibold" align="center">
                  {hasActiveFilters ? t("workspace.artifacts.noMatch") : t("workspace.artifacts.emptyTitle")}
                </Typography.Paragraph>
                {hasActiveFilters ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onPress={() => {
                      void haptics.selection();
                      clearArtifactFilters();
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
            }
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 32 }}
            refreshControl={
              available ? <RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} /> : undefined
            }
            initialNumToRender={6}
            maxToRenderPerBatch={6}
            windowSize={5}
          />
        ) : canRenderPairsList ? (
          <FlatList
            className="flex-1"
            data={filteredPairs}
            keyExtractor={pairKeyExtractor}
            renderItem={renderPairRow}
            ItemSeparatorComponent={PairRowSeparator}
            ListHeaderComponent={pairsHeader}
            ListEmptyComponent={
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
            }
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 32 }}
            refreshControl={
              available ? <RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} /> : undefined
            }
            initialNumToRender={14}
            maxToRenderPerBatch={14}
            windowSize={7}
          />
        ) : (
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
              artifactsError ? (
                <ErrorBanner message={artifactsError} onRetry={() => void loadArtifacts()} />
              ) : (
                <LoadingBlock />
              )
            ) : pairsError ? (
              <ErrorBanner message={pairsError} onRetry={() => void loadPairs()} />
            ) : (
              <LoadingBlock />
            )}
          </ScrollView>
        )}

        {selectedArtifact ? (
          <ArtifactPreviewModal
            serverId={serverId}
            artifact={selectedArtifact}
            agent={selectedArtifact.agentId ? agentsById.get(selectedArtifact.agentId) : undefined}
            channelName={selectedArtifact.channelId ? channelsById.get(selectedArtifact.channelId)?.name : undefined}
            online={online}
            previewMode={artifactFilePreviewMode(selectedArtifact.file)}
            opening={openingArtifactId === selectedArtifact.id}
            sharing={sharingArtifact}
            onOpenPreview={() => {
              void haptics.impact("soft");
              openFilePreview(selectedArtifact, { fromModal: true });
            }}
            onShare={() => void shareArtifactFromModal(selectedArtifact)}
            onClose={() => {
              if (!openingRef.current && !sharingRef.current) setSelectedArtifact(null);
            }}
          />
        ) : null}

        {viewingImages ? (
          <ArtifactImageViewer
            serverId={serverId}
            pages={viewingImages.pages}
            initialIndex={viewingImages.index}
            onDismissed={() => setViewingImages(null)}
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
    </OpeningArtifactContext>
  );
}

function FilterRow<T extends string>({
  label,
  anyLabel,
  selectedId,
  allId,
  options,
  onSelect,
}: {
  label: string;
  anyLabel: string;
  selectedId: T;
  allId: T;
  options: readonly { id: T; label: string }[];
  onSelect: (id: T) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerClassName="flex-row items-center gap-2"
    >
      <Typography.Paragraph weight="medium" className="pr-0.5 text-muted" style={typeScale.caption}>
        {label}
      </Typography.Paragraph>
      <FilterPill label={anyLabel} selected={selectedId === allId} onPress={() => onSelect(allId)} />
      {options.map((option) => (
        <FilterPill
          key={option.id}
          label={option.label}
          selected={selectedId === option.id}
          onPress={() => onSelect(option.id)}
        />
      ))}
    </ScrollView>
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

function ArtifactGridSeparator() {
  return <View className="h-3" />;
}

function PairRowSeparator() {
  return <View className="h-2.5" />;
}

const AgentPairRow = memo(function AgentPairRow({
  pair,
  first,
  second,
  firstName,
  secondName,
  lastSender,
  fgColor,
  onSelect,
}: {
  pair: WorkspaceAgentPair;
  first: MobileAgent | undefined;
  second: MobileAgent | undefined;
  firstName: string;
  secondName: string;
  lastSender: string;
  fgColor: string;
  onSelect: (pair: WorkspaceAgentPair) => void;
}) {
  const { t, format } = useText();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onSelect(pair)}
      className="flex-row items-center gap-3 rounded-grouped bg-grouped px-3.5 py-3"
      style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1, borderCurve: "continuous" })}
    >
      <View className="flex-row items-center">
        {first ? (
          <BloubAvatarThumbnail
            agentId={first.id}
            serverId={first.serverId}
            hue={first.avatarHue}
            seed={first.avatarSeed}
            size={30}
          />
        ) : (
          <View className="size-7 items-center justify-center rounded-full bg-control">
            <ArrowLeftRight size={14} color={fgColor} />
          </View>
        )}
        {second ? (
          <View className="-ml-2">
            <BloubAvatarThumbnail
              agentId={second.id}
              serverId={second.serverId}
              hue={second.avatarHue}
              seed={second.avatarSeed}
              size={30}
            />
          </View>
        ) : null}
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-baseline justify-between gap-2">
          <Typography.Paragraph weight="semibold" numberOfLines={1} className="min-w-0 flex-1" style={typeScale.small}>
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
});

const ArtifactGridCard = memo(function ArtifactGridCard({
  serverId,
  artifact,
  agent,
  channelName,
  online,
  onPress,
  onLongPress,
}: {
  serverId: string;
  artifact: WorkspaceArtifactRecord;
  agent: MobileAgent | undefined;
  channelName: string | undefined;
  online: boolean;
  onPress: (artifact: WorkspaceArtifactRecord) => void;
  onLongPress: (artifact: WorkspaceArtifactRecord) => void;
}) {
  const { t, format } = useText();
  const mutedColor = String(useThemeColor("muted"));
  const opening = useIsArtifactOpening(artifact.id);
  const thumbUri = useArtifactThumbnailUri(serverId, artifact, online);
  const thumbRecyclingKey = artifactThumbnailRecyclingKey(artifact);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("workspace.artifact.label", {
        kind: t(ARTIFACT_KIND_LABEL[artifact.kind]),
        title: artifact.title,
      })}
      disabled={opening}
      onPress={() => onPress(artifact)}
      onLongPress={() => onLongPress(artifact)}
      className="flex-1 overflow-hidden rounded-grouped bg-grouped"
      style={({ pressed }) => ({ opacity: pressed || opening ? 0.72 : 1, borderCurve: "continuous" })}
    >
      <View className="h-28 w-full items-center justify-center bg-control">
        {thumbUri ? (
          <Image
            source={thumbUri}
            recyclingKey={thumbRecyclingKey}
            contentFit="cover"
            transition={0}
            accessibilityLabel={artifact.title}
            style={{ width: "100%", height: "100%" }}
          />
        ) : (
          <ArtifactKindIcon kind={artifact.kind} size={28} color={mutedColor} />
        )}
        {opening ? (
          <View className="absolute inset-0 items-center justify-center bg-background/60">
            <ActivityIndicator />
          </View>
        ) : null}
      </View>
      <View className="gap-1.5 p-3">
        <Typography.Paragraph weight="semibold" numberOfLines={2} style={typeScale.small}>
          {artifact.title}
        </Typography.Paragraph>
        <View className="flex-row items-center gap-1.5">
          {agent ? (
            <BloubAvatarThumbnail
              agentId={agent.id}
              serverId={agent.serverId}
              hue={agent.avatarHue}
              seed={agent.avatarSeed}
              size={16}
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
});

function ArtifactImageViewer({
  serverId,
  pages,
  initialIndex,
  onDismissed,
}: {
  serverId: string;
  pages: ImageViewerPage[];
  initialIndex: number;
  onDismissed: () => void;
}) {
  const hiddenSource = useSharedValue<string | null>(null);
  const [index, setIndex] = useState(initialIndex);
  const page = pages[index] ?? pages[initialIndex];
  const file = useAttachmentFile(serverId, page?.attachment ?? PLACEHOLDER_IMAGE_ATTACHMENT, Boolean(page));
  return (
    <ImageViewer
      serverId={serverId}
      pages={pages}
      initialIndex={initialIndex}
      hiddenSource={hiddenSource}
      busy={file.busy}
      onShare={file.share}
      onSave={file.saveToPhotos}
      onIndexChange={setIndex}
      onDismissed={onDismissed}
    />
  );
}

function ArtifactPreviewModal({
  serverId,
  artifact,
  agent,
  channelName,
  online,
  previewMode,
  opening,
  sharing,
  onOpenPreview,
  onShare,
  onClose,
}: {
  serverId: string;
  artifact: WorkspaceArtifactRecord;
  agent: MobileAgent | undefined;
  channelName: string | undefined;
  online: boolean;
  previewMode: ArtifactFilePreviewMode;
  opening: boolean;
  sharing: boolean;
  onOpenPreview: () => void;
  onShare: () => void;
  onClose: () => void;
}) {
  const { t, format } = useText();
  const insets = useSafeAreaInsets();
  const actions = useMobileWorkspaceActions();
  const [foreground, muted, accentForeground] = useThemeColor(["foreground", "muted", "accent-foreground"]);
  const fgColor = String(foreground);
  const mutedColor = String(muted);
  const accentFgColor = String(accentForeground);
  const thumbUri = useArtifactThumbnailUri(serverId, artifact, online);
  const thumbRecyclingKey = artifactThumbnailRecyclingKey(artifact);

  const openUrl = useCallback(() => {
    if (!artifact.url) return;
    void haptics.impact("soft");
    void Linking.openURL(artifact.url).catch(() => {
      const text = currentText();
      Alert.alert(text.t("mobile.chat.markdown.linkFailedTitle"), text.t("mobile.chat.markdown.linkFailedMessage"));
    });
  }, [artifact.url]);

  const openSource = useCallback(() => {
    void haptics.impact("soft");
    onClose();
    if (artifact.channelId) {
      const targetChannelId = artifact.channelId;
      actions.spacesStore.followConversation(serverId, { channelId: targetChannelId });
      void waitForIosModalDismiss().then(() => openChannelChat(targetChannelId, serverId));
      return;
    }
    if (artifact.agentId) {
      const targetAgentId = artifact.agentId;
      actions.spacesStore.followConversation(serverId, { agentId: targetAgentId });
      void waitForIosModalDismiss().then(() => openAgentChat(targetAgentId));
    }
  }, [actions.spacesStore, artifact.agentId, artifact.channelId, onClose, serverId]);

  const previewThumbnail = (
    <View
      className="h-52 w-full items-center justify-center overflow-hidden rounded-grouped bg-control"
      style={{ borderCurve: "continuous" }}
    >
      {thumbUri ? (
        <Image
          source={thumbUri}
          recyclingKey={thumbRecyclingKey}
          contentFit="contain"
          transition={0}
          accessibilityLabel={artifact.title}
          style={{ width: "100%", height: "100%" }}
        />
      ) : (
        <ArtifactKindIcon kind={artifact.kind} size={44} color={mutedColor} />
      )}
    </View>
  );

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
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            isDisabled={opening || sharing}
            accessibilityLabel={t("common.close")}
            onPress={onClose}
          >
            <X size={18} color={fgColor} strokeWidth={2} />
          </Button>
        </View>

        <ScrollView className="flex-1" contentContainerClassName="gap-4 p-4">
          {previewMode ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("mobile.chat.attachment.preview", { name: artifact.file?.name ?? artifact.title })}
              disabled={opening}
              onPress={onOpenPreview}
              style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}
            >
              {previewThumbnail}
            </Pressable>
          ) : (
            previewThumbnail
          )}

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
            {previewMode ? (
              <Button variant="primary" isDisabled={opening} onPress={onOpenPreview}>
                <Eye size={16} color={accentFgColor} strokeWidth={2} />
                <Button.Label>{opening ? t("common.loading") : t("workspace.artifact.open")}</Button.Label>
              </Button>
            ) : null}

            {artifact.url ? (
              <Button variant={previewMode ? "secondary" : "primary"} onPress={openUrl}>
                <ExternalLink size={16} color={previewMode ? fgColor : accentFgColor} strokeWidth={2} />
                <Button.Label>{t("workspace.artifact.open")}</Button.Label>
              </Button>
            ) : null}

            {artifact.file || artifact.url ? (
              <Button variant="secondary" isDisabled={sharing} onPress={onShare}>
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
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedBefore, setFailedBefore] = useState<number | undefined>(undefined);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollToEndPendingRef = useRef(true);
  const exchangeSeqRef = useRef(0);

  const agentName = useCallback(
    (id: string) => agentsById.get(id)?.name ?? t("mobile.workspace.needsYou.unknownAgent"),
    [agentsById, t],
  );

  const openSenderChat = useCallback(
    (agentId: string) => {
      void haptics.impact("soft");
      onClose();
      actions.spacesStore.followConversation(serverId, { agentId });
      void waitForIosModalDismiss().then(() => openAgentChat(agentId));
    },
    [actions.spacesStore, onClose, serverId],
  );

  const loadExchange = useCallback(
    async (before?: number, options?: { preserveExisting?: boolean }) => {
      const seq = ++exchangeSeqRef.current;
      const preserveExisting = Boolean(options?.preserveExisting);
      if (before !== undefined || preserveExisting) scrollToEndPendingRef.current = false;
      if (!preserveExisting) setLoading(true);
      setError(null);
      setFailedBefore(undefined);
      try {
        const result = await actions.channelsApi(serverId).workspaceAgentExchange({
          agentIds: [pair.agentIds[0], pair.agentIds[1]],
          ...(before === undefined ? {} : { before }),
        });
        if (seq !== exchangeSeqRef.current) return;
        setMessages((current) => {
          if (before !== undefined) {
            const existing = current ?? [];
            const seen = new Set(existing.map((item) => item.id));
            return [...result.messages.filter((item) => !seen.has(item.id)), ...existing];
          }
          if (preserveExisting && current && current.length > 0) {
            const byId = new Map(current.map((item) => [item.id, item]));
            for (const item of result.messages) byId.set(item.id, item);
            return [...byId.values()].sort((left, right) => left.createdAt - right.createdAt);
          }
          return result.messages;
        });
        if (before !== undefined || !preserveExisting) {
          setHasOlder(result.hasOlder);
        }
      } catch {
        if (seq !== exchangeSeqRef.current) return;
        setError(currentText().t("workspace.agentTalk.loadFailed"));
        setFailedBefore(before);
        if (before === undefined && !preserveExisting) setMessages([]);
      } finally {
        if (seq === exchangeSeqRef.current && !preserveExisting) {
          setLoading(false);
        }
      }
    },
    [actions, pair.agentIds, serverId],
  );

  useEffect(() => {
    scrollToEndPendingRef.current = true;
    void loadExchange();
  }, [loadExchange]);

  const onRefresh = useCallback(async () => {
    if (refreshing || loading) return;
    setRefreshing(true);
    try {
      await loadExchange(undefined, { preserveExisting: true });
    } finally {
      setRefreshing(false);
    }
  }, [loadExchange, loading, refreshing]);

  const title = t("workspace.agentTalk.pair", {
    first: agentName(pair.agentIds[0]),
    second: agentName(pair.agentIds[1]),
  });
  const shownCount = Math.max(pair.count, messages?.length ?? 0);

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
              {t("workspace.agentTalk.count", { count: shownCount })}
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
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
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
                        <BloubAvatarThumbnail
                          agentId={sender.id}
                          serverId={sender.serverId}
                          hue={sender.avatarHue}
                          seed={sender.avatarSeed}
                          size={24}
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

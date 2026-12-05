/*
 * Where the Fleet and the Artifacts views get their data. Each view reads one small interface, so a
 * host endpoint for the fleet status or an artifacts index plugs in later without a change to the
 * views. Until then the workspace builds both from what it already has: the agent list with its
 * runtime state, the channel list, and the channel messages it has read.
 */

import type {
  AgentEvent,
  ChannelMessage,
  ChannelSummary,
  TeamRealtimeEvent,
  WorkspaceArtifactRecord,
  WorkspaceFleetAgent,
} from "@openbot/contracts/ipc";
import type { AgentProfile } from "@openbot/ui/data";
import type { SidebarAgentState } from "@openbot/ui/features/sidebar/sidebar-types";
import type { FleetAgent } from "@openbot/ui/features/workspace/FleetView";
import type { WorkspaceArtifact } from "@openbot/ui/features/workspace/workspace-types";
import { currentText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { ChannelsPort } from "../channels/channels-port";
import { agentMember, memberById, messageArtifacts, type WorkspaceDirectory } from "./workspace-model";

/** The live state of every agent, for the Fleet view. */
export interface WorkspaceFleetSource {
  agents: () => readonly FleetAgent[];
  /** True while the first answer of a remote source is on its way. */
  loading?: () => boolean;
  /** Asks the source for a fresh state, such as when the view opens. */
  refresh?: () => void;
}

/** The deliverables of the agents, for the Artifacts view and the channel's artifacts panel. */
export interface WorkspaceArtifactsSource {
  /** All artifacts of the workspace, or those of one channel, newest first. */
  artifacts: (scope?: { channelId?: string | undefined }) => readonly WorkspaceArtifact[];
  loading?: () => boolean;
  refresh?: (scope?: { channelId?: string | undefined }) => void;
}

export interface LocalFleetInput {
  agents: () => readonly AgentProfile[];
  agentStates: () => Readonly<Record<string, SidebarAgentState>>;
  channels: () => readonly ChannelSummary[];
  readerName: () => string;
}

/**
 * The fleet from the agent list and its runtime state. A working agent names the channel where it
 * has a running task; cost and time wait for the host's fleet endpoint.
 */
export function createLocalFleetSource(input: LocalFleetInput): WorkspaceFleetSource {
  const agents = createMemo((): FleetAgent[] => {
    const states = input.agentStates();
    const channels = input.channels();
    return input.agents().map((agent) => {
      const state = states[agent.id];
      const channel = channels.find(
        (summary) =>
          !summary.archived &&
          summary.activeTasks > 0 &&
          (summary.threads?.some((thread) => thread.agentId === agent.id) ??
            summary.members.some((member) => member.agentId === agent.id)),
      );
      const status: FleetAgent["status"] =
        state?.kind === "working"
          ? { state: "working", task: agent.preview || agent.title || agent.name, channelName: channel?.name }
          : state?.kind === "waiting"
            ? { state: "waiting", personName: input.readerName(), channelName: channel?.name }
            : { state: "idle" };
      return {
        member: agentMember(agent, state?.kind === "working"),
        title: agent.title || undefined,
        status,
        currentStep: state?.kind === "waiting" ? (state.detail ?? undefined) : undefined,
      };
    });
  });
  return { agents };
}

/**
 * The artifacts from the channel messages this client has read: links to hosted apps and sites,
 * pages, documents and the files that agents attached. Each channel page that the reader opens adds
 * its artifacts; the list lasts for the session.
 */
export function createMessageArtifactsSource(directory: () => WorkspaceDirectory) {
  const [byChannel, setByChannel] = createSignal<ReadonlyMap<string, readonly WorkspaceArtifact[]>>(new Map());
  /** The artifacts of each message already read. A new page adds messages; it does not change the others. */
  const scanned = new WeakMap<
    ChannelMessage,
    { directory: WorkspaceDirectory; channelName: string; artifacts: readonly WorkspaceArtifact[] }
  >();
  const source: WorkspaceArtifactsSource = {
    artifacts: (scope) => {
      const map = byChannel();
      const list = scope?.channelId ? (map.get(scope.channelId) ?? []) : [...map.values()].flat();
      return [...list].sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0));
    },
  };
  return {
    source,
    /** Records the artifacts of the messages of one channel that the client read. */
    note(channelId: string, channelName: string, messages: readonly ChannelMessage[]) {
      const current = directory();
      const found = messages.flatMap((entry) => {
        // Only agents deliver artifacts, and a message keeps its object until it changes.
        if (entry.author.kind !== "agent") return [];
        const known = scanned.get(entry);
        if (known && known.directory === current && known.channelName === channelName) return known.artifacts;
        const artifacts = messageArtifacts(current, entry, channelName);
        scanned.set(entry, { directory: current, channelName, artifacts });
        return artifacts;
      });
      setByChannel((current) => {
        const known = current.get(channelId) ?? [];
        const ids = new Set(found.map((artifact) => artifact.id));
        const merged = [...found, ...known.filter((artifact) => !ids.has(artifact.id))];
        if (merged.length === known.length && merged.every((artifact, index) => artifact.id === known[index]?.id))
          return current;
        const next = new Map(current);
        next.set(channelId, merged);
        return next;
      });
    },
  };
}

/** The fleet that the host reports (`workspaceFleet`), with the local one until it answers or where it cannot. */
export function createHostFleetSource(input: {
  port: () => ChannelsPort;
  directory: () => WorkspaceDirectory;
  channels: () => readonly ChannelSummary[];
  onHostEvent: (listener: (event: AgentEvent | TeamRealtimeEvent) => void) => () => void;
  fallback: WorkspaceFleetSource;
  storageKey?: (() => string) | undefined;
  connectionReady?: (() => boolean) | undefined;
}): WorkspaceFleetSource {
  const [hosted, setHosted] = createSignal<readonly WorkspaceFleetAgent[] | null>(null);
  const [loading, setLoading] = createSignal(false);
  let failed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  let generation = 0;
  let currentKey = untrack(() => input.storageKey?.() ?? "");
  if (input.storageKey || input.connectionReady) {
    createEffect(
      () => ({
        key: input.storageKey?.() ?? "",
        ready: input.connectionReady?.() ?? true,
      }),
      (next, previous) => {
        if (previous !== undefined && next.key !== previous.key) {
          currentKey = next.key;
          generation += 1;
          failed = false;
          clearTimeout(timer);
          setHosted(null);
          setLoading(false);
        } else if (previous !== undefined && next.ready && !previous.ready) {
          failed = false;
        }
      },
    );
  }
  async function load(explicit = false) {
    if (input.connectionReady && !input.connectionReady()) return;
    const read = input.port().agent.workspaceFleet;
    if (!read) return;
    if (explicit) failed = false;
    else if (failed) return;
    const gen = ++generation;
    const keyAtStart = currentKey;
    last = Date.now();
    setLoading(hosted() === null);
    try {
      const fleet = await read({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      if (gen !== generation || keyAtStart !== currentKey) return;
      failed = false;
      setHosted(fleet.agents);
    } catch {
      // Suppress automatic event-driven polls until reconnect, server switch, or an explicit refresh.
      if (gen === generation && keyAtStart === currentKey) failed = true;
    } finally {
      if (gen === generation) setLoading(false);
    }
  }
  /** At most one read a second: the host sends its change event that often while agents work. */
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => void load(), Math.max(0, 1_000 - (Date.now() - last)));
  }
  const unsubscribe = input.onHostEvent((event) => {
    if (event.type === "workspace-fleet-changed" && hosted() !== null) schedule();
  });
  onCleanup(() => {
    unsubscribe();
    clearTimeout(timer);
  });
  const agents = createMemo((): readonly FleetAgent[] => {
    const records = hosted();
    if (!records) return input.fallback.agents();
    const directory = input.directory();
    const channelName = (id: string | undefined) =>
      id ? input.channels().find((channel) => channel.id === id)?.name : undefined;
    const { t } = currentText();
    return directory.agents.map((agent): FleetAgent => {
      const record = records.find((entry) => entry.agentId === agent.id);
      const status = record?.status;
      const work: FleetAgent["status"] =
        status?.kind === "working"
          ? { state: "working", task: status.what, channelName: channelName(status.channelId) }
          : status?.kind === "waiting"
            ? {
                state: "waiting",
                personName: status.forMemberId ? memberById(directory, status.forMemberId).name : directory.reader.name,
                channelName: channelName(status.channelId),
                ...(status.reason === "usage-limit" ? { usageLimit: { resetsAt: status.resetsAt } } : {}),
              }
            : status?.kind === "queued"
              ? {
                  state: "working",
                  task: t("workspace.app.fleet.queued", { count: status.count }),
                  queued: status.count,
                }
              : { state: "idle" };
      return {
        member: agentMember(agent, status?.kind === "working"),
        title: agent.title || undefined,
        status: work,
        currentStep: record?.currentStep,
        ...(status?.kind === "working" && status.model ? { model: status.model, modelReason: status.modelReason } : {}),
        todayCostUsd: record?.todayCostUsd,
        todayDurationMs: record?.todayDurationMs,
        currentTicket: record?.currentTicket,
        ...(status?.kind === "working"
          ? { run: { channelId: status.channelId, taskId: status.taskId, startedAt: status.startedAt } }
          : {}),
      };
    });
  });
  return { agents, loading, refresh: () => void load(true) };
}

/** The address of the image that the host drew of an artifact's page, or undefined while there is none. */
export type ArtifactThumbnailUrl = (
  record: WorkspaceArtifactRecord & { thumbnailVersion: string },
) => string | undefined;

/**
 * The desktop address of the host's image of an artifact page: `openbot-avatar` for this computer and
 * `openbot-remote-avatar` for a joined server, which main reads through the Team API.
 */
export function desktopArtifactThumbnailUrl(
  serverId: string,
  local: boolean,
  record: { id: string; thumbnailVersion: string },
): string {
  const version = encodeURIComponent(record.thumbnailVersion);
  const artifactId = encodeURIComponent(record.id);
  return local
    ? `openbot-avatar://artifact/${artifactId}?v=${version}`
    : `openbot-remote-avatar://${encodeURIComponent(serverId)}/artifact/${artifactId}?v=${version}`;
}

function artifactView(
  directory: WorkspaceDirectory,
  channels: readonly ChannelSummary[],
  record: WorkspaceArtifactRecord,
  thumbnail: ArtifactThumbnailUrl | undefined,
): WorkspaceArtifact {
  const agent = record.agentId ? directory.agents.find((candidate) => candidate.id === record.agentId) : undefined;
  const version = record.thumbnailVersion;
  return {
    id: record.id,
    kind: record.kind,
    title: record.title,
    description: record.description,
    url: record.url,
    thumbnailUrl:
      record.thumbnailUrl ?? (version && thumbnail ? thumbnail({ ...record, thumbnailVersion: version }) : undefined),
    agent: agent ? agentMember(agent) : undefined,
    channelId: record.channelId,
    channelName: record.channelId ? channels.find((channel) => channel.id === record.channelId)?.name : undefined,
    costUsd: record.costUsd,
    durationMs: record.durationMs,
    createdAt: record.updatedAt,
  };
}

/** An address as the host keys an artifact: no fragment and no trailing slash. */
function comparableUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/u, "")}${parsed.search}`;
  } catch {
    return url;
  }
}

/**
 * The artifacts index of the host (`workspaceArtifacts`), for the whole workspace and for one
 * channel. Until it answers, or on a host without it, the artifacts of the messages read stand in.
 */
export function createHostArtifactsSource(input: {
  port: () => ChannelsPort;
  directory: () => WorkspaceDirectory;
  channels: () => readonly ChannelSummary[];
  onHostEvent: (listener: (event: AgentEvent | TeamRealtimeEvent) => void) => () => void;
  fallback: WorkspaceArtifactsSource;
  /** The image of an artifact page that the host drew. Absent, the cards keep their drawing. */
  thumbnailUrl?: ArtifactThumbnailUrl | undefined;
  storageKey?: (() => string) | undefined;
  connectionReady?: (() => boolean) | undefined;
}) {
  const [records, setRecords] = createSignal<ReadonlyMap<string, readonly WorkspaceArtifactRecord[]>>(new Map());
  const [loading, setLoading] = createSignal(false);
  let failed = false;
  let generation = 0;
  let currentKey = untrack(() => input.storageKey?.() ?? "");
  const watched = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const scopeKey = (channelId?: string) => channelId ?? "*";
  /** The reads again that wait for the host's first image of a page, per scope. */
  const thumbnailRetries = new Map<string, number>();
  if (input.storageKey || input.connectionReady) {
    createEffect(
      () => ({
        key: input.storageKey?.() ?? "",
        ready: input.connectionReady?.() ?? true,
      }),
      (next, previous) => {
        if (previous !== undefined && next.key !== previous.key) {
          currentKey = next.key;
          generation += 1;
          failed = false;
          watched.clear();
          thumbnailRetries.clear();
          for (const timer of timers.values()) clearTimeout(timer);
          timers.clear();
          setRecords(new Map());
          setLoading(false);
        } else if (previous !== undefined && next.ready && !previous.ready) {
          failed = false;
        }
      },
    );
  }
  async function load(channelId?: string, explicit = false) {
    if (input.connectionReady && !input.connectionReady()) return;
    const read = input.port().agent.workspaceArtifacts;
    if (!read) return;
    if (explicit) failed = false;
    else if (failed) return;
    const gen = generation;
    const keyAtStart = currentKey;
    const key = scopeKey(channelId);
    watched.add(key);
    setLoading(!records().has(key));
    try {
      const result = await read({ ...(channelId ? { channelId } : {}), limit: 200 });
      if (gen !== generation || keyAtStart !== currentKey) return;
      failed = false;
      setRecords((current) => new Map(current).set(key, result.artifacts));
      // The host draws a new page after the list that asked for it: one read later shows its image.
      const waiting = result.artifacts.some(
        (record) => record.url && !record.thumbnailVersion && !record.file && record.kind !== "doc",
      );
      const retries = thumbnailRetries.get(key) ?? 0;
      if (waiting && retries < 3 && input.thumbnailUrl) {
        thumbnailRetries.set(key, retries + 1);
        clearTimeout(timers.get(key));
        timers.set(
          key,
          setTimeout(() => void load(channelId), 20_000),
        );
      }
    } catch {
      if (gen === generation && keyAtStart === currentKey) failed = true;
    } finally {
      if (gen === generation) setLoading(false);
    }
  }
  const unsubscribe = input.onHostEvent((event) => {
    if (event.type !== "channel-message" && event.type !== "channel-message-removed") return;
    for (const key of [scopeKey(event.channelId), scopeKey()]) {
      if (!watched.has(key)) continue;
      clearTimeout(timers.get(key));
      timers.set(
        key,
        setTimeout(() => void load(key === "*" ? undefined : key), 2_000),
      );
    }
  });
  onCleanup(() => {
    unsubscribe();
    for (const timer of timers.values()) clearTimeout(timer);
  });
  const source: WorkspaceArtifactsSource = {
    artifacts: (scope) => {
      const list = records().get(scopeKey(scope?.channelId));
      if (!list) return input.fallback.artifacts(scope);
      const directory = input.directory();
      const channels = input.channels();
      return list.map((record) => artifactView(directory, channels, record, input.thumbnailUrl));
    },
    loading,
    refresh: (scope) => void load(scope?.channelId, true),
  };
  return {
    source,
    /**
     * The host's image of the page at `url`, as a link of a message in `channelId` names it. The first
     * ask reads the channel's artifacts; the image shows when the host has drawn the page.
     */
    thumbnailFor: (url: string, channelId: string): string | undefined => {
      const thumbnail = input.thumbnailUrl;
      if (!thumbnail || failed) return undefined;
      const key = scopeKey(channelId);
      // Read outside the card's computation, which only reads.
      if (!watched.has(key)) {
        watched.add(key);
        queueMicrotask(() => void load(channelId));
      }
      const wanted = comparableUrl(url);
      const record = records()
        .get(key)
        ?.find((candidate) => candidate.url && comparableUrl(candidate.url) === wanted);
      const version = record?.thumbnailVersion;
      return record && version
        ? (record.thumbnailUrl ?? thumbnail({ ...record, thumbnailVersion: version }))
        : undefined;
    },
    /** The record of an artifact, to open its file. */
    record: (id: string) => {
      for (const list of records().values()) {
        const found = list.find((record) => record.id === id);
        if (found) return found;
      }
      return undefined;
    },
  };
}

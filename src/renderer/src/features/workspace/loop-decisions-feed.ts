import type { LoopDecision } from "@openbot/contracts/ipc";
import { createEffect, createSignal, getOwner, onCleanup, untrack } from "solid-js";
import type { useWorkspace } from "./workspace-context";
import { refreshOnReturn, singleFlight } from "./workspace-host-feeds";

/** How often "Needs you" reads the loop decisions of every space, while the window is visible. */
const POLL_MS = 60_000;

type Workspace = ReturnType<typeof useWorkspace>;

interface Feed {
  decisions: () => readonly LoopDecision[];
  settled: () => boolean;
  refresh: () => void;
  syncScope: (key: string) => void;
  users: number;
  stop: () => void;
}

const feeds = new WeakMap<Workspace, Feed>();

/** The spaces whose decisions count: every space, or the one of a workspace without spaces. */
function spaceIds(ws: Workspace): string[] {
  return ws.spaces.available() ? ws.spaces.list().map((space) => space.id) : [ws.spaces.current()];
}

/**
 * The loop decisions that wait for the reader in every space, read with `decisionsOnly`, so a count
 * costs no board. A decision of a space that does not show still waits for the owner: Today, the top
 * bar and the phone's badge count it, so none goes unseen. One feed per workspace, shared by its
 * readers, and stopped when the last of them goes. A host without loops gives none. A space whose read
 * fails keeps the decisions it showed, so a short outage does not hide them.
 */
export function useLoopDecisions(ws: Workspace): Pick<Feed, "decisions" | "refresh" | "settled"> {
  let feed = feeds.get(ws);
  if (!feed) {
    // The first read starts in the component that asked for the feed.
    const [decisions, setDecisions] = createSignal<readonly LoopDecision[]>([], { ownedWrite: true });
    const [settled, setSettled] = createSignal(false, { ownedWrite: true });
    let scopeKey = untrack(() => ws.env.storageKey());
    let changes = 0;
    const syncScope = (key: string) => {
      if (key === scopeKey) return;
      scopeKey = key;
      changes += 1;
      setDecisions([]);
      setSettled(false);
    };
    const refresh = singleFlight(() => {
      const keyAtStart = ws.env.storageKey();
      syncScope(keyAtStart);
      const read = ws.channels.port().agent.workspaceLoops;
      if (!read) {
        if (keyAtStart === scopeKey) setSettled(true);
        return undefined;
      }
      const asked = changes;
      const known = decisions();
      return Promise.all(
        spaceIds(ws).map((spaceId) =>
          read({ spaceId, decisionsOnly: true }).then(
            (board) => board.decisions.filter((decision) => decision.status === "pending"),
            // One space that fails keeps the others, and its own last list.
            (): LoopDecision[] => known.filter((decision) => decision.spaceId === spaceId),
          ),
        ),
      ).then((lists) => {
        if (asked === changes && keyAtStart === scopeKey) {
          setDecisions(lists.flat());
          setSettled(true);
        }
      });
    });
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, POLL_MS);
    const created: Feed = {
      decisions,
      settled,
      refresh,
      syncScope,
      users: 0,
      stop: () => window.clearInterval(timer),
    };
    feeds.set(ws, created);
    feed = created;
  }
  const current = feed;
  current.syncScope(untrack(() => ws.env.storageKey()));
  current.users += 1;
  const loops = () => Boolean(ws.channels.port().agent.workspaceLoops);
  // The spaces come after the first read: a new space is read at once, not a minute later.
  if (getOwner())
    createEffect(
      () => spaceIds(ws).join(" "),
      (key, previous) => {
        if (previous !== undefined && key !== previous) current.refresh();
      },
    );
  refreshOnReturn(ws, loops, current.refresh, current.syncScope);
  if (getOwner())
    onCleanup(() => {
      current.users -= 1;
      if (current.users > 0) return;
      current.stop();
      feeds.delete(ws);
    });
  return { decisions: current.decisions, refresh: current.refresh, settled: current.settled };
}

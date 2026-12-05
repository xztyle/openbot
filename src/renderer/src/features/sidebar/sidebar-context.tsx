import type { ServerSummary, SidebarLayoutAction, SidebarLayoutSnapshot } from "@openbot/contracts/ipc";
import { currentText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import { serverSupportsCapability } from "../servers/server-capabilities";
import { useServers } from "../servers/servers-context";
import {
  normalizeSidebarPeopleOrder,
  readSidebarPeopleOrder,
  type SidebarPeopleOrderByServer,
  writeSidebarPeopleOrder,
} from "./sidebar-people-order";
import { sidebarPort } from "./sidebar-port";
import { createSidebarPreferences } from "./sidebar-preferences";
import { defaultSidebarLayout } from "./sidebar-sections";

/**
 * The shape of the agent list: the host's own section layout, plus the three
 * things the user arranges here and this computer remembers - pinned items,
 * people order and collapsed sections.
 *
 * Those three are stored per server and read under `activeServerId()`, so they
 * are *not* torn down on a switch: `localStorage` holds every server's
 * arrangement at once and switching back has to restore it. The layout is the
 * opposite - it belongs to the host, is refetched on every mount of the keyed
 * server scope, and so is the only piece of this module a switch discards.
 *
 * `removePinnedItemEverywhere` is the one write that ignores the active server.
 * A deleted agent has to lose its pin on every server that pinned it, because
 * nothing will ever re-render that entry into a valid state again.
 *
 * Ungated - see `app-providers.tsx`.
 */
/** Applies an optimistic preview of a layout action while the host commits it, or null when the host assigns IDs. */
function optimisticSidebarLayout(
  current: SidebarLayoutSnapshot,
  action: SidebarLayoutAction,
): SidebarLayoutSnapshot | null {
  switch (action.type) {
    case "create":
      return null;
    case "rename": {
      const name = action.name.trim();
      if (!name) return null;
      return {
        ...current,
        sections: current.sections.map((section) => (section.id === action.sectionId ? { ...section, name } : section)),
      };
    }
    case "delete":
      return {
        ...current,
        sections: current.sections.filter((section) => section.id !== action.sectionId),
        order: current.order.filter((sectionId) => sectionId !== action.sectionId),
        agentAssignments: Object.fromEntries(
          Object.entries(current.agentAssignments).filter(([, sectionId]) => sectionId !== action.sectionId),
        ),
      };
    case "move": {
      const index = current.order.indexOf(action.sectionId);
      if (index < 0) return null;
      const targetIndex = index + (action.direction === "up" ? -1 : 1) * (action.steps ?? 1);
      if (targetIndex < 0 || targetIndex >= current.order.length) return current;
      const order = [...current.order];
      const [movedSectionId] = order.splice(index, 1);
      if (!movedSectionId) return null;
      order.splice(targetIndex, 0, movedSectionId);
      return { ...current, order };
    }
    case "assign": {
      const agentAssignments = { ...current.agentAssignments };
      if (action.sectionId === null) delete agentAssignments[action.agentId];
      else agentAssignments[action.agentId] = action.sectionId;
      return { ...current, agentAssignments };
    }
    case "move-agent": {
      const agentOrder = current.agentOrder.filter((agentId) => agentId !== action.agentId);
      let insertionIndex = agentOrder.length;
      if (action.beforeAgentId !== null) {
        const beforeIndex = agentOrder.indexOf(action.beforeAgentId);
        if (beforeIndex >= 0) insertionIndex = beforeIndex;
      } else {
        for (const [index, agentId] of agentOrder.entries()) {
          if ((current.agentAssignments[agentId] ?? null) === action.sectionId) insertionIndex = index + 1;
        }
      }
      agentOrder.splice(insertionIndex, 0, action.agentId);
      const agentAssignments = { ...current.agentAssignments };
      if (action.sectionId === null) delete agentAssignments[action.agentId];
      else agentAssignments[action.agentId] = action.sectionId;
      return { ...current, agentAssignments, agentOrder };
    }
  }
}

const Sidebar = createSimpleContext({
  name: "Sidebar",
  init: () => {
    const { activeServerId, activeServerSupportsCapability } = useServers();

    const [sidebarLayout, setSidebarLayoutRaw] = createSignal<SidebarLayoutSnapshot>(defaultSidebarLayout());
    /** Monotonic mutation sequence and last host-confirmed layout for optimistic rollback and stale-response drops. */
    let layoutMutationSeq = 0;
    let lastConfirmedLayout: SidebarLayoutSnapshot | null = null;
    const setSidebarLayout = (
      next: SidebarLayoutSnapshot | ((current: SidebarLayoutSnapshot) => SidebarLayoutSnapshot),
    ) => {
      const applied = setSidebarLayoutRaw(next);
      lastConfirmedLayout = applied;
      return applied;
    };
    createEffect(
      () => activeServerId(),
      () => {
        layoutMutationSeq += 1;
        lastConfirmedLayout = null;
      },
    );
    const [sidebarPeopleOrderByServer, setSidebarPeopleOrderByServer] = createSignal<SidebarPeopleOrderByServer>(
      readSidebarPeopleOrder(),
    );
    const preferences = createSidebarPreferences({ scope: activeServerId });

    const sidebarPeopleOrder = createMemo(() => sidebarPeopleOrderByServer()[activeServerId()] ?? []);

    /**
     * The layout read for a server load, answering the default where the host has no layout to give.
     * A remote host that has connected but not yet answered the handshake answers null: its
     * capabilities are not known, so the current layout stays until the negotiated load reads it.
     */
    function loadLayout(server: ServerSummary | undefined): Promise<SidebarLayoutSnapshot | null> {
      if (server?.kind === "remote" && server.compatibility?.hostAppVersion === null) return Promise.resolve(null);
      return serverSupportsCapability(server, "sidebar-layout")
        ? sidebarPort().agent.getSidebarLayout()
        : Promise.resolve(defaultSidebarLayout());
    }

    async function applySidebarLayoutAction(action: SidebarLayoutAction): Promise<SidebarLayoutSnapshot> {
      if (!activeServerSupportsCapability("sidebar-layout")) {
        throw new Error(currentText().t("sidebar.section.layoutUnsupported"));
      }
      const serverId = activeServerId();
      const seq = ++layoutMutationSeq;
      const previous = sidebarLayout();
      const optimistic = optimisticSidebarLayout(previous, action);
      if (optimistic) setSidebarLayoutRaw(optimistic);
      try {
        const layout = await sidebarPort().agent.mutateSidebarLayout(action);
        if (activeServerId() === serverId && seq === layoutMutationSeq) {
          lastConfirmedLayout = layout;
          setSidebarLayoutRaw(layout);
        }
        return layout;
      } catch (error) {
        if (activeServerId() === serverId && seq === layoutMutationSeq && optimistic) {
          setSidebarLayoutRaw(lastConfirmedLayout ?? previous);
        }
        throw error;
      }
    }

    async function mutateSidebarLayout(action: SidebarLayoutAction): Promise<void> {
      await applySidebarLayoutAction(action);
    }

    function reorderSidebarPeople(memberIds: string[]): void {
      const serverId = activeServerId().trim();
      if (!serverId) return;
      setSidebarPeopleOrderByServer((current) => {
        const order = normalizeSidebarPeopleOrder(memberIds);
        const next = { ...current };
        if (order.length > 0) next[serverId] = order;
        else delete next[serverId];
        writeSidebarPeopleOrder(next);
        return next;
      });
    }

    return {
      sidebarLayout,
      setSidebarLayout,
      loadLayout,
      mutateSidebarLayout,
      applySidebarLayoutAction,
      ...preferences,
      sidebarPeopleOrder,
      reorderSidebarPeople,
    };
  },
});

export const SidebarProvider = Sidebar.provider;
export const useSidebar = Sidebar.use;

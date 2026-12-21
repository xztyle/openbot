import type { AgentMailbox } from "@openbot/contracts/team-protocol/agent-mailboxes-v1";
import { createEffect } from "solid-js";
import type { AgentMailboxesStore } from "./agent-mailboxes-store";

export interface WorkspaceMailboxesOptions {
  /** The agent mailboxes of the host, for the owner and the admins. Absent: no mail is read. */
  store: () => AgentMailboxesStore | undefined;
  /** The space that shows, or null where the host has no spaces. */
  space: () => string | null;
  ready: () => boolean;
}

/**
 * The mailboxes of the space that shows, so the Mail view appears only where there is one. A mailbox
 * belongs to the space of its agent. The list is read when the host is ready, and again when the
 * view asks (`reload`); a host without the routes leaves it empty.
 */
export function createWorkspaceMailboxes(options: WorkspaceMailboxesOptions) {
  createEffect(
    () => (options.ready() ? (options.store() ?? null) : null),
    (store) => {
      if (store) void store.refresh();
    },
  );

  return {
    /** The mailboxes of the space that shows. */
    list: (): readonly AgentMailbox[] => {
      const space = options.space();
      return (options.store()?.state()?.mailboxes ?? []).filter(
        (mailbox) => space === null || mailbox.spaceId === space,
      );
    },
    reload: async (): Promise<void> => {
      await options.store()?.refresh();
    },
  };
}

export type WorkspaceMailboxes = ReturnType<typeof createWorkspaceMailboxes>;

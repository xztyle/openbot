import { join } from "node:path";
import { spaceHeadAgent } from "@openbot/contracts/agent-approvals";
import type { AgentReportingFields } from "@openbot/contracts/agent-org";
import {
  defaultHandsFreeSettings,
  type HandsFreeSettings,
  normalizeHandsFreeSettings,
} from "@openbot/contracts/hands-free";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { JsonStore } from "../agent-efficiency/json-store";

export const HANDS_FREE_FILE = "hands-free-v1.json";

interface State {
  version: 1;
  spaces: Record<string, HandsFreeSettings>;
}

const EMPTY: State = { version: 1, spaces: {} };

function decodeState(value: unknown): State | null {
  if (!isDynamicRecord(value) || !isDynamicRecord(value.spaces)) return null;
  const spaces: Record<string, HandsFreeSettings> = {};
  for (const [id, raw] of Object.entries(value.spaces)) {
    const settings = normalizeHandsFreeSettings(raw);
    if (settings && settings.spaceId === id) spaces[id] = settings;
  }
  return { version: 1, spaces };
}

export interface HandsFreeAgent extends AgentReportingFields {
  name: string;
}

/**
 * The privacy modes of the spaces (`docs/approvals.md`, "Hands-free spaces"). The host asks it at each
 * enforcement point: the Vault and key reads, the connections an agent is given, the agent jail, and
 * the owner's approval cards. It holds no secret.
 *
 * A space with no entry is neither separate nor Hands-free. Hands-free always includes separate.
 */
export class HandsFreeSpaces {
  readonly #store: JsonStore<State>;
  #state: State = { version: 1, spaces: {} };
  readonly #spaceOf: (agentId: string) => string;
  readonly #agents: () => readonly HandsFreeAgent[];
  readonly #now: () => number;
  readonly #listeners = new Set<(spaceId: string) => void>();

  constructor(options: {
    userDataPath: string;
    /** The space of an agent: `general` for an agent with no assignment. */
    spaceOf: (agentId: string) => string;
    agents: () => readonly HandsFreeAgent[];
    now?: () => number;
  }) {
    this.#store = new JsonStore(join(options.userDataPath, HANDS_FREE_FILE), EMPTY, decodeState);
    this.#spaceOf = options.spaceOf;
    this.#agents = options.agents;
    this.#now = options.now ?? Date.now;
  }

  async load(): Promise<void> {
    this.#state = structuredClone(await Effect.runPromise(this.#store.load()));
  }

  /** Calls `listener` after the owner changes a space's settings. */
  onChanged(listener: (spaceId: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  settings(spaceId: string): HandsFreeSettings {
    return this.#state.spaces[spaceId] ?? defaultHandsFreeSettings(spaceId);
  }

  /** The spaces that run without the owner. */
  handsFreeSpaces(): string[] {
    return Object.values(this.#state.spaces)
      .filter((settings) => settings.handsFree)
      .map((settings) => settings.spaceId);
  }

  isolatedSpaces(): string[] {
    return Object.values(this.#state.spaces)
      .filter((settings) => settings.isolated)
      .map((settings) => settings.spaceId);
  }

  isIsolated(spaceId: string): boolean {
    return this.#state.spaces[spaceId]?.isolated === true;
  }

  isHandsFree(spaceId: string): boolean {
    return this.#state.spaces[spaceId]?.handsFree === true;
  }

  /**
   * Whether money moves after outside research get a second agent's check
   * (`docs/untrusted-agents.md`). On unless the owner turned it off for the space.
   */
  checkOutsideResearch(agentId: string): boolean {
    return this.#state.spaces[this.#spaceOf(agentId)]?.checkOutsideResearch !== false;
  }

  agentIsolated(agentId: string): boolean {
    return this.isIsolated(this.#spaceOf(agentId));
  }

  agentHandsFree(agentId: string): boolean {
    return this.isHandsFree(this.#spaceOf(agentId));
  }

  /** The settings that govern `agentId`, or null when its space is not separate. */
  scopeOf(agentId: string): HandsFreeSettings | null {
    const settings = this.#state.spaces[this.#spaceOf(agentId)];
    return settings?.isolated ? settings : null;
  }

  /** The space's top agent: the head of its org chart, or the highest-ranked agent. */
  topAgent(spaceId: string): HandsFreeAgent | null {
    const agents = this.#agents().filter((agent) => this.#spaceOf(agent.id) === spaceId);
    const id = spaceHeadAgent(agents);
    return agents.find((agent) => agent.id === id) ?? null;
  }

  /** The owner's change. The caller checks that the person is the owner. */
  save(settings: HandsFreeSettings): HandsFreeSettings {
    const before = this.settings(settings.spaceId);
    const next: HandsFreeSettings = {
      ...settings,
      ...(settings.handsFree
        ? {
            handsFreeSince:
              before.handsFree && before.handsFreeSince ? before.handsFreeSince : new Date(this.#now()).toISOString(),
          }
        : {}),
    };
    if (!next.handsFree) delete next.handsFreeSince;
    if (next.checkOutsideResearch !== false) delete next.checkOutsideResearch;
    if (!next.isolated && !next.handsFree && next.checkOutsideResearch !== false)
      delete this.#state.spaces[next.spaceId];
    else this.#state.spaces[next.spaceId] = next;
    const snapshot = structuredClone(this.#state);
    Effect.runFork(this.#store.update(() => snapshot));
    for (const listener of this.#listeners) listener(next.spaceId);
    return next;
  }

  /** A space that was deleted takes its settings with it. */
  forgetSpace(spaceId: string): void {
    if (!this.#state.spaces[spaceId]) return;
    delete this.#state.spaces[spaceId];
    const snapshot = structuredClone(this.#state);
    Effect.runFork(this.#store.update(() => snapshot));
    for (const listener of this.#listeners) listener(spaceId);
  }
}

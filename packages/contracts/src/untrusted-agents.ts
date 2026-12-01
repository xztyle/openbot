// Untrusted agents: the trust mode of an agent, its sheet, and its capabilities with their approval
// policies. An agent without settings, or with `mode: "trusted"`, keeps the behaviour it always had.
// The host enforces every limit (the jail, the tool layer, the provider configuration); nothing here
// relies on the agent's instructions. See docs/untrusted-agents.md.

import { integerInRange, isBoundedString, isIdentifier } from "./ipc-bounded-values";
import { isDynamicRecord, isOneOf, isString } from "./runtime-values";

export const AGENT_TRUST_MODES = ["trusted", "untrusted"] as const;
export type AgentTrustMode = (typeof AGENT_TRUST_MODES)[number];

/**
 * The capability types that the host runs for an untrusted agent. Each one is an entry of the host's
 * registry (`src/backend/untrusted/capability-registry.ts`); a new type is a new entry there and a
 * new value here.
 * - `meta.comments.read` (inbound): the host reads new comments of the listed ads or posts.
 * - `meta.comments.reply` (outbound): the agent proposes a reply to a comment it read.
 * - `agent.message` (outbound): the agent proposes a message to one of the listed agents.
 * - `web.read` (read): the host searches the web and fetches public pages for the agent, read-only,
 *   with the exfiltration guards of `src/backend/untrusted/web-read.ts`.
 */
export const CAPABILITY_TYPES = ["meta.comments.read", "meta.comments.reply", "agent.message", "web.read"] as const;
export type CapabilityType = (typeof CAPABILITY_TYPES)[number];

/**
 * `inbound`: the host reads a source on a schedule. `outbound`: the agent proposes an action that
 * leaves. `read`: the agent asks the host to read something now; nothing leaves on its behalf.
 */
export type CapabilityDirection = "inbound" | "outbound" | "read";

export const CAPABILITY_DIRECTION: Readonly<Record<CapabilityType, CapabilityDirection>> = {
  "meta.comments.read": "inbound",
  "meta.comments.reply": "outbound",
  "agent.message": "outbound",
  "web.read": "read",
};

/**
 * The capability types that an agent may give an agent it manages (`restrict_agent`, or
 * `create_agent` with `untrusted`). Each keeps its default approval policy; only the owner changes it.
 * `meta.comments.read` is not one: it reads with the owner's Meta key.
 */
export const AGENT_GRANTABLE_CAPABILITY_TYPES = [
  "web.read",
  "agent.message",
] as const satisfies readonly CapabilityType[];
export type AgentGrantableCapabilityType = (typeof AGENT_GRANTABLE_CAPABILITY_TYPES)[number];

/**
 * - `auto`: the host runs the action at once.
 * - `review`: the approvers decide in order; an approver agent may escalate to the next one, and the
 *   owner decides after the last. No approver configured: the owner decides.
 * - `owner-final` ("draft only"): the approver agents give their verdict, and the owner always takes
 *   the final decision, whatever they said.
 */
export const APPROVAL_MODES = ["auto", "review", "owner-final"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

/**
 * What an approver agent reads: `blind` is the proposed action and the sheet only, never the outside
 * input that led to it (the anti prompt injection default); `context` also gives that input, fenced
 * as untrusted data. The owner always sees the context.
 */
export const APPROVER_VISIBILITIES = ["blind", "context"] as const;
export type ApproverVisibility = (typeof APPROVER_VISIBILITIES)[number];

export type Approver = { kind: "owner" } | { kind: "agent"; agentId: string };

export interface ApprovalPolicy {
  mode: ApprovalMode;
  /** In order. Empty: the owner. */
  approvers: Approver[];
  visibility: ApproverVisibility;
  /** A proposal that nobody decided in this time expires: nothing is sent. */
  expiresHours: number;
  /** An approver agent that does not answer in this time passes the proposal to the next approver. */
  approverMinutes: number;
}

export interface CapabilityConfig {
  /** `meta.comments.read`: the ad ids or post ids (`<page>_<post>`) whose comments the agent reads. */
  targets?: string[];
  /** `agent.message`: the agents it may write to. */
  agentIds?: string[];
  /** Outbound: the longest text the agent may propose. */
  maxLength?: number;
  /** `web.read`: only these domains and their subdomains. Absent or empty: any public domain. */
  allowDomains?: string[];
  /** `web.read`: never these domains or their subdomains. */
  denyDomains?: string[];
  /** `web.read`: searches and page reads per hour, together. */
  perHour?: number;
}

export interface AgentCapability {
  /** Unique in the agent's list. */
  id: string;
  type: CapabilityType;
  enabled: boolean;
  /** The owner's own name for it, such as "Comentarios de la Cena Navideña". */
  label?: string;
  config: CapabilityConfig;
  policy: ApprovalPolicy;
  /** Inbound: how often the host checks the source, in minutes. */
  everyMinutes?: number;
}

/** The agent that made an agent untrusted (its creator or manager), when an agent did it. */
export interface RestrictedBy {
  agentId: string;
  name: string;
  at: string;
}

export interface AgentTrustSettings {
  agentId: string;
  mode: AgentTrustMode;
  /** Owner-approved reference text that the agent reads and cannot change. */
  sheet: string;
  capabilities: AgentCapability[];
  updatedAt?: string;
  /** Set by the host when an agent restricted it; the owner's own change keeps it, a switch to trusted drops it. */
  restrictedBy?: RestrictedBy;
}

export const PROPOSAL_STATUSES = ["waiting-agent", "waiting-owner", "sent", "declined", "expired", "failed"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export interface ProposalStep {
  /** An agent's id, or `owner`. */
  by: string;
  byName: string;
  verdict: "approve" | "decline" | "escalate";
  note: string;
  at: string;
}

/** One proposed outbound action, as the owner's settings page lists it. */
export interface UntrustedProposalView {
  id: string;
  capabilityId: string;
  type: CapabilityType;
  status: ProposalStatus;
  /** The proposed text. */
  text: string;
  /** What led to it (the customer's comment), for the owner. */
  context?: string;
  steps: ProposalStep[];
  createdAt: string;
  decidedAt?: string;
}

/**
 * A capability whose source the host could not read at its last check: `meta-permission` when the
 * Meta key has no access to the page or lacks a permission, `meta-failed` for any other failure.
 */
export interface UntrustedNotice {
  capabilityId: string;
  problem: "meta-permission" | "meta-failed";
}

export interface UntrustedAgentsView {
  settings: AgentTrustSettings;
  proposals: UntrustedProposalView[];
  /** Whether this host can run untrusted agents (it jails its agents). */
  available: boolean;
  notices?: UntrustedNotice[];
}

function isNotice(value: unknown): value is UntrustedNotice {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.capabilityId) &&
    (value.problem === "meta-permission" || value.problem === "meta-failed")
  );
}

export const UNTRUSTED_LIMITS = {
  sheet: 20_000,
  label: 120,
  capabilities: 20,
  targets: 50,
  target: 64,
  agentIds: 20,
  approvers: 5,
  maxLength: 8_000,
  proposals: 50,
  domains: 50,
  domain: 253,
  perHour: 600,
} as const;

/** `web.read` without a setting: this many searches and page reads per hour. */
export const WEB_READ_DEFAULT_PER_HOUR = 60;
const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/u;

/** A domain as the owner or an agent wrote it (`https://www.Example.com/x`), or null. */
export function normalizeDomain(value: string): string | null {
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//u, "")
    .replace(/[/?#:].*$/u, "")
    .replace(/^\*\./u, "")
    .replace(/\.$/u, "");
  return DOMAIN.test(host) ? host : null;
}

const DEFAULT_REPLY_LENGTH = 2_000;
const TARGET = /^[0-9]{1,30}(?:_[0-9]{1,30})?$/u;

/** The policy a new capability starts with: inbound and read run at once, outbound waits for the owner. */
export function defaultApprovalPolicy(type: CapabilityType): ApprovalPolicy {
  return {
    mode: CAPABILITY_DIRECTION[type] === "outbound" ? "review" : "auto",
    approvers: [],
    visibility: "blind",
    expiresHours: 72,
    approverMinutes: 60,
  };
}

export function trustedSettings(agentId: string): AgentTrustSettings {
  return { agentId, mode: "trusted", sheet: "", capabilities: [] };
}

function normalizeApprover(value: unknown): Approver | null {
  if (!isDynamicRecord(value)) return null;
  if (value.kind === "owner") return { kind: "owner" };
  if (value.kind === "agent" && isIdentifier(value.agentId)) return { kind: "agent", agentId: value.agentId };
  return null;
}

function normalizePolicy(value: unknown, type: CapabilityType): ApprovalPolicy {
  const fallback = defaultApprovalPolicy(type);
  if (!isDynamicRecord(value)) return fallback;
  const approvers = Array.isArray(value.approvers)
    ? value.approvers.flatMap((entry) => normalizeApprover(entry) ?? []).slice(0, UNTRUSTED_LIMITS.approvers)
    : [];
  return {
    mode: isOneOf(APPROVAL_MODES, value.mode) ? value.mode : fallback.mode,
    approvers,
    visibility: isOneOf(APPROVER_VISIBILITIES, value.visibility) ? value.visibility : fallback.visibility,
    expiresHours: integerInRange(value.expiresHours, 1, 24 * 30) ? value.expiresHours : fallback.expiresHours,
    approverMinutes: integerInRange(value.approverMinutes, 5, 24 * 60)
      ? value.approverMinutes
      : fallback.approverMinutes,
  };
}

function uniqueStrings(value: unknown, limit: number, valid: (entry: string) => boolean): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isString).map((entry) => entry.trim()))].filter(valid).slice(0, limit);
}

function normalizeConfig(value: unknown, type: CapabilityType): CapabilityConfig {
  const record = isDynamicRecord(value) ? value : {};
  if (type === "meta.comments.read")
    return {
      targets: uniqueStrings(
        record.targets,
        UNTRUSTED_LIMITS.targets,
        (entry) => entry.length <= UNTRUSTED_LIMITS.target && TARGET.test(entry),
      ),
    };
  if (type === "web.read") {
    const domains = (entry: unknown) =>
      Array.isArray(entry)
        ? [...new Set(entry.filter(isString).flatMap((item) => normalizeDomain(item) ?? []))].slice(
            0,
            UNTRUSTED_LIMITS.domains,
          )
        : [];
    const allowDomains = domains(record.allowDomains);
    const denyDomains = domains(record.denyDomains);
    return {
      ...(allowDomains.length ? { allowDomains } : {}),
      ...(denyDomains.length ? { denyDomains } : {}),
      perHour: integerInRange(record.perHour, 1, UNTRUSTED_LIMITS.perHour) ? record.perHour : WEB_READ_DEFAULT_PER_HOUR,
    };
  }
  const maxLength = integerInRange(record.maxLength, 1, UNTRUSTED_LIMITS.maxLength)
    ? record.maxLength
    : DEFAULT_REPLY_LENGTH;
  if (type === "agent.message")
    return { agentIds: uniqueStrings(record.agentIds, UNTRUSTED_LIMITS.agentIds, isIdentifier), maxLength };
  return { maxLength };
}

export function normalizeCapability(value: unknown): AgentCapability | null {
  if (!isDynamicRecord(value) || !isIdentifier(value.id) || !isOneOf(CAPABILITY_TYPES, value.type)) return null;
  const type = value.type;
  const label = isString(value.label) ? value.label.trim().slice(0, UNTRUSTED_LIMITS.label) : "";
  return {
    id: value.id,
    type,
    enabled: value.enabled !== false,
    ...(label ? { label } : {}),
    config: normalizeConfig(value.config, type),
    policy: normalizePolicy(value.policy, type),
    ...(CAPABILITY_DIRECTION[type] === "inbound"
      ? { everyMinutes: integerInRange(value.everyMinutes, 5, 24 * 60) ? value.everyMinutes : 10 }
      : {}),
  };
}

/** The settings in `value`, bounded, or null when it names no agent. Unknown values fall back to safe ones. */
export function normalizeAgentTrustSettings(value: unknown): AgentTrustSettings | null {
  if (!isDynamicRecord(value) || !isIdentifier(value.agentId)) return null;
  const capabilities: AgentCapability[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(value.capabilities) ? value.capabilities : []) {
    const capability = normalizeCapability(entry);
    if (!capability || seen.has(capability.id)) continue;
    seen.add(capability.id);
    capabilities.push(capability);
    if (capabilities.length >= UNTRUSTED_LIMITS.capabilities) break;
  }
  return {
    agentId: value.agentId,
    mode: isOneOf(AGENT_TRUST_MODES, value.mode) ? value.mode : "trusted",
    sheet: isString(value.sheet) ? value.sheet.slice(0, UNTRUSTED_LIMITS.sheet) : "",
    capabilities,
    ...(isBoundedString(value.updatedAt, 64) ? { updatedAt: value.updatedAt } : {}),
    ...(isRestrictedBy(value.restrictedBy) ? { restrictedBy: value.restrictedBy } : {}),
  };
}

function isRestrictedBy(value: unknown): value is RestrictedBy {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.agentId) &&
    isBoundedString(value.name, 256) &&
    isBoundedString(value.at, 64)
  );
}

function isStep(value: unknown): value is ProposalStep {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.by, 256) &&
    isBoundedString(value.byName, 256) &&
    (value.verdict === "approve" || value.verdict === "decline" || value.verdict === "escalate") &&
    isBoundedString(value.note, 4_000) &&
    isBoundedString(value.at, 64)
  );
}

export function isUntrustedProposalView(value: unknown): value is UntrustedProposalView {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isIdentifier(value.capabilityId) &&
    isOneOf(CAPABILITY_TYPES, value.type) &&
    isOneOf(PROPOSAL_STATUSES, value.status) &&
    isBoundedString(value.text, UNTRUSTED_LIMITS.maxLength) &&
    (value.context === undefined || isBoundedString(value.context, 8_000)) &&
    Array.isArray(value.steps) &&
    value.steps.length <= 20 &&
    value.steps.every(isStep) &&
    isBoundedString(value.createdAt, 64) &&
    (value.decidedAt === undefined || isBoundedString(value.decidedAt, 64))
  );
}

export function decodeUntrustedAgentsView(value: unknown): UntrustedAgentsView {
  if (!isDynamicRecord(value)) throw new Error("Invalid untrusted agent settings.");
  const settings = normalizeAgentTrustSettings(value.settings);
  if (
    !settings ||
    !Array.isArray(value.proposals) ||
    value.proposals.length > UNTRUSTED_LIMITS.proposals ||
    !value.proposals.every(isUntrustedProposalView) ||
    typeof value.available !== "boolean" ||
    (value.notices !== undefined &&
      (!Array.isArray(value.notices) ||
        value.notices.length > UNTRUSTED_LIMITS.capabilities ||
        !value.notices.every(isNotice)))
  )
    throw new Error("Invalid untrusted agent settings.");
  return {
    settings,
    proposals: value.proposals,
    available: value.available,
    ...(Array.isArray(value.notices) && value.notices.length > 0 ? { notices: value.notices.filter(isNotice) } : {}),
  };
}

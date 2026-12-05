import { EVENT_CHECK_ITEM_TYPE_PREFIX } from "@openbot/contracts/event-checks";
import { EVENT_CHECKS_CAPABILITY } from "@openbot/contracts/team-protocol/event-checks-v1";
// Reading a Team API request: the parsers, the validators and the capability filters that every
// route module needs and none of them owns.
//
// Two rules hold this file together. Every validator here throws `HttpError` rather than returning a
// failure, because the router has the only `try` and turning a throw into a response in one place is
// what keeps a route from accidentally answering twice. And every limit is checked here, not at the
// call site: this is the outside edge of the machine, so `readJson` refusing an oversized body is a
// property of the reader, not something ~50 routes each have to remember.

import { randomUUID } from "node:crypto";
import { type FileHandle, open, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAgentModelPolicy, isAgentRole } from "@openbot/contracts/agent-efficiency";
import { isAgentFaceSeed, isAgentFaceSkin, isAgentFaceStyle } from "@openbot/contracts/agent-face";
import { isAgentManagerValue } from "@openbot/contracts/agent-org";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type AgentAccessLevel,
  agentAccessRank,
  type ConversationMessageSender,
  type ConversationPageAnchor,
  type ConversationSnapshot,
  type ConversationWithReadState,
  type CreateAgentInput,
  canAdministerServer,
  conversationMessageSender,
  HOSTED_SITE_EVENT_ITEM_TYPE_PREFIX,
  isAgentModel,
  isAgentProvider,
  isAvatarHue,
  isAvatarSeed,
  isReasoningEffort,
  isReleasedRoutineSchedule,
  MARKETPLACE_SUGGESTION_ITEM_TYPE_PREFIX,
  type RespondToApprovalInput,
  type RespondToBrowserTakeoverInput,
  ROUTINE_EVENT_ITEM_TYPE_PREFIX,
  ROUTINE_QUIET_ANSWER_ITEM_TYPE,
  ROUTINE_RUN_EVENT_ITEM_TYPE_PREFIX,
  type TeamMemberSummary,
  type UpdateAgentInput,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isBoolean, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import {
  CLASSIC_CAPABILITY_HEADER_LIMIT,
  capabilityListLimit,
  hasWideCapabilityLists,
  WIDE_CAPABILITY_HEADER_LIMIT,
} from "@openbot/contracts/team-protocol/capability-lists-v1";
import {
  isTeamCurrentCapability,
  supportsTeamSemanticTags,
  TEAM_AGENT_CREATE_MODEL_CAPABILITY,
} from "@openbot/contracts/team-protocol/current";
import { teamHttpCodec } from "@openbot/contracts/team-protocol/http-codecs";
import { teamSideRouteCodec } from "@openbot/contracts/team-protocol/side-routes";
import {
  TEAM_CAPABILITIES_HEADER,
  TEAM_PROTOCOL_V1,
  TEAM_PROTOCOL_VERSION_HEADER,
} from "@openbot/contracts/team-protocol/v1";
import { TEAM_PROTOCOL_V2_MAX_JSON_FRAME_BYTES } from "@openbot/contracts/team-protocol/v2";
import { sourceText } from "@openbot/i18n/source";
import { Deferred, Effect } from "effect";
import { readBodyWithin } from "../http-body";
import { HttpError } from "./http-error";
import type { TeamApiRequestContext } from "./request-context";

export const JSON_LIMIT = 1024 * 1024;
/** A response body leaves room in one WebRTC frame for the response envelope around it. */
export const WEBRTC_FRAME_BODY_BUDGET = Math.floor(TEAM_PROTOCOL_V2_MAX_JSON_FRAME_BYTES * 0.75);

export function requestCapabilities(request: IncomingMessage): Set<string> {
  const header = request.headers[TEAM_CAPABILITIES_HEADER.toLowerCase()];
  const value = Array.isArray(header) ? header.join(",") : header;
  if (!value) return new Set();
  const capabilities = value.split(",").map((capability) => capability.trim());
  const wide = hasWideCapabilityLists(capabilities);
  if (value.length > (wide ? WIDE_CAPABILITY_HEADER_LIMIT : CLASSIC_CAPABILITY_HEADER_LIMIT)) return new Set();
  if (capabilities.length > (requestProtocol(request) >= 7 ? capabilityListLimit(capabilities) : 64)) return new Set();
  return new Set(capabilities.filter(isTeamCurrentCapability));
}

export function conversationSnapshotForCapabilities(
  snapshot: ConversationSnapshot,
  capabilities: ReadonlySet<string>,
): ConversationSnapshot {
  return {
    ...snapshot,
    messages: snapshot.messages.filter((message) => markerSupported(message.itemType, capabilities)),
  };
}

export function conversationForCapabilities(
  conversation: ConversationWithReadState,
  capabilities: ReadonlySet<string>,
): ConversationWithReadState {
  const messages = conversation.messages.filter((message) => markerSupported(message.itemType, capabilities));
  if (!conversation.readState) return { ...conversation, messages };
  return {
    ...conversation,
    messages,
    readState: {
      ...conversation.readState,
      throughMessageId: supportedConversationCursor(
        conversation.messages,
        conversation.readState.throughMessageId,
        capabilities,
      ),
    },
  };
}

function supportedConversationCursor(
  messages: ConversationSnapshot["messages"],
  throughMessageId: string | null,
  capabilities: ReadonlySet<string>,
): string | null {
  if (!throughMessageId) return null;
  const boundary = messages.findIndex((message) => message.id === throughMessageId);
  for (let index = boundary; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && markerSupported(message.itemType, capabilities)) return message.id;
  }
  return null;
}

export function markerExclusionsForCapabilities(capabilities: ReadonlySet<string>): {
  excludeRoutineEvents: boolean;
  excludeRoutineRunEvents: boolean;
  excludeHostedSiteEvents: boolean;
  excludeEventCheckEvents?: boolean;
  excludeRoutineQuietAnswers: boolean;
} {
  return {
    excludeRoutineEvents: !capabilities.has("routine-event-markers"),
    excludeRoutineRunEvents: !capabilities.has("routine-run-event-markers"),
    excludeHostedSiteEvents: !capabilities.has("hosted-site-event-markers"),
    excludeEventCheckEvents: !capabilities.has(EVENT_CHECKS_CAPABILITY),
    excludeRoutineQuietAnswers: true,
  };
}

/**
 * Whether a client can show a message of this kind. No client can collapse a quiet routine answer
 * into its run, so a quiet answer goes to none: it would show as a new answer to every client.
 */
function markerSupported(itemType: string | undefined, capabilities: ReadonlySet<string>): boolean {
  if (itemType === ROUTINE_QUIET_ANSWER_ITEM_TYPE) return false;
  if (itemType?.startsWith(EVENT_CHECK_ITEM_TYPE_PREFIX)) return capabilities.has(EVENT_CHECKS_CAPABILITY);
  if (itemType?.startsWith(ROUTINE_EVENT_ITEM_TYPE_PREFIX)) return capabilities.has("routine-event-markers");
  // Paged history drops suggestions with routine events, so live events drop them the same way.
  if (itemType?.startsWith(MARKETPLACE_SUGGESTION_ITEM_TYPE_PREFIX)) return capabilities.has("routine-event-markers");
  if (itemType?.startsWith(ROUTINE_RUN_EVENT_ITEM_TYPE_PREFIX)) {
    return capabilities.has("routine-run-event-markers");
  }
  if (itemType?.startsWith(HOSTED_SITE_EVENT_ITEM_TYPE_PREFIX)) {
    return capabilities.has("hosted-site-event-markers");
  }
  return true;
}

export function bearerToken(value: string | undefined): string | null {
  const match = value?.match(/^Bearer ([A-Za-z0-9_-]{20,512})$/);
  return match?.[1] ?? null;
}

export function publicHttpBaseUrl(request: IncomingMessage): string {
  const forwardedHost = firstHeaderValue(request.headers["x-forwarded-host"]);
  const host = forwardedHost || request.headers.host;
  if (!host || !/^[A-Za-z0-9.:[\]-]+$/.test(host)) {
    throw new HttpError(400, "A valid public host is required.");
  }
  const forwardedProtocol = firstHeaderValue(request.headers["x-forwarded-proto"]);
  const protocol = forwardedProtocol === "https" ? "https" : "http";
  return `${protocol}://${host}`;
}

export function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value?.split(",", 1)[0];
  return first?.trim();
}

/** The member who made this request, as the sender the host stamps on the message they write. */
export function memberSender(member: TeamMemberSummary): ConversationMessageSender | undefined {
  return conversationMessageSender(member.id, member.name?.trim() || member.email || member.username);
}

/** The released routine codecs reject a `once` schedule, so a Team API request cannot save one. */
export function requireReleasedSchedule(schedule: unknown): void {
  if (schedule !== undefined && !isReleasedRoutineSchedule(schedule)) {
    throw new HttpError(400, sourceText("error.backend.routineScheduleInvalid"));
  }
}

export function requireAdmin(member: TeamMemberSummary): void {
  if (!canAdministerServer(member.role)) throw new HttpError(403, sourceText("error.team.adminRequired"));
}

/**
 * An action on one agent never creates it. A device can still hold the id of an agent that another
 * device deleted; it gets the same 404 as for an agent hidden from it.
 */
export function requireListedAgent(agents: { listAgents(): readonly { id: string }[] }, agentId: string): void {
  if (!agents.listAgents().some((agent) => agent.id === agentId)) {
    throw new HttpError(404, sourceText("error.team.agentNotFound"));
  }
}

/**
 * The router checks the agent ID in the path and the query. A module that reads it from the body
 * checks it here: an agent hidden from the caller answers as a missing agent does.
 */
export function requireVisibleBodyAgent(body: DynamicRecord, hiddenAgentIds: ReadonlySet<string>): void {
  if (isString(body.agentId) && hiddenAgentIds.has(body.agentId)) {
    throw new HttpError(404, sourceText("error.team.agentNotFound"));
  }
}

/**
 * A write to one agent needs the level that it changes: `chat` to talk to the agent, `manage` to change
 * it. A `none` agent never gets here; the router answers 404 for it.
 */
export function requireAgentLevel(
  context: Pick<TeamApiRequestContext, "agentLevel">,
  agentId: string,
  required: Exclude<AgentAccessLevel, "none">,
): void {
  if (agentAccessRank(context.agentLevel(agentId)) >= agentAccessRank(required)) return;
  throw new HttpError(
    403,
    sourceText(required === "manage" ? "error.team.agentManageDenied" : "error.team.agentViewOnly"),
  );
}

export function parseBrowserBounds(value: unknown): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  if (!isDynamicRecord(value)) throw new HttpError(400, "Invalid browser bounds.");
  const x = value.x;
  const y = value.y;
  const width = value.width;
  const height = value.height;
  if (
    !isNumber(x) ||
    !isNumber(y) ||
    !isNumber(width) ||
    !isNumber(height) ||
    ![x, y, width, height].every(Number.isFinite)
  ) {
    throw new HttpError(400, "Invalid browser bounds.");
  }
  return { x, y, width, height };
}

export async function readJson(request: IncomingMessage): Promise<DynamicRecord> {
  const body = await readBodyWithin(request, JSON_LIMIT);
  if (body === null) throw new HttpError(413, sourceText("error.team.requestTooLarge"));
  try {
    const value = JSON.parse(body.toString("utf8"));
    const path = request.url ?? "/";
    const sideRoute = teamSideRouteCodec(path);
    if (sideRoute) {
      const input = sideRoute.request(path, value);
      if (!isDynamicRecord(input)) throw new Error("Invalid side-protocol request.");
      return input;
    }
    const capabilities = requestCapabilities(request);
    return teamHttpCodec(requestProtocol(request)).decodeRequest(request.method ?? "GET", path, value, {
      preserveSemanticTags: supportsTeamSemanticTags(capabilities),
      agentCreateModel: capabilities.has(TEAM_AGENT_CREATE_MODEL_CAPABILITY),
    });
  } catch {
    throw new HttpError(400, "A valid JSON object is required.", "invalid_request_body");
  }
}

export function requestProtocol(request: IncomingMessage): number {
  const raw = firstHeaderValue(request.headers[TEAM_PROTOCOL_VERSION_HEADER.toLowerCase()]);
  const protocol = raw ? Number(raw) : TEAM_PROTOCOL_V1;
  return Number.isSafeInteger(protocol) ? protocol : TEAM_PROTOCOL_V1;
}

export function stringField(
  value: DynamicRecord,
  field: string,
  allowEmpty = false,
  maxLength: number = INPUT_LIMITS.identifier,
): string {
  const item = value[field];
  if (!isString(item) || (!allowEmpty && !item.trim())) {
    throw new HttpError(400, `${field} is required.`);
  }
  if (item.length > maxLength) throw new HttpError(400, `${field} is too long.`);
  return item;
}

export function nullableString(
  value: DynamicRecord,
  field: string,
  maxLength: number = INPUT_LIMITS.identifier,
): string | null {
  const item = value[field];
  if (item === undefined || item === null || item === "") return null;
  if (!isString(item)) throw new HttpError(400, `${field} must be a string.`);
  if (item.length > maxLength) throw new HttpError(400, `${field} is too long.`);
  return item;
}

export function pathIdentifier(value: string | undefined, field: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value ?? "");
  } catch {
    throw new HttpError(400, `${field} is invalid.`);
  }
  if (!decoded || decoded.length > INPUT_LIMITS.identifier) {
    throw new HttpError(400, `${field} is invalid.`);
  }
  return decoded;
}

export function stringArray(
  value: DynamicRecord,
  field: string,
  maxItems: number = INPUT_LIMITS.attachments,
  maxLength: number = INPUT_LIMITS.identifier,
): string[] {
  const item = value[field];
  if (item === undefined) return [];
  if (
    !Array.isArray(item) ||
    item.length > maxItems ||
    !item.every((entry) => isString(entry) && entry.length <= maxLength)
  ) {
    throw new HttpError(400, `${field} must be a string array.`);
  }
  return item;
}

export function promptRequestId(value: unknown): string | number {
  if (isNumber(value) && Number.isSafeInteger(value)) return value;
  if (isString(value) && value.length > 0 && value.length <= INPUT_LIMITS.identifier) {
    return value;
  }
  throw new HttpError(400, "requestId is invalid.");
}

export function promptAnswers(value: unknown): Record<string, string[]> {
  if (!isDynamicRecord(value)) {
    throw new HttpError(400, "answers is required.");
  }
  const entries = Object.entries(value);
  if (entries.length > INPUT_LIMITS.promptQuestions) {
    throw new HttpError(400, "Too many prompt answers.");
  }
  const answers: Record<string, string[]> = {};
  let totalTextLength = 0;
  for (const [key, answer] of entries) {
    if (
      key.length > INPUT_LIMITS.identifier ||
      !Array.isArray(answer) ||
      answer.length > INPUT_LIMITS.promptAnswersPerQuestion ||
      !answer.every((item) => isString(item) && item.length <= INPUT_LIMITS.promptAnswerText)
    ) {
      throw new HttpError(400, "A prompt answer is invalid.");
    }
    totalTextLength += answer.reduce((length, item) => length + item.length, 0);
    if (totalTextLength > INPUT_LIMITS.promptAnswersTotalText) {
      throw new HttpError(400, sourceText("error.agent.promptAnswersTooLong"));
    }
    answers[key] = answer;
  }
  return answers;
}

export function approvalDecision(value: unknown): RespondToApprovalInput["decision"] {
  if (value === "accept" || value === "decline") return value;
  throw new HttpError(400, "approval decision is invalid.");
}

export function browserTakeoverDecision(value: unknown): RespondToBrowserTakeoverInput["decision"] {
  if (value === "complete" || value === "cancel") return value;
  throw new HttpError(400, "browser takeover decision is invalid.");
}

export function agentUpdate(value: DynamicRecord, agentId: string): UpdateAgentInput {
  if (value.role !== undefined) throw new HttpError(400, sourceText("error.team.agentSettingInvalid"));
  const result: UpdateAgentInput = { agentId };
  const textFields = {
    name: INPUT_LIMITS.agentName,
    title: INPUT_LIMITS.agentTitle,
    description: INPUT_LIMITS.agentDescription,
  } as const;
  for (const [field, maxLength] of Object.entries(textFields)) {
    const item = value[field];
    if (item === undefined) continue;
    if (!isString(item) || item.length > maxLength) {
      throw new HttpError(400, agentTextInvalid(field, maxLength));
    }
    if (field === "name") result.name = item;
    else if (field === "title") result.title = item;
    else result.description = item;
  }
  if (value.notifications !== undefined) {
    if (!isBoolean(value.notifications)) {
      throw new HttpError(400, sourceText("error.team.agentSettingInvalid"));
    }
    result.notifications = value.notifications;
  }
  if (value.background !== undefined) {
    if (!isBoolean(value.background)) {
      throw new HttpError(400, sourceText("error.team.agentSettingInvalid"));
    }
    result.background = value.background;
  }
  // `null` puts the agent at the top level of the org chart. The agent store checks the manager.
  if (value.reportsToAgentId !== undefined) {
    if (!isAgentManagerValue(value.reportsToAgentId)) {
      throw new HttpError(400, sourceText("error.team.agentSettingInvalid"));
    }
    result.reportsToAgentId = value.reportsToAgentId;
  }
  // `null` returns the agent to the workspace's face family, or to the face of its avatar seed.
  if (value.faceStyle !== undefined) {
    if (value.faceStyle !== null && !isAgentFaceStyle(value.faceStyle)) {
      throw new HttpError(400, sourceText("error.team.agentSettingInvalid"));
    }
    result.faceStyle = value.faceStyle;
  }
  if (value.faceSeed !== undefined) {
    if (value.faceSeed !== null && !isAgentFaceSeed(value.faceSeed)) {
      throw new HttpError(400, sourceText("error.team.agentSettingInvalid"));
    }
    result.faceSeed = value.faceSeed;
  }
  if (value.faceSkin !== undefined) {
    if (value.faceSkin !== null && !isAgentFaceSkin(value.faceSkin)) {
      throw new HttpError(400, sourceText("error.team.agentSettingInvalid"));
    }
    result.faceSkin = value.faceSkin;
  }
  if (value.modelPolicy !== undefined) {
    if (!isAgentModelPolicy(value.modelPolicy)) throw new HttpError(400, sourceText("error.team.agentSettingInvalid"));
    result.modelPolicy = value.modelPolicy;
  }
  if (value.playbookRole !== undefined) {
    if (value.playbookRole !== null && !isAgentRole(value.playbookRole)) {
      throw new HttpError(400, sourceText("error.team.agentSettingInvalid"));
    }
    result.playbookRole = value.playbookRole;
  }
  if (value.provider !== undefined) {
    if (!isAgentProvider(value.provider)) {
      throw new HttpError(400, sourceText("error.team.agentModelInvalid"));
    }
    result.provider = value.provider;
  }
  if (value.model !== undefined) {
    if (!isAgentModel(value.model)) throw new HttpError(400, sourceText("error.team.agentModelInvalid"));
    result.model = value.model;
  }
  if (value.reasoningEffort !== undefined) {
    if (!isReasoningEffort(value.reasoningEffort)) {
      throw new HttpError(400, sourceText("error.team.agentModelInvalid"));
    }
    result.reasoningEffort = value.reasoningEffort;
  }
  if (value.avatarSeed !== undefined) {
    if (!isAvatarSeed(value.avatarSeed)) throw new HttpError(400, sourceText("error.team.agentAvatarInvalid"));
    result.avatarSeed = value.avatarSeed;
  }
  if (value.avatarHue !== undefined) {
    if (value.avatarHue !== null && !isAvatarHue(value.avatarHue)) {
      throw new HttpError(400, sourceText("error.team.agentAvatarInvalid"));
    }
    result.avatarHue = value.avatarHue;
  }
  return result;
}

export function agentCreate(value: DynamicRecord): CreateAgentInput {
  const avatarHue = value.avatarHue;
  if (!isAvatarSeed(value.avatarSeed)) throw new HttpError(400, sourceText("error.team.agentAvatarInvalid"));
  if (avatarHue !== null && !isAvatarHue(avatarHue))
    throw new HttpError(400, sourceText("error.team.agentAvatarInvalid"));
  if (!isString(value.description) || value.description.length > INPUT_LIMITS.agentDescription) {
    throw new HttpError(400, agentTextInvalid("description", INPUT_LIMITS.agentDescription));
  }
  if (value.provider !== undefined && !isAgentProvider(value.provider)) {
    throw new HttpError(400, sourceText("error.team.agentModelInvalid"));
  }
  if (value.model !== undefined && !isAgentModel(value.model)) {
    throw new HttpError(400, sourceText("error.team.agentModelInvalid"));
  }
  if (value.reasoningEffort !== undefined && !isReasoningEffort(value.reasoningEffort)) {
    throw new HttpError(400, sourceText("error.team.agentModelInvalid"));
  }
  return {
    name: requiredCreateText(value.name, "name", INPUT_LIMITS.agentName),
    description: value.description,
    avatarSeed: value.avatarSeed,
    avatarHue,
    initialMessage: requiredCreateText(value.initialMessage, "initialMessage", INPUT_LIMITS.messageText),
    ...(value.provider === undefined ? {} : { provider: value.provider }),
    ...(value.model === undefined ? {} : { model: value.model }),
    ...(value.reasoningEffort === undefined ? {} : { reasoningEffort: value.reasoningEffort }),
  };
}

function requiredCreateText(value: unknown, field: string, maximum: number): string {
  if (!isString(value) || !value.trim() || value.length > maximum) {
    throw new HttpError(400, agentTextInvalid(field, maximum));
  }
  return value;
}

/** The refusal of an agent's text field, in words that a person can act on. */
function agentTextInvalid(field: string, limit: number): string {
  if (field === "name") return sourceText("error.team.agentNameInvalid", { limit });
  if (field === "title") return sourceText("error.team.agentTitleInvalid", { limit });
  if (field === "description") return sourceText("error.team.agentInstructionsInvalid", { limit });
  if (field === "initialMessage") return sourceText("error.team.agentFirstMessageInvalid", { limit });
  return sourceText("error.team.agentSettingInvalid");
}

// Each large upload holds its body (up to 100 MB) in memory once read. Sharing two slots across
// attachments, agent imports, and instance transfers bounds peak memory on a 4 GB hosted server.
const LARGE_UPLOAD_SLOTS = 2;
const LARGE_UPLOAD_THRESHOLD = 4 * 1024 * 1024;

/**
 * A released slot goes directly to the oldest waiting upload, so a new upload cannot take it first.
 * `Semaphore` wakes its waiters on a later task, which lets a new upload take the slot in between.
 */
export class UploadSlots {
  readonly #waiting: Deferred.Deferred<void>[] = [];
  #free: number;

  constructor(count: number) {
    this.#free = count;
  }

  use<A, E>(run: Effect.Effect<A, E>): Effect.Effect<A, E> {
    return Effect.acquireUseRelease(
      this.#take(),
      () => run,
      () => Effect.sync(() => this.#release()),
    );
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    await Effect.runPromise(this.#take());
    try {
      return await work();
    } finally {
      this.#release();
    }
  }

  #take(): Effect.Effect<void> {
    return Effect.suspend(() => {
      if (this.#free > 0) {
        this.#free -= 1;
        return Effect.void;
      }
      const slot = Deferred.makeUnsafe<void>();
      this.#waiting.push(slot);
      return Deferred.await(slot);
    });
  }

  #release(): void {
    const next = this.#waiting.shift();
    if (next) Deferred.doneUnsafe(next, Effect.void);
    else this.#free += 1;
  }
}

export const largeUploadSlots = new UploadSlots(LARGE_UPLOAD_SLOTS);

export interface ReadBinaryOptions {
  /** Overrides the 413 message when the caller enforces a non-attachment limit, such as avatars. */
  tooLargeMessage?: string;
  /** True when the caller already holds a slot on `largeUploadSlots`. */
  slotHeld?: boolean;
}

/**
 * Reads a body of up to `limit` bytes into one array without eager allocation from an unverified
 * `Content-Length`. Bodies larger than `LARGE_UPLOAD_THRESHOLD` spool to a temporary file while
 * streaming so peak memory stays near 1x the verified size, and share `largeUploadSlots`.
 */
export async function readBinary(
  request: IncomingMessage,
  limit: number,
  options: ReadBinaryOptions = {},
): Promise<Uint8Array> {
  const tooLarge = () => new HttpError(413, options.tooLargeMessage ?? "Attachment exceeds the 100 MB limit.");
  const header = request.headers["content-length"];
  const declared = header !== undefined && /^\d+$/u.test(header) ? Number(header) : null;
  // Node ends the body at `Content-Length`, so a larger declared body always fails the limit.
  if (declared !== null && declared > limit) throw tooLarge();

  const readBody = async (): Promise<Uint8Array> => {
    const chunks: Buffer[] = [];
    let size = 0;
    let spool: { path: string; handle: FileHandle } | null = null;
    try {
      for await (const chunk of request) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (size + bytes.length > limit) throw tooLarge();
        if (declared !== null && size + bytes.length > declared) {
          throw new Error("The request body is longer than its Content-Length.");
        }
        if (spool === null && size + bytes.length > LARGE_UPLOAD_THRESHOLD) {
          const path = join(tmpdir(), `openbot-upload-${randomUUID()}`);
          const handle = await open(path, "wx+", 0o600);
          spool = { path, handle };
          for (const previous of chunks) await handle.write(previous);
          chunks.length = 0;
          await handle.write(bytes);
        } else if (spool !== null) {
          await spool.handle.write(bytes);
        } else {
          chunks.push(bytes);
        }
        size += bytes.length;
      }
      if (spool !== null) {
        const body = new Uint8Array(size);
        let offset = 0;
        while (offset < size) {
          const { bytesRead } = await spool.handle.read(body, offset, size - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        return offset === size ? body : body.subarray(0, offset);
      }
      if (chunks.length === 0) return new Uint8Array(0);
      const body = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.length;
      }
      chunks.length = 0;
      return body;
    } finally {
      if (spool !== null) {
        await spool.handle.close().catch(() => undefined);
        await rm(spool.path, { force: true }).catch(() => undefined);
      }
    }
  };

  if (!options.slotHeld && limit > LARGE_UPLOAD_THRESHOLD) return largeUploadSlots.run(readBody);
  return readBody();
}

export function pageAnchor(url: URL): ConversationPageAnchor {
  const before = url.searchParams.get("before");
  const around = url.searchParams.get("around");
  if (before && around) throw new HttpError(400, "Choose one conversation page anchor.");
  if (before) return { type: "before", cursor: before };
  if (around) return { type: "around", messageId: around };
  return { type: "latest" };
}

export function pageLimit(url: URL): number {
  const raw = url.searchParams.get("limit");
  if (raw === null) return 50;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    throw new HttpError(400, "The conversation page limit must be between 1 and 100.");
  }
  return value;
}

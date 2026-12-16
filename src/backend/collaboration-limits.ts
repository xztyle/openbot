import { AGENT_CREATION_WINDOW_HOURS } from "@openbot/contracts/ipc";

/**
 * Limits for the traffic between agents. They are named so a test, the docs and the code read one
 * value. Each one is generous: it stops a loop, not a team that works fast.
 */

/** How many messages one agent may send to one other agent inside `AGENT_MESSAGE_WINDOW_MS`. */
export const AGENT_MESSAGE_LIMIT = 20;
export const AGENT_MESSAGE_WINDOW_MS = 10 * 60_000;

/**
 * How long an answer waits for the other teammates that got the same request. After this time the
 * answer starts a turn, and the prompt names the teammates that are still outstanding.
 */
export const ANSWER_HOLD_LIMIT_MS = 20 * 60_000;

/**
 * How long a new message from a teammate waits before it starts a turn (15 s, owner choice 2026-11-26), so that the messages of a
 * burst start one turn together: each wake of a large idle agent reads its whole context again.
 * A message from a person never waits, and a turn that starts for another reason takes them along.
 */
export const AGENT_WAKE_COALESCE_MS = 15_000;

/**
 * How long a note (an `fyi` message or a quiet Motion event) waits for a turn that something else
 * starts. Without a limit, a note to an agent that stays idle never arrives. After this time the
 * note starts a turn itself, together with the other notes of that agent.
 */
export const NOTE_HOLD_LIMIT_MS = 24 * 60 * 60_000;

/**
 * A note that still waits after this long (the host was down, or the agent was out of reach) is
 * stale: the news is too old to act on. Startup closes it instead of waking the agent with it.
 */
export const NOTE_STALE_LIMIT_MS = 72 * 60 * 60_000;

/**
 * The most teammates one message that wakes them may go to. A message to more of them is an
 * announcement: a channel, or `fyi`, reaches them without a turn for each.
 */
export const AGENT_MESSAGE_FANOUT_LIMIT = 10;

/**
 * The window of the user's optional cap on how many agents all agents together may create. The cap
 * itself is a setting (`AgentCreationLimitPreference`); there is none by default.
 */
export const AGENT_CREATION_WINDOW_MS = AGENT_CREATION_WINDOW_HOURS * 60 * 60_000;

import { agentProviderName, isAgentProvider } from "@openbot/contracts/ipc";
import { matchingSourceKeys } from "@openbot/i18n";
import { currentText } from "@openbot/ui/text";
import { classifyUserError } from "@openbot/user-errors";

/** A provider quotes what it was given, so an error can carry a whole request body back. */
const ERROR_DESCRIPTION_LIMIT = 300;
// Repeated model-refresh failures arrive as identical error events. Coalesce
// them so one outage shows one toast instead of one per retry.
const ERROR_TOAST_DEDUPE_MS = 30_000;
const lastErrorToastAt = new Map<string, number>();

/** One sentence a reader can act on, whichever surface shows it. */
export function readableAgentError(message: string): string {
  const { t, errorMessage } = currentText();
  const readable = errorMessage(message, t("agent.error.continueFailed"));
  if (readable.length <= ERROR_DESCRIPTION_LIMIT) return readable;
  return `${readable.slice(0, ERROR_DESCRIPTION_LIMIT - 1).trimEnd()}…`;
}

/**
 * An error for the owner: Atelier's own sentence in their language, or, for what a provider or a
 * tool wrote in its own words, a plain sentence with that text kept for the collapsed technical
 * details. A provider writes English with codes and file names, which the owner cannot act on.
 */
export function plainAgentError(message: string, provider?: string): { text: string; technical: string | null } {
  const { t } = currentText();
  const signedOut = providerSignedOutError(message, provider);
  if (signedOut) return { text: signedOut, technical: shorten(message.trim()) || null };
  const text = readableAgentError(message);
  if (matchingSourceKeys(message).length > 0 || classifyUserError(message) !== "unknown") {
    return { text, technical: null };
  }
  const technical = message.trim();
  return { text: t("agent.error.providerPlain"), technical: technical ? shorten(technical) : null };
}

/**
 * The banner text of a provider whose sign-in ended, such as a Claude sign-in that Anthropic
 * revoked. The CLI writes about a token and a refresh, which the owner cannot act on; this says
 * what to do, and the composer puts the provider's sign-in next to it. Null for any other error, or
 * when the event names no provider this build knows. OpenCode takes a key in settings, not a sign-in,
 * and has its own expired-key text.
 */
export function providerSignedOutError(message: string, provider: string | undefined): string | null {
  if (!provider || !isAgentProvider(provider) || provider === "opencode") return null;
  if (classifyUserError(message) !== "auth") return null;
  return currentText().t("agent.error.providerSignedOut", { provider: agentProviderName(provider) });
}

function shorten(text: string): string {
  return text.length <= ERROR_DESCRIPTION_LIMIT ? text : `${text.slice(0, ERROR_DESCRIPTION_LIMIT - 1).trimEnd()}…`;
}

/**
 * The toast title of an error with no agent. A provider's own failure has the code
 * `<provider>_<kind>`, such as `opencode_start_failed`, and its text often does not name the
 * provider (#2850). The message stays as it is, so its kind is still read from its start.
 */
export function providerErrorTitle(code: string): string {
  const { t } = currentText();
  const provider = code.split("_", 1)[0];
  return isAgentProvider(provider)
    ? t("agent.error.providerNamed", { provider: agentProviderName(provider) })
    : t("agent.error.provider");
}

/** True when this error text has had no toast in the last 30 seconds. The caller then shows one. */
export function claimErrorToast(text: string): boolean {
  const now = Date.now();
  if ((lastErrorToastAt.get(text) ?? 0) + ERROR_TOAST_DEDUPE_MS >= now) return false;
  lastErrorToastAt.set(text, now);
  return true;
}

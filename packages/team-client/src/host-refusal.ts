import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

/**
 * The host's own reason for a refused request (4xx), from the `error` of its body, at most 300
 * characters. A server failure (5xx) or a body without a reason gives null, so the caller keeps its
 * generic text. The host writes the reason for people (`sourceText`), so a client translates it.
 */
export function hostRefusal(status: number | undefined, body: unknown): string | null {
  if (status === undefined || status < 400 || status >= 500) return null;
  if (!isDynamicRecord(body) || !isString(body.error) || !body.error.trim()) return null;
  const text = body.error.trim();
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}

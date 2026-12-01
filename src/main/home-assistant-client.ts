import { Effect, Schema } from "effect";
import { causeHelpers } from "../backend/effect-boundary";
import type { HomeAssistantMessage } from "./home-assistant-content";

const REQUEST_TIMEOUT_MS = 10_000;

export class HomeAssistantSendFailure extends Schema.TaggedError<HomeAssistantSendFailure>()(
  "HomeAssistantSendFailure",
  { cause: Schema.Defect() },
) {}

const { io } = causeHelpers(HomeAssistantSendFailure);

export type HomeAssistantSend = (
  target: string,
  message: HomeAssistantMessage,
) => Effect.Effect<void, HomeAssistantSendFailure>;

/**
 * Calls `notify.<target>` on Home Assistant with a long-lived access token. The error names the HTTP
 * status only, never the token or the body.
 */
export function homeAssistantSender(url: string, token: string, fetcher: typeof fetch = fetch): HomeAssistantSend {
  return (target, message) =>
    io(async (signal) => {
      const response = await fetcher(`${url}/api/services/notify/${target}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(message),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error(`Home Assistant answered ${response.status} for notify.${target}.`);
    }).pipe(Effect.asVoid);
}

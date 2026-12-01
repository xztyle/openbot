### Fixed

- Gemini signs in from the web and the phone. Google refused its sign-in page in the server's own
  browser; the page now opens in Chrome on the server, and you sign in with your Google account
  through the same live view as Google Flow, with clicks and typing.

### Added

- Gemini can be a step of the fallback orders in Guardrails, and you can turn it off for a while
  like the other providers. When a Gemini plan runs out, the agent waits for the reset or moves to
  the next step of its order.
- You can save a Gemini API key as `GEMINI_API_KEY` in Keys and passwords. Only the server reads it,
  and Gemini uses it only when no Google account is signed in.

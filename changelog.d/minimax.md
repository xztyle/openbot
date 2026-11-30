### Added

- MiniMax as a provider. MiniMax agents run in Claude Code with MiniMax's M3.1 Flash model and the owner's MiniMax plan. Add the plan key in Keys and passwords with the name MINIMAX_API_KEY; until then, Providers settings says the key is missing. Agents can use MiniMax models in the model picker and in the fallback orders of Guardrails. The key stays on the server: agents never see it.
- Agents can make images, short videos and voice recordings with MiniMax. When you did not ask for it in your own message, the agent asks you first on a card that says what it makes and roughly what it costs. One yes can cover a set, such as 3 images. The files land in the agent's folder and show in the chat with their previews.

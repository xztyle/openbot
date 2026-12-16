### Fixed

- When a provider's sign-in ends on the provider's side, such as a Claude sign-in that expired and
  could not be renewed, the provider now shows as signed out after the first failed message. Before,
  it stayed "connected", each message failed at once with the provider's technical text, and nothing
  offered to sign in again. The chat now says that the provider is disconnected and has a button
  that opens the same sign-in as Settings › Providers.

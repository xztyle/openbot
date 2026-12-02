### Changed

- The web app opens faster. The account check, the app code and the language load together, and
  the open chat is read before the rest of the workspace.
- On a return to the app, the last agents and the open chat show at once from a copy in this
  browser while the app connects. Signing out removes the copy.
- Coming back to the app tab reads the open chat at once, without waiting for the account checks.
- The loading screen fades at once when the chat under it is ready.
- A server's connection fails over faster when the server could not offer a relay path, and a
  server uses fewer relay allocations for each device.

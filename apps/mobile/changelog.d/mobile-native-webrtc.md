### Changed

- Use native WebRTC on iPhone and Android instead of a hidden web view, removing the web view startup wait when you open the app.
- Wait for the live server connection before running background refreshes after you return to the app, preventing failed requests while reconnecting.

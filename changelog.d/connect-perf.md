### Changed

- The web app connects again faster after the connection is lost. It no longer waits for the
  account service to say whether the server sleeps before it starts the new connection.
- After a phone was locked or a computer slept for more than about three minutes, the web app
  starts a new connection at once. It no longer waits a few seconds to find that the old one is
  gone.

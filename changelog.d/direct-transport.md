### Added

- A server with a public address can take a direct connection from the web app, the desktop and
  the phone. It connects about one second faster than before, and the first screen fills faster.
  If the direct connection does not work, the app uses the old connection without a message. A
  server at home or in an office keeps the old connection.

### Fixed

- After the app comes back from more than 30 seconds in the background, it keeps a connection that
  still brings data. Before, it restarted the connection, and a large read could stop for a few
  seconds.

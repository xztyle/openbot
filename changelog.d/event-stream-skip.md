### Fixed

- The desktop app, the web app and the iPhone app keep their live connection when the server sends
  one update that they cannot read. Before, the app dropped the connection, connected again, got the
  same update, and dropped it again, without end.

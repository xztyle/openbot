### Fixed

- Apps and servers keep connecting as the server gains features. Before, a server with more than 128
  features would have stopped every app from connecting, and it was at 120. Now a current app and a
  current server can list up to 256 features between them, and older apps and servers still get the
  list they can read.

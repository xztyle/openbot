### Fixed

- A turn that a server restart cuts off is no longer reported as a failure. The agent that asked gets a
  note that the server restarted for an update (not an error of the agent or its provider), and the agent
  is asked to continue after the restart; if no answer comes, the request can be sent again.
- Gemini cannot run as a restricted agent yet, and now says so at start instead of failing with an
  internal error.

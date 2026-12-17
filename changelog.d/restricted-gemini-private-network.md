### Added

- Gemini can now be a restricted agent. Restricted agents run in a private network of their own that
  reaches nothing but the model services through the egress proxy, which lets Gemini's helper work inside
  the jail without opening any other network. The limits are the same: no shell, no writes outside its
  folders, network only through the proxy.

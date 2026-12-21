### Added

- Agents with a mailbox can open it. `email_list` finds the threads of their own addresses and
  `email_read` shows a thread, what they sent too, so a mail stays available after the chat note is
  gone. Atelier keeps the last 30 messages of each thread; older threads have no history.
- First-contact mail warms up per sending domain: 10 new people a day per address in the first 7 days,
  20 in days 8-14, then 50, in a rolling 24 hours. Bounces and spam or unsubscribe replies (more than
  5% of a week's first contacts, or more than 3) hold the limit where it is.

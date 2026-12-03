# Connection latency: from opening the app to current messages

Measured 2026-12-02 on the private install (host 158.69.224.199, OVH Canada; owner in Colombia).
The owner reported about 5 s from opening the app to a connected workspace with current messages.

## How the numbers were taken

- **Real reconnects of the owner's devices.** After each reconnect, the client sends the host a
  connection report with `offlineMs`, the time from the failure of the old connection to the
  answer of the new connection's compatibility read. The host log also has the time when the offer
  arrived (`path changed {"state":"connecting"}`), when ICE selected a pair (`route`), and when
  DTLS finished (`connected`). These give a split of 14 real reconnects (all of 2026-12-02 after
  the 10:41 restart, without the restart itself).
- **This server to Cloudflare and Signal** (`curl`, and a Bun WebSocket probe). These show the
  service times without the Colombia distance.
- **Harnesses with the real client code:** `scripts/remote-heartbeat-e2e.ts` (the real peer against
  a fake host) and `scripts/web-perf-stress-e2e.ts` (the real web workspace against a mock host,
  with `--latency` for host calls and the new `--account-latency` for account service calls).
- No step signed in as the owner, and no step printed a ticket or a token.

The round-trip time (RTT) between the owner and the server is about 100 ms. The steps after DTLS
(SCTP, channels, two authentication round trips and one read) take 4.5 to 5 RTT, and they took
403–500 ms.

## Architecture as found

- Account calls go to the Worker `delynith-openbot` on Cloudflare (`bots.delynith.com`).
- `signal.delynith.com` goes through the Cloudflare proxy to nginx and Signal. `turn.delynith.com`
  is DNS only and points to the server.
- The host runs in the `openbot` container on the bridge network `openbot-private`
  (172.29.30.3), with no published ports. Its only reachable candidate is a TURN relay
  candidate: its server-reflexive address is its bridge address, because TURN runs on the same
  machine (`TURN_ALLOWED_PEER_IPS=172.29.30.3`). So every path is `relay(udp) -> relay`, as the
  log shows. The relay and the host are on the same machine, so the relay adds almost no delay
  to each packet.
- The host checks a ticket locally (cached JWKS). Authentication makes no call to the Worker.

## Timeline

`Measured` means the owner's own reconnects from the host log; `est.` is from code and the RTT.

| Phase | Time | Source |
| --- | --- | --- |
| Find a dead connection after a return (probe answer window) | 1,500–4,000 ms; harness 2,920 ms | code, harness |
| Wait for the hosting status call (before fix 1) | 1 Worker call, see below | code |
| Session (cold open: session check, hosts, create, ticket; reconnect: ticket only) | 1–4 Worker calls | code |
| Worker call from this server, trivial route | p50 60 ms, p90 130–350 ms, 4 of 40 over 0.5 s, max 4.4 s | measured |
| Signal WebSocket open, from this server through Cloudflare | p50 89 ms (est. 250–400 ms from Colombia) | measured |
| `hello` to `ready` (one Signal round trip) | 19 ms from this server (est. ~100 ms from Colombia) | measured |
| Failure to offer on the host (all of the above on a reconnect) | p50 3,045 ms (1,487–4,766) | measured |
| Offer to ICE pair selected (TURN allocation, permission, checks) | p50 459 ms (343–522) | measured |
| ICE pair to DTLS connected | p50 206 ms (104–331) | measured |
| DTLS to first answer (SCTP, channels, auth 2 RTT, compatibility read) | p50 455 ms (403–727) | measured |
| **Failure to first answer, total** | **p50 4,127 ms (2,523–5,863)** | measured |
| First reads: roster (298 KB), status, models, layout, in parallel | est. 500–1,000 ms | log sizes, code |
| Open chat read (conversation page 47–69 KB) and render | est. 200–400 ms | log sizes, code |

The host-side part, from the offer to the first answer, is a steady 1.0–1.1 s. The part before
the offer reaches the host is 1.5–4.8 s, and it varies most.

## Causes, ranked

1. **Account service calls in series before each connection: 1.5–3.5 s of the 3.0 s before the
   offer.** A reconnect waited for the hosting status call, then made the ticket call, then opened
   Signal. A cold open makes four calls in series (session check, hosts, create session, ticket).
   The Worker sometimes takes 0.35–4.4 s even for a request that it refuses at once, probably cold
   isolates (its server bundle has 46 MB of JavaScript). The time not explained by Signal and the
   RTT is 1.5–3.5 s for two calls, so each call from the phone takes about 0.7–1.7 s. This is
   inferred: the Worker analytics API refused the query, so the calls of the phone were not timed
   directly.
2. **Finding a dead connection after a return: 1.5–4 s, not counted in `offlineMs`.** After the
   phone is locked, the page shows "online" on return, and the heartbeat or the return probe
   waits out its answer window before it fails the peer. Of the 14 reconnects above, 12 were
   `heartbeat-timeout` or `probe-timeout`.
3. **WebRTC set-up: about 1.1 s (measured), about 10 RTT.** TURN allocation and permission,
   ICE checks, DTLS (2 RTT), SCTP (2 RTT), authentication (2 RTT) and the compatibility read.
4. **First reads: est. 0.5–1 s.** `GET /v1/agents` is 298 KB for 144 agents. It goes over a new
   SCTP association that starts slowly, together with the event stream.
5. **Answers wait behind the event stream.** The host log shows 1.1–3.9 MB (median about 2 MB)
   queued on the connection when an answer leaves (`connectionQueuedBytes`), while the rpc
   channel itself held almost nothing. At about 2 MB/s on the relay path, that is about 1 s per
   answer while the queue is full. The log does not say which channel holds it (events or files).
6. **Signal: est. 0.35–0.5 s** (WebSocket open through Cloudflare and one round trip).

## Are Signal and TURN to blame?

Mostly no. TURN is on the same machine as the host, so the relay adds almost nothing per packet.
A direct host candidate would only save the TURN allocation and permission round trips, about
100–200 ms. Signal costs about 0.35–0.5 s per connection. The WebRTC handshakes cost about 1.1 s,
which is the price of WebRTC, not of these servers. The largest and least steady part comes
before Signal: account service calls in series, and the wait to find a dead connection.

## Reconnect behaviour

- A peer that failed keeps its session (`retainedSession`), so a reconnect makes a ticket call
  only, not a create call and a ticket call.
- The recovery starts at once after a lost connection; its 2 s backoff applies only after a
  failed attempt.
- Before fix 1, the web client first asked the account service whether the server is a hosted
  server that sleeps (`GET /v2/hosting/servers/<id>/status`), and reconnected only after the
  answer. The answer is kept 10 minutes, but the page drops it each time it is hidden, so almost
  every return paid for it.
- A desktop tab keeps its connection while hidden. A phone page is suspended: on return its
  connection reads "online" but is dead, so a probe must fail first (cause 2).
- On focus, the page checks the account session and the server list (two Worker calls) before
  it reads the workspace again. Visibility already starts the reconnect, so this is not on the
  critical path of a reconnect.
- After a reconnect, the workspace reads 22 host calls (stress harness), the roster among them.

## Fixes made (contained, shipped)

1. **The reconnect does not wait for the hosting status call**
   (`web-client-context.tsx`). The next attempt starts at once; the answer about a hosted server
   arrives beside it and still suspends the recovery for a server that sleeps or has ended.
   Signal never wakes a server for a held attempt, and the context already handles a held
   attempt that comes online after a suspend.
   Stress harness, 6 reconnects, host calls 100 ms, connect 300 ms:

   | Account service delay | Before | After |
   | --- | --- | --- |
   | 0 ms | 418–451 ms | 401–403 ms |
   | 400 ms | 1,207–1,235 ms | 401–402 ms |

   Expected in production: one Worker call less on most reconnects, about 0.7–1.7 s.
2. **A suspended page fails its dead peer at once** (`remote-peer.ts`). When the heartbeat check
   runs 160 s or more late (`REMOTE_PEER_LOST_AFTER_MS`), the page did not run: the phone was
   locked or the computer slept. The host has dropped the connection by then, so the peer fails
   with the reference `webrtc/suspended`, without a probe. A desktop tab that the browser only
   throttles runs its timers at least once a minute, so this does not apply to it. Mobile stops
   the heartbeat while inactive, so its own foreground rule is not changed.
   `remote-heartbeat-e2e.ts`, new case `suspended`: detection 2,918–2,926 ms before, 417–433 ms
   after (the rest is the harness's 0.5 s check timer; a real overdue timer runs at once on
   resume). Expected in production: 1.5–4 s less on each return after more than 160 s away.
   The host log now names these reconnects `webrtc/suspended`.

Together, a return after a long time away should drop from about 6–9 s (probe, status call,
reconnect) to about 2.5–4 s.

## Recommended next, with expected gain

| # | Change | Gain | Risk |
| --- | --- | --- | --- |
| 1 | Cold open: connect to the saved server with its pinned key while the session check and the server list run | 2 Worker calls, 0.3–3 s | medium |
| 2 | One Worker call for a session and its ticket (`POST /v2/remote/sessions/` with `clientPublicKey`) | 1 Worker call, 0.2–1.7 s | low-medium (Worker + client) |
| 3 | Make the Worker's server bundle smaller (46 MB of JS) to cut cold isolate stalls (0.35–4.4 s on 3–10% of calls) | the long tail of every call | medium |
| 4 | Compress large answers and events behind a capability (gzip with `CompressionStream`), or a roster delta | 298 KB to est. 30–50 KB: 0.3–0.6 s per connect; smaller event queue | medium (protocol capability) |
| 5 | Log the queued bytes per channel with the "waited to leave" line | finds what holds the 1–4 MB queue | low (host restart) |
| 6 | Show the last roster and messages from a local copy while connecting | perceived wait near 0 | medium |
| 7 | Open the Signal WebSocket while the ticket call runs, and send `hello` when the ticket arrives | 0.25–0.4 s | low-medium |
| 8 | After 30–160 s away, restart ICE on the kept connection (as mobile does) | a full reconnect when the host still holds the path | medium |
| 9 | Direct host candidate (publish a UDP range, `setWebRTCUDPPortRange`, advertise the public address) | 100–200 ms | infra change, owner decision |
| 10 | Direct HTTPS/WebSocket transport to the host, no WebRTC (estimate only, not built) | about 1.0–1.3 s per connect: no ICE, DTLS or SCTP; TCP and compression for the first reads | high: new transport, public TLS port on the host, security review |

For #9, the infrastructure part would be, in `/opt/openbot/compose.yaml` under `openbot`:
`ports: ["158.69.224.199:50000-50099:50000-50099/udp"]` and the same range open in the firewall.
It needs code too, so it is not proposed alone.

## How to measure again

- Real reconnects: `sudo docker logs openbot | grep -E "path changed|connected again"`; the
  `offlineMs` of each report and the times of the path lines give the split above.
- `bun scripts/remote-heartbeat-e2e.ts` (case `suspended`).
- `bun scripts/web-perf-stress-e2e.ts --only=reconnect --latency=100 --account-latency=400`
  (metric `reconnect.toOnlineMs`).

## Round 2 (2026-12-02, commit 48d43e697): build, measure, ship

### What changed

| Area | Change |
| --- | --- |
| Open chat first | On connect the open chat's page is requested before the roster; panels, queues, unread counts, member and presence wait until it answered (2.5 s at most). The opening layout read is reused (no second `sidebarLayout`). |
| Loading screen | `AppLoadingScreen quickExit`: a 120 ms fade, no crew jump-out, over a ready chat and over the signed-in workspace. |
| Local copy | `team-client/workspace-cache` + web `localStorage`: roster, layout and the open chat's newest 30 messages, one server per account, 1.5 M chars, 14 days. Drawn while connecting (messages dimmed, no bar); the saved server connects at once with its pinned key beside the server list. Removed on sign-out, server switch, revocation. Sends wait for online; a chat selected from the copy is read by the connect. |
| Boot | `web-boot.ts`: the `/app` route starts the session check, the workspace chunk and the saved language beside the web client's code. `pageshow` acts only when `event.persisted`. |
| Account calls | `POST /v2/remote/sessions/` with `clientPublicKey` answers `bootstrap` (ticket + Signal URL): one call less per connect; older Workers fall back. Server list member limits: 2 queries for all servers, not 2 per server. `/v2/hosting/servers`: one read on load. |
| Worker size | Server build minified, languages loaded on use on the Worker too: all server JS 47 MB to 29 MB, the first-request graph 24.9 MB to 9.3 MB. |
| Signal | The shared peer opens the Signal socket at the last ticket's address while the ticket is made (`signalUrlStore`; web keeps it in `localStorage`). |
| Refocus | A focus reads the host at once (open chat first); the session and server list run beside it. A return probe runs together with the resync. `peer.pageResumed()` fails a frozen peer (heartbeat check >= 160 s late) before any probe. |
| 16 s first attempt | Root cause in the host log: TURN `486 Allocation Quota Reached`. Every device connection of the host shares one TURN user (`user-quota=24` on this coturn), the container has 3 networks, so each connection took about 5 allocations, and a `failed` host connection kept its allocations. Fix: a server gathers on its default route only (`setWebRTCIPHandlingPolicy`), a host connection that stays `failed` for 20 s ends, and the client fails an attempt after 6 s when the host offered no relay or srflx candidate. |

`setActive(!document.hidden)` is not wired on the web on purpose: a desktop tab keeps a healthy
connection while hidden, and `setActive(true)` after 160 s would replace it on every return.
`pageResumed()` gives the same fast path, but only when the page was really frozen.

### Measurements

Stress harness `open` phase (new), mock host with 100 ms per call, one ordered 1 MB/s request link,
1.5 s connection set-up, 1.6 s server list, 300 ms account calls; times from navigation, 3 runs,
Vite development modules (about 2 s of each load is module loading, the same before and after):

| Case | Before | After |
| --- | --- | --- |
| Cold open (nothing saved): open chat's page | 6.18-6.24 s | 6.03-6.09 s |
| Reload: open chat's page from the host | 5.80-5.88 s | 3.59-3.65 s |
| Reload: first message on the screen | 5.93 s | 4.23 s (the harness opens a channel, which needs the host) |
| Live refocus after 30 s: open chat's page | 2.69-2.70 s | 0.80 s |

Heartbeat harness (real peer, fake host), dead peer after a frozen page:

| Case | Before d4bfff7ab | d4bfff7ab (timer) | Now (`pageResumed` on visibility) |
| --- | --- | --- | --- |
| Lost connection found | 2,918 ms | 434 ms | 0 ms (resync 41 ms) |

Live Worker after the deploy, from this server: `/app` and `/app/x/dm/y` 77-130 ms warm; the first
request of a new isolate 1.36-1.72 s.

Not measured here: real WebRTC with 100 ms RTT (tc netem would touch the live host's interfaces).
Expected production gains, from the round 1 timeline: session+ticket in one call 0.2-1.7 s,
Signal pre-open 0.25-0.4 s, no server list before the connect on a return 0.3-3 s, parallel boot
(session beside the code) about 0.7 s.

### Still open

- Compression of large answers behind a capability (roster 298 KB): not built. Design: the host
  lists `rpc-compression-v1`; a client that sees it adds an optional `acceptEncoding: "gzip"` to its
  request frame through a new protocol version; the host answers bodies over 16 KB as gzip with
  `CompressionStream`. Needs a protocol version bump in `packages/contracts/src/team-protocol`.
- The local copy draws the agent chat; channels and the workspace sidebar still wait for the host.
- The remote session is not kept in `sessionStorage`: with one call for session and ticket, a reuse
  saves no call.
- Worker: `codeSplitting.groups` for `packages/contracts` would take the UI chunks out of the
  first-request graph (about 6 MB more); needs a build check.

## Round 3 (2026-12-03): the empty workspace on a reload

The owner saw, on each reload, a workspace with no spaces, channels or DMs, and Today with
"Nothing waits on you (0)", "No agent is working right now (0)" and $0.00, for seconds.

Causes:

- The local copy kept the roster, the layout and the open chat, but not the spaces, the channel
  list or the reader's member id. The space rail shows only when the spaces are known, and channel
  rows show only for channels that the reader joined, so all three waited for the host.
- Today drew its empty states from empty lists: the lists are empty both when nothing waits and
  when the host has not answered yet.
- The features that read the server's capabilities (`server()` in `WebWorkspace`) came from the
  account service's server list. The copy connects before that list answers, and a list that
  answered after a connection attempt failed was dropped (`refreshHosts` returned on a changed
  generation), so those features stayed off until the next window focus.
- The deferred reads (panels, queues; 2.5 s at most) always start: on the open chat's answer, or
  on the timer. Spaces, Today, attention, presence and the member never waited for them.

Fixes: the copy keeps the spaces, the channel list and the member id; the spaces controller and
the channels controller show them until the host answers. Today takes `pending` (no answer yet)
and `costPending` (no fleet answer yet) and shows placeholders, and reads the fleet as soon as the
host answers. The server list includes the open host until the list answers, and a list that
answers after a generation change is kept.

`bun scripts/web-reload-e2e.ts` (slow host: 300 ms per call, 1.5 s connect, 1.6 s server list;
times from navigation, about 2 s of which is Vite development module loading):

| Case | Before | After |
| --- | --- | --- |
| Slow host: spaces rail | 4.55 s | with the first paint (1.93-2.06 s) |
| Slow host: Today lists what waits | 3.74 s | 3.66-3.79 s (needs the host) |
| Slow host: empty states shown | at 2.0 s, until the host answered | none |
| First connect fails: spaces rail | 8.42 s | with the first paint |
| First connect fails: Today lists what waits | 7.56 s | 7.3-7.7 s |

Stress harness `open` phase with the round 2 options (`--latency=100 --link=1000 --connect-ms=1500
--hosts-ms=1600 --account-latency=300`), after the fix: reload to the open chat's host page
3.68-3.73 s (round 2: 3.59-3.65 s, the same within the noise), live refocus 0.80-0.82 s.

# Direct transport

A device can reach a host that has a public HTTPS address over one WebSocket, in place of Signal,
ICE, DTLS, SCTP and four data channels. It is optional: a host without the setting, such as a
local install, uses Signal, WebRTC and TURN exactly as before.

Why: a WebRTC connection costs 6 to 8 round trips before the first answer (Signal open, `hello`
and `ready`, offer and answer, ICE, DTLS, SCTP, the channels), about 1.0 to 1.3 s at 100 to 160 ms
RTT, and its SCTP association starts slowly for the first megabytes. See
[connection latency](../perf/connection-latency.md).

## Wire

The contract is `packages/contracts/src/team-protocol/direct-transport-v1.ts`. It adds a transport,
not a new meaning: the four channels carry the same Team protocol v2 frames, encoded by the same
codecs, as the data channels do.

1. The client opens `wss://<host address>/<path>` with the subprotocol `openbot-direct.v1`.
2. Host to client, text: `{"v":1,"type":"key","key":<X25519 public key>}`, at once.
3. Client to host, text: `{"v":1,"type":"hello","key":<X25519 public key>,"ticket":<ticket>}`.
   The host checks the ticket with the account service's keys, as for Signal, and that it names
   this host. A refusal is `{"v":1,"type":"refused","code":...}` and a close: 4401 (ticket),
   4403 (another host), 4400 (protocol), 4503 (not taking direct connections).
4. Both ends derive one key per direction: X25519, then HKDF-SHA256 with the salt
   `SHA-256("openbot-direct-v1" || client key || host key)`. Every later message is binary:
   ChaCha20-Poly1305 over `[channel][kind][payload]`, with a 96-bit nonce that counts the messages
   of its direction from 0. Channel numbers: `rpc` 0, `events` 1, `files` 2, `desktop` 3,
   `control` 15. A message that does not open closes the socket.
5. The Team protocol v2 authentication (`auth-init`, `auth-ready`, `auth-complete`,
   `auth-confirmed`) runs on `rpc` as on WebRTC. Its two fingerprints are `X25519:<key>` of each
   end, where WebRTC uses the DTLS certificate fingerprints.
6. `control` carries `reauth` (below).

The cryptography is one pure-JavaScript module for both ends
(`packages/team-client/src/direct-crypto.ts`, `@noble/curves` and `@noble/ciphers`): Electron's
and Bun's `node:crypto` (BoringSSL) have no ChaCha20-Poly1305, and a phone's web view may have no
WebCrypto.

## Security

The bar is "no weaker than WebRTC through Signal".

- **Who the client is:** the same ticket (ES256, 3 minutes, bound to the client's Ed25519 key) and
  the same proof of possession in `auth-init`. The host compares every claim with the connection.
- **Who the host is:** the client checks the `auth-ready` signature with the host key it pinned.
- **The path:** TLS ends at Cloudflare and nginx, so the transport has its own end-to-end layer,
  as DTLS is for WebRTC. Both signatures cover both X25519 keys, so a proxy that put its own keys
  in the exchange gets a transcript that neither side signed, and it cannot read or change a
  message: each one is sealed with keys only the two ends have.
- **Revocation:** Signal ends a WebRTC peer at once when the account service revokes its session.
  A direct socket does not pass through Signal, so the client sends a new ticket, signed over the
  connection's keys, every 2 minutes (`reauth`). The account service gives no ticket to a revoked
  session, membership or account session; the host closes a connection whose `reauth` fails or
  does not come within 5 minutes. A session revoked on the host itself (member removed, device
  revoked) closes its direct connections at once. So a revocation in the account service takes
  effect within about 5 minutes on a direct connection, not at once: this is the one difference.
- The listener binds the host's private address only (`OPENBOT_DIRECT_LISTEN`); nginx proxies the
  public address to it, with the same Origin check and handshake rate limit as Signal.

## Connect strategy (client)

`packages/team-client/src/remote-peer.ts`, one code path for web, desktop and phone:

- The ticket answer (`POST /v2/remote/sessions/` `bootstrap`, `POST /v2/remote/sessions/:id/ticket`)
  has optional `directUrl` and `directOnly`. Older clients ignore them; an older account service
  sends none.
- A host with `directUrl` is reached over it first. There is no race: WebRTC starts only after the
  direct attempt fails (no host key within 2.5 s, no authentication within 6 s, or a close).
- The fallback is quiet: the same session, a new authentication over Signal and WebRTC, and no
  `offline` or `connecting` update. After a failed direct attempt, the connects to that host use
  WebRTC first for 5 minutes.
- With `directOnly`, there is no fallback: the attempt ends with an `offline` update and a plain
  message, and the recovery owner tries again as for any failed connect.
- The direct socket opens while the account service makes the ticket, at the host's last direct
  address (`directUrlStore`; the web keeps it in `localStorage`). Signal's socket is not opened then.
- `setActive`, `pageResumed`, `networkRestored`, the heartbeat and `replace` work the same. A direct
  socket has no ICE: after 30 s away or a network change, a probe tells whether it still works.

## Host

- `src/main/team-direct-host.ts` listens with `ws` and gives each socket a `TeamWebRtcHostPeer`
  through a bridge with the same events as the WebRTC bridge, so the Team API, events, files and
  the desktop channel run the same code.
- Settings (environment of the host process):
  - `OPENBOT_DIRECT_LISTEN`: listener address and port, such as `172.29.30.3:8453`.
  - `OPENBOT_DIRECT_URL`: the public address, such as `wss://direct.delynith.com/v1/direct`. Its
    path is the listener's path.
  - `OPENBOT_DIRECT_ONLY=1`: the first value of `directOnly`.
- The host tells the account service its direct address with each host ticket request
  (`POST /v2/remote/hosts/:id/ticket`, field `direct`), only while the listener runs. The Worker
  keeps it in `remote_hosts.direct_url` and `direct_only` (migration 0042).
- `directOnly` on: devices get no WebRTC fallback, and a WebRTC peer (an app without the direct
  transport) gets a compatibility answer whose protocol range starts above the host's, so it
  shows its "update the app" notice, and `426 direct_connection_required` for every other request.

### Turn `directOnly` off or on (operator)

```sh
# Read the state
sudo docker exec openbot curl -s --unix-socket /run/openbot/control.sock http://openbot/v1/direct-transport
# Off: devices fall back to Signal and WebRTC again (takes effect at once, no restart)
sudo docker exec openbot curl -s --unix-socket /run/openbot/control.sock -X POST -d directOnly=0 http://openbot/v1/direct-transport
# On
sudo docker exec openbot curl -s --unix-socket /run/openbot/control.sock -X POST -d directOnly=1 http://openbot/v1/direct-transport
```

The route saves the value in `<userData>/direct-transport.json`, which wins over
`OPENBOT_DIRECT_ONLY` at the next start, and sends a host ticket request so the account service
hands the new value to the next connects. To turn the direct transport off completely, remove
`OPENBOT_DIRECT_URL` and restart the host: the next ticket request clears the address.

## Serving (private install)

- nginx: `/etc/nginx/conf.d/zz-direct.conf`, `direct.delynith.com`, Cloudflare origin certificate,
  only Cloudflare and loopback (`$openbot_apps_allowed`), `location = /v1/direct` with the Signal
  Origin check, `limit_req zone=openbot_handshake`, `limit_conn openbot_connections`, WebSocket
  upgrade, `proxy_read_timeout 3600s`, to `http://172.29.30.3:8453`.
- Cloudflare DNS: `A direct.delynith.com 158.69.224.199`, proxied. HTTP/3 stays off for the zone.
- Cloudflare closes a WebSocket after 100 s with no data; the host pings every 30 s.
- Compose: `OPENBOT_DIRECT_LISTEN`, `OPENBOT_DIRECT_URL` and `OPENBOT_DIRECT_ONLY` in the `openbot`
  service's `environment`.

## Mobile

`apps/mobile` runs `createRemoteTeamPeer` in its DOM web view and passes the account service's
ticket answer through as it is, so a phone build from this code connects direct with no change.
Optional: pass `directUrlStore` (as `signalUrlStore`) so the first connect after a start opens the
direct socket while the ticket is made.

## Known gaps

- Account notices (`account-profile-changed`, `account-servers-changed`) come over a client's
  Signal socket. A direct client has none, so it reads those on focus, as it does after a reconnect.
- The desktop app's own remote-server client (`src/main/team-webrtc-client-transport.ts`) speaks
  WebRTC only. With `directOnly` it shows the update notice.

## Measurements

`bun scripts/direct-transport-latency-e2e.ts --rtt=<ms> --runs=5` (2026-12-03): the real client peer
in headless Chromium, the real host peer and Team API, two network namespaces with `tc netem` on
their veth pair (50 Mbit/s). Medians of 5 runs, in ms. "First reads" is the compatibility read,
then a roster of 209 KB (144 agents) with the status and identity reads. The download is a 2 MB
file right after a connect.

| RTT | Path | Connect | First reads | Connect + first reads | 2 MB download | Reconnect |
| --- | --- | --- | --- | --- | --- | --- |
| 150 | WebRTC | 1,380 | 957 | 2,337 | 1,540 | 1,376 |
| 150 | direct | 617 | 785 | 1,402 | 1,134 | 616 |
| 100 | WebRTC | 929 | 631 | 1,560 | 1,117 | 922 |
| 100 | direct | 418 | 522 | 940 | 877 | 415 |

Not in the numbers: the WebRTC path here has no TURN relay and no Cloudflare hop to Signal (the
private install has both: about 2 more round trips and the Signal TLS set-up), and the direct path
has no TLS (Cloudflare's edge is near the device, so its TLS set-up is short). The account service
stand-in is next to the client, so both paths leave out the ticket call.

## Tests

`bun scripts/direct-transport-e2e.ts`: direct happy path, the Team API, files and events over
direct, reauth and its deadline, revocation, refused and expired tickets, fallback to Signal when
the listener is missing or refuses, `directOnly`, a host with no direct address, and the WebRTC
refusal for old apps.

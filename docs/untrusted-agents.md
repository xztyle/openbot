# Untrusted agents

An agent is **trusted** (the default, today's behaviour) or **untrusted**. The owner sets it in the
agent's settings, section Trust and access. Owners and admins see the section; only the owner changes
it (`untrusted-agents-v1`, approvals tier 2: security). An agent with no setting is trusted, so older
clients and hosts are not affected: the setting lives in `<userData>/untrusted-agents-v1.json`, not in
the agent record, and travels on its own optional routes under `fork-host-v1`.

Every limit is the host's. The prompt only tells the model what it has.

## The model

agent → capabilities (a type of the registry, with its scope) → one approval policy per capability →
an action that the host carries out → one audit entry per step (`trust-audit`).

- **Sheet:** owner-approved reference text (price, dates, coupon, links, questions). The agent reads it
  (it is its system prompt and the `read_sheet` tool); it cannot change it.
- **Capabilities** (`src/backend/untrusted/capability-registry.ts`). A new type is one entry: its tool,
  how an inbound type reads its source, how an outbound type checks a proposal against its scope, and
  how the host carries it out.
  - `meta.comments.read` (inbound): the ad or post ids. Every `everyMinutes` (default 10) the host reads
    the comments with the shared `META_ACCESS_TOKEN` (swapped for the page's token), with no model call,
    and wakes the agent only with comments it never saw: `{commentId, text, authorName}`. Meta gives no
    commenter country. The first read delivers the comments of the last two days.
  - `meta.comments.reply` (outbound): `reply_to_comment {commentId, text}`, only for a comment the agent
    received. It makes a draft.
  - `agent.message` (outbound): `message_agent {agentId, text}`, only to the listed agents.
  - `web.read` (read): `web_search {query}` and `web_fetch {url}`, run by the host
    (`src/backend/untrusted/web-read.ts`). Its policy is `auto` by default: a read answers at once;
    with another policy it waits for approval and the result comes as a note. Config: `allowDomains`,
    `denyDomains`, `perHour` (default 60, at most 600). Guards:
    - only GET on http/https, ports 80/443, no user name; a host name is resolved once, every address
      must be public (no private, loopback, link-local, metadata, CGNAT, multicast, reserved, NAT64,
      6to4 or IPv4-mapped address; no single-label, `localhost`, `.local` or `.internal` name), and the
      connection goes to the checked address (DNS rebinding safe); each redirect (at most 5) is checked
      again;
    - an address whose path or query carries an e-mail or phone number from the sheet, the
      instructions or the last 30 messages the agent received, four words in a row of them, a base64
      or hex blob (40 or 32 characters with letters and digits), or a query of more than 512
      characters, is refused. A link that the host returned (a search result, a link of a page it read)
      is exempt from the content check: the agent did not write it. A search query is checked for the
      e-mails, phone numbers and blobs;
    - no cookie, a fixed user agent, 2 MB before and after decompression, 15 s, text types only;
    - the page comes back as readable text (title, main content without scripts, navigation, headers,
      footers and forms, at most 20,000 characters, and up to 40 links), fenced as untrusted data.
    - Search: Brave Search when the shared key `BRAVE_SEARCH_API_KEY` exists, else DuckDuckGo's HTML
      page (no key). `OPENBOT_WEB_SEARCH_URL` points it at a fake in tests.
- **Approval policy:** `auto`, `review` (the approvers decide in order; an approver agent may escalate
  to the next; the owner decides after the last; no approver means the owner) or `owner-final` (draft
  only: the owner always decides, the agents only advise). `visibility` is what approver agents read:
  `blind` (the proposed text and the sheet only, the default) or `context` (also the outside input,
  fenced as untrusted data). `expiresHours` (default 72) and `approverMinutes` (default 60: an agent
  that does not answer passes it on). An approver agent must be untrusted itself and answers with
  `answer_approval`.
- **Messages to the parent and the manager:** an `agent.message` to the agent above the sender in the
  org chart, or to the agent that created it, is carried out at once, with no approval and no card
  (`UntrustedAgents.#isParentOf`; at start, held messages of that kind are released). For any other
  target with policy `review` and no approver agent, the sender's manager decides before the owner
  (`managerOf`, `answerAsManager`; the manager answers with `openbot.answer_approval` on the draft's id,
  `docs/approvals.md`). A draft identical to one that still waits is not made twice.
- **The owner's card** is an owner decision card in the drafter's chat (a host decision with no tool
  call behind it, `AttentionRegistry.surfaceHostDecision`): it waits in Needs you and Today like any
  decision card, shows the customer's comment, the proposed reply and the reviewers' verdicts, and the
  owner's answer goes to the proposal (`OwnerDecisionMeta.untrustedProposal`).

## Enforcement

| Layer | Claude | Codex | Other providers |
| --- | --- | --- | --- |
| Session | no `claude_code` preset, `tools: []`, no setting sources, no skills or plugins, only an in-process `openbot` server with the capability tools, `canUseTool` refuses any other name | every built-in feature off (`CODEX_TOOLS_OFF_FEATURES`: shell, exec, patch, browser, apps, plugins, MCP), `web_search` disabled, every MCP server off, `approvalPolicy: never`, only the capability tools | do not start (`error.agent.untrustedProvider`) |
| Tool layer | `OpenBotToolRouter.#handleUntrusted`: only the agent's own capability tools run (on the host); a command, a file change, more permissions or any other tool is refused, whatever the provider sent | same | same |
| Jail (`agent-jail.py --untrusted`) | system folders readable, not runnable; only the provider program and the dynamic loader run (no shell); no key folder (own, `_shared`, `_grants`), no teammate, no shared folder, no linked home, no `/tmp` of the machine; TCP connect only to the egress proxy port and no bind (Landlock 4); no abstract UNIX socket (Landlock 6); seccomp refuses UDP, raw and packet sockets and io_uring; no GitHub or `*_FILE` variable | same, in the agent's own process | — |
| Network | the egress proxy (`egress-proxy.ts`, CONNECT on 127.0.0.1) tunnels only to the model services on port 443 | same | — |
| Keys | the ledger gives an untrusted agent no key (`LedgerAgent.untrusted`) | same | — |

MiniMax agents run in the Claude Code CLI too, but an untrusted agent cannot use MiniMax: the agent's
process holds only the host key proxy's loopback address, which the untrusted jail cannot reach (its
only TCP port is the egress proxy's), and adding `api.minimax.io` to the egress list would mean giving
the MiniMax key to the untrusted agent's own process. `UNTRUSTED_PROVIDERS` stays Claude and Codex.
The host media tools (MiniMax's and Google Flow's `openbot.flow_*`) are not capabilities, so
`#handleUntrusted` refuses them for an untrusted agent like any other tool.

 at the next turn (a fingerprint marker per
session in `<userData>/provider-trust`), with no hand-off of the old history. A host that does not jail
its agents (a desktop) does not start an untrusted agent.

Known limits: a process in the jail that could run code could still open a TCP connection to another
computer on the proxy's port number, or reach a UNIX socket file such as `appctl`'s, because Landlock
does not restrict those by address; the agent has no tool that runs code. A model service in the
allowed list could carry data out under another account.

## Agents tighten, only the owner loosens

An agent can make an agent it manages (it created it, or it is above it in the org chart) untrusted:
`restrict_agent {agentId, sheet?, capabilities?}`, or `create_agent` with `untrusted: true` and an
optional `sheet` and `capabilities`, which applies before the new agent's first turn. It may give only
`web.read` (at most the default rate, optionally narrowed to some sites) and `agent.message` to itself or
agents it manages, each once, always with the default approval policy. It cannot make an agent trusted,
change or widen an existing capability, choose a policy or an approver, change a sheet that is set, or
touch an agent it does not manage; a restricted agent restricts nobody. The engine
(`UntrustedAgents.restrictByAgent`) enforces it, whatever the tool sent. Each change is in the trust
audit (`restrict agent`), and the owner gets a plain FYI in the inbox's "Decided by agents" list
(`AgentApproval.notice`: "X marcó a Y como agente restringido"), never a Needs you item. The settings
remember who restricted the agent (`AgentTrustSettings.restrictedBy`, written by the host only); the
owner's save keeps it, and a switch to trusted drops it.

When a trusted agent asked an untrusted one for work, the untrusted agent's final answer comes back
fenced as untrusted data, like its approved messages.

## Operator routes

`GET /v1/agents/<id>/trust` (the settings and drafts), `POST /v1/agents/<id>/trust` (replace them with
an `AgentTrustSettings` body) and `POST /v1/agents/<id>/trust/poll` `{capabilityId}` (read a source
now) on the control socket.

Tests: `bun scripts/untrusted-agents-e2e.ts` (the jail, the poll, the drafts, the tools, tighten-only
and `web.read`) and
`bun scripts/untrusted-agents-ui-e2e.ts` (the settings section at 1440 and 390).

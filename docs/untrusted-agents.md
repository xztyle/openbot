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
- **Approval policy:** `auto`, `review` (the approvers decide in order; an approver agent may escalate
  to the next; the owner decides after the last; no approver means the owner) or `owner-final` (draft
  only: the owner always decides, the agents only advise). `visibility` is what approver agents read:
  `blind` (the proposed text and the sheet only, the default) or `context` (also the outside input,
  fenced as untrusted data). `expiresHours` (default 72) and `approverMinutes` (default 60: an agent
  that does not answer passes it on). An approver agent must be untrusted itself and answers with
  `answer_approval`.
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

## Operator routes

`GET /v1/agents/<id>/trust` (the settings and drafts), `POST /v1/agents/<id>/trust` (replace them with
an `AgentTrustSettings` body) and `POST /v1/agents/<id>/trust/poll` `{capabilityId}` (read a source
now) on the control socket.

Tests: `bun scripts/untrusted-agents-e2e.ts` (the jail, the poll, the drafts, the tools) and
`bun scripts/untrusted-agents-ui-e2e.ts` (the settings section at 1440 and 390).

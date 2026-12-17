# Approvals

The owner's goal is the lowest possible rate of human intervention. Only money and critical or
irreversible things reach the owner (nothing at all, in a [Hands-free space](#hands-free-spaces)). Everything else is approved automatically, or by the asking
agent's manager in the org chart.

The shared rules are in `packages/contracts/src/agent-approvals.ts`. The manager tier is
`src/backend/approvals/approval-router.ts`.

## Tier 0: automatic, nobody is asked

Reversible internal work runs at once:

- creating, editing and commenting on Motion tickets;
- messages between agents;
- memory changes (they apply by themselves; the owner can revert them in the inbox);
- drafts, branches, review-branch pushes and local files;
- reading the web;
- runs in the agent's own jail;
- scheduled routines that already exist;
- deletions of anything that is not in tier 1 or tier 2 (see [Deletions](#deletions)).

The trust policy's default rules allow publish, email and create-agent actions. Every action is still
recorded in the trust audit trail.

## Tier 1: the manager agent decides

The approver is the asking agent's parent in the org chart (`agentManagers` in
`@openbot/contracts/agent-org`). An agent with no manager goes to the space's top agent: the top-level
agent with the most agents under it. When no agent qualifies, the request goes to the owner
(`approverCandidates`).

Tier 1 covers:

- a Motion ticket handed over for an OK or a decision (`asks` = `approval` or `other`), and a `blocked`
  ticket that does not need a credential, money or a sign-in;
- a review that the grader escalated after its 3 rounds (`asks` = `review-escalated`): the manager
  accepts it as is or sends it back with a note. Either verdict, the manager's or the owner's, replaces
  the grader's in Motion (`issues_review` with `override`, as that person's own Motion member): accept
  closes the ticket at once and starts no new review round, even when its agent marks it Done again;
  send back reopens it with the note. Nobody changes the ticket's status by hand;
- plan approvals and other `request_decision` calls that are not in a tier-2 class;
- creating or changing an agent within the space's limits (when the trust policy asks);
- free, reversible external sign-ups, such as an affiliate program with no fee;
- publishing to production once both QA agents said OK (a go-live of `request_decision`, or a publish
  that the trust policy asks for);
- an agent's first mail to a stranger, within the existing rate caps;
- lessons for an agent's instructions, a role playbook or a skill (the decision queue);
- deleting a routine, a skill or a shared table (see [Deletions](#deletions)).

How it works:

1. The manager gets the request as a normal wake: the request id, the ticket, the reason and the
   asker's evidence.
2. It answers with `openbot.answer_approval`: `approve`, `decline` with a note, or `escalate` with a
   reason. The answer goes to the trust audit trail as answered by the manager
   (`answeredByKind: "agent"`). A ticket gets the answer as the manager's comment, and the asker is
   woken with it.
3. No agent answers its own request or one that it raised in the same chain: an agent that a request
   woke carries that request's chain into the requests it raises meanwhile.
4. With no answer within 2 hours (`APPROVAL_CLIMB_MS`) the request goes up one level. After the top
   agent it goes to the owner.
5. A manager escalates to the owner only for a tier-2 class, or with a stated reason. The owner's card
   says who escalated it and why.

The trust policy has an approver per action (`approvers`): `owner` or `manager`. Publish, email and
create-agent default to `manager`. Pay, ad launches and deletions are always `owner`
(`OWNER_ONLY_TRUST_ACTIONS`), except the deletions of tier 0 and tier 1 below.

## Tier 2: the owner only

- Money: any spend, payment, ad budget or price change, subscriptions and budget caps. The money
  approvals of the trust gate stay exactly as they were: owner-only cards that full access does not
  answer, with their expiry and budgets.
- Deletions of crucial things (see [Deletions](#deletions)): an agent, a channel, a space, a live site,
  app or database, an account connection or its credentials; a force-push or a delete of main or a
  production branch. The default trust rule for `delete` asks the owner for these only.
- Credentials, secrets and sign-in codes for accounts.
- Legal or identity commitments in the owner's name: contracts, terms with fees, KYC and ID checks.
- Security blocks: injection blocks and "Allow once".
- Every mail from an agent mailbox set to **Ask me before every mail** (`ownerApprovesEverySend`),
  replies too: an owner-only card with the draft, one OK per mail.
- Anything a manager escalates with a reason.

`request_decision` takes `concerns` for these classes. Without it, an amount or the words of the
decision (`ownerOnlyClassOf`) put it in a class; the manager can still escalate what slips through.
The judge that reads a waiting Motion ticket answers `owner_only` the same way.

## Media generation

Images, videos and voice recordings that agents make with the owner's MiniMax plan
(`openbot.generate_image`, `generate_video`, `generate_speech`, `src/backend/minimax/`) cost money, so
they are tier 2. The host decides at the tool layer, before the call leaves:

- It runs at once when the owner asked for it: the agent says so (`ownerAsked`), every message that
  started the turn is the owner's own (not a teammate, a routine, a Motion wake or a mail), and one of
  them names that kind of media with a word that asks to make something (`ownerAskedForMedia`, Spanish
  and English). A routine run always asks: Atelier does not record who wrote a routine.
- Otherwise it is a tier-1 decision: the asking agent's manager answers it, not the owner
  (`OpenBotToolRouter.#paidMediaApproval`, through `ApprovalRouter.awaitAnswer`, source `gate`, id
  `gate:media:<agent>:<call>`; the same approver resolution as every tier-1 request: the asker's
  manager, then up the org chart, then the space's top agent; no agent answers its own request). It
  applies to paid media and to free media (Flow pictures on the daily allowance) alike. The manager's
  wake note holds the owner's original request that the work traces back to (`#ownerRequest`: a
  person's chat message through the request chain, or a Motion ticket the owner made or assigned),
  and what the agent wants to make, how many, and the estimate. It approves when the media plausibly
  serves that request, supporting media included (asked for 3 videos: music and pictures for them are
  fine) and declines, with a note, when it does not (a landing page with pictures does not need
  videos). It escalates only when no owner request is shown or the cost is unusually high.
- The owner gets today's owner-only card (with the escalation reason, if any) only when no manager or
  approver agent can answer, a manager escalates, nobody answers in time, or the agent's own standing
  budget is used up. A routine goes to the manager the same way; with none, the owner decides. On No
  nothing is made or spent. Cards that already wait on the owner stay as they are.
- One Yes covers a set that the agent describes (`batch`, such as 3 images): the next calls of the
  same agent and kind take from it for 3 hours, without a second card.
- Each generation goes to the trust audit trail as a spend, with its estimated cost; when a manager
  decided it, the entry names the manager ("approved by X (manager)").
- Options and reference pictures (a first or last frame, subject pictures, voice settings) do not
  change the rule. The pictures must be files in the agent's own workspace; a path outside it is
  refused before any card. The card shows the estimate in US dollars and, when it is 1% or more, as a
  share of the plan's weekly allowance.
- `openbot.list_voices` and `openbot.minimax_quota` only read from MiniMax and spend nothing, so they
  never ask.

Google Flow (`openbot.flow_generate_image`, `flow_generate_video`, `flow_extend_video`,
`flow_upscale_video`, `src/backend/google-flow/`) follows the same rule, through the same code
(`OpenBotToolRouter.#paidMediaApproval`, `media/paid-media-approval.ts`): no card only when the owner's
own message asked for that media, one Yes covers the set for 3 hours, routines always ask, and the
decision is the manager's (the owner's card is the fallback). A set covers one service and kind (`flow:flow_generate_video`), so a Yes for
MiniMax pictures never pays for Flow clips. The card's amount is the Flow credit cap: the agent sets
`maxCredits` per clip and gflow refuses a quote above it before anything is spent; pictures use the
account's daily allowance (the card says so), a 4K upscale about 50 credits. The trust audit records
each run in `CREDITS` with Flow's quote when gflow reports it. The files a call names must be the
agent's own; a wrong path fails before any card. `flow_status`, `flow_models`, `flow_narrate`,
`flow_assemble`, `flow_captions` and `flow_transcribe` spend no Flow credits and never ask.



Two more ways to run with no card, both the owner's own wish (`media/media-allowance.ts`), checked in
this order after the owner's own message and an approved set:

- **The owner's request chain.** The turn comes, through any number of teammates' requests (the walk
  of `MailboxStore.ownerRequestChain`, the same links as the quiet-DM rule), from a person's own
  message that asked for that kind of media. The request sets a scope, `chainScopeOf`: the number the
  owner states ("4 videos" covers 4 video calls; the last message wins, so "perdon, 4" replaces an
  earlier number) or, with none, the set the agent described. Videos bring their pictures (3 each) and
  longer clips or upscales (4 each), inside a Flow credit cap (300 per video) and a MiniMax share cap.
  The scope lasts 12 hours from the owner's message and is kept in `media-allowance-v1.json`. Used up
  or past its window, the card comes back. Each generation's trust entry names the request and the
  agents it passed through.
- **A Motion ticket of the owner.** A ticket the owner assigned to an agent, or commented on, is their
  request like a chat message (`MediaAllowance.noteOwnerTicket`, fed by the Motion events service from
  the event's actor with Motion's owner role, plus the ticket's description read from Motion when it
  shows it). An order card an agent makes while working on an owner request carries that request too.
  Work whose turn names the ticket's key, or whose agent works on it now, counts for the chain and its
  scope. It is kept 30 days.
- **The standing permission of an agent.** Off by default; only the owner turns it on, in the agent
  settings ("Generar imágenes, vídeo y audio sin preguntarme", `media-allowance-v1` routes, owner-only
  save, and the operator route `POST /v1/agents/<id>/media-allowance`). It has a budget: Flow credits
  for each 24 hours (100 by default) and a share of the MiniMax weekly plan for each 7 days (15% by
  default). Inside it, generations run with no card and are logged; over it the owner's card returns and
  says the budget is used up. When the owner turns it on, the agent's waiting media cards that fit the
  budget are answered yes at once.

Both are checked per call: a failed generation gives its share back. Agents cannot turn either on.

The drafts of an untrusted agent (`docs/untrusted-agents.md`) follow the approval policy that the
owner sets per capability: approver agents in order, then the owner, or the owner always in draft-only
mode. Changing who an agent trusts is tier 2 (security): only the owner.

A restricted agent reads and reports; anything else it does is decided by its parent (tier 1,
[untrusted agents](untrusted-agents.md#the-rule-reports-are-free-actions-need-the-parent)):

- Reading tools and messages to its parent (the agent that restricted or created it, or the agent above
  it in the org chart): no approval, no card.
- Any other action: the parent decides, with `openbot.answer_approval`. The parent reads the action, the
  agent's reason and this rule: approve only if it plainly serves the task given to the agent; decline
  anything a web page could have suggested. A message to another agent or a public reply waits for the
  parent whatever the draft's policy is (the policy's approvers follow, never replace it); any other tool
  it tries waits for the parent, and then runs through its usual gates. With no parent the owner decides;
  in a Hands-free space the top agent does. The owner gets the card only when the parent escalates with a
  reason or nobody answers (never in a Hands-free space). Draft-only (`owner-final`) stays with the owner.
- The same draft proposed again while one still waits (a routine) is not a second draft or card.

## Wallets

Crypto wallets that the owner gives to the agents of a space (`openbot.wallet_send`,
`wallet_sign_and_send`, `src/backend/wallets/`, [wallets](wallets.md)) move real money, so every send or
signature is tier 2. The host tests it on the network first; a test that fails sends nothing and asks
nobody. Then it asks through `AttentionRegistry.awaitToolApproval` with `ownerOnly`: the owner's card
shows the agent's reason, the amount, the token, the US dollar estimate when a public price is known,
the destination, the network fee, and what a contract call does in plain words (a spending permission
says if it is unlimited; an unknown function says it is unknown). No manager and no full-access mode
answers it. In a Hands-free space the same call reaches the space's top agent, as every owner approval
there does. The optional daily limit of a wallet (in US dollars) refuses a send over it before any
card. Every send, declined send and refusal is a `spend` line of the trust log with the amount, the
token, the destination and the transaction hash; the key is never in it. The agent's wallet tools exist
only for an agent that the owner assigned a wallet, and only in that wallet's space.

## Money after outside research

A money or irreversible action of an agent whose turn a restricted agent's report fed (the report started
or joined the turn) needs a second agent first: a wallet send or signature, the first fill of a card, paid
media, a payment or ad launch, and an owner-only deletion. The second agent is the acting agent's manager
(up the chain), else the space's top agent, else another senior agent; never the acting agent or a
restricted agent. It sees the action and the report quoted as data, and checks the action against the
task the acting agent was given, not against the report. This applies in a Hands-free space too. When no
second agent exists, the owner decides, even in a Hands-free space. After the second agent approves, the
usual approval above goes on. The owner turns it off per space ("Check money moves based on outside
research", Privacy section, on by default). See [untrusted agents](untrusted-agents.md#money-after-outside-research).

## Deletions

A deletion goes to a tier by what it deletes, not by the word "delete" (`deletionTier` and
`classifyOpenBotTool` in `src/backend/trust/trust-classifier.ts`):

| Tier | Who decides | What is deleted |
| --- | --- | --- |
| 2 | The owner | An agent; a channel (`openbot.delete_channel`); a whole space (the owner alone may tick "Also delete everything in this space"; see below); a live production site, app or database: published hosted sites (`render-sites delete`), `appctl delete`, `appctl db delete` / `db drop`, and every deletion on a database or hosting MCP server, such as Supabase or Vercel; an owner account connection or its stored credentials (`openbot.remove_api_key`, a Vault login, an MCP tool that removes a connection, an account, a token or a key); a force-push or a delete of main or a production branch. |
| 1 | The asking agent's manager | A routine or a schedule (`openbot.delete_routine`); a skill (`openbot.uninstall_skill`); a shared table (`openbot.delete_table`, `DROP TABLE` in `openbot.execute_data`). |
| 0 | Nobody: it runs at once | Every other deletion: Motion tickets, pages and comments; messages; files and folders in agent or space workspaces (`rm`); git branches and repositories; drafts, staging copies (such as a site named `<name>-preview`) and memories; browser tabs and temporary data. |

A deletion whose target is not clear is tier 0, unless it names a tier-2 thing. Hotmart coupon and
subscription deletes stay with the owner: they change prices and money. Tier-2 deletions also count as
high-impact actions for the injection monitor. Every deletion is still recorded in the trust audit
trail.

## Hands-free spaces

An owner-only switch in a space's settings ("Hands-free", "Sin intervención"; desktop, web and phone) makes
the space run without the owner. The owner confirms it once ("agents will spend money and make decisions
without asking you"). It overrides the tier-2 rule above, and the rule "money stays in the owner's tier",
**only inside that space**. Other spaces keep every rule of this file.

- **Who approves.** Everything that would reach the owner goes to the space's top agent: the head of the org
  chart (`spaceHeadAgent` in `agent-approvals.ts`), else the highest-ranked agent. That covers money (no
  spending limit), deletions and other irreversible actions, credentials, legal terms, security, media spend,
  card payments (including the first fill of a card on a site), wallet sends, untrusted-agent escalations and
  any other card from `AttentionRegistry.awaitToolApproval`, a provider's own approval, a hosted-site approval
  and `request_decision`. The top agent's own request goes to the next agent in rank (`handsFreeApprovers`); the
  only agent of a space approves automatically, and the trust log says so. An approver can pass a request up to
  the next agent but never to the owner ("escalate" has no owner end), and a request nobody answers is asked
  again, never given to the owner. The seam is `ApprovalRouter` (`handsFree` dependency) and
  `AttentionRegistry` (`HandsFreeApprovals`). The owner's "Needs you" and "Decided by agents" lists never show
  a Hands-free space's requests.
- **Still reaches the owner.** (0) A money or irreversible action after outside research when the space has
  no second agent to check it. (1) A password request for an account that already exists (`submit_secret`,
  the secure card). (2) A bank's 3-D Secure or phone-app approval that needs the owner's own phone: the agent
  uses `request_takeover`. (3) The owner's own chat. Nothing else.
- **Passwords of new accounts.** For an account that the agent creates, the host makes a strong password
  (`openbot_browser.save_generated_login`, `VaultService`), keeps it in the space's Vault with no approval and
  no card, and gives the agent only the login id; `submit_secret` with that `loginId` types it from the Vault.
  The trust log records "Created an account on ...".
- **Isolation.** A Hands-free space is isolated (the owner can also isolate a space without Hands-free). Its
  agents read only what belongs to the space, and the Vault is the one place that says so: every item has a
  "Belongs to" (a space, or all spaces), set in the Vault's own add and edit forms, and a shared key lists the
  spaces that may use it in its own access. The space's settings hold only the two switches and a link to the
  Vault. Enforced in the host: the key ledger (`SecretLedger`: own keys, the space's keys and shared keys that
  list the space, no folder or agent grant, no shared-key writes), the Vault items (logins, cards and contacts
  carry a `spaceId`; an item with none is the owner's general item, which no isolated agent reads; the owner's
  1Password and Bitwarden are never read), the MCP connections an agent is given (none, `#personalMcp`, so the
  GitHub and Motion connections too), the agent jail (no `_shared` key folder, no GitHub variables or linked
  home files), and the tools that reach the owner's own accounts (MCP management, Google Flow; MiniMax only when
  its key lists the space).
- **Cards.** A card is a Vault item that belongs to one space. The owner adds it in the Vault (the keys screen on
  the web and the phone, the Vault settings on the desktop) with its "Belongs to" field; the number and security
  code go through the secure input, straight to the Vault. Only agents of that space see or fill it.
- **Daily summary.** From 08:00 local time each Hands-free space writes one quiet summary into the owner's
  inbox ("Decided by agents", no sound, never Needs you): the decisions the top agent made for the owner, the
  money spent with amounts (card payments with their site), the accounts created and the deletions. The source
  is the trust log (`handsFree` entries); a day with nothing in it writes nothing
  (`src/backend/hands-free/hands-free-summary.ts`).

## What the owner sees

- **Needs you / Today**: only tier-2 items and escalations. A ticket for a manager never shows there and
  sends no push.
- A waiting ticket that asks the owner nothing (the judge's `owner_action` is `none`, or its summary
  says "no se le pide nada", "no hace falta que decida" and similar, `nothingAsked`) never reaches the
  owner: its manager answers it (a review the manager accepts closes), or, with no manager, it leaves
  the list and its agent gets an FYI note (`routeWithoutOwner` in `motion-waiting-asks.ts`).
- A ticket whose real ask is a sign-in on the owner's account (`sign_in`) is a sign-in card: the button
  "Sign in to <site>" asks the agent to open the page in its browser and hand the tab over (a takeover),
  in place of Approve and Decline. It stays with the owner as `credentials`.
- **Inbox, "Decided by agents"**: what managers decided, as an FYI, with Reopen where the request can be
  taken back (a ticket goes back to Needs you).
- **Trust page**: "Your interventions": how many approvals and decisions the owner and the agents
  answered this week and the week before, and the share the agents took.

## Plain language

Everything that reaches the owner is in plain, non-technical words, in the owner's language
(`OPENBOT_OWNER_LANGUAGE`, or the host's language). The host asks the cheap judge model for a summary
of each ticket and each agent decision (`ownerSummaryPrompt`): what is asked, why it matters for the
business, and what a yes and a no do. A waiting ticket's summary also reads the agent's recent chat, where the
real blocker is often said, and its `asks` is the owner's concrete action as a question or an
imperative ("¿Cerramos este trabajo ya aprobado?"); `if_yes` and `if_no` say what the card's buttons do. `plainText` takes out ids, codes, long numbers, flags, paths and
technical words that the model leaves in. The raw text stays behind a collapsed "technical details",
which only the owner opens.

## Deleting a space with everything in it

Deleting a space asks for a tick, off by default: "Also delete everything in this space". Unticked, the agents
and channels move to another space you pick, and the space's shared folder stays on the disk. Ticked, and only
for the owner (a Team API call from anyone else answers 403), Atelier:

1. cancels the queued messages and interrupts the running turns of every agent whose home is the space;
2. deletes its channels, then those agents (their helpers live in the same space), with their chats, memory,
   routines, workspace folders, browser sessions, dashboard cards and sidebar places, through the usual
   hard-delete path;
3. deletes the space's loops (with items and decisions), its Vault keys (bin included), and its waiting
   approvals;
4. removes the space's own folder (`OpenBot/Spaces/<slug>`) and its row, and writes one trust-log line with the
   counts.

It keeps: agents of other spaces, the General space, Motion's own board (only Atelier's links go), the trust
log and the money records, and the decided approval history. A failure half way leaves the space in place with
what is left; run the delete again to finish. An agent that still works after the stop (30 s) fails the delete
with "Stop the agent..."; try again.

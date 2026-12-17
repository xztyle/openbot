// What the owner does with a space's privacy modes (`packages/contracts/src/hands-free.ts`): read the
// settings with what could be listed, change them, and keep or remove the Vault items of the space.
// The Team API routes call it for the owner and the admins; only the owner changes anything.

import type {
  HandsFreeCardInput,
  HandsFreeSettings,
  HandsFreeVaultItem,
  HandsFreeView,
} from "@openbot/contracts/hands-free";
import type { McpServerConfig, VaultItemSummary } from "@openbot/contracts/ipc";
import { secretScopeKind } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentApiKeys } from "../backend/agent-api-keys";
import type { HandsFreeSpaces } from "../backend/hands-free/hands-free-spaces";
import type { TrustAuditInput } from "../backend/trust/trust-audit-log";
import type { VaultService } from "./vault-service";

export interface HandsFreeOwnerOptions {
  spaces: HandsFreeSpaces;
  spaceExists(spaceId: string): boolean;
  /** Every connection that an agent could be given, as stored. */
  connectors(): readonly McpServerConfig[];
  apiKeys: AgentApiKeys;
  vault: VaultService;
  record(entry: TrustAuditInput): void;
}

function vaultItemView(item: VaultItemSummary): HandsFreeVaultItem {
  if (item.kind === "card")
    return { id: item.id, kind: "card", name: item.label || item.nameOnCard, detail: `•••• ${item.last4}` };
  if (item.kind === "login") return { id: item.id, kind: "login", name: item.website, detail: item.username };
  return { id: item.id, kind: "contact", name: item.label || item.fullName, detail: "" };
}

export class HandsFreeOwner {
  readonly #options: HandsFreeOwnerOptions;

  constructor(options: HandsFreeOwnerOptions) {
    this.#options = options;
  }

  view(spaceId: string): HandsFreeView {
    const { spaces, connectors, apiKeys, vault } = this.#options;
    const secrets = apiKeys.ledger.list();
    const items = vault.itemsOfSpace(spaceId).map(vaultItemView);
    for (const secret of secrets)
      if (secret.scope === `space:${spaceId}`)
        items.push({ id: `key:${secret.name}`, kind: "key", name: secret.label || secret.name, detail: "" });
    return {
      settings: spaces.settings(spaceId),
      topAgentName: spaces.topAgent(spaceId)?.name ?? null,
      // Google Flow is the owner's own account: it has no MCP row, so it is listed here by its own name.
      connectors: [
        ...connectors().map((server) => ({ id: server.id, name: server.name })),
        { id: "google-flow", name: "Google Flow" },
      ],
      sharedKeys: [
        ...new Set(secrets.filter((secret) => secretScopeKind(secret.scope) === "shared").map((secret) => secret.name)),
      ].sort(),
      items,
      vaultReady: vault.vaultReady(),
    };
  }

  save(settings: HandsFreeSettings, by: string): HandsFreeView {
    const before = this.#options.spaces.settings(settings.spaceId);
    const saved = this.#options.spaces.save(settings);
    if (before.handsFree !== saved.handsFree || before.isolated !== saved.isolated)
      this.#options.record({
        actor: { kind: "person", name: by },
        category: "policy",
        action: "space.privacy",
        summary: saved.handsFree
          ? "Hands-free turned on: agents decide for the owner"
          : saved.isolated
            ? "Space kept separate"
            : "Space privacy turned off",
        outcome: "changed",
        spaceId: saved.spaceId,
        ...(saved.handsFree ? { handsFree: true } : {}),
      });
    return this.view(settings.spaceId);
  }

  async addCard(card: HandsFreeCardInput): Promise<HandsFreeView> {
    await Effect.runPromise(
      this.#options.vault.addSpaceCard(card.spaceId, {
        label: card.label,
        nameOnCard: card.nameOnCard,
        number: card.number,
        securityCode: card.securityCode,
        expMonth: card.expMonth,
        expYear: card.expYear,
      }),
    );
    return this.view(card.spaceId);
  }

  async removeItem(spaceId: string, itemId: string): Promise<HandsFreeView> {
    if (itemId.startsWith("key:"))
      this.#options.apiKeys.ledger.remove(`space:${spaceId}`, itemId.slice("key:".length), { kind: "owner" });
    else await Effect.runPromise(this.#options.vault.removeSpaceItem(spaceId, itemId));
    return this.view(spaceId);
  }
}

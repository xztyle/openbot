// What the owner does with a space's privacy modes (`packages/contracts/src/hands-free.ts`): read the two
// modes and change them. The Team API routes call it for the owner and the admins; only the owner changes
// anything. What a separate space may use is scoped in the Vault, not here.

import type { HandsFreeSettings, HandsFreeView } from "@openbot/contracts/hands-free";
import type { HandsFreeSpaces } from "../backend/hands-free/hands-free-spaces";
import type { TrustAuditInput } from "../backend/trust/trust-audit-log";

export interface HandsFreeOwnerOptions {
  spaces: HandsFreeSpaces;
  spaceExists(spaceId: string): boolean;
  record(entry: TrustAuditInput): void;
}

export class HandsFreeOwner {
  readonly #options: HandsFreeOwnerOptions;

  constructor(options: HandsFreeOwnerOptions) {
    this.#options = options;
  }

  view(spaceId: string): HandsFreeView {
    const { spaces } = this.#options;
    return { settings: spaces.settings(spaceId), topAgentName: spaces.topAgent(spaceId)?.name ?? null };
  }

  save(settings: HandsFreeSettings, by: string): HandsFreeView {
    const before = this.#options.spaces.settings(settings.spaceId);
    const saved = this.#options.spaces.save(settings);
    if ((before.checkOutsideResearch !== false) !== (saved.checkOutsideResearch !== false))
      this.#options.record({
        actor: { kind: "person", name: by },
        category: "policy",
        action: "space.checkOutsideResearch",
        summary:
          saved.checkOutsideResearch === false
            ? "Second check of money moves after outside research turned off"
            : "Second check of money moves after outside research turned on",
        outcome: "changed",
        spaceId: saved.spaceId,
      });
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
}

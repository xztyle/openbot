import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { WalletChain, WalletRevealKind, WalletView } from "@openbot/contracts/wallets";
import { registerSecretValues } from "@openbot/logging";
import { Effect } from "effect";
import { z } from "zod";
import { parseStoredJson, writeFileAtomically } from "../atomic-json-file";

/** What an agent sent from a wallet. The daily limit and the history read it. */
export interface WalletActivity {
  at: number;
  networkId: string;
  agentId: string;
  /** What was sent, such as `0.05 ETH`. */
  what: string;
  to: string;
  hash: string;
  /** The value in US dollars when a price was known. */
  usd: number | null;
}

/** The secret of a wallet as the host opens it. It never leaves the host except through the owner's reveal. */
export interface WalletSecret {
  kind: WalletRevealKind;
  value: string;
}

export interface StoredWallet extends Omit<WalletView, "exported"> {
  exportedAt?: number;
  /** `v1:` and the base64 of iv, tag and ciphertext of the secret as JSON. */
  secret: string;
  activity: WalletActivity[];
}

interface WalletsFile {
  version: 1;
  wallets: StoredWallet[];
}

const storedSecret = z.object({ kind: z.enum(["seed", "key"]), value: z.string() });

const KEY_FILE = "key";
const WALLETS_FILE = "wallets.json";
const ACTIVITY_LIMIT = 300;

function decodeFile(value: unknown): WalletsFile {
  if (!isDynamicRecord(value) || value.version !== 1 || !Array.isArray(value.wallets))
    throw new Error("The wallets file is not readable.");
  // The rows were written by this class; a row that does not fit is dropped from view, not rewritten.
  const wallets = value.wallets.filter(
    (row): row is StoredWallet =>
      isDynamicRecord(row) &&
      typeof row.id === "string" &&
      typeof row.secret === "string" &&
      typeof row.address === "string" &&
      (row.chain === "evm" || row.chain === "solana"),
  );
  return { version: 1, wallets };
}

/**
 * The wallets of the spaces and their keys, in `<userData>/wallets`, a folder no agent can open (it is
 * outside every workspace and the jail's key folders). The secret of each wallet is encrypted with
 * AES-256-GCM under the key in `wallets/key` (readable only by the user), the way the Vault encrypts a
 * key. The secret is registered for redaction when the store opens and when a wallet is added, so no
 * log line, export or error text can carry it. Nothing here writes a key to a log.
 */
export class WalletStore {
  readonly #root: string;
  #key: Buffer | null = null;
  #state: WalletsFile | null = null;

  constructor(root: string) {
    this.#root = root;
  }

  #path(file: string): string {
    return join(this.#root, file);
  }

  #cipherKey(): Buffer {
    if (this.#key) return this.#key;
    mkdirSync(this.#root, { recursive: true, mode: 0o700 });
    const path = this.#path(KEY_FILE);
    if (existsSync(path)) {
      const stored = readFileSync(path);
      if (stored.length === 32) {
        this.#key = stored;
        return stored;
      }
      // A damaged key must never be replaced while wallets exist: their funds would be lost for good.
      throw new Error("The key of the wallets store is damaged.");
    }
    if (existsSync(this.#path(WALLETS_FILE)) && this.#load().wallets.length > 0)
      throw new Error("The key of the wallets store is missing.");
    const key = randomBytes(32);
    writeFileSync(path, key, { mode: 0o600 });
    this.#key = key;
    return key;
  }

  #encrypt(secret: WalletSecret): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#cipherKey(), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(secret), "utf8"), cipher.final()]);
    return `v1:${Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64")}`;
  }

  #decrypt(stored: string): WalletSecret {
    if (!stored.startsWith("v1:")) throw new Error("Unknown wallet secret format.");
    const bytes = Buffer.from(stored.slice(3), "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.#cipherKey(), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const text = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
    const parsed = storedSecret.safeParse(JSON.parse(text));
    if (!parsed.success) throw new Error("The wallet secret is not readable.");
    return parsed.data;
  }

  #load(): WalletsFile {
    if (this.#state) return this.#state;
    const path = this.#path(WALLETS_FILE);
    if (!existsSync(path)) {
      this.#state = { version: 1, wallets: [] };
      return this.#state;
    }
    // A damaged file throws: it is never replaced, because its wallets hold funds.
    this.#state = parseStoredJson(path, readFileSync(path, "utf8"), decodeFile);
    return this.#state;
  }

  /** Registers every secret for redaction. Called once when OpenBot starts. */
  registerSecrets(): void {
    for (const wallet of this.#load().wallets) {
      try {
        registerWalletSecret(this.#decrypt(wallet.secret));
      } catch {
        // A secret that cannot be opened has nothing to redact; reading it later fails with a safe message.
      }
    }
  }

  #save = Effect.fn("WalletStore.save")(function* (this: WalletStore) {
    yield* writeFileAtomically(this.#path(WALLETS_FILE), `${JSON.stringify(this.#load())}\n`, {
      createDirectory: true,
    });
  });

  list(): StoredWallet[] {
    return this.#load().wallets;
  }

  get(id: string): StoredWallet | undefined {
    return this.#load().wallets.find((wallet) => wallet.id === id);
  }

  view(wallet: StoredWallet): WalletView {
    const { secret: _secret, activity: _activity, exportedAt, ...rest } = wallet;
    return { ...rest, exported: exportedAt !== undefined };
  }

  /** Adds a wallet with its secret. The secret is encrypted before the row is built. */
  readonly add = Effect.fn("WalletStore.add")(function* (
    this: WalletStore,
    input: {
      spaceId: string;
      name: string;
      chain: WalletChain;
      address: string;
      networkId: string;
      source: "generated" | "imported";
      secret: WalletSecret;
    },
  ) {
    const { secret, ...rest } = input;
    registerWalletSecret(secret);
    const row: StoredWallet = {
      id: randomUUID(),
      ...rest,
      rpcUrls: {},
      agentIds: [],
      dailyLimitUsd: null,
      createdAt: Date.now(),
      secret: this.#encrypt(secret),
      activity: [],
    };
    this.#load().wallets.push(row);
    yield* this.#save();
    return row;
  });

  /** Changes the settings of a wallet. Never its secret or address. */
  readonly update = Effect.fn("WalletStore.update")(function* (
    this: WalletStore,
    id: string,
    change: Partial<Pick<StoredWallet, "name" | "networkId" | "rpcUrls" | "agentIds" | "dailyLimitUsd">>,
  ) {
    const wallet = this.get(id);
    if (!wallet) return undefined;
    Object.assign(wallet, change);
    yield* this.#save();
    return wallet;
  });

  /** Opens the secret of a wallet. Only the signer and the owner's reveal call it. */
  secretOf(id: string): WalletSecret | undefined {
    const wallet = this.get(id);
    return wallet ? this.#decrypt(wallet.secret) : undefined;
  }

  readonly markExported = Effect.fn("WalletStore.markExported")(function* (this: WalletStore, id: string) {
    const wallet = this.get(id);
    if (!wallet) return;
    wallet.exportedAt = Date.now();
    yield* this.#save();
  });

  readonly addActivity = Effect.fn("WalletStore.addActivity")(function* (
    this: WalletStore,
    id: string,
    row: WalletActivity,
  ) {
    const wallet = this.get(id);
    if (!wallet) return;
    wallet.activity = [...wallet.activity, row].slice(-ACTIVITY_LIMIT);
    yield* this.#save();
  });

  /** Removes the wallet and its secret for good. */
  readonly remove = Effect.fn("WalletStore.remove")(function* (this: WalletStore, id: string) {
    const state = this.#load();
    const before = state.wallets.length;
    state.wallets = state.wallets.filter((wallet) => wallet.id !== id);
    if (state.wallets.length === before) return false;
    yield* this.#save();
    return true;
  });
}

/** Registers a secret, and the forms a log could hold: the phrase, each key form, with and without `0x`. */
export function registerWalletSecret(secret: WalletSecret): void {
  const forms = new Set<string>([secret.value]);
  if (secret.value.startsWith("0x")) forms.add(secret.value.slice(2));
  else if (/^[0-9a-f]{64}$/iu.test(secret.value)) forms.add(`0x${secret.value}`);
  registerSecretValues([...forms]);
}

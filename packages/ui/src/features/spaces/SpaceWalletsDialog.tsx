import {
  WALLET_NETWORKS,
  type WalletBalanceView,
  type WalletChain,
  type WalletRevealKind,
  type WalletUpdate,
  type WalletView,
  walletNetworksOf,
} from "@openbot/contracts/wallets";
import type { JSX } from "@solidjs/web";
import { createEffect, createStore, createUniqueId, For, onCleanup, Show } from "solid-js";
import { Button } from "../../button";
import { Checkbox } from "../../checkbox";
import { ConfirmDialog } from "../../confirm-dialog";
import { copyTextWithToast } from "../../copy-text";
import { Field, Input, NativeSelect } from "../../form";
import { FormDialog } from "../../form-dialog";
import { useText } from "../../text";

/** What the dialog needs of one agent of the space. */
export interface SpaceWalletAgent {
  id: string;
  name: string;
}

export interface SpaceWalletsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Only the owner changes anything. */
  owner: boolean;
  /** The wallets of the space; null while they load. */
  wallets: WalletView[] | null;
  agents: readonly SpaceWalletAgent[];
  /** The last balance of each wallet by id. Absent: not read yet. */
  balances: Readonly<Record<string, WalletBalanceView | undefined>>;
  /** A call runs. */
  busy: boolean;
  /** The text of the last failure, already translated. */
  error: string | null;
  onCreate: (input: { name: string; chain: WalletChain }) => Promise<boolean>;
  /** `secret` is read from a secret input and goes nowhere else. */
  onImport: (input: { name: string; chain: WalletChain; secret: string }) => Promise<boolean>;
  onUpdate: (walletId: string, change: WalletUpdate) => Promise<boolean>;
  onRefreshBalance: (walletId: string) => void;
  /** The secret, or null when it could not be read. */
  onReveal: (walletId: string) => Promise<{ kind: WalletRevealKind; secret: string } | null>;
  onRemove: (walletId: string) => Promise<boolean>;
}

/** How long a revealed secret stays on screen. */
const REVEAL_MS = 60_000;

interface DialogState {
  mode: "list" | "create" | "import";
  name: string;
  chain: WalletChain;
  secret: string;
  adding: boolean;
  confirmReveal: string | null;
  revealed: { walletId: string; kind: WalletRevealKind; secret: string } | null;
  confirmRemove: string | null;
}

/** One wallet's own unsaved fields. */
interface WalletDraft {
  name: string;
  networkId: string;
  rpc: Record<string, string>;
  limit: string;
}

const NETWORK_NAME = Object.fromEntries(WALLET_NETWORKS.map((network) => [network.id, network.name]));

/**
 * The Wallets section of a space's settings: the crypto wallets that the owner gave its agents. A
 * wallet's private key never reaches this dialog, except the one that the owner types to import it and
 * the one-time reveal, which stays on screen for a minute and is dropped when the dialog closes.
 */
export function SpaceWalletsDialog(props: SpaceWalletsDialogProps): JSX.Element {
  const { t } = useText();
  const ids = `space-wallets-${createUniqueId()}`;
  const [state, setState] = createStore<DialogState>({
    mode: "list",
    name: "",
    chain: "evm",
    secret: "",
    adding: false,
    confirmReveal: null,
    revealed: null,
    confirmRemove: null,
  });
  const [drafts, setDrafts] = createStore<Record<string, WalletDraft>>({});
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  const hideSecret = () => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = undefined;
    setState((draft) => {
      draft.revealed = null;
    });
  };
  onCleanup(hideSecret);
  createEffect(
    () => props.open,
    (open, previous) => {
      if (open && !previous) {
        hideSecret();
        setState((draft) => {
          draft.mode = "list";
          draft.name = "";
          draft.secret = "";
          draft.confirmReveal = null;
          draft.confirmRemove = null;
        });
      }
      // A secret never outlives the dialog.
      if (!open) hideSecret();
    },
  );

  const editable = () => props.owner && !props.busy;
  const draftOf = (wallet: WalletView): WalletDraft => {
    const found = drafts[wallet.id];
    if (found) return found;
    return {
      name: wallet.name,
      networkId: wallet.networkId,
      rpc: { ...wallet.rpcUrls },
      limit: wallet.dailyLimitUsd === null ? "" : String(wallet.dailyLimitUsd),
    };
  };
  const edit = (wallet: WalletView, patch: (draft: WalletDraft) => void) =>
    setDrafts((all) => {
      const current = all[wallet.id] ?? draftOf(wallet);
      patch(current);
      all[wallet.id] = current;
    });
  const limitValue = (text: string): number | null | undefined => {
    const clean = text.trim();
    if (clean === "") return null;
    const value = Number(clean);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  };
  async function save(wallet: WalletView): Promise<void> {
    const draft = draftOf(wallet);
    const limit = limitValue(draft.limit);
    if (limit === undefined) return;
    const rpcUrls: Record<string, string> = {};
    for (const network of walletNetworksOf(wallet.chain)) {
      const next = (draft.rpc[network.id] ?? "").trim();
      if (next !== (wallet.rpcUrls[network.id] ?? "")) rpcUrls[network.id] = next;
    }
    const saved = await props.onUpdate(wallet.id, {
      ...(draft.name.trim() !== wallet.name ? { name: draft.name.trim() } : {}),
      ...(draft.networkId !== wallet.networkId ? { networkId: draft.networkId } : {}),
      ...(Object.keys(rpcUrls).length > 0 ? { rpcUrls } : {}),
      dailyLimitUsd: limit,
    });
    if (saved)
      setDrafts((all) => {
        delete all[wallet.id];
      });
  }
  const dirty = (wallet: WalletView): boolean => {
    const draft = drafts[wallet.id];
    if (!draft) return false;
    const rpcChanged = walletNetworksOf(wallet.chain).some(
      (network) => (draft.rpc[network.id] ?? "").trim() !== (wallet.rpcUrls[network.id] ?? ""),
    );
    return (
      draft.name.trim() !== wallet.name ||
      draft.networkId !== wallet.networkId ||
      rpcChanged ||
      draft.limit.trim() !== (wallet.dailyLimitUsd === null ? "" : String(wallet.dailyLimitUsd))
    );
  };
  async function add(): Promise<void> {
    if (state.adding || state.name.trim() === "") return;
    setState((draft) => {
      draft.adding = true;
    });
    const name = state.name.trim();
    const done =
      state.mode === "import"
        ? await props.onImport({ name, chain: state.chain, secret: state.secret.trim() })
        : await props.onCreate({ name, chain: state.chain });
    setState((draft) => {
      draft.adding = false;
      // The secret is dropped at once, whatever the answer.
      draft.secret = "";
      if (done) {
        draft.mode = "list";
        draft.name = "";
      }
    });
  }
  async function reveal(walletId: string): Promise<void> {
    setState((draft) => {
      draft.confirmReveal = null;
    });
    const result = await props.onReveal(walletId);
    if (!result) return;
    setState((draft) => {
      draft.revealed = { walletId, ...result };
    });
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(hideSecret, REVEAL_MS);
  }
  const balanceText = (wallet: WalletView): string => {
    const balance = props.balances[wallet.id];
    if (!balance) return t("wallets.balanceLoading");
    if (balance.amount === null) return t("wallets.balanceUnknown");
    const usd = balance.usd === null ? "" : ` · ${t("wallets.balanceUsd", { usd: balance.usd.toFixed(2) })}`;
    return `${balance.amount} ${balance.symbol}${usd}`;
  };
  const removing = () => props.wallets?.find((wallet) => wallet.id === state.confirmRemove);

  return (
    <>
      <FormDialog
        open={props.open}
        onOpenChange={props.onOpenChange}
        class="space-dialog space-wallets-dialog"
        size="lg"
        title={t("wallets.title")}
        description={t("wallets.subtitle")}
        error={props.error}
        busy={props.busy}
        hideSecondary
        submitLabel={t("common.close")}
        onSubmit={() => props.onOpenChange(false)}
      >
        <Show when={!props.owner}>
          <p class="space-dialog-note">{t("wallets.ownerOnly")}</p>
        </Show>
        <Show when={props.owner}>
          <p class="space-dialog-note">{t("wallets.info")}</p>
        </Show>
        <Show when={props.wallets !== null}>
          <Show
            when={(props.wallets?.length ?? 0) > 0}
            fallback={
              <div class="wallet-empty">
                <strong>{t("wallets.empty")}</strong>
                <p class="space-dialog-note">{t("wallets.emptyHint")}</p>
              </div>
            }
          >
            <For each={props.wallets ?? []}>
              {(wallet) => (
                <fieldset class="ui-field wallet-card">
                  <legend class="ui-label">
                    {wallet.name} · {t(wallet.chain === "evm" ? "wallets.chain.evm" : "wallets.chain.solana")}
                  </legend>
                  <div class="wallet-address-row">
                    <code class="wallet-address">{wallet.address}</code>
                    <Button variant="outline" size="sm" onClick={() => copyTextWithToast(wallet.address)}>
                      {t("wallets.copy")}
                    </Button>
                  </div>
                  <div class="wallet-address-row">
                    <span>
                      <strong>{t("wallets.balance")}</strong> {balanceText(wallet)}
                    </span>
                    <Button variant="outline" size="sm" onClick={() => props.onRefreshBalance(wallet.id)}>
                      {t("wallets.refresh")}
                    </Button>
                  </div>
                  <p class="space-dialog-note">
                    {t(wallet.source === "generated" ? "wallets.source.generated" : "wallets.source.imported")}
                  </p>
                  <strong>{t("wallets.agents")}</strong>
                  <Show
                    when={props.agents.length > 0}
                    fallback={<p class="space-dialog-note">{t("wallets.agentsEmpty")}</p>}
                  >
                    <For each={props.agents}>
                      {(agent) => (
                        <label for={`${ids}-${wallet.id}-${agent.id}`} class="space-dialog-purge-toggle">
                          <Checkbox
                            id={`${ids}-${wallet.id}-${agent.id}`}
                            checked={wallet.agentIds.includes(agent.id)}
                            disabled={!editable()}
                            onChange={(event) => {
                              const on = event.currentTarget.checked;
                              void props.onUpdate(wallet.id, {
                                agentIds: on
                                  ? [...new Set([...wallet.agentIds, agent.id])]
                                  : wallet.agentIds.filter((id) => id !== agent.id),
                              });
                            }}
                          />
                          <span>{agent.name}</span>
                        </label>
                      )}
                    </For>
                    <Show when={wallet.agentIds.length === 0}>
                      <p class="space-dialog-note">{t("wallets.agentsNone")}</p>
                    </Show>
                  </Show>
                  <Show when={props.owner}>
                    <Field label={t("wallets.name")}>
                      <Input
                        value={draftOf(wallet).name}
                        maxlength={60}
                        disabled={!editable()}
                        onValueChange={(value) => edit(wallet, (draft) => (draft.name = value))}
                      />
                    </Field>
                    <Field label={t("wallets.network")}>
                      <NativeSelect
                        value={draftOf(wallet).networkId}
                        disabled={!editable()}
                        onChange={(event) => edit(wallet, (draft) => (draft.networkId = event.currentTarget.value))}
                      >
                        <For each={walletNetworksOf(wallet.chain)}>
                          {(network) => <option value={network.id}>{network.name}</option>}
                        </For>
                      </NativeSelect>
                    </Field>
                    <For each={walletNetworksOf(wallet.chain)}>
                      {(network) => (
                        <Field
                          label={t("wallets.networkAddress", { network: NETWORK_NAME[network.id] ?? network.id })}
                          description={t("wallets.networkAddressHint")}
                        >
                          <Input
                            value={draftOf(wallet).rpc[network.id] ?? ""}
                            placeholder={network.defaultRpcUrl}
                            autocomplete="off"
                            disabled={!editable()}
                            onValueChange={(value) => edit(wallet, (draft) => (draft.rpc[network.id] = value))}
                          />
                        </Field>
                      )}
                    </For>
                    <Field label={t("wallets.dailyLimit")} description={t("wallets.dailyLimitHint")}>
                      <Input
                        value={draftOf(wallet).limit}
                        inputmode="decimal"
                        disabled={!editable()}
                        onValueChange={(value) => edit(wallet, (draft) => (draft.limit = value))}
                      />
                    </Field>
                    <div class="space-dialog-row">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!editable() || !dirty(wallet) || limitValue(draftOf(wallet).limit) === undefined}
                        onClick={() => void save(wallet)}
                      >
                        {t("wallets.save")}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!editable()}
                        onClick={() =>
                          setState((draft) => {
                            draft.confirmReveal = wallet.id;
                          })
                        }
                      >
                        {t("wallets.export")}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!editable()}
                        onClick={() =>
                          setState((draft) => {
                            draft.confirmRemove = wallet.id;
                          })
                        }
                      >
                        {t("wallets.remove")}
                      </Button>
                    </div>
                    <Show when={state.revealed?.walletId === wallet.id ? state.revealed : undefined}>
                      {(secret) => (
                        <div class="wallet-secret" role="alert">
                          <strong>{t(secret().kind === "seed" ? "wallets.exportSeed" : "wallets.exportKey")}</strong>
                          <code class="wallet-secret-value">{secret().secret}</code>
                          <p class="space-dialog-note">{t("wallets.exportWarning")}</p>
                          <Button variant="outline" size="sm" onClick={hideSecret}>
                            {t("wallets.exportHide")}
                          </Button>
                        </div>
                      )}
                    </Show>
                  </Show>
                </fieldset>
              )}
            </For>
          </Show>
        </Show>
        <Show when={props.owner}>
          <Show
            when={state.mode !== "list"}
            fallback={
              <div class="space-dialog-row">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!editable()}
                  onClick={() =>
                    setState((draft) => {
                      draft.mode = "create";
                    })
                  }
                >
                  {t("wallets.create")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!editable()}
                  onClick={() =>
                    setState((draft) => {
                      draft.mode = "import";
                    })
                  }
                >
                  {t("wallets.import")}
                </Button>
              </div>
            }
          >
            <fieldset class="ui-field wallet-card">
              <legend class="ui-label">{t(state.mode === "import" ? "wallets.import" : "wallets.create")}</legend>
              <p class="space-dialog-note">
                {t(state.mode === "import" ? "wallets.importHint" : "wallets.createHint")}
              </p>
              <Field label={t("wallets.name")}>
                <Input
                  value={state.name}
                  maxlength={60}
                  placeholder={t("wallets.namePlaceholder")}
                  disabled={state.adding}
                  onValueChange={(value) =>
                    setState((draft) => {
                      draft.name = value;
                    })
                  }
                />
              </Field>
              <Field label={t("wallets.chain")}>
                <NativeSelect
                  value={state.chain}
                  disabled={state.adding}
                  onChange={(event) =>
                    setState((draft) => {
                      draft.chain = event.currentTarget.value === "solana" ? "solana" : "evm";
                    })
                  }
                >
                  <option value="evm">{t("wallets.chain.evm")}</option>
                  <option value="solana">{t("wallets.chain.solana")}</option>
                </NativeSelect>
              </Field>
              <Show when={state.mode === "import"}>
                <Field label={t("wallets.secret")} description={t("wallets.secretHint")}>
                  <Input
                    type="password"
                    autocomplete="off"
                    spellcheck={false}
                    value={state.secret}
                    disabled={state.adding}
                    onValueChange={(value) =>
                      setState((draft) => {
                        draft.secret = value;
                      })
                    }
                  />
                </Field>
              </Show>
              <div class="space-dialog-row">
                <Button
                  size="sm"
                  loading={state.adding}
                  disabled={
                    state.adding || state.name.trim() === "" || (state.mode === "import" && state.secret.trim() === "")
                  }
                  onClick={() => void add()}
                >
                  {t(state.mode === "import" ? "wallets.importButton" : "wallets.createButton")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={state.adding}
                  onClick={() =>
                    setState((draft) => {
                      draft.mode = "list";
                      draft.secret = "";
                    })
                  }
                >
                  {t("common.cancel")}
                </Button>
              </div>
            </fieldset>
          </Show>
        </Show>
      </FormDialog>
      <ConfirmDialog
        open={state.confirmReveal !== null}
        title={t("wallets.exportConfirmTitle")}
        description={t("wallets.exportConfirmBody")}
        confirmLabel={t("wallets.exportConfirm")}
        initialFocus="cancel"
        onCancel={() =>
          setState((draft) => {
            draft.confirmReveal = null;
          })
        }
        onConfirm={() => {
          const id = state.confirmReveal;
          if (id) return reveal(id);
        }}
      />
      <ConfirmDialog
        open={state.confirmRemove !== null}
        title={t("wallets.removeConfirmTitle", { name: removing()?.name ?? "" })}
        description={`${t("wallets.removeConfirmBody")}${removing() && !removing()?.exported ? ` ${t("wallets.removeNotSaved")}` : ""}`}
        confirmLabel={t("wallets.removeConfirm")}
        initialFocus="cancel"
        onCancel={() =>
          setState((draft) => {
            draft.confirmRemove = null;
          })
        }
        onConfirm={async () => {
          const id = state.confirmRemove;
          if (!id) return;
          await props.onRemove(id);
          setState((draft) => {
            draft.confirmRemove = null;
          });
        }}
      />
    </>
  );
}

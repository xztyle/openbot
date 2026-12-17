import type { HandsFreeCardInput, HandsFreeSettings, HandsFreeView } from "@openbot/contracts/hands-free";
import type { JSX } from "@solidjs/web";
import { createEffect, createStore, createUniqueId, For, Show } from "solid-js";
import { Button } from "../../button";
import { Checkbox } from "../../checkbox";
import { ConfirmDialog } from "../../confirm-dialog";
import { Field, Input } from "../../form";
import { FormDialog } from "../../form-dialog";
import { useText } from "../../text";

export interface SpacePrivacyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The space's settings and what could be listed; null while they load. */
  view: HandsFreeView | null;
  /** A call runs. */
  busy: boolean;
  /** The text of the last failure, already translated. */
  error: string | null;
  /** Only the owner changes anything; an admin reads. */
  owner: boolean;
  onSave: (settings: HandsFreeSettings) => void;
  onAddCard: (card: HandsFreeCardInput) => Promise<boolean> | boolean;
  onRemoveItem: (itemId: string) => void;
}

interface CardDraft {
  label: string;
  nameOnCard: string;
  number: string;
  securityCode: string;
  month: string;
  year: string;
}

const EMPTY_CARD: CardDraft = { label: "", nameOnCard: "", number: "", securityCode: "", month: "", year: "" };

const KIND_LABEL = {
  login: "handsFree.vault.kind.login",
  card: "handsFree.vault.kind.card",
  contact: "handsFree.vault.kind.contact",
  key: "handsFree.vault.kind.key",
} as const;

/**
 * A space's privacy and independence: keep it separate, run it Hands-free (with a confirm step), pick
 * what it may use of the owner's, and keep its own Vault items and cards. The card's number and
 * security code go only to `onAddCard`; the dialog forgets them at once.
 */
export function SpacePrivacyDialog(props: SpacePrivacyDialogProps): JSX.Element {
  const { t } = useText();
  const ids = `space-privacy-${createUniqueId()}`;
  const [state, setState] = createStore<{ confirm: boolean; card: CardDraft; adding: boolean; cardError: boolean }>({
    confirm: false,
    card: { ...EMPTY_CARD },
    adding: false,
    cardError: false,
  });
  createEffect(
    () => props.open,
    (open, previous) => {
      if (open && !previous)
        setState((draft) => {
          draft.confirm = false;
          draft.adding = false;
          draft.cardError = false;
          draft.card = { ...EMPTY_CARD };
        });
    },
  );
  const settings = () => props.view?.settings;
  const editable = () => props.owner && !props.busy && props.view !== null;
  const change = (patch: Partial<HandsFreeSettings>) => {
    const current = settings();
    if (current) props.onSave({ ...current, ...patch });
  };
  const toggle = (list: readonly string[], id: string, on: boolean) =>
    on ? [...new Set([...list, id])] : list.filter((entry) => entry !== id);
  const cardValid = () => {
    const card = state.card;
    const digits = card.number.replace(/[\s-]/gu, "");
    const month = Number(card.month);
    const year = Number(card.year);
    return (
      /^\d{12,19}$/u.test(digits) &&
      /^\d{0,4}$/u.test(card.securityCode) &&
      Number.isInteger(month) &&
      month >= 1 &&
      month <= 12 &&
      Number.isInteger(year) &&
      year >= 2000
    );
  };
  async function addCard(): Promise<void> {
    const current = settings();
    if (!current || state.adding) return;
    if (!cardValid()) {
      setState((draft) => {
        draft.cardError = true;
      });
      return;
    }
    const card = state.card;
    setState((draft) => {
      draft.adding = true;
      draft.cardError = false;
    });
    const added = await props.onAddCard({
      spaceId: current.spaceId,
      label: card.label.trim(),
      nameOnCard: card.nameOnCard.trim(),
      number: card.number.replace(/[\s-]/gu, ""),
      securityCode: card.securityCode,
      expMonth: Number(card.month),
      expYear: Number(card.year),
    });
    setState((draft) => {
      draft.adding = false;
      if (added) draft.card = { ...EMPTY_CARD };
    });
  }
  const cardField = (key: keyof CardDraft, label: string, extra: { secure?: boolean; inputmode?: "numeric" } = {}) => (
    <Field label={label}>
      <Input
        value={state.card[key]}
        autocomplete="off"
        type={extra.secure ? "password" : "text"}
        inputmode={extra.inputmode}
        disabled={!editable() || !props.view?.vaultReady}
        onValueChange={(value) =>
          setState((draft) => {
            draft.card[key] = value;
          })
        }
      />
    </Field>
  );
  return (
    <>
      <FormDialog
        open={props.open}
        onOpenChange={props.onOpenChange}
        class="space-dialog space-privacy-dialog"
        title={t("handsFree.section.title")}
        description={t("handsFree.section.description")}
        error={props.error}
        busy={props.busy}
        hideSecondary
        submitLabel={t("common.close")}
        onSubmit={() => props.onOpenChange(false)}
      >
        <Show when={!props.owner}>
          <p class="space-dialog-note">{t("handsFree.ownerOnly")}</p>
        </Show>
        <Show when={settings()}>
          {(current) => (
            <>
              <label for={`${ids}-separate`} class="space-dialog-purge-toggle">
                <Checkbox
                  id={`${ids}-separate`}
                  checked={current().isolated}
                  disabled={!editable() || current().handsFree}
                  onChange={(event) => change({ isolated: event.currentTarget.checked })}
                />
                <span>
                  <strong>{t("handsFree.separate.title")}</strong>
                  <br />
                  {t("handsFree.separate.description")}
                </span>
              </label>
              <label for={`${ids}-hands-free`} class="space-dialog-purge-toggle">
                <Checkbox
                  id={`${ids}-hands-free`}
                  checked={current().handsFree}
                  disabled={!editable()}
                  onChange={(event) => {
                    if (event.currentTarget.checked) {
                      // The confirm step comes first: the box stays off until the owner agrees.
                      event.currentTarget.checked = false;
                      setState((draft) => {
                        draft.confirm = true;
                      });
                    } else change({ handsFree: false });
                  }}
                />
                <span>
                  <strong>{t("handsFree.mode.title")}</strong>
                  <br />
                  {t("handsFree.mode.description")}
                </span>
              </label>
              <p class="space-dialog-note">
                {props.view?.topAgentName
                  ? t("handsFree.mode.lead", { name: props.view.topAgentName })
                  : t("handsFree.mode.noLead")}
              </p>
              <Show when={current().handsFree}>
                <p class="space-dialog-note">{t("handsFree.mode.on")}</p>
              </Show>
              <Show when={current().isolated}>
                <fieldset class="ui-field">
                  <legend class="ui-label">{t("handsFree.shared.title")}</legend>
                  <p class="ui-field-description">{t("handsFree.shared.description")}</p>
                  <strong>{t("handsFree.shared.keys")}</strong>
                  <Show
                    when={(props.view?.sharedKeys.length ?? 0) > 0}
                    fallback={<p class="space-dialog-note">{t("handsFree.shared.none")}</p>}
                  >
                    <For each={props.view?.sharedKeys ?? []}>
                      {(name, index) => (
                        <label for={`${ids}-key-${index()}`} class="space-dialog-purge-toggle">
                          <Checkbox
                            id={`${ids}-key-${index()}`}
                            checked={current().allowedKeys.includes(name)}
                            disabled={!editable()}
                            onChange={(event) =>
                              change({
                                allowedKeys: toggle(current().allowedKeys, name, event.currentTarget.checked),
                              })
                            }
                          />
                          <span>{name}</span>
                        </label>
                      )}
                    </For>
                  </Show>
                  <strong>{t("handsFree.shared.connections")}</strong>
                  <Show
                    when={(props.view?.connectors.length ?? 0) > 0}
                    fallback={<p class="space-dialog-note">{t("handsFree.shared.none")}</p>}
                  >
                    <For each={props.view?.connectors ?? []}>
                      {(connector, index) => (
                        <label for={`${ids}-connector-${index()}`} class="space-dialog-purge-toggle">
                          <Checkbox
                            id={`${ids}-connector-${index()}`}
                            checked={current().allowedConnectors.includes(connector.id)}
                            disabled={!editable()}
                            onChange={(event) =>
                              change({
                                allowedConnectors: toggle(
                                  current().allowedConnectors,
                                  connector.id,
                                  event.currentTarget.checked,
                                ),
                              })
                            }
                          />
                          <span>{connector.name}</span>
                        </label>
                      )}
                    </For>
                  </Show>
                </fieldset>
              </Show>
              <fieldset class="ui-field">
                <legend class="ui-label">{t("handsFree.vault.title")}</legend>
                <p class="ui-field-description">{t("handsFree.vault.description")}</p>
                <Show
                  when={(props.view?.items.length ?? 0) > 0}
                  fallback={<p class="space-dialog-note">{t("handsFree.vault.empty")}</p>}
                >
                  <For each={props.view?.items ?? []}>
                    {(item) => (
                      <div class="space-dialog-row">
                        <span>
                          {t(KIND_LABEL[item.kind])}: {item.name}
                          {item.detail ? ` ${item.detail}` : ""}
                        </span>
                        <Show when={props.owner}>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={props.busy}
                            onClick={() => props.onRemoveItem(item.id)}
                          >
                            {t("handsFree.vault.remove")}
                          </Button>
                        </Show>
                      </div>
                    )}
                  </For>
                </Show>
                <Show when={props.owner}>
                  <Show
                    when={props.view?.vaultReady}
                    fallback={<p class="space-dialog-note">{t("handsFree.vault.unavailable")}</p>}
                  >
                    <strong>{t("handsFree.vault.addCard")}</strong>
                    <p class="space-dialog-note">{t("handsFree.vault.cardNote")}</p>
                    {cardField("label", t("handsFree.card.label"))}
                    {cardField("nameOnCard", t("handsFree.card.nameOnCard"))}
                    {cardField("number", t("handsFree.card.number"), { secure: true, inputmode: "numeric" })}
                    {cardField("securityCode", t("handsFree.card.securityCode"), {
                      secure: true,
                      inputmode: "numeric",
                    })}
                    {cardField("month", t("handsFree.card.month"), { inputmode: "numeric" })}
                    {cardField("year", t("handsFree.card.year"), { inputmode: "numeric" })}
                    <Show when={state.cardError}>
                      <p class="space-dialog-note" role="alert">
                        {t("handsFree.card.invalid")}
                      </p>
                    </Show>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!editable() || state.adding}
                      loading={state.adding}
                      onClick={() => void addCard()}
                    >
                      {t("handsFree.card.save")}
                    </Button>
                  </Show>
                </Show>
              </fieldset>
            </>
          )}
        </Show>
      </FormDialog>
      <ConfirmDialog
        open={state.confirm}
        title={t("handsFree.confirm.title")}
        description={t("handsFree.confirm.body")}
        confirmLabel={t("handsFree.confirm.action")}
        initialFocus="cancel"
        onCancel={() =>
          setState((draft) => {
            draft.confirm = false;
          })
        }
        onConfirm={() => {
          setState((draft) => {
            draft.confirm = false;
          });
          change({ handsFree: true, isolated: true });
        }}
      />
    </>
  );
}

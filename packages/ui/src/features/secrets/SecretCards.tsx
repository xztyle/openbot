import type { SecretCard, SecretVaultCall, VaultCardSummary, VaultSaveInput } from "@openbot/contracts/ipc";
import type { JSX } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";
import { Button } from "../../button";
import { ConfirmDialog } from "../../confirm-dialog";
import { Plus } from "../../icons";
import { SettingsGroup, SettingsHelp, SettingsRow } from "../../settings";
import { useText } from "../../text";
import { toast } from "../../toast";
import { BRAND_NAME, expiryText, VaultItemDialog, type VaultSpace } from "../vault/VaultPanel";

export interface SecretCardsProps {
  cards: readonly SecretCard[];
  /** False when the host cannot keep cards (no secure storage). */
  ready: boolean;
  spaces: readonly VaultSpace[];
  /** Only the owner adds, changes or removes a card. */
  owner: boolean;
  call: (call: SecretVaultCall) => Promise<unknown>;
  refresh: () => void;
}

/** The card as the Vault form reads it. A saved number and code are never sent here, only replaced. */
function asVaultCard(card: SecretCard): VaultCardSummary {
  return {
    id: card.id,
    kind: "card",
    label: card.label,
    nameOnCard: card.nameOnCard,
    brand: card.brand,
    last4: card.last4,
    expMonth: card.expMonth,
    expYear: card.expYear,
    billingContactId: null,
    fillSites: [],
    ...(card.spaceId === undefined ? {} : { spaceId: card.spaceId }),
  };
}

/**
 * The payment cards of the Vault, in the keys screen. Adding or changing one uses the Vault's own card
 * form, whose "Belongs to" field puts the card in a space. The number and the security code go only to
 * the host, through the owner's call, and the form forgets them when it closes.
 */
export function SecretCards(props: SecretCardsProps): JSX.Element {
  const { t, errorMessage } = useText();
  const [editing, setEditing] = createSignal<{ card: SecretCard | null } | null>(null);
  const [removing, setRemoving] = createSignal<SecretCard | null>(null);
  const [removeError, setRemoveError] = createSignal<string | null>(null);
  const title = (card: SecretCard) =>
    card.label ||
    t("vault.maskedCard", { brand: card.brand ? BRAND_NAME[card.brand] : t("vault.kind.card"), last4: card.last4 });
  const belongsTo = (card: SecretCard) =>
    card.spaceId === undefined
      ? t("secrets.cards.allSpaces")
      : t("vault.belongsToSpace", {
          space: props.spaces.find((space) => space.id === card.spaceId)?.name ?? t("secrets.scope.unknownSpace"),
        });

  async function save(input: VaultSaveInput): Promise<void> {
    if (input.kind !== "card") return;
    await props
      .call({
        kind: "card-save",
        id: input.id,
        spaceId: input.spaceId ?? null,
        label: input.label,
        nameOnCard: input.nameOnCard,
        number: input.number,
        securityCode: input.securityCode,
        expMonth: input.expMonth,
        expYear: input.expYear,
      })
      .catch((error: unknown) => {
        throw new Error(errorMessage(error, t("secrets.cards.saveFailed")));
      });
    props.refresh();
  }

  return (
    <>
      <SettingsGroup
        title={t("secrets.cards.title")}
        description={t("secrets.cards.description")}
        actions={
          <Show when={props.owner && props.ready}>
            <Button size="sm" variant="outline" onClick={() => setEditing({ card: null })}>
              <Plus />
              {t("secrets.cards.add")}
            </Button>
          </Show>
        }
      >
        <Show
          when={props.cards.length > 0}
          fallback={
            <SettingsRow
              label={t("secrets.cards.empty")}
              description={props.ready ? undefined : t("secrets.cards.unavailable")}
            />
          }
        >
          <For each={props.cards} keyed={(card) => card.id}>
            {(card) => (
              <SettingsRow
                layout="inline"
                label={title(card())}
                description={[
                  t("vault.cardSummary", { last4: card().last4, expiry: expiryText(card().expMonth, card().expYear) }),
                  belongsTo(card()),
                ].join(" · ")}
              >
                <Show when={props.owner}>
                  <Button variant="outline" size="sm" onClick={() => setEditing({ card: card() })}>
                    {t("common.edit")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setRemoveError(null);
                      setRemoving(card());
                    }}
                  >
                    {t("secrets.cards.remove")}
                  </Button>
                </Show>
              </SettingsRow>
            )}
          </For>
        </Show>
        <Show when={!props.owner}>
          <SettingsHelp>{t("secrets.cards.ownerOnly")}</SettingsHelp>
        </Show>
      </SettingsGroup>
      <Show when={editing()}>
        {(current) => {
          const card = current().card;
          return (
            <VaultItemDialog
              kind="card"
              item={card ? asVaultCard(card) : null}
              title={card ? title(card) : t("vault.newCard")}
              contacts={[]}
              countries={[]}
              contactLine={() => ""}
              spaces={props.spaces}
              onSave={save}
              onClose={() => setEditing(null)}
            />
          );
        }}
      </Show>
      <ConfirmDialog
        open={removing() !== null}
        title={t("secrets.cards.removeTitle")}
        description={t("secrets.cards.removeDescription")}
        confirmLabel={t("secrets.cards.remove")}
        error={removeError() ?? undefined}
        onCancel={() => setRemoving(null)}
        onConfirm={async () => {
          const card = removing();
          if (!card) return;
          try {
            await props.call({ kind: "card-remove", id: card.id });
            setRemoving(null);
            props.refresh();
            toast.success(t("secrets.cards.removed"));
          } catch (error) {
            setRemoveError(errorMessage(error, t("secrets.failed")));
          }
        }}
      />
    </>
  );
}

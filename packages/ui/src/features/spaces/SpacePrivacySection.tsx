import type { HandsFreeView } from "@openbot/contracts/hands-free";
import type { JSX } from "@solidjs/web";
import { createSignal, Show } from "solid-js";
import { Button } from "../../button";
import { ConfirmDialog } from "../../confirm-dialog";
import { ItemGroup } from "../../item";
import { SwitchField } from "../../switch";
import { useText } from "../../text";

/** The two modes of a space, as the owner sees and changes them. */
export interface SpacePrivacyModes {
  isolated: boolean;
  handsFree: boolean;
  /** "Check money moves based on outside research": on by default. */
  checkOutsideResearch: boolean;
}

export interface SpacePrivacySectionProps {
  /** What the host answered; null while it loads. */
  view: HandsFreeView | null;
  /** The modes now shown, which the owner may have changed and not saved yet. */
  modes: SpacePrivacyModes;
  /** Only the owner changes anything; an admin reads. */
  owner: boolean;
  /** Disabled while a save runs. */
  busy?: boolean;
  onChange: (modes: SpacePrivacyModes) => void;
  /** Goes to the Vault, where each item says which space it belongs to. Absent where there is no Vault screen. */
  onOpenVault?: (() => void) | undefined;
}

/**
 * The privacy section of a space's settings: two switches and one plain explanation. What a separate
 * space may use is not chosen here: every item of the Vault says which space it belongs to, and this
 * section only links there.
 */
export function SpacePrivacySection(props: SpacePrivacySectionProps): JSX.Element {
  const { t } = useText();
  const [confirm, setConfirm] = createSignal(false);
  // The lead agent is part of the row's explanation, so it does not float on its own line.
  const leadLine = () => {
    const view = props.view;
    if (!view) return "";
    return view.topAgentName ? t("handsFree.mode.lead", { name: view.topAgentName }) : t("handsFree.mode.noLead");
  };
  const editable = () => props.owner && props.busy !== true && props.view !== null;
  return (
    <fieldset class="ui-field">
      <legend class="ui-label">{t("handsFree.section.title")}</legend>
      <ItemGroup class="settings-modal-card">
        <SwitchField
          class="settings-modal-row"
          checked={props.modes.isolated}
          // Hands-free always keeps the space separate, so the first switch stays on under it.
          disabled={!editable() || props.modes.handsFree}
          onChange={(isolated: boolean) => props.onChange({ ...props.modes, isolated })}
          label={t("handsFree.separate.title")}
          description={t("handsFree.separate.description")}
        />
        <SwitchField
          class="settings-modal-row"
          checked={props.modes.handsFree}
          disabled={!editable()}
          onChange={(on: boolean) => {
            // The confirm step comes first: the switch stays off until the owner agrees.
            if (on) setConfirm(true);
            else props.onChange({ ...props.modes, handsFree: false });
          }}
          label={t("handsFree.mode.title")}
          description={`${t("handsFree.mode.description")} ${leadLine()}`.trim()}
        />
        <SwitchField
          class="settings-modal-row"
          checked={props.modes.checkOutsideResearch}
          disabled={!editable()}
          onChange={(checkOutsideResearch: boolean) => props.onChange({ ...props.modes, checkOutsideResearch })}
          label={t("handsFree.check.title")}
          description={t("handsFree.check.description")}
        />
      </ItemGroup>
      <Show when={!props.owner}>
        <p class="ui-field-description">{t("handsFree.ownerOnly")}</p>
      </Show>
      <Show when={props.modes.isolated && props.onOpenVault !== undefined}>
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="space-privacy-vault-link"
            onClick={() => props.onOpenVault?.()}
          >
            {t("handsFree.vault.link")}
          </Button>
        </div>
      </Show>
      <ConfirmDialog
        open={confirm()}
        title={t("handsFree.confirm.title")}
        description={t("handsFree.confirm.body")}
        confirmLabel={t("handsFree.confirm.action")}
        initialFocus="cancel"
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          props.onChange({ ...props.modes, isolated: true, handsFree: true });
        }}
      />
    </fieldset>
  );
}

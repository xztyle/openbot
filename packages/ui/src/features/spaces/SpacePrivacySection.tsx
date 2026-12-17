import type { HandsFreeView } from "@openbot/contracts/hands-free";
import type { JSX } from "@solidjs/web";
import { createSignal, Show } from "solid-js";
import { Button } from "../../button";
import { ConfirmDialog } from "../../confirm-dialog";
import { ItemGroup } from "../../item";
import { SettingsHelp, SettingsSection } from "../../settings";
import { SwitchField } from "../../switch";
import { useText } from "../../text";

/** The two modes of a space, as the owner sees and changes them. */
export interface SpacePrivacyModes {
  isolated: boolean;
  handsFree: boolean;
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
  const editable = () => props.owner && props.busy !== true && props.view !== null;
  return (
    <SettingsSection title={t("handsFree.section.title")} description={t("handsFree.section.description")}>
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
          description={t("handsFree.mode.description")}
        />
      </ItemGroup>
      <Show when={props.view}>
        {(view) => (
          <SettingsHelp>
            {view().topAgentName
              ? t("handsFree.mode.lead", { name: view().topAgentName ?? "" })
              : t("handsFree.mode.noLead")}
          </SettingsHelp>
        )}
      </Show>
      <Show when={!props.owner}>
        <SettingsHelp>{t("handsFree.ownerOnly")}</SettingsHelp>
      </Show>
      <Show when={props.modes.isolated && props.onOpenVault !== undefined}>
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => props.onOpenVault?.()}>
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
          props.onChange({ isolated: true, handsFree: true });
        }}
      />
    </SettingsSection>
  );
}

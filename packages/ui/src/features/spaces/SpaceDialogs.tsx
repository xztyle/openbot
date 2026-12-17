import type { HandsFreeView } from "@openbot/contracts/hands-free";
import type { AvatarHue } from "@openbot/contracts/ipc";
import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, createStore, createUniqueId, For, Show } from "solid-js";
import { AVATAR_HUE_CHOICES, avatarHueSwatch } from "../../bloub-avatar";
import { Button } from "../../button";
import { Checkbox } from "../../checkbox";
import { ConfirmDialog } from "../../confirm-dialog";
import { Field, Input } from "../../form";
import { FormDialog } from "../../form-dialog";
import { SmilePlus } from "../../icons";
import { useText } from "../../text";
import { AVATAR_HUE_LABEL } from "../agents/avatar-hue-label";
import { EmojiPickerPopover } from "../workspace/emoji-picker-lazy";
import { WorkspaceSelect } from "../workspace/WorkspaceSelect";
import { type SpacePrivacyModes, SpacePrivacySection } from "./SpacePrivacySection";
import { SpaceMark } from "./SpaceRail";

/** The most characters of a space name. The host keeps the same limit. */
export const SPACE_NAME_MAX = 60;

export interface SpaceDraft {
  name: string;
  icon: string | null;
  hue: AvatarHue | null;
}

/** The privacy section of a space's settings. Absent: the host has none, or the space is new. */
export interface SpaceDialogPrivacy {
  /** The modes the host holds; null while they load. */
  view: HandsFreeView | null;
  owner: boolean;
  /** Called by Save, only when the owner changed a mode. A rejected promise shows its message. */
  onSave: (modes: SpacePrivacyModes) => Promise<void>;
  /** Goes to the Vault, where each item says which space it belongs to. */
  onOpenVault?: (() => void) | undefined;
}

export interface SpaceDialogProps {
  open: boolean;
  /** The space to change; null makes a new one. */
  initial: SpaceDraft | null;
  onOpenChange: (open: boolean) => void;
  /** A rejected promise shows its message in the dialog. */
  onSave: (draft: SpaceDraft) => Promise<void> | void;
  privacy?: SpaceDialogPrivacy | undefined;
  /** Opens the space's wallets. Absent unless the reader owns a host that has them. */
  onWallets?: (() => void) | undefined;
}

interface DialogState extends SpaceDraft {
  /** The modes the owner changed and has not saved; null while untouched. */
  modes: SpacePrivacyModes | null;
  emojiOpen: boolean;
  busy: boolean;
  error: string | null;
}

/** Makes a space, or changes the name, the emoji and the color of one. */
export function SpaceDialog(props: SpaceDialogProps): JSX.Element {
  const { t, errorMessage } = useText();
  const fresh = (initial: SpaceDraft | null = props.initial): DialogState => ({
    name: initial?.name ?? "",
    icon: initial?.icon ?? null,
    hue: initial?.hue ?? null,
    modes: null,
    emojiOpen: false,
    busy: false,
    error: null,
  });
  const [state, setState] = createStore<DialogState>(fresh());
  const ids = `space-dialog-${createUniqueId()}`;
  const valid = () => state.name.trim().length > 0;
  /** The modes shown: the owner's unsaved change, or what the host holds. */
  const modes = (): SpacePrivacyModes => {
    const held = props.privacy?.view?.settings;
    return (
      state.modes ?? {
        isolated: held?.isolated ?? false,
        handsFree: held?.handsFree ?? false,
        checkOutsideResearch: held?.checkOutsideResearch !== false,
      }
    );
  };

  function close(open: boolean): void {
    if (open) setState(() => fresh());
    props.onOpenChange(open);
  }
  // A dialog that is open from its first render, as the workspace mounts it, starts from `initial`.
  createEffect(
    () => ({ open: props.open, initial: props.initial }),
    (current, previous) => {
      if (current.open && !previous?.open) setState(() => fresh(current.initial));
    },
  );

  async function save(): Promise<void> {
    if (state.busy || !valid()) return;
    setState((draft) => {
      draft.busy = true;
      draft.error = null;
    });
    try {
      await props.onSave({ name: state.name.trim(), icon: state.icon, hue: state.hue });
      if (state.modes) await props.privacy?.onSave(state.modes);
      props.onOpenChange(false);
    } catch (error) {
      setState((draft) => {
        draft.error = errorMessage(error, t("workspace.spaces.saveFailed"));
      });
    } finally {
      setState((draft) => {
        draft.busy = false;
      });
    }
  }

  return (
    <FormDialog
      open={props.open}
      onOpenChange={close}
      class="space-dialog"
      title={props.initial ? t("workspace.spaces.editTitle") : t("workspace.spaces.createTitle")}
      description={t("workspace.spaces.dialogDescription")}
      error={state.error}
      busy={state.busy}
      submitLabel={props.initial ? t("common.save") : t("workspace.spaces.createButton")}
      submitDisabled={!valid()}
      onSubmit={() => void save()}
    >
      <div class="space-dialog-identity">
        <SpaceMark name={state.name || "?"} icon={state.icon} hue={state.hue} class="space-mark-large" />
        <Field
          label={t("workspace.spaces.name")}
          description={t("workspace.spaces.nameHint")}
          required
          class="space-dialog-name"
        >
          <Input
            value={state.name}
            maxlength={SPACE_NAME_MAX}
            autocomplete="off"
            placeholder={t("workspace.spaces.namePlaceholder")}
            onValueChange={(value) =>
              setState((draft) => {
                draft.name = value;
              })
            }
          />
        </Field>
      </div>
      <fieldset class="ui-field space-dialog-colors" aria-describedby={`${ids}-emoji-hint`}>
        <legend class="ui-label">{t("workspace.spaces.emoji")}</legend>
        <div class="space-dialog-row">
          <EmojiPickerPopover
            open={state.emojiOpen}
            onOpenChange={(open) =>
              setState((draft) => {
                draft.emojiOpen = open;
              })
            }
            trigger={
              <Show when={state.icon} fallback={<SmilePlus />}>
                {(icon) => <span>{icon()}</span>}
              </Show>
            }
            triggerLabel={t("workspace.spaces.pickEmoji")}
            triggerClass="space-dialog-emoji"
            placement="bottom-start"
            onPick={(emoji) =>
              setState((draft) => {
                draft.icon = emoji;
              })
            }
          />
          <Show when={state.icon}>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setState((draft) => {
                  draft.icon = null;
                })
              }
            >
              {t("workspace.spaces.removeEmoji")}
            </Button>
          </Show>
        </div>
        <div id={`${ids}-emoji-hint`} class="ui-field-description">
          {t("workspace.spaces.emojiHint")}
        </div>
      </fieldset>
      <fieldset class="ui-field space-dialog-colors" aria-describedby={`${ids}-color-hint`}>
        <legend class="ui-label">{t("workspace.spaces.color")}</legend>
        <div class="space-dialog-swatches">
          <Button
            variant="ghost"
            type="button"
            class={["space-dialog-color", { "space-dialog-color-selected": state.hue === null }]}
            aria-label={t("workspace.spaces.noColor")}
            aria-pressed={state.hue === null ? "true" : "false"}
            onClick={() =>
              setState((draft) => {
                draft.hue = null;
              })
            }
          >
            <span class="space-dialog-swatch space-dialog-swatch-none" />
          </Button>
          <For each={AVATAR_HUE_CHOICES}>
            {(choice) => (
              <Button
                variant="ghost"
                type="button"
                class={["space-dialog-color", { "space-dialog-color-selected": state.hue === choice.hue }]}
                aria-label={t(AVATAR_HUE_LABEL[choice.hue])}
                aria-pressed={state.hue === choice.hue ? "true" : "false"}
                onClick={() =>
                  setState((draft) => {
                    draft.hue = choice.hue;
                  })
                }
              >
                <span class="space-dialog-swatch" style={{ background: avatarHueSwatch(choice.hue) }} />
              </Button>
            )}
          </For>
        </div>
        <div id={`${ids}-color-hint`} class="ui-field-description">
          {t("workspace.spaces.colorHint")}
        </div>
      </fieldset>
      <Show when={props.privacy}>
        {(privacy) => (
          <SpacePrivacySection
            view={privacy().view}
            modes={modes()}
            owner={privacy().owner}
            busy={state.busy}
            onChange={(next) =>
              setState((draft) => {
                draft.modes = next;
              })
            }
            onOpenVault={privacy().onOpenVault}
          />
        )}
      </Show>
      <Show when={props.onWallets !== undefined}>
        <fieldset class="ui-field">
          <legend class="ui-label">{t("wallets.title")}</legend>
          <div>
            <Button type="button" variant="outline" size="sm" onClick={() => props.onWallets?.()}>
              {t("wallets.open")}
            </Button>
          </div>
          <p class="ui-field-description">{t("wallets.subtitle")}</p>
        </fieldset>
      </Show>
    </FormDialog>
  );
}

/** The space that the reader picked, and the reason the last try failed. */
interface ChoiceState {
  target: string;
  error: string | null;
}

export interface SpaceOption {
  id: string;
  name: string;
}

export interface MoveToSpaceDialogProps {
  open: boolean;
  /** What moves, such as an agent's name or "3 agents". */
  subject: string;
  /** The space it is in now. */
  currentId: string;
  spaces: readonly SpaceOption[];
  onOpenChange: (open: boolean) => void;
  onMove: (spaceId: string) => Promise<void> | void;
}

function syncConfirmDisabled(button: HTMLButtonElement | undefined, disabled: boolean): void {
  if (!button) return;
  button.disabled = disabled;
  if (disabled) button.setAttribute("data-disabled", "");
  else button.removeAttribute("data-disabled");
}

/** Moves an agent, a channel or several agents to another space. */
export function MoveToSpaceDialog(props: MoveToSpaceDialogProps): JSX.Element {
  const { t, errorMessage } = useText();
  const others = () => props.spaces.filter((space) => space.id !== props.currentId);
  const [state, setState] = createStore<ChoiceState>({ target: "", error: null });
  const [confirmButton, setConfirmButton] = createSignal<HTMLButtonElement | undefined>(undefined, {
    ownedWrite: true,
  });
  const target = () => {
    const list = others();
    return list.some((space) => space.id === state.target) ? state.target : (list[0]?.id ?? "");
  };
  const confirmDisabled = () => !target();
  const reset = () =>
    setState((draft) => {
      draft.error = null;
      draft.target = "";
    });
  createEffect(
    () => props.open,
    (open, previous) => {
      if (open && !previous) reset();
    },
  );
  createEffect(
    () => ({ open: props.open, button: confirmButton(), disabled: confirmDisabled() }),
    ({ button, disabled }) => syncConfirmDisabled(button, disabled),
  );
  return (
    <ConfirmDialog
      open={props.open}
      tone="default"
      title={t("workspace.spaces.moveTitle", { name: props.subject })}
      description={t("workspace.spaces.moveDescription")}
      confirmLabel={t("workspace.spaces.moveButton")}
      error={state.error ?? undefined}
      initialFocus={confirmDisabled() ? "cancel" : "confirm"}
      confirmRef={setConfirmButton}
      onCancel={() => {
        reset();
        props.onOpenChange(false);
      }}
      onConfirm={() => {
        const nextTarget = target();
        if (!nextTarget) return;
        return (async () => {
          try {
            await props.onMove(nextTarget);
            reset();
            props.onOpenChange(false);
          } catch (error) {
            setState((draft) => {
              draft.error = errorMessage(error, t("workspace.spaces.moveFailed"));
            });
          }
        })();
      }}
    >
      <Show when={others().length > 0} fallback={<p class="space-dialog-note">{t("workspace.spaces.noOther")}</p>}>
        <WorkspaceSelect
          label={t("workspace.spaces.moveTo")}
          prefix={t("workspace.spaces.moveTo")}
          value={target()}
          options={others().map((space) => ({ value: space.id, label: space.name }))}
          onChange={(value) =>
            setState((draft) => {
              draft.target = value;
            })
          }
        />
      </Show>
    </ConfirmDialog>
  );
}

export interface DeleteSpaceDialogProps {
  open: boolean;
  name: string;
  /** How many agents and channels are in the space. */
  agentCount: number;
  channelCount: number;
  /** Where its agents and channels can go: every other space. */
  spaces: readonly SpaceOption[];
  onOpenChange: (open: boolean) => void;
  /** `moveTo` is set when moving items first; `deleteContents` permanently deletes agents, channels, and folders. */
  onDelete: (moveTo: string | undefined, deleteContents?: boolean) => Promise<void> | void;
}

interface DeleteSpaceState extends ChoiceState {
  deleteContents: boolean;
}

/** Deletes a space, either moving its agents and channels first or permanently deleting them and all space folders. */
export function DeleteSpaceDialog(props: DeleteSpaceDialogProps): JSX.Element {
  const { t, errorMessage } = useText();
  const purgeId = `space-delete-purge-${createUniqueId()}`;
  const [state, setState] = createStore<DeleteSpaceState>({ target: "", deleteContents: false, error: null });
  const [confirmButton, setConfirmButton] = createSignal<HTMLButtonElement | undefined>(undefined, {
    ownedWrite: true,
  });
  const empty = () => props.agentCount === 0 && props.channelCount === 0;
  const target = () => {
    const valid = props.spaces.some((space) => space.id === state.target);
    return valid ? state.target : (props.spaces[0]?.id ?? "");
  };
  const needsTarget = () => !empty() && !state.deleteContents;
  const confirmDisabled = () => needsTarget() && !target();
  const reset = () =>
    setState((draft) => {
      draft.error = null;
      draft.target = "";
      draft.deleteContents = false;
    });
  createEffect(
    () => props.open,
    (open, previous) => {
      if (open && !previous) reset();
    },
  );
  createEffect(
    () => ({ open: props.open, button: confirmButton(), disabled: confirmDisabled() }),
    ({ button, disabled }) => syncConfirmDisabled(button, disabled),
  );
  return (
    <ConfirmDialog
      open={props.open}
      title={t("workspace.spaces.deleteTitle", { name: props.name })}
      description={
        state.deleteContents
          ? empty()
            ? t("workspace.spaces.deletePurgeEmptyDescription")
            : t("workspace.spaces.deletePurgeDescription", {
                agents: props.agentCount,
                channels: props.channelCount,
              })
          : empty()
            ? t("workspace.spaces.deleteEmpty")
            : t("workspace.spaces.deleteMoves", { agents: props.agentCount, channels: props.channelCount })
      }
      confirmLabel={t(state.deleteContents ? "workspace.spaces.deletePurgeButton" : "workspace.spaces.deleteButton")}
      pendingLabel={t("common.deleting")}
      error={state.error ?? undefined}
      initialFocus={confirmDisabled() ? "cancel" : "confirm"}
      confirmRef={setConfirmButton}
      onCancel={() => {
        reset();
        props.onOpenChange(false);
      }}
      onConfirm={() => {
        const moveTo = needsTarget() ? target() : undefined;
        if (needsTarget() && !moveTo) return;
        const deleteContents = state.deleteContents;
        return (async () => {
          try {
            await props.onDelete(moveTo, deleteContents);
            reset();
            props.onOpenChange(false);
          } catch (error) {
            setState((draft) => {
              draft.error = errorMessage(error, t("workspace.spaces.deleteFailed"));
            });
          }
        })();
      }}
    >
      <div class="space-dialog-delete-options">
        <Show when={needsTarget()}>
          <Show
            when={props.spaces.length > 0}
            fallback={<p class="space-dialog-note">{t("workspace.spaces.noOther")}</p>}
          >
            <WorkspaceSelect
              label={t("workspace.spaces.moveTo")}
              prefix={t("workspace.spaces.moveTo")}
              value={target()}
              options={props.spaces.map((space) => ({ value: space.id, label: space.name }))}
              onChange={(value) =>
                setState((draft) => {
                  draft.target = value;
                })
              }
            />
          </Show>
        </Show>
        <label for={purgeId} class="space-dialog-purge-toggle" data-checked={state.deleteContents ? "true" : "false"}>
          <Checkbox
            id={purgeId}
            checked={state.deleteContents}
            onChange={(event) =>
              setState((draft) => {
                draft.deleteContents = event.currentTarget.checked;
                draft.error = null;
              })
            }
          />
          <span>{t(empty() ? "workspace.spaces.deleteModePurgeEmpty" : "workspace.spaces.deleteModePurge")}</span>
        </label>
      </div>
    </ConfirmDialog>
  );
}

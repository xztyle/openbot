import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import {
  MOBILE_NOTIFICATION_MODES,
  type MobileNotificationMode,
  type NotificationModesSettings,
  PUSHWARD_KEY_MAX_LENGTH,
  type UpdateNotificationModesInput,
  WEB_NOTIFICATION_MODES,
  type WebNotificationMode,
} from "@openbot/contracts/team-protocol/notification-modes-v1";
import type { AppTextKey } from "@openbot/i18n";
import {
  Badge,
  Button,
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsSection,
  SwitchField,
} from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createContext, createEffect, createStore, Show, untrack } from "solid-js";
import { actionToast } from "../../action-toast";

/** The notification mode calls of one server's host. The desktop reaches them through main. */
export type HostNotificationModesAdminCalls = Pick<
  OpenBotDesktopApi["hostAdmin"],
  "getNotificationModes" | "setNotificationModes" | "testPushward"
>;

export interface ServerNotificationModesOptions {
  /** The calls of a client with no `window.openbot`, such as the web client. */
  calls: HostNotificationModesAdminCalls;
}

/**
 * Default notification mode calls supplied by the desktop `ServerSettingsProvider`.
 * The browser client leaves this null and passes `hostNotificationModes.calls` explicitly.
 */
export const NotificationModesCallsContext = createContext<HostNotificationModesAdminCalls | null>(null);

// Constant option arrays: a select that gets a new options array on each update can stop tracking changes.
const WEB_MODE_OPTIONS: WebNotificationMode[] = [...WEB_NOTIFICATION_MODES];
const MOBILE_MODE_OPTIONS: MobileNotificationMode[] = [...MOBILE_NOTIFICATION_MODES];

const WEB_MODE_LABELS = {
  native: "server.settings.notificationModeNative",
} as const satisfies Record<WebNotificationMode, AppTextKey>;

const MOBILE_MODE_LABELS = {
  native: "server.settings.notificationModeNative",
  pushward: "server.settings.notificationModePushward",
} as const satisfies Record<MobileNotificationMode, AppTextKey>;

/**
 * The last notification mode settings that this window read for each server. Showing them right away
 * keeps the section height steady while the host confirms the latest state.
 */
const lastSettings = new Map<string, NotificationModesSettings>();

interface NotificationModesState {
  settings: NotificationModesSettings | null;
  loaded: boolean;
  loadError: string | null;
  saveError: string | null;
  /** Local selection when switching to PushWard before an API key has been saved. */
  draftMobileMode: MobileNotificationMode | null;
  keyDraft: string;
  testing: boolean;
  testResult: { ok: boolean; message: string } | null;
}

/**
 * Server Settings > General: per-surface notification delivery modes (`fork-host-v1`).
 * Owners and admins choose how web and mobile apps receive alerts, reminders and Live Activities.
 * The host checks the role again on every write and test call.
 */
export function ServerNotificationModesSetting(
  props: ServerNotificationModesOptions & {
    serverId: string;
    disabled: boolean;
    menuMount: HTMLElement | undefined;
    run: (key: string, action: () => Promise<void>) => Promise<boolean>;
  },
) {
  const { t, errorMessage } = useText();
  const calls = (): HostNotificationModesAdminCalls => props.calls;
  const [state, setState] = createStore<NotificationModesState>({
    settings: null,
    loaded: false,
    loadError: null,
    saveError: null,
    draftMobileMode: null,
    keyDraft: "",
    testing: false,
    testResult: null,
  });
  /** Bumped for each server load and each write, so an earlier response cannot overwrite a newer one. */
  let generation = 0;

  function load(serverId: string): void {
    const current = ++generation;
    setState((draft) => {
      draft.settings = lastSettings.get(serverId) ?? null;
      draft.loaded = false;
      draft.loadError = null;
      draft.saveError = null;
      draft.draftMobileMode = null;
      draft.keyDraft = "";
      draft.testing = false;
      draft.testResult = null;
    });
    untrack(calls)
      .getNotificationModes(serverId)
      .then(
        (next) => {
          if (current !== generation) return;
          lastSettings.set(serverId, next);
          setState((draft) => {
            draft.settings = next;
            draft.loaded = true;
            draft.loadError = null;
          });
        },
        (error: unknown) => {
          if (current !== generation) return;
          lastSettings.delete(serverId);
          setState((draft) => {
            draft.settings = null;
            draft.loaded = false;
            draft.loadError = errorMessage(error, t("server.settings.notificationModesLoadFailed"));
          });
        },
      );
  }

  createEffect(
    () => props.serverId,
    (serverId) => load(serverId),
  );

  const controlsDisabled = () => props.disabled || !state.loaded || state.testing;
  const effectiveMobileMode = (): MobileNotificationMode =>
    state.draftMobileMode ?? state.settings?.mobileMode ?? "native";

  function save(input: UpdateNotificationModesInput): void {
    if (!state.settings || !state.loaded || props.disabled || state.testing) return;
    const serverId = props.serverId;
    void props.run("notificationModes", async () => {
      const request = ++generation;
      setState((draft) => {
        draft.saveError = null;
      });
      try {
        const next = await calls().setNotificationModes(input, serverId);
        lastSettings.set(serverId, next);
        if (request === generation) {
          setState((draft) => {
            draft.settings = next;
            draft.saveError = null;
            draft.draftMobileMode = null;
            if (input.pushwardApiKey !== undefined) {
              draft.keyDraft = "";
            }
            draft.testResult = null;
          });
        }
      } catch (error) {
        const message = errorMessage(error, t("server.settings.notificationModesSaveFailed"));
        if (request === generation) {
          setState((draft) => {
            draft.saveError = message;
          });
        }
      }
    });
  }

  function saveKey(): void {
    const trimmed = state.keyDraft.trim();
    if (!trimmed) return;
    const promoteToPushward = state.draftMobileMode === "pushward" && state.settings?.mobileMode !== "pushward";
    save(promoteToPushward ? { mobileMode: "pushward", pushwardApiKey: trimmed } : { pushwardApiKey: trimmed });
  }

  function clearKey(): void {
    save({ pushwardApiKey: null });
  }

  async function sendTest(): Promise<void> {
    if (!state.settings?.pushward.configured || controlsDisabled()) return;
    const serverId = props.serverId;
    const request = generation;
    setState((draft) => {
      draft.testing = true;
      draft.testResult = null;
      draft.saveError = null;
    });
    try {
      const result = await calls().testPushward(serverId);
      if (request !== generation) return;
      if (result.ok) {
        const message = t("server.settings.pushwardTestSent");
        setState((draft) => {
          draft.testResult = { ok: true, message };
        });
        actionToast.success(message);
      } else {
        setState((draft) => {
          draft.testResult = { ok: false, message: t("server.settings.pushwardTestFailed") };
        });
      }
    } catch {
      if (request !== generation) return;
      setState((draft) => {
        draft.testResult = { ok: false, message: t("server.settings.pushwardTestFailed") };
      });
    } finally {
      if (request === generation) {
        setState((draft) => {
          draft.testing = false;
        });
      }
    }
  }

  return (
    <SettingsSection
      title={t("server.settings.notificationModesTitle")}
      description={t("server.settings.notificationModesDescription")}
    >
      <ItemGroup class="settings-modal-card">
        <Item>
          <ItemContent>
            <ItemTitle id="server-settings-notification-modes-web-label">
              {t("server.settings.notificationModesWeb")}
            </ItemTitle>
            <ItemDescription class={state.loadError ? "server-settings-item-error" : undefined}>
              {state.loadError ?? t("server.settings.notificationModesWebHint")}
            </ItemDescription>
          </ItemContent>
          <Show
            when={state.settings}
            fallback={
              <Show when={state.loadError}>
                <ItemActions>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={props.disabled}
                    onClick={() => load(props.serverId)}
                  >
                    {t("common.retry")}
                  </Button>
                </ItemActions>
              </Show>
            }
          >
            {(current) => (
              <ItemActions>
                <Select<WebNotificationMode>
                  options={WEB_MODE_OPTIONS}
                  value={current().webMode}
                  disabled={controlsDisabled()}
                  placement="bottom-end"
                  onChange={(next) => {
                    if (next && next !== current().webMode) save({ webMode: next });
                  }}
                  itemComponent={(item) => (
                    <SelectItem item={item.item}>{t(WEB_MODE_LABELS[item.item.rawValue])}</SelectItem>
                  )}
                >
                  <SelectTrigger size="sm" aria-labelledby="server-settings-notification-modes-web-label">
                    <SelectValue<WebNotificationMode>>
                      {(selected) => t(WEB_MODE_LABELS[selected.selectedOption() ?? current().webMode])}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent mount={props.menuMount} />
                </Select>
              </ItemActions>
            )}
          </Show>
        </Item>

        <Show when={state.settings}>
          {(current) => (
            <>
              <Item>
                <ItemContent>
                  <ItemTitle id="server-settings-notification-modes-mobile-label">
                    {t("server.settings.notificationModesMobile")}
                  </ItemTitle>
                  <ItemDescription>{t("server.settings.notificationModesMobileHint")}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Select<MobileNotificationMode>
                    options={MOBILE_MODE_OPTIONS}
                    value={effectiveMobileMode()}
                    disabled={controlsDisabled()}
                    placement="bottom-end"
                    onChange={(next) => {
                      if (!next || next === effectiveMobileMode()) return;
                      if (next === "pushward" && !current().pushward.configured) {
                        setState((draft) => {
                          draft.draftMobileMode = "pushward";
                          draft.saveError = null;
                        });
                        return;
                      }
                      if (next === current().mobileMode) {
                        setState((draft) => {
                          draft.draftMobileMode = null;
                          draft.saveError = null;
                        });
                        return;
                      }
                      save({ mobileMode: next });
                    }}
                    itemComponent={(item) => (
                      <SelectItem item={item.item}>{t(MOBILE_MODE_LABELS[item.item.rawValue])}</SelectItem>
                    )}
                  >
                    <SelectTrigger size="sm" aria-labelledby="server-settings-notification-modes-mobile-label">
                      <SelectValue<MobileNotificationMode>>
                        {(selected) => t(MOBILE_MODE_LABELS[selected.selectedOption() ?? effectiveMobileMode()])}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent mount={props.menuMount} />
                  </Select>
                </ItemActions>
              </Item>

              <Show when={effectiveMobileMode() === "pushward"}>
                <Item class="server-settings-pushward-key-item">
                  <ItemContent>
                    <div class="server-settings-pushward-key-header">
                      <ItemTitle id="server-settings-pushward-key-label">
                        {t("server.settings.pushwardKeyLabel")}
                      </ItemTitle>
                      <Show
                        when={current().pushward.configured}
                        fallback={<Badge variant="secondary">{t("server.settings.pushwardKeyNotSet")}</Badge>}
                      >
                        <Badge variant="success-light">
                          {t("server.settings.pushwardKeySaved", {
                            hint: current().pushward.keyHint ?? "••••",
                          })}
                        </Badge>
                      </Show>
                    </div>
                    <ItemDescription id="server-settings-pushward-key-hint">
                      {t("server.settings.pushwardKeyHint")}
                    </ItemDescription>
                  </ItemContent>
                  <div class="server-settings-pushward-key-controls">
                    <Input
                      id="server-settings-pushward-key"
                      class="server-settings-pushward-key-input"
                      type="password"
                      size="sm"
                      autocomplete="off"
                      spellcheck={false}
                      maxlength={PUSHWARD_KEY_MAX_LENGTH}
                      placeholder={t("server.settings.pushwardKeyPlaceholder")}
                      value={state.keyDraft}
                      disabled={controlsDisabled()}
                      aria-labelledby="server-settings-pushward-key-label"
                      aria-describedby="server-settings-pushward-key-hint"
                      onValueChange={(value) =>
                        setState((draft) => {
                          draft.keyDraft = value;
                          draft.saveError = null;
                        })
                      }
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" || event.isComposing) return;
                        event.preventDefault();
                        saveKey();
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      disabled={controlsDisabled() || state.keyDraft.trim().length === 0}
                      onClick={saveKey}
                    >
                      {t("server.settings.pushwardKeySave")}
                    </Button>
                    <Show when={current().pushward.configured}>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={controlsDisabled()}
                        onClick={clearKey}
                      >
                        {t("server.settings.pushwardKeyClear")}
                      </Button>
                    </Show>
                  </div>
                </Item>

                <SwitchField
                  class="server-settings-notification-mode-switch"
                  size="default"
                  checked={current().pushward.pushNotifications}
                  disabled={controlsDisabled() || !current().pushward.configured}
                  onChange={(value) => save({ pushwardPushNotifications: value })}
                  label={t("server.settings.pushwardPushToggle")}
                  description={t("server.settings.pushwardPushHint")}
                />

                <SwitchField
                  class="server-settings-notification-mode-switch"
                  size="default"
                  checked={current().pushward.liveActivities}
                  disabled={controlsDisabled() || !current().pushward.configured}
                  onChange={(value) => save({ pushwardLiveActivities: value })}
                  label={t("server.settings.pushwardLiveActivitiesToggle")}
                  description={t("server.settings.pushwardLiveActivitiesHint")}
                />

                <SwitchField
                  class="server-settings-notification-mode-switch"
                  size="default"
                  checked={current().pushward.reminders}
                  disabled={controlsDisabled() || !current().pushward.configured}
                  onChange={(value) => save({ pushwardReminders: value })}
                  label={t("server.settings.pushwardRemindersToggle")}
                  description={t("server.settings.pushwardRemindersHint")}
                />

                <Item>
                  <ItemContent>
                    <Show when={state.testResult}>
                      {(result) => (
                        <ItemDescription
                          class={
                            result().ok ? "server-settings-notification-mode-success" : "server-settings-item-error"
                          }
                          role={result().ok ? "status" : "alert"}
                        >
                          {result().message}
                        </ItemDescription>
                      )}
                    </Show>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      loading={state.testing}
                      loadingLabel={t("server.settings.pushwardTesting")}
                      disabled={controlsDisabled() || !current().pushward.configured}
                      onClick={() => void sendTest()}
                    >
                      {t("server.settings.pushwardTest")}
                    </Button>
                  </ItemActions>
                </Item>
              </Show>
            </>
          )}
        </Show>

        <Show when={state.saveError}>
          {(message) => (
            <Item>
              <ItemContent>
                <ItemDescription class="server-settings-item-error" role="alert">
                  {message()}
                </ItemDescription>
              </ItemContent>
            </Item>
          )}
        </Show>
      </ItemGroup>
    </SettingsSection>
  );
}

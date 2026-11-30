import type { GoogleFlowConnectorKeysInput, GoogleFlowConnectorStatus } from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
  Button,
  Film,
  FormDialog,
  Input,
  OctagonX,
  SettingsGroup,
  SettingsHelp,
  SettingsRow,
  SettingsSection,
} from "@openbot/ui";
import { createSignal, createUniqueId, Show } from "solid-js";
import { useText } from "../../text";
import BrowserLiveView from "../browser/BrowserLiveView";
import { DangerZone, DetailHeader, type IntegrationStatus, ReadFailedAlert, UNKNOWN_STATUS } from "./IntegrationLayout";
import type { McpSignInPageSource } from "./McpSignInPage";

/** The live view of the host's page, which the client shows while the owner signs in. */
export type GoogleFlowSignInView = Omit<McpSignInPageSource, "tabId">;

export interface GoogleFlowConnectorPanelProps {
  status: GoogleFlowConnectorStatus;
  busy: boolean;
  /** Why the last status read failed, when no newer status came. */
  statusError?: string | null | undefined;
  /** The joined server whose Google Flow this is, as its row names it. */
  hostName?: string | undefined;
  /** How this client shows the host's sign-in page. Absent where it cannot. */
  signInView?: GoogleFlowSignInView | undefined;
  onRetry?: (() => void) | undefined;
  onRefresh: () => void;
  onSignIn: () => void;
  onCancelSignIn: () => void;
  onRenew: () => void;
  onSignOut: () => void;
  onSaveKeys: (input: GoogleFlowConnectorKeysInput) => void;
}

type Header = { status: IntegrationStatus; label: AppTextKey };

/** The status of the connection, as its page header and every list of connectors show it. */
export function googleFlowStatus(props: Pick<GoogleFlowConnectorPanelProps, "status" | "statusError">): Header {
  if (props.statusError) return UNKNOWN_STATUS;
  switch (props.status.state) {
    case "connected":
      return { status: "connected", label: "connector.googleFlow.connected" };
    case "expired":
      return { status: "attention", label: "connector.googleFlow.expired" };
    case "error":
      return { status: "attention", label: "connector.googleFlow.problem" };
    case "checking":
      return { status: "connecting", label: "connector.googleFlow.checking" };
    case "signing-in":
    case "saving":
      return { status: "connecting", label: "connector.googleFlow.signingIn" };
    case "unavailable":
      return { status: "unavailable", label: "connector.googleFlow.unavailable" };
    default:
      return { status: "idle", label: "connector.googleFlow.disconnected" };
  }
}

export function GoogleFlowConnectorPanel(props: GoogleFlowConnectorPanelProps) {
  const { t, sourceText, format } = useText();
  const ids = `google-flow-${createUniqueId()}`;
  const header = () => googleFlowStatus(props);
  const state = () => props.status.state;
  const manage = () => props.status.canManage;
  const connected = () => state() === "connected";
  const canSignIn = () => ["not-connected", "expired", "error"].includes(state());
  const signingIn = () => state() === "signing-in";
  const [voiceKey, setVoiceKey] = createSignal("");
  const [address, setAddress] = createSignal<string | null>(null);
  const [transcribeKey, setTranscribeKey] = createSignal("");
  const [model, setModel] = createSignal<string | null>(null);
  const addressValue = () => address() ?? props.status.keys.transcribeUrl ?? "";
  const modelValue = () => model() ?? props.status.keys.transcribeModel ?? "";
  const dirty = () =>
    Boolean(voiceKey().trim()) ||
    Boolean(transcribeKey().trim()) ||
    (address() !== null && address() !== (props.status.keys.transcribeUrl ?? "")) ||
    (model() !== null && model() !== (props.status.keys.transcribeModel ?? ""));
  const save = () => {
    if (!dirty() || props.busy || !manage()) return;
    const input: GoogleFlowConnectorKeysInput = {};
    if (voiceKey().trim()) input.geminiTts = voiceKey().trim();
    if (transcribeKey().trim()) input.transcribeKey = transcribeKey().trim();
    if (address() !== null) input.transcribeUrl = address() ?? "";
    if (model() !== null) input.transcribeModel = model() ?? "";
    setVoiceKey("");
    setTranscribeKey("");
    setAddress(null);
    setModel(null);
    props.onSaveKeys(input);
  };
  const savedLabel = (saved: boolean) => t(saved ? "connector.googleFlow.keySaved" : "connector.googleFlow.keyNotSet");
  return (
    <div class="onepassword-connector google-flow-connector">
      <DetailHeader
        logo={<Film />}
        name={t("connector.googleFlow.title")}
        subtitle={
          props.hostName
            ? t("connector.googleFlow.descriptionHost", { host: props.hostName })
            : t("connector.googleFlow.description")
        }
        status={header().status}
        statusLabel={t(header().label)}
      />
      <Show when={props.statusError}>
        {(message) => <ReadFailedAlert message={message()} onRetry={props.onRetry} />}
      </Show>
      <Show when={!props.statusError && props.status.error}>
        {(message) => (
          <Alert tone="danger" role="alert">
            <AlertIcon>
              <OctagonX />
            </AlertIcon>
            <AlertContent>
              <AlertTitle>{t("connector.googleFlow.problemTitle")}</AlertTitle>
              <AlertDescription>{sourceText(message())}</AlertDescription>
            </AlertContent>
          </Alert>
        )}
      </Show>
      <Show when={!props.statusError}>
        <Show
          when={state() !== "unavailable"}
          fallback={<SettingsHelp>{t("connector.googleFlow.notInstalled")}</SettingsHelp>}
        >
          <SettingsSection
            title={t("connector.googleFlow.accountTitle")}
            description={t("connector.googleFlow.accountDescription")}
          >
            <SettingsGroup label={t("connector.googleFlow.accountTitle")}>
              <SettingsRow
                label={t("connector.googleFlow.account")}
                description={
                  props.status.account ??
                  t(
                    connected()
                      ? "connector.googleFlow.accountUnknown"
                      : state() === "checking"
                        ? "connector.googleFlow.checking"
                        : signingIn() || state() === "saving"
                          ? "connector.googleFlow.signingIn"
                          : "connector.googleFlow.disconnected",
                  )
                }
              >
                <Show when={manage()}>
                  <Show when={canSignIn()}>
                    <Button type="button" size="sm" loading={props.busy} onClick={() => props.onSignIn()}>
                      {t(
                        state() === "not-connected"
                          ? "connector.googleFlow.signIn"
                          : "connector.googleFlow.signInAgain",
                      )}
                    </Button>
                  </Show>
                  <Show when={connected() || state() === "expired"}>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      loading={props.busy}
                      onClick={() => props.onRenew()}
                    >
                      {t("connector.googleFlow.renew")}
                    </Button>
                  </Show>
                </Show>
              </SettingsRow>
              <Show when={connected()}>
                <SettingsRow
                  label={t("connector.googleFlow.credits")}
                  description={
                    props.status.credits === null
                      ? t("connector.googleFlow.creditsUnknown")
                      : t("connector.googleFlow.creditsValue", { credits: format.number(props.status.credits) })
                  }
                >
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    loading={props.busy}
                    onClick={() => props.onRefresh()}
                  >
                    {t("connector.googleFlow.checkAgain")}
                  </Button>
                </SettingsRow>
              </Show>
            </SettingsGroup>
            <Show when={!manage()}>
              <SettingsHelp>{t("connector.googleFlow.ownerOnly")}</SettingsHelp>
            </Show>
          </SettingsSection>
          <Show when={signingIn() || state() === "saving"}>
            <SettingsSection
              title={t("connector.googleFlow.signInTitle")}
              description={t(
                state() === "saving" ? "connector.googleFlow.savingHelp" : "connector.googleFlow.signInHelp",
              )}
              actions={
                <Show when={manage() && signingIn()}>
                  <Button type="button" size="sm" variant="outline" onClick={() => props.onCancelSignIn()}>
                    {t("common.cancel")}
                  </Button>
                </Show>
              }
            >
              {/* The page itself fills a wide window, as a takeover does: Google's sign-in needs room. */}
              <Show
                when={signingIn() && props.status.signInTabId && props.signInView ? props.status.signInTabId : null}
              >
                {(tabId) => (
                  <Show when={props.signInView}>
                    {(view) => (
                      <FormDialog
                        open
                        onOpenChange={(open) => {
                          if (!open && manage()) props.onCancelSignIn();
                        }}
                        size="lg"
                        class="mcp-connect-dialog google-flow-sign-in-dialog"
                        title={t("connector.googleFlow.signInTitle")}
                        description={t("connector.googleFlow.signInHelp")}
                      >
                        {/* The view fills the window; the host sizes Google's page to it, as for a takeover. */}
                        <div class="google-flow-sign-in-page">
                          <BrowserLiveView
                            runtime={view().runtime}
                            tabId={tabId()}
                            active
                            clipboard={view().clipboard}
                          />
                        </div>
                        <Show when={manage()}>
                          <div class="mcp-sign-in-page-footer">
                            <span />
                            <Button type="button" variant="outline" size="sm" onClick={() => props.onCancelSignIn()}>
                              {t("common.cancel")}
                            </Button>
                          </div>
                        </Show>
                      </FormDialog>
                    )}
                  </Show>
                )}
              </Show>
              <Show when={signingIn() && !props.signInView}>
                <SettingsHelp>{t("connector.googleFlow.signInNoView")}</SettingsHelp>
              </Show>
            </SettingsSection>
          </Show>
          <SettingsSection
            title={t("connector.googleFlow.extrasTitle")}
            description={t("connector.googleFlow.extrasDescription")}
          >
            <form
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <SettingsGroup
                title={t("connector.googleFlow.voicesTitle")}
                description={t("connector.googleFlow.voicesDescription")}
              >
                <SettingsRow
                  label={t("connector.googleFlow.geminiKey")}
                  description={savedLabel(props.status.keys.geminiTts)}
                  controlId={`${ids}-gemini`}
                  layout="stack"
                >
                  <div class="google-flow-key-row">
                    <Input
                      id={`${ids}-gemini`}
                      type="password"
                      autocomplete="off"
                      spellcheck={false}
                      disabled={!manage()}
                      value={voiceKey()}
                      onInput={(event) => setVoiceKey(event.currentTarget.value)}
                    />
                    <Show when={manage() && props.status.keys.geminiTts}>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={props.busy}
                        onClick={() => props.onSaveKeys({ geminiTts: "" })}
                      >
                        {t("connector.googleFlow.remove")}
                      </Button>
                    </Show>
                  </div>
                </SettingsRow>
              </SettingsGroup>
              <SettingsGroup
                title={t("connector.googleFlow.transcribeTitle")}
                description={t("connector.googleFlow.transcribeDescription")}
              >
                <SettingsRow label={t("connector.googleFlow.transcribeUrl")} controlId={`${ids}-url`} layout="stack">
                  <Input
                    id={`${ids}-url`}
                    type="url"
                    autocomplete="off"
                    spellcheck={false}
                    disabled={!manage()}
                    value={addressValue()}
                    onInput={(event) => setAddress(event.currentTarget.value)}
                  />
                </SettingsRow>
                <SettingsRow
                  label={t("connector.googleFlow.transcribeKey")}
                  description={savedLabel(props.status.keys.transcribeKey)}
                  controlId={`${ids}-key`}
                  layout="stack"
                >
                  <div class="google-flow-key-row">
                    <Input
                      id={`${ids}-key`}
                      type="password"
                      autocomplete="off"
                      spellcheck={false}
                      disabled={!manage()}
                      value={transcribeKey()}
                      onInput={(event) => setTranscribeKey(event.currentTarget.value)}
                    />
                    <Show when={manage() && props.status.keys.transcribeKey}>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={props.busy}
                        onClick={() => props.onSaveKeys({ transcribeKey: "" })}
                      >
                        {t("connector.googleFlow.remove")}
                      </Button>
                    </Show>
                  </div>
                </SettingsRow>
                <SettingsRow
                  label={t("connector.googleFlow.transcribeModel")}
                  controlId={`${ids}-model`}
                  layout="stack"
                >
                  <Input
                    id={`${ids}-model`}
                    autocomplete="off"
                    spellcheck={false}
                    disabled={!manage()}
                    value={modelValue()}
                    onInput={(event) => setModel(event.currentTarget.value)}
                  />
                </SettingsRow>
              </SettingsGroup>
              <Show when={manage()}>
                <div class="integration-form-actions">
                  <Button type="submit" size="sm" loading={props.busy} disabled={!dirty()}>
                    {t("connector.googleFlow.save")}
                  </Button>
                </div>
              </Show>
            </form>
          </SettingsSection>
          <SettingsGroup label={t("connector.googleFlow.title")}>
            <SettingsHelp>{t("connector.googleFlow.privacy")}</SettingsHelp>
            <SettingsHelp>{t("connector.googleFlow.unofficial")}</SettingsHelp>
          </SettingsGroup>
          <Show when={manage() && (connected() || state() === "expired")}>
            <DangerZone
              title={t("connector.googleFlow.signOutTitle")}
              description={t("connector.googleFlow.signOutSummary")}
              action={t("connector.googleFlow.signOut")}
              busy={props.busy}
              confirm
              onAction={() => props.onSignOut()}
            />
          </Show>
        </Show>
      </Show>
    </div>
  );
}

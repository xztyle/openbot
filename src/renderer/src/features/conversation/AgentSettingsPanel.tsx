import {
  type AgentBrowserProfile,
  agentAutomationAllowed,
  DEFAULT_AGENT_DEFAULTS,
  type FilePreview,
} from "@openbot/contracts/ipc";
import { SettingsLinkRow } from "@openbot/ui/components/SettingsPanel";
import type { AgentProfile } from "@openbot/ui/data";
import {
  AgentSessionSettings,
  type AgentSessionSettingsApi,
} from "@openbot/ui/features/conversation/AgentSessionSettings";
import SharedAgentSettingsPanel, {
  type AgentBrowserProfileOptions,
  type AgentSettingsPanelProps as SharedAgentSettingsPanelProps,
} from "@openbot/ui/features/conversation/AgentSettingsPanel";
import { EventChecksSettings } from "@openbot/ui/features/conversation/EventChecksSettings";
import { agentFilesLinkValue } from "@openbot/ui/features/files/AgentFilesView";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, createStore, Show, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { agentSpaceSetting } from "../../active-space";
import { createSettingsPanelWidth, saveSettingsPanelWidth } from "../../components/settings-panel-width";
import { agentSkillCalls, skillsPort } from "../../skills-port";
import type { BrowserProfileCalls } from "../browser/browser-profiles-port";
import { createBrowserProfilesStore } from "../browser/stores/browser-profiles-store";
import {
  AgentModelPolicyRow,
  AgentReviewSection,
  AgentRoleRow,
  AgentSleepRow,
} from "../efficiency/AgentEfficiencySettings";
import { AgentMemorySection, AgentSettingsHistorySection } from "../efficiency/AgentLearningSettings";
import type { EfficiencyCalls } from "../efficiency/efficiency-port";
import { type AgentFilesOptions, AgentFilesSettings } from "../files/AgentFilesSettings";
import { createStorageUsage } from "../files/storage-usage";
import { AgentMediaAllowanceSection } from "../media/AgentMediaAllowanceSection";
import type { MediaAllowanceCalls } from "../media/media-allowance-port";
import { AgentTrustSection } from "../untrusted/AgentTrustSection";
import type { UntrustedCalls } from "../untrusted/untrusted-port";
import { AgentChannelDefaults, type AgentChannelDefaultsApi } from "./AgentChannelDefaults";
import { AgentMemoriesModal } from "./AgentMemoriesModal";
import { AgentRoutinesSettings, type RoutineSelectionRequest } from "./AgentRoutinesSettings";
import { AgentSkillsModal, type AgentSkillsMode, assignedSkillCount, type SkillDetail } from "./AgentSkillsModal";
import { conversationPort, type SharedTableCalls } from "./conversation-port";
import type { ConversationRuntime } from "./conversation-runtime";
import type { AgentSettingsRequest } from "./conversation-types";
import { agentMemoriesPort, type MemoriesPort } from "./memories-port";
import type { EventRoutinesApi } from "./routine-webhooks-api";
import { type AgentRoutinesApi, agentRoutinesPort, eventRoutinesPort, type RoutinesPort } from "./routines-port";
import { SharedTablesModal } from "./SharedTablesModal";

interface AgentSettingsPanelProps
  extends Omit<
    SharedAgentSettingsPanelProps,
    "width" | "onResize" | "onResizeEnd" | "links" | "detailOpen" | "children" | "browserProfiles"
  > {
  remoteClient?: boolean;
  /** Routines can copy local run commands only on the computer that runs the agent. */
  localHost?: boolean;
  sessionSettingsEditable?: boolean;
  /** The memory cap of an agent on this computer. Absent for a remote agent: its host enforces its own. */
  memoryLimit?: number | undefined;
  /** The web client's host calls for the settings that its server supports. */
  adminCalls?: ConversationRuntime["admin"] | undefined;
  onPublish?: (() => void) | undefined;
  onOpenUsage?: ((trigger: HTMLButtonElement) => void) | undefined;
  onWidthChange: (width: number) => void;
  skillSelectionRequest?: { skillId: string } | null | undefined;
  /** A settings request that names a page. The panel opens the page once for each request. */
  pageRequest?: AgentSettingsRequest | null | undefined;
  routineSelectionRequest?: RoutineSelectionRequest | null | undefined;
  onRoutineSelectionRequestHandled?: ((nonce: number) => void) | undefined;
  onOpenRoutineRun?: ((messageId: string) => void) | undefined;
  skillsMode?: AgentSkillsMode | undefined;
  /** The joined server that runs the agent, for the `host` skills mode. */
  skillsServerId?: string | undefined;
  skillsMarketplaceOpen?: boolean | undefined;
  /** Another page of the window covers the conversation. */
  workspaceCovered?: boolean | undefined;
  /** The shared data lives on the computer that runs the agents. A joined server shows it to an admin only. */
  tablesVisible?: boolean | undefined;
  /** Names the agent that keeps each set of records. Threaded like `customProviders`, for the same reason. */
  agents?: readonly AgentProfile[] | undefined;
  /** Event routine calls for a host that advertises `events-v1`; absent keeps the released schedule API. */
  eventRoutines?: EventRoutinesApi | undefined;
  /** The released schedule API of a client without the desktop port. Absent, preload sends it. */
  routines?: AgentRoutinesApi | undefined;
  eventChecksAvailable?: boolean | undefined;
  apiEventChecksAvailable?: boolean | undefined;
  /** Whether the host keeps the delivery setting of a check. */
  eventCheckDeliveryAvailable?: boolean | undefined;
  onCreateSkill?: (() => void) | undefined;
  onTrySkill?: ((skill: SkillDetail) => void) | undefined;
  /** Opens a link of a skill's text, in the browser of the client that shows it. */
  onOpenUrl: (url: string) => Promise<void>;
  /** Reads a file in the agent workspace, on the computer that runs the agent. */
  previewWorkspaceFile?: ((path: string) => Promise<FilePreview>) | undefined;
  onAddFromMarketplace?: ((agentId: string) => void) | undefined;
  /** The Files row. Left out for a remote server without `storage-v1`. */
  files?: AgentFilesOptions | undefined;
  /** The profile calls of the host that runs the agent, for an owner or admin. Absent hides the row. */
  browserProfileCalls?: BrowserProfileCalls | undefined;
  /** Opens the Browser profiles section of the settings of the server that runs the agent. */
  onManageBrowserProfiles?: ((trigger: HTMLElement) => void) | undefined;
  /** The workspace settings of the server that runs the agent, for an owner or admin of a fork host. */
  channelDefaults?: AgentChannelDefaultsApi | undefined;
  /** The sleep and review calls of the host, for an owner or admin of a fork host. */
  efficiency?: EfficiencyCalls | undefined;
  /** The trust settings calls of the host, for an owner or admin of a fork host; only the owner changes them. */
  trust?: { calls: UntrustedCalls; owner: boolean } | undefined;
  /** The media allowance calls of the host, for an owner or admin of a fork host; only the owner changes it. */
  media?: { calls: MediaAllowanceCalls; owner: boolean } | undefined;
}

export type { AgentSkillsMode };

/**
 * The last page request that any panel opened. The panel mounts after the request, and its request
 * stays set while the panel is closed, so a later mount must not open the same page again.
 */
let lastHandledPageRequestNonce = 0;

export default function AgentSettingsPanel(props: AgentSettingsPanelProps) {
  const { t, errorMessage } = useText();
  const sessionSettings = createMemo((): AgentSessionSettingsApi | undefined => {
    if (!props.sessionSettingsEditable) return undefined;
    if (props.remoteClient) return props.adminCalls?.sessionSettings;
    const serverId = props.skillsServerId;
    const api = conversationPort().agent;
    return {
      read: (agentId) => api.readAgentSessionSettings(agentId, serverId),
      set: (input) => api.setAgentSessionSetting(input, serverId),
      reset: (input) => api.resetAgentSessionSetting(input, serverId),
      subscribe: (agentId, listener) =>
        api.onScopedEvent((scoped) => {
          if (
            scoped.serverId === serverId &&
            scoped.event.type === "agent-session-settings-changed" &&
            scoped.event.agentId === agentId
          )
            listener();
        }),
    };
  });
  const [panelWidth, setPanelWidth] = createSettingsPanelWidth();
  const [draft, setDraft] = createStore({
    tables: { count: 0, open: false },
    memories: { count: 0, open: false },
    routines: { count: 0, open: false },
    checks: { count: 0, open: false, unsaved: false },
    files: { open: false },
    skills: { count: 0, open: false, reopenAfterMarketplace: false },
  });
  // One store per host. It goes with the host, so the list of the last server never shows for the next.
  const browserProfiles = createMemo(() => {
    const calls = props.browserProfileCalls;
    return calls ? createBrowserProfilesStore(() => calls) : undefined;
  });
  // The summary of an agent on a joined server does not carry its profile, so the panel reads it
  // from the host. Undefined until it arrives, and for an agent on this computer.
  const [hostChoice, setHostChoice] = createSignal<AgentBrowserProfile | undefined>(undefined);
  let choiceRequest = 0;
  // The settings page covers the conversation while it changes the profiles, so the list loads again
  // each time the conversation shows.
  createEffect(
    () => ({
      store: props.workspaceCovered === true ? undefined : browserProfiles(),
      calls: props.browserProfileCalls,
      agentId: props.agent.id,
      local: props.localHost === true,
    }),
    ({ store, calls, agentId, local }) => {
      const request = ++choiceRequest;
      setHostChoice(undefined);
      if (!store || !calls) return;
      const failed = (error: unknown) => actionToast.error(errorMessage(error, t("browser.profiles.loadFailed")));
      store.refresh().catch(failed);
      if (local) return;
      calls
        .readAgent(agentId)
        .then((choice) => {
          if (request === choiceRequest) setHostChoice(choice);
        })
        .catch(failed);
    },
  );
  const browserProfileOptions = (): AgentBrowserProfileOptions | undefined => {
    const store = browserProfiles();
    const manage = props.onManageBrowserProfiles;
    const current = hostChoice();
    if (!store || !manage || (!props.localHost && !current)) return undefined;
    return {
      profiles: store.state.profiles,
      current,
      onChange: async (agentId, profile) => {
        const saved = await store.assign(agentId, profile);
        if (!props.localHost && agentId === props.agent.id) setHostChoice(saved);
      },
      onCreate: store.create,
      onManage: manage,
    };
  };
  const memoriesPort = createMemo(
    () =>
      props.adminCalls?.memories?.(props.agent.id, props.agent.name) ??
      agentMemoriesPort(props.agent.id, props.agent.name, props.memoryLimit ?? null),
  );
  /** A remote client shows Memories only where it has host calls for them, as the web client does. */
  const memoriesVisible = () => !props.remoteClient || Boolean(props.adminCalls?.memories);
  const legacyRoutinesPort = createMemo(() =>
    agentRoutinesPort(
      props.agent.id,
      props.localHost === true && agentAutomationAllowed(props.agent, props.agentDefaults ?? DEFAULT_AGENT_DEFAULTS),
      // Set only for the host on this computer, the one place the policy is kept.
      props.localHost === true,
      props.routines,
    ),
  );
  // This computer's checks also list the keys in Secrets, so a private variable can link to one,
  // as on the web and in the Marketplace.
  const localChecksApi = createMemo(() =>
    props.remoteClient || props.eventChecksAvailable === false
      ? undefined
      : {
          ...window.openbot.eventChecks,
          secrets: async () =>
            (await window.openbot.agent.workspaceSecrets()).secrets.map((secret) => `${secret.scope}/${secret.name}`),
        },
  );
  const checksApi = () => (props.remoteClient ? props.adminCalls?.eventChecks : localChecksApi());
  /** The templates of the host, so a setting that a template declares as a picker can be filled from a list. */
  const pickerSource = () =>
    props.remoteClient
      ? props.adminCalls?.eventCheckTemplates
      : props.eventChecksAvailable !== false
        ? window.openbot.eventCheckTemplates
        : undefined;
  const routinesVisible = () => !props.remoteClient || Boolean(props.adminCalls?.routines);
  /**
   * Whether a detail view is on screen. A detail whose capability is momentarily missing renders
   * nothing, so it must not hide the header and the settings under it.
   */
  const detailOpen = () =>
    draft.routines.open || (draft.files.open && Boolean(props.files)) || (draft.checks.open && Boolean(checksApi()));
  const routinesPort = createMemo(() => {
    if (props.adminCalls?.routines) return props.adminCalls.routines(props.agent.id);
    const eventApi = props.eventRoutines ?? props.adminCalls?.eventRoutines;
    return eventApi
      ? eventRoutinesPort({ kind: "agent", id: props.agent.id }, eventApi, legacyRoutinesPort())
      : legacyRoutinesPort();
  });
  const skillsMode = () => props.skillsMode ?? "mutable";
  const tableCalls = (): SharedTableCalls => props.adminCalls?.sharedTables ?? conversationPort().agent;
  const skillCalls = () =>
    props.adminCalls?.skills ?? agentSkillCalls(skillsMode() === "host" ? props.skillsServerId : undefined);
  const storage = createStorageUsage(() => {
    const files = props.files;
    return files ? { serverId: files.serverId, input: { scope: "agent", agentId: props.agent.id } } : null;
  });
  let lastSkillsMarketplaceOpen = untrack(() => props.skillsMarketplaceOpen === true);
  createEffect(
    () => panelWidth(),
    (width) => {
      props.onWidthChange(width);
    },
  );

  // An effect runs again for an equal value, and each activity of the agent gives a new agent
  // object. The memo keeps an open view, such as a routine edit, until the agent changes.
  const currentAgentId = createMemo(() => props.agent.id);
  createEffect(
    () => ({
      agentId: currentAgentId(),
      // Read here, not in the callback: a prop can be a compiled memo, and the callback has no owner.
      remoteClient: untrack(() => props.remoteClient === true),
      tablesVisible: untrack(() => props.tablesVisible !== false),
    }),
    ({ agentId, remoteClient, tablesVisible }) => {
      setDraft((state) => {
        state.tables.open = false;
        state.memories.open = false;
        state.routines.open = false;
        // An event check with unsaved changes stays open. Its editor asks to discard them, so a
        // change of agent does not drop what the person typed, private values included.
        if (!state.checks.unsaved) state.checks.open = false;
        state.files.open = false;
        state.skills.open = false;
        state.skills.reopenAfterMarketplace = false;
      });
      if (!remoteClient || tablesVisible) {
        void tableCalls()
          .listTables()
          .catch(() => [])
          .then((items) => {
            setDraft((state) => {
              state.tables.count = items.length;
            });
          });
      }
      void untrack(() => loadSkillsCount(agentId));
      const checks = checksApi();
      if (checks)
        void checks
          .list({ agentId })
          .then((items) =>
            setDraft((draft) => {
              draft.checks.count = items.length;
            }),
          )
          .catch(() => {});
      if (routinesVisible()) untrack(() => loadRoutinesCount(routinesPort()));
      if (memoriesVisible()) untrack(() => loadMemoriesCount(memoriesPort()));
    },
  );

  // The counts follow a memory or routine change, also one that the agent makes in a turn.
  createEffect(
    () => (props.remoteClient ? null : ([currentAgentId(), memoriesPort(), routinesPort()] as const)),
    (sources) => {
      if (!sources) return;
      const [, memories, routines] = sources;
      const stopMemories = memories.subscribe(() => loadMemoriesCount(memories));
      const stopRoutines = routines.subscribe(() => loadRoutinesCount(routines));
      return () => {
        stopMemories();
        stopRoutines();
      };
    },
  );

  function loadMemoriesCount(port: MemoriesPort): void {
    void port
      .list()
      .catch(() => [])
      .then((items) => {
        setDraft((state) => {
          state.memories.count = items.length;
        });
      });
  }

  function loadRoutinesCount(port: RoutinesPort): void {
    void port
      .list()
      .catch(() => [])
      .then((items) => {
        setDraft((state) => {
          state.routines.count = items.length;
        });
      });
  }

  // The count follows a skill change made anywhere, as the dialog does.
  createEffect(
    () => [props.agent.id, skillsMode(), skillCalls()] as const,
    ([agentId, mode, calls]) => {
      if (mode === "hidden" || !calls.onChanged) return;
      return calls.onChanged((changedId) => {
        if (changedId === agentId) void loadSkillsCount(agentId);
      });
    },
  );

  async function loadSkillsCount(agentId: string): Promise<void> {
    if (skillsMode() === "hidden") {
      setDraft((state) => {
        state.skills.count = 0;
      });
      return;
    }
    try {
      const items =
        skillsMode() === "readonly"
          ? await skillsPort().agent.listInstalledSkills(agentId)
          : await skillCalls().listInstalled(agentId);
      setDraft((state) => {
        state.skills.count = assignedSkillCount(items);
      });
    } catch {
      setDraft((state) => {
        state.skills.count = 0;
      });
    }
  }

  createEffect(
    () => ({
      open: props.skillsMarketplaceOpen === true,
      // Read here, not in the callback: the prop can be a compiled memo, and the callback has no owner.
      covered: untrack(() => props.workspaceCovered === true),
    }),
    ({ open, covered }) => {
      if (lastSkillsMarketplaceOpen && !open && untrack(() => draft.skills.reopenAfterMarketplace)) {
        // The Marketplace page can close for another page. The skills dialog then stays closed.
        setDraft((state) => {
          state.skills.reopenAfterMarketplace = false;
          state.skills.open = !covered;
        });
      }
      lastSkillsMarketplaceOpen = open;
    },
  );

  createEffect(
    () => ({ request: props.routineSelectionRequest, agentId: props.agent.id }),
    ({ request }) => {
      if (request) {
        setDraft((state) => {
          state.routines.open = true;
        });
      }
    },
  );

  // The request stays set after the dialog closes, and it is read again at each activity of the agent.
  // The memo opens the dialog again only for a new request.
  const skillSelectionRequest = createMemo(() => props.skillSelectionRequest);
  createEffect(skillSelectionRequest, (request) => {
    if (request)
      setDraft((state) => {
        state.skills.open = true;
      });
  });

  createEffect(
    () => ({ request: props.pageRequest, agentId: props.agent.id }),
    ({ request, agentId }) => {
      const page = request?.page;
      if (!request || !page || request.agentId !== agentId || request.nonce === lastHandledPageRequestNonce) return;
      lastHandledPageRequestNonce = request.nonce;
      setDraft((state) => {
        // A page that this host does not have opens nothing; the panel stays on its main view.
        if (page === "memories" && memoriesVisible()) state.memories.open = true;
        else if (page === "skills" && skillsMode() !== "hidden") state.skills.open = true;
        else if (page === "routines" && routinesVisible()) state.routines.open = true;
        else if (page === "eventChecks" && checksApi()) state.checks.open = true;
        else if (page === "files" && props.files) state.files.open = true;
      });
    },
  );

  return (
    <SharedAgentSettingsPanel
      {...props}
      browserProfiles={browserProfileOptions()}
      space={agentSpaceSetting(props.agent.id)}
      width={panelWidth()}
      onResize={setPanelWidth}
      onResizeEnd={saveSettingsPanelWidth}
      detailOpen={detailOpen()}
      identityRows={<AgentRoleRow agent={props.agent} onUpdateAgent={props.onUpdateAgent} />}
      whereRows={
        props.channelDefaults ? (
          <Show when={props.channelDefaults}>
            {(api) => <AgentChannelDefaults agentId={props.agent.id} api={api()} />}
          </Show>
        ) : undefined
      }
      modelRows={<AgentModelPolicyRow agent={props.agent} onUpdateAgent={props.onUpdateAgent} />}
      modelGroups={
        <Show when={sessionSettings()}>
          {(api) => (
            <AgentSessionSettings
              agentId={props.agent.id}
              providerIdentity={`${props.runtimeSettings.provider}:${props.runtimeSettings.model}`}
              api={api()}
            />
          )}
        </Show>
      }
      toolRows={
        <>
          <Show when={skillsMode() !== "hidden"}>
            <SettingsLinkRow
              label={t("agentSettings.links.skills")}
              value={t("agentSettings.links.skillsCount", { count: draft.skills.count })}
              onClick={() =>
                setDraft((state) => {
                  state.skills.open = true;
                })
              }
            />
          </Show>
          <Show when={props.files}>
            <SettingsLinkRow
              label={t("agentSettings.links.files")}
              value={storage.state.usage ? agentFilesLinkValue(storage.state.usage.breakdown) : undefined}
              onClick={() =>
                setDraft((state) => {
                  state.files.open = true;
                })
              }
            />
          </Show>
          <Show when={props.tablesVisible !== false}>
            <SettingsLinkRow
              label={t("agentSettings.links.tables")}
              value={t("agentSettings.links.tablesCount", { count: draft.tables.count })}
              onClick={() =>
                setDraft((state) => {
                  state.tables.open = true;
                })
              }
            />
          </Show>
          <Show when={routinesVisible()}>
            <SettingsLinkRow
              label={t("agentSettings.links.routines")}
              value={t("agentSettings.links.routinesCount", { count: draft.routines.count })}
              onClick={() =>
                setDraft((state) => {
                  state.routines.open = true;
                })
              }
            />
          </Show>
          <Show when={checksApi()}>
            <SettingsLinkRow
              label={t("agentSettings.links.eventChecks")}
              value={t("agentSettings.links.eventChecksCount", { count: draft.checks.count })}
              onClick={() =>
                setDraft((state) => {
                  state.checks.open = true;
                })
              }
            />
          </Show>
          <Show when={!props.remoteClient && props.onOpenUsage}>
            <SettingsLinkRow
              label={t("agentSettings.links.usage")}
              onClick={(trigger) => props.onOpenUsage?.(trigger)}
            />
          </Show>
          <Show when={props.onPublish}>
            <SettingsLinkRow label={t("conversation.header.publish")} onClick={() => props.onPublish?.()} />
          </Show>
        </>
      }
      stateRows={
        <Show when={props.efficiency}>{(calls) => <AgentSleepRow agent={props.agent} calls={calls()} />}</Show>
      }
      sections={
        <>
          <Show when={props.trust}>
            {(trust) => (
              <AgentTrustSection
                agent={props.agent}
                calls={trust().calls}
                owner={trust().owner}
                agents={props.agents ?? []}
              />
            )}
          </Show>
          <Show when={props.media}>
            {(media) => <AgentMediaAllowanceSection agent={props.agent} calls={media().calls} owner={media().owner} />}
          </Show>
          <Show when={props.efficiency}>
            {(calls) => <AgentReviewSection agentId={props.agent.id} calls={calls()} />}
          </Show>
          <AgentMemorySection
            agentId={props.agent.id}
            calls={props.efficiency}
            memories={
              memoriesVisible()
                ? {
                    count: draft.memories.count,
                    open: () =>
                      setDraft((state) => {
                        state.memories.open = true;
                      }),
                  }
                : undefined
            }
          />
          <Show when={props.efficiency}>
            {(calls) => (
              <AgentSettingsHistorySection
                agentId={props.agent.id}
                calls={calls()}
                agentName={(agentId) => props.agents?.find((agent) => agent.id === agentId)?.name ?? agentId}
              />
            )}
          </Show>
        </>
      }
    >
      <Show when={draft.files.open && props.files}>
        {(files) => (
          <AgentFilesSettings
            {...files()}
            agentName={props.agent.name}
            storage={storage}
            onBack={() =>
              setDraft((state) => {
                state.files.open = false;
              })
            }
            onClose={props.onClose}
          />
        )}
      </Show>
      <Show when={draft.checks.open && checksApi()}>
        {(api) => (
          <div class="agent-routines-overlay">
            <EventChecksSettings
              api={api()}
              pickers={pickerSource()}
              apiProgramsAvailable={
                props.remoteClient ? Boolean(api().environment) : (props.apiEventChecksAvailable ?? true)
              }
              deliveryAvailable={
                props.remoteClient
                  ? props.adminCalls?.eventChecks?.deliverySettings === true
                  : (props.eventCheckDeliveryAvailable ?? true)
              }
              agentId={props.agent.id}
              onCountChange={(count) =>
                setDraft((draft) => {
                  draft.checks.count = count;
                })
              }
              onUnsavedChange={(unsaved) =>
                setDraft((draft) => {
                  draft.checks.unsaved = unsaved;
                })
              }
              // The web page can be closed with the editor open. A desktop window closes without a prompt.
              warnOnPageClose={props.remoteClient === true}
              onBack={() =>
                setDraft((draft) => {
                  draft.checks.open = false;
                })
              }
              onClose={props.onClose}
            />
          </div>
        )}
      </Show>
      <Show when={draft.routines.open}>
        <div class="agent-routines-overlay">
          <AgentRoutinesSettings
            port={routinesPort()}
            onCountChange={(count) =>
              setDraft((state) => {
                state.routines.count = count;
              })
            }
            onBack={() =>
              setDraft((state) => {
                state.routines.open = false;
              })
            }
            onClose={props.onClose}
            selectionRequest={props.routineSelectionRequest}
            onSelectionRequestHandled={props.onRoutineSelectionRequestHandled}
            onOpenRun={props.onOpenRoutineRun}
          />
        </div>
      </Show>
      <Show when={props.tablesVisible !== false}>
        <SharedTablesModal
          agents={props.agents ?? []}
          calls={props.adminCalls?.sharedTables}
          open={draft.tables.open}
          onOpenChange={(open) =>
            setDraft((state) => {
              state.tables.open = open;
            })
          }
          onCountChange={(count) =>
            setDraft((state) => {
              state.tables.count = count;
            })
          }
        />
      </Show>
      <AgentMemoriesModal
        port={memoriesPort()}
        open={draft.memories.open}
        onOpenChange={(open) =>
          setDraft((state) => {
            state.memories.open = open;
          })
        }
        onCountChange={(count) =>
          setDraft((state) => {
            state.memories.count = count;
          })
        }
      />
      <Show when={skillsMode() !== "hidden"}>
        <AgentSkillsModal
          selectionRequest={props.skillSelectionRequest}
          agentId={props.agent.id}
          agentName={props.agent.name}
          open={draft.skills.open}
          skillsMode={skillsMode()}
          serverId={props.skillsServerId}
          calls={props.adminCalls?.skills}
          catalog={props.remoteClient ? null : undefined}
          onCreateSkill={props.onCreateSkill}
          onTrySkill={props.onTrySkill}
          onOpenUrl={props.onOpenUrl}
          previewWorkspaceFile={props.previewWorkspaceFile}
          onAddFromMarketplace={
            props.onAddFromMarketplace
              ? (agentId) => {
                  setDraft((state) => {
                    state.skills.reopenAfterMarketplace = true;
                    state.skills.open = false;
                  });
                  props.onAddFromMarketplace?.(agentId);
                }
              : undefined
          }
          onOpenChange={(open) =>
            setDraft((state) => {
              state.skills.open = open;
            })
          }
          onCountChange={(count) =>
            setDraft((state) => {
              state.skills.count = count;
            })
          }
        />
      </Show>
    </SharedAgentSettingsPanel>
  );
}

import {
  type AgentCapability,
  type AgentTrustSettings,
  type ApprovalMode,
  type Approver,
  type ApproverVisibility,
  CAPABILITY_TYPES,
  type CapabilityType,
  defaultApprovalPolicy,
  normalizeCapability,
  normalizeDomain,
  type ProposalStatus,
  type UntrustedAgentsView,
} from "@openbot/contracts/untrusted-agents";
import type { AppTextKey } from "@openbot/i18n";
import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsGroup,
  SettingsHelp,
  SettingsRow,
  SettingsSection,
  Switch,
  Textarea,
} from "@openbot/ui";
import type { AgentProfile } from "@openbot/ui/data";
import { SettingsSaveBar } from "@openbot/ui/features/settings/SettingsDialogShell";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import type { UntrustedCalls } from "./untrusted-port";

const TYPE_TEXT = {
  "meta.comments.read": "agentSettings.trust.type.metaCommentsRead",
  "meta.comments.reply": "agentSettings.trust.type.metaCommentsReply",
  "agent.message": "agentSettings.trust.type.agentMessage",
  "web.read": "agentSettings.trust.type.webRead",
} as const satisfies Record<CapabilityType, AppTextKey>;

const MODE_TEXT = {
  auto: "agentSettings.trust.mode.auto",
  review: "agentSettings.trust.mode.review",
  "owner-final": "agentSettings.trust.mode.ownerFinal",
} as const satisfies Record<ApprovalMode, AppTextKey>;

const VISIBILITY_TEXT = {
  blind: "agentSettings.trust.visibility.blind",
  context: "agentSettings.trust.visibility.context",
} as const satisfies Record<ApproverVisibility, AppTextKey>;

const STATUS_TEXT = {
  "waiting-agent": "agentSettings.trust.status.waitingAgent",
  "waiting-owner": "agentSettings.trust.status.waitingOwner",
  sent: "agentSettings.trust.status.sent",
  declined: "agentSettings.trust.status.declined",
  expired: "agentSettings.trust.status.expired",
  failed: "agentSettings.trust.status.failed",
} as const satisfies Record<ProposalStatus, AppTextKey>;

const EVERY_MINUTES = [5, 10, 15, 30, 60] as const;
const EXPIRES_HOURS = [6, 24, 72, 168] as const;
const PER_HOUR_OPTIONS: number[] = [10, 30, 60, 120, 300];

/**
 * A list of websites, one per line, edited as text. The lines stay as typed (an empty or half-typed
 * line included), so the box never jumps; the host keeps only valid domains when it saves.
 */
function DomainField(props: {
  label: string;
  description: string;
  help?: string;
  domains: readonly string[];
  locked: boolean;
  onChange: (domains: string[]) => void;
}) {
  return (
    <SettingsRow layout="stack" label={props.label} description={props.description} help={props.help}>
      <Textarea
        aria-label={props.label}
        rows={3}
        value={props.domains.join("\n")}
        readonly={props.locked}
        onValueChange={(value) => props.onChange(value.split("\n"))}
      />
    </SettingsRow>
  );
}

/** The websites and targets as the host keeps them: valid domains and non-empty targets without blank lines. */
function withCleanDomains(settings: AgentTrustSettings): AgentTrustSettings {
  const clean = (domains: readonly string[] | undefined) =>
    domains ? [...new Set(domains.flatMap((entry) => normalizeDomain(entry) ?? []))] : undefined;
  return {
    ...settings,
    capabilities: settings.capabilities.map((capability) => {
      if (capability.type === "meta.comments.read") {
        const { targets, ...config } = capability.config;
        const cleaned = targets
          ?.flatMap((entry) => entry.split(/[\s,]+/u))
          .map((entry) => entry.trim())
          .filter(Boolean);
        return {
          ...capability,
          config: {
            ...config,
            ...(cleaned?.length ? { targets: cleaned } : {}),
          },
        };
      }
      if (capability.type !== "web.read") return capability;
      const { allowDomains, denyDomains, ...config } = capability.config;
      const allow = clean(allowDomains);
      const deny = clean(denyDomains);
      return {
        ...capability,
        config: {
          ...config,
          ...(allow?.length ? { allowDomains: allow } : {}),
          ...(deny?.length ? { denyDomains: deny } : {}),
        },
      };
    }),
  };
}

function newCapability(type: CapabilityType, existing: readonly AgentCapability[]): AgentCapability {
  let index = existing.length + 1;
  while (existing.some((capability) => capability.id === `task-${index}`)) index += 1;
  return (
    normalizeCapability({
      id: `task-${index}`,
      type,
      enabled: true,
      config: {},
      policy: defaultApprovalPolicy(type),
    }) ?? {
      id: `task-${index}`,
      type,
      enabled: true,
      config: {},
      policy: defaultApprovalPolicy(type),
    }
  );
}

function same(left: AgentTrustSettings | null, right: AgentTrustSettings | null): boolean {
  if (!left || !right) return left === right;
  const strip = ({ updatedAt: _updated, restrictedBy: _restrictedBy, ...rest }: AgentTrustSettings) => rest;
  return JSON.stringify(strip(left)) === JSON.stringify(strip(right));
}

/**
 * The Trust and access section of an agent's settings: the restricted access switch (it saves at
 * once), and for a restricted agent its fact sheet, its tasks with their scope and approval, and its
 * recent drafts (these save with the save bar). Owners and admins see it; only the owner changes it.
 * The host enforces every limit; this only edits the settings.
 */
export function AgentTrustSection(props: {
  agent: AgentProfile;
  calls: UntrustedCalls;
  owner: boolean;
  agents: readonly AgentProfile[];
}) {
  const { t, errorMessage } = useText();
  const [view, setView] = createSignal<UntrustedAgentsView | null>(null);
  const [draft, setDraft] = createSignal<AgentTrustSettings | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  let generation = 0;
  onCleanup(() => {
    generation += 1;
  });

  createEffect(
    () => [props.agent.id, props.calls] as const,
    ([agentId, calls]) => {
      const current = ++generation;
      setView(null);
      setDraft(null);
      setError(null);
      setSaving(false);
      calls.get(agentId).then(
        (loaded) => {
          if (generation !== current) return;
          setView(loaded);
          setDraft(structuredClone(loaded.settings));
        },
        (failure: unknown) => {
          if (generation === current) setError(errorMessage(failure, t("agentSettings.trust.loadFailed")));
        },
      );
    },
  );

  const dirty = () => !same(view()?.settings ?? null, draft());
  const restricted = () => draft()?.mode === "untrusted";
  const locked = () => !props.owner || saving();
  const otherAgents = () => props.agents.filter((agent) => agent.id !== props.agent.id);

  function change(update: (settings: AgentTrustSettings) => AgentTrustSettings): void {
    const current = draft();
    if (current) setDraft(update(structuredClone(current)));
  }

  function changeCapability(id: string, update: (capability: AgentCapability) => AgentCapability): void {
    change((settings) => ({
      ...settings,
      capabilities: settings.capabilities.map((capability) => (capability.id === id ? update(capability) : capability)),
    }));
  }

  async function save(settings: AgentTrustSettings | null): Promise<UntrustedAgentsView | null> {
    if (!settings) return null;
    const active = generation;
    setSaving(true);
    setError(null);
    try {
      const saved = await props.calls.save(withCleanDomains(settings));
      if (generation !== active) return null;
      setView(saved);
      setDraft(structuredClone(saved.settings));
      return saved;
    } catch (failure) {
      if (generation === active) setError(errorMessage(failure, t("agentSettings.trust.saveFailed")));
      return null;
    } finally {
      if (generation === active) setSaving(false);
    }
  }

  /** The switch saves at once, with the saved sheet and tasks: unsaved edits stay a draft. */
  async function setRestricted(on: boolean): Promise<void> {
    const saved = view()?.settings;
    if (!saved) return;
    const active = generation;
    const pending = draft();
    const result = await save({ ...saved, mode: on ? "untrusted" : "trusted" });
    if (generation !== active || !result || !pending) return;
    const nextDraft: AgentTrustSettings = {
      ...pending,
      mode: result.settings.mode,
      ...(result.settings.restrictedBy ? { restrictedBy: result.settings.restrictedBy } : {}),
    };
    if (!result.settings.restrictedBy) delete nextDraft.restrictedBy;
    setDraft(nextDraft);
  }

  const agentName = (id: string) => props.agents.find((agent) => agent.id === id)?.name ?? id;

  return (
    <SettingsSection title={t("agentSettings.trust.title")} description={t("agentSettings.trust.description")}>
      <SettingsGroup label={t("agentSettings.trust.title")}>
        <SettingsRow
          layout="inline"
          controlId="agent-settings-restricted"
          label={t("agentSettings.trust.restricted")}
          description={t("agentSettings.trust.restrictedHint")}
          help={
            <>
              <Show when={!props.owner}>
                <span>{t("agentSettings.trust.ownerOnly")}</span>
              </Show>
              <Show when={view() && !view()?.available}>
                <span>{t("agentSettings.trust.unavailable")}</span>
              </Show>
              <Show when={view()?.settings.mode === "untrusted" ? view()?.settings.restrictedBy : undefined}>
                {(by) => (
                  <span>
                    {t("agentSettings.trust.restrictedBy", {
                      name: agentName(by().agentId) === by().agentId ? by().name : agentName(by().agentId),
                      date: new Date(by().at).toLocaleDateString(),
                    })}
                  </span>
                )}
              </Show>
              <Show when={error()}>
                {(message) => (
                  <span class="agent-settings-save-error" role="alert">
                    {message()}
                  </span>
                )}
              </Show>
            </>
          }
        >
          <Switch
            id="agent-settings-restricted"
            aria-label={t("agentSettings.trust.restricted")}
            checked={view()?.settings.mode === "untrusted"}
            disabled={locked() || view() === null}
            onChange={(on) => void setRestricted(on)}
          />
        </SettingsRow>
      </SettingsGroup>

      <Show when={restricted() && draft()}>
        {(settings) => (
          <>
            <SettingsGroup title={t("agentSettings.trust.sheet")} description={t("agentSettings.trust.sheetHint")}>
              <div class="agent-trust-sheet">
                <Textarea
                  aria-label={t("agentSettings.trust.sheet")}
                  rows={10}
                  maxlength={20_000}
                  value={settings().sheet}
                  placeholder={t("agentSettings.trust.sheetPlaceholder")}
                  readonly={locked()}
                  onValueChange={(value) => change((current) => ({ ...current, sheet: value }))}
                />
              </div>
            </SettingsGroup>

            <SettingsGroup title={t("agentSettings.trust.tasks")} description={t("agentSettings.trust.tasksHint")}>
              <Show when={settings().capabilities.length === 0}>
                <SettingsRow label={t("agentSettings.trust.noTasks")} />
              </Show>
              {/* By position: an edit keeps the task editor, so a box keeps its focus and its text. */}
              <For each={settings().capabilities} keyed={false}>
                {(capability) => (
                  <TaskEditor
                    capability={capability()}
                    locked={locked()}
                    agents={otherAgents()}
                    agentName={agentName}
                    problem={view()?.notices?.find((notice) => notice.capabilityId === capability().id)?.problem}
                    onChange={(update) => changeCapability(capability().id, update)}
                    onRemove={() =>
                      change((current) => ({
                        ...current,
                        capabilities: current.capabilities.filter((entry) => entry.id !== capability().id),
                      }))
                    }
                  />
                )}
              </For>
              <Show when={props.owner}>
                <SettingsRow label={t("agentSettings.trust.addTask")}>
                  <Select<CapabilityType>
                    options={[...CAPABILITY_TYPES]}
                    value={null}
                    placeholder={t("agentSettings.trust.addTask")}
                    disabled={locked()}
                    onChange={(type) => {
                      if (!type) return;
                      change((current) => ({
                        ...current,
                        capabilities: [...current.capabilities, newCapability(type, current.capabilities)],
                      }));
                    }}
                    itemComponent={(item) => (
                      <SelectItem item={item.item}>{t(TYPE_TEXT[item.item.rawValue])}</SelectItem>
                    )}
                  >
                    <SelectTrigger aria-label={t("agentSettings.trust.addTask")}>
                      <SelectValue<CapabilityType>>{() => t("agentSettings.trust.addTask")}</SelectValue>
                    </SelectTrigger>
                    <SelectContent />
                  </Select>
                </SettingsRow>
              </Show>
            </SettingsGroup>

            <SettingsGroup title={t("agentSettings.trust.recent")}>
              <Show
                when={(view()?.proposals.length ?? 0) > 0}
                fallback={<SettingsRow label={t("agentSettings.trust.noRecent")} />}
              >
                <For each={view()?.proposals.slice(0, 10) ?? []}>
                  {(proposal) => (
                    <SettingsRow layout="stack" label={t(STATUS_TEXT[proposal.status])} description={proposal.text} />
                  )}
                </For>
              </Show>
            </SettingsGroup>
          </>
        )}
      </Show>

      <Show when={props.owner && dirty() && restricted()}>
        <SettingsSaveBar
          label={t("agentSettings.trust.saveLabel")}
          saving={saving()}
          failed={error() !== null}
          message={error() ?? undefined}
          onReset={() => setDraft(structuredClone(view()?.settings ?? null))}
          onSave={() => void save(draft())}
        />
      </Show>
    </SettingsSection>
  );
}

function TaskEditor(props: {
  capability: AgentCapability;
  locked: boolean;
  agents: readonly AgentProfile[];
  agentName: (id: string) => string;
  problem: "meta-permission" | "meta-failed" | undefined;
  onChange: (update: (capability: AgentCapability) => AgentCapability) => void;
  onRemove: () => void;
}) {
  const { t } = useText();
  const id = () => `agent-trust-${props.capability.id}`;
  const policy = () => props.capability.policy;
  const setPolicy = (update: Partial<AgentCapability["policy"]>) =>
    props.onChange((capability) => ({ ...capability, policy: { ...capability.policy, ...update } }));
  const approverIds = () =>
    policy().approvers.flatMap((approver) => (approver.kind === "agent" ? [approver.agentId] : []));
  const addable = () => props.agents.filter((agent) => !approverIds().includes(agent.id));
  const approverLabel = (approver: Approver) =>
    approver.kind === "owner" ? t("agentSettings.trust.owner") : props.agentName(approver.agentId);

  return (
    <div class="agent-trust-task">
      <SettingsRow
        layout="inline"
        controlId={`${id()}-on`}
        label={t(TYPE_TEXT[props.capability.type])}
        help={
          <Show when={props.problem}>
            {(problem) => (
              <span class="agent-settings-save-error" role="alert">
                {problem() === "meta-permission"
                  ? t("agentSettings.trust.problem.metaPermission")
                  : t("agentSettings.trust.problem.metaFailed")}
              </span>
            )}
          </Show>
        }
      >
        <Switch
          id={`${id()}-on`}
          aria-label={t("agentSettings.trust.taskOn")}
          checked={props.capability.enabled}
          disabled={props.locked}
          onChange={(enabled) => props.onChange((capability) => ({ ...capability, enabled }))}
        />
      </SettingsRow>

      <Show when={props.capability.type === "meta.comments.read"}>
        <SettingsRow
          layout="stack"
          label={t("agentSettings.trust.targets")}
          description={t("agentSettings.trust.targetsHint")}
        >
          <Textarea
            aria-label={t("agentSettings.trust.targets")}
            rows={4}
            value={(props.capability.config.targets ?? []).join("\n")}
            readonly={props.locked}
            onValueChange={(value) =>
              props.onChange((capability) => ({
                ...capability,
                config: {
                  ...capability.config,
                  targets: value.split("\n"),
                },
              }))
            }
          />
        </SettingsRow>
        <SettingsRow label={t("agentSettings.trust.every")}>
          <Select<number>
            options={[...EVERY_MINUTES]}
            value={props.capability.everyMinutes ?? 10}
            disabled={props.locked}
            onChange={(minutes) => {
              if (minutes !== null && minutes !== (props.capability.everyMinutes ?? 10))
                props.onChange((capability) => ({ ...capability, everyMinutes: minutes }));
            }}
            itemComponent={(item) => (
              <SelectItem item={item.item}>
                {t("agentSettings.trust.everyMinutes", { count: item.item.rawValue })}
              </SelectItem>
            )}
          >
            <SelectTrigger aria-label={t("agentSettings.trust.every")}>
              <SelectValue<number>>
                {(selected) =>
                  t("agentSettings.trust.everyMinutes", {
                    count: selected.selectedOption() ?? props.capability.everyMinutes ?? 10,
                  })
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
        </SettingsRow>
      </Show>

      <Show when={props.capability.type === "agent.message"}>
        <SettingsRow layout="stack" label={t("agentSettings.trust.agents")}>
          <div class="agent-trust-chips">
            <For each={props.agents}>
              {(agent) => {
                const chosen = () => (props.capability.config.agentIds ?? []).includes(agent.id);
                return (
                  <Button
                    size="sm"
                    variant={chosen() ? "default" : "outline"}
                    aria-pressed={chosen() ? "true" : "false"}
                    disabled={props.locked}
                    onClick={() =>
                      props.onChange((capability) => {
                        const ids = capability.config.agentIds ?? [];
                        return {
                          ...capability,
                          config: {
                            ...capability.config,
                            agentIds: ids.includes(agent.id)
                              ? ids.filter((entry) => entry !== agent.id)
                              : [...ids, agent.id],
                          },
                        };
                      })
                    }
                  >
                    {agent.name}
                  </Button>
                );
              }}
            </For>
          </div>
        </SettingsRow>
      </Show>

      <Show when={props.capability.type === "web.read"}>
        <DomainField
          label={t("agentSettings.trust.allowDomains")}
          description={t("agentSettings.trust.allowDomainsHint")}
          help={t("agentSettings.trust.webReadHint")}
          domains={props.capability.config.allowDomains ?? []}
          locked={props.locked}
          onChange={(allowDomains) =>
            props.onChange((capability) => ({ ...capability, config: { ...capability.config, allowDomains } }))
          }
        />
        <DomainField
          label={t("agentSettings.trust.denyDomains")}
          description={t("agentSettings.trust.denyDomainsHint")}
          domains={props.capability.config.denyDomains ?? []}
          locked={props.locked}
          onChange={(denyDomains) =>
            props.onChange((capability) => ({ ...capability, config: { ...capability.config, denyDomains } }))
          }
        />
        <SettingsRow label={t("agentSettings.trust.perHour")}>
          <Select<number>
            options={PER_HOUR_OPTIONS}
            value={props.capability.config.perHour ?? 60}
            disabled={props.locked}
            onChange={(perHour) => {
              if (perHour !== null && perHour !== (props.capability.config.perHour ?? 60))
                props.onChange((capability) => ({ ...capability, config: { ...capability.config, perHour } }));
            }}
            itemComponent={(item) => (
              <SelectItem item={item.item}>
                {t("agentSettings.trust.perHourCount", { count: item.item.rawValue })}
              </SelectItem>
            )}
          >
            <SelectTrigger aria-label={t("agentSettings.trust.perHour")}>
              <SelectValue<number>>
                {(selected) =>
                  t("agentSettings.trust.perHourCount", {
                    count: selected.selectedOption() ?? props.capability.config.perHour ?? 60,
                  })
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
        </SettingsRow>
      </Show>

      <SettingsRow label={t("agentSettings.trust.approval")}>
        <Select<ApprovalMode>
          options={["review", "owner-final", "auto"]}
          value={policy().mode}
          disabled={props.locked}
          onChange={(mode) => {
            if (mode && mode !== policy().mode) setPolicy({ mode });
          }}
          itemComponent={(item) => <SelectItem item={item.item}>{t(MODE_TEXT[item.item.rawValue])}</SelectItem>}
        >
          <SelectTrigger aria-label={t("agentSettings.trust.approval")}>
            <SelectValue<ApprovalMode>>
              {(selected) => t(MODE_TEXT[selected.selectedOption() ?? policy().mode])}
            </SelectValue>
          </SelectTrigger>
          <SelectContent />
        </Select>
      </SettingsRow>

      <Show when={policy().mode !== "auto"}>
        <SettingsRow
          layout="stack"
          label={t("agentSettings.trust.approvers")}
          description={t("agentSettings.trust.approversHint")}
          help={t("agentSettings.trust.approverOnlyRestricted")}
        >
          <div class="agent-trust-chips">
            <For each={policy().approvers}>
              {(approver, index) => (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={props.locked}
                  aria-label={t("agentSettings.trust.removeApprover", { name: approverLabel(approver) })}
                  onClick={() => setPolicy({ approvers: policy().approvers.filter((_entry, at) => at !== index()) })}
                >
                  {`${index() + 1}. ${approverLabel(approver)} ×`}
                </Button>
              )}
            </For>
            <Show
              when={
                !props.locked && (addable().length > 0 || !policy().approvers.some((entry) => entry.kind === "owner"))
              }
            >
              <Select<string>
                options={[
                  ...(policy().approvers.some((entry) => entry.kind === "owner") ? [] : ["owner"]),
                  ...addable().map((agent) => agent.id),
                ]}
                value={null}
                placeholder={t("agentSettings.trust.addApprover")}
                onChange={(choice) => {
                  if (!choice) return;
                  const next: Approver = choice === "owner" ? { kind: "owner" } : { kind: "agent", agentId: choice };
                  setPolicy({ approvers: [...policy().approvers, next] });
                }}
                itemComponent={(item) => (
                  <SelectItem item={item.item}>
                    {item.item.rawValue === "owner"
                      ? t("agentSettings.trust.owner")
                      : props.agentName(item.item.rawValue)}
                  </SelectItem>
                )}
              >
                <SelectTrigger aria-label={t("agentSettings.trust.addApprover")}>
                  <SelectValue<string>>{() => t("agentSettings.trust.addApprover")}</SelectValue>
                </SelectTrigger>
                <SelectContent />
              </Select>
            </Show>
          </div>
        </SettingsRow>
        <SettingsRow layout="stack" label={t("agentSettings.trust.visibility")}>
          <Select<ApproverVisibility>
            options={["blind", "context"]}
            value={policy().visibility}
            disabled={props.locked}
            onChange={(visibility) => {
              if (visibility && visibility !== policy().visibility) setPolicy({ visibility });
            }}
            itemComponent={(item) => <SelectItem item={item.item}>{t(VISIBILITY_TEXT[item.item.rawValue])}</SelectItem>}
          >
            <SelectTrigger aria-label={t("agentSettings.trust.visibility")}>
              <SelectValue<ApproverVisibility>>
                {(selected) => t(VISIBILITY_TEXT[selected.selectedOption() ?? policy().visibility])}
              </SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
        </SettingsRow>
        <SettingsRow label={t("agentSettings.trust.expires")}>
          <Select<number>
            options={[...EXPIRES_HOURS]}
            value={policy().expiresHours}
            disabled={props.locked}
            onChange={(hours) => {
              if (hours !== null && hours !== policy().expiresHours) setPolicy({ expiresHours: hours });
            }}
            itemComponent={(item) => (
              <SelectItem item={item.item}>
                {t("agentSettings.trust.expiresHours", { count: item.item.rawValue })}
              </SelectItem>
            )}
          >
            <SelectTrigger aria-label={t("agentSettings.trust.expires")}>
              <SelectValue<number>>
                {(selected) =>
                  t("agentSettings.trust.expiresHours", { count: selected.selectedOption() ?? policy().expiresHours })
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
        </SettingsRow>
      </Show>

      <Show when={!props.locked}>
        <SettingsHelp>
          <Button size="sm" variant="ghost" onClick={() => props.onRemove()}>
            {t("agentSettings.trust.removeTask")}
          </Button>
        </SettingsHelp>
      </Show>
    </div>
  );
}

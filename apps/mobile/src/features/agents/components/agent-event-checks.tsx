import { Host, Switch } from "@expo/ui";
import type { EventCheckTemplate } from "@openbot/contracts/event-check-templates";
import {
  EVENT_CHECK_DEFAULT_INTERVAL_SECONDS,
  EVENT_CHECK_ITEM_FILTER_LIMIT,
  type EventCheck,
  type EventCheckDelivery,
  type EventCheckExecution,
  type EventCheckSchedule,
} from "@openbot/contracts/event-checks";
import {
  type EventFilterDraft,
  eventFilterDraft,
  eventFilterPointerValid,
  eventFiltersFromDrafts,
} from "@openbot/contracts/event-filter-value";
import type { EventFilter } from "@openbot/contracts/ipc-events";
import {
  EVENT_CHECK_API_CAPABILITY,
  EVENT_CHECK_DELIVERY_CAPABILITY,
} from "@openbot/contracts/team-protocol/event-check-api-v1";
import { EVENT_CHECK_TEMPLATES_CAPABILITY } from "@openbot/contracts/team-protocol/event-check-templates-v1";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { eventCheckTemplatesApi } from "@openbot/team-client/event-check-templates-api";
import { eventChecksApi } from "@openbot/team-client/event-checks-api";
import { type QueryKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import Plus from "lucide-react-native/icons/plus";
import X from "lucide-react-native/icons/x";
import { useMemo, useState } from "react";
import { Alert, Modal, ScrollView, View } from "react-native";
import { useCSSVariable, useUniwind } from "uniwind";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker, SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { type MobileAgent, useMobileWorkspace } from "@/features/workspace/context/mobile-workspace-context";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { haptics } from "@/shared/lib/haptics";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

const STATUS_TEXT = {
  baseline: "mobile.agent.eventCheck.status.baseline",
  unchanged: "mobile.agent.eventCheck.status.unchanged",
  triggered: "mobile.agent.eventCheck.status.triggered",
  error: "mobile.agent.eventCheck.status.error",
  cancelled: "mobile.agent.eventCheck.status.cancelled",
} as const satisfies Record<EventCheckExecution["status"], MobileTextKey>;

const DIGEST_CHOICES = [0, 300, 900, 1800, 3600, 14400] as const;

function scheduleToSeconds(schedule: EventCheckSchedule): number | null {
  if (schedule.kind !== "interval") return null;
  if (schedule.unit === "seconds") return schedule.amount;
  if (schedule.unit === "minutes") return schedule.amount * 60;
  if (schedule.unit === "hours") return schedule.amount * 3600;
  return schedule.amount * 86400;
}

function formatFiltersText(filters: readonly EventFilter[]): string {
  return filters
    .map((filter) => {
      const draft = eventFilterDraft(filter);
      return `${draft.pointer}=${draft.value}`;
    })
    .join("\n");
}

function parseFiltersText(text: string): { ok: true; filters: EventFilter[] } | { ok: false } {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > EVENT_CHECK_ITEM_FILTER_LIMIT) return { ok: false };
  const drafts: EventFilterDraft[] = [];
  for (const line of lines) {
    const eq = line.indexOf("=");
    if (eq <= 0) return { ok: false };
    const pointer = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (!pointer.startsWith("/") || !eventFilterPointerValid(pointer)) return { ok: false };
    drafts.push({ pointer, value });
  }
  return { ok: true, filters: eventFiltersFromDrafts(drafts) };
}

/**
 * Agent info > Event checks. An owner or admin pauses, edits, deletes, runs a check now,
 * and installs new event checks from host templates.
 */
export function AgentEventChecks({
  agent,
  checks,
  queryKey,
}: {
  agent: MobileAgent;
  checks: EventCheck[];
  /** The query that holds `checks`. A saved change is written to it, so the list shows the host result. */
  queryKey: QueryKey;
}) {
  const { t, format, sourceText } = useText();
  const { theme } = useUniwind();
  const accent = String(useCSSVariable("--openbot-accent"));
  const workspace = useMobileWorkspace();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [editingCheck, setEditingCheck] = useState<EventCheck | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);

  const apiSupported = workspace.hasServerCapability(agent.serverId, EVENT_CHECK_API_CAPABILITY);
  const deliverySupported = workspace.hasServerCapability(agent.serverId, EVENT_CHECK_DELIVERY_CAPABILITY);
  const templatesSupported = workspace.hasServerCapability(agent.serverId, EVENT_CHECK_TEMPLATES_CAPABILITY);

  const checksApi = useMemo(
    () =>
      eventChecksApi(
        workspace.teamApi(agent.serverId),
        () => apiSupported,
        () => deliverySupported,
      ),
    [workspace, agent.serverId, apiSupported, deliverySupported],
  );
  const templatesApi = useMemo(
    () => eventCheckTemplatesApi(workspace.teamApi(agent.serverId)),
    [workspace, agent.serverId],
  );

  function replace(next: EventCheck) {
    queryClient.setQueryData<EventCheck[] | undefined>(queryKey, (list) =>
      list?.map((item) => (item.id === next.id ? next : item)),
    );
  }

  function removeFromCache(id: string) {
    queryClient.setQueryData<EventCheck[] | undefined>(queryKey, (list) => list?.filter((item) => item.id !== id));
  }

  function run(check: EventCheck, send: () => Promise<void>, failure: string, onFailure?: () => void) {
    setError(null);
    setBusy((current) => new Set(current).add(check.id));
    send()
      .then(() => void haptics.notification("success"))
      .catch((cause: unknown) => {
        void haptics.notification("error");
        onFailure?.();
        setError(currentText().errorMessage(cause, failure));
      })
      .finally(() =>
        setBusy((current) => {
          const next = new Set(current);
          next.delete(check.id);
          return next;
        }),
      );
  }

  function setActive(check: EventCheck, active: boolean) {
    void haptics.selection();
    // The switch moves at once. A read that started earlier must not put the old state back.
    void queryClient.cancelQueries({ queryKey, exact: true });
    replace({ ...check, active });
    run(
      check,
      async () => {
        const saved = await workspace.setEventCheckActive(check, active, agent.serverId);
        // The save answer has no health, so the row keeps the one it had.
        replace({ ...saved, ...(check.health ? { health: check.health } : {}) });
      },
      currentText().t("mobile.agent.eventCheck.toggleFailed", { name: check.name }),
      () => replace(check),
    );
  }

  function checkNow(check: EventCheck) {
    void haptics.impact("light");
    run(
      check,
      async () => {
        await workspace.runEventCheck(agent.id, check.id, agent.serverId);
        await queryClient.invalidateQueries({ queryKey, exact: true });
      },
      currentText().t("mobile.agent.eventCheck.checkFailed", { name: check.name }),
    );
  }

  function confirmDelete(check: EventCheck) {
    Alert.alert(
      t("agentSettings.eventCheck.deleteTitle", { name: check.name }),
      t("agentSettings.eventCheck.deleteDescription"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("common.delete"),
          style: "destructive",
          onPress: () =>
            run(
              check,
              async () => {
                await checksApi.remove({ agentId: agent.id, id: check.id });
                removeFromCache(check.id);
              },
              currentText().t("agentSettings.eventCheck.deleteFailed"),
            ),
        },
      ],
    );
  }

  function summary(check: EventCheck): string {
    const health = check.health;
    if ((health?.consecutiveErrors ?? 0) > 0)
      return t("mobile.agent.eventCheck.failing", {
        error: health?.lastError ? sourceText(health.lastError) : t("mobile.agent.eventCheck.noReason"),
      });
    if (!health?.lastStatus || !health.lastCheckedAt) return t("mobile.agent.eventCheck.neverChecked");
    return t("mobile.agent.eventCheck.lastCheck", {
      time: format.date(new Date(health.lastCheckedAt), { dateStyle: "medium", timeStyle: "short" }),
      status: t(STATUS_TEXT[health.lastStatus]),
    });
  }

  return (
    <>
      {templatesSupported ? (
        <SettingsSection>
          <SettingsRow
            disclosure={false}
            leading={<Plus size={18} color={accent} />}
            onPress={() => {
              setError(null);
              setTemplatesOpen(true);
            }}
          >
            <Typography.Paragraph className="text-accent">{t("agentSettings.eventCheck.add")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}

      {!checks.length ? (
        <SettingsSection>
          <SettingsRow>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("mobile.agent.info.noEventChecks")}
            </Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : (
        checks.map((check) => (
          <SettingsSection key={check.id}>
            <SettingsRow supportingText={summary(check)}>
              <Host
                matchContents={{ vertical: true }}
                style={{ width: "100%" }}
                colorScheme={isDarkTheme(theme) ? "dark" : "light"}
              >
                <Switch
                  label={check.name}
                  value={check.active}
                  disabled={busy.has(check.id)}
                  onValueChange={(active) => setActive(check, active)}
                />
              </Host>
            </SettingsRow>
            <SettingsRow
              disclosure={false}
              disabled={busy.has(check.id) || !check.active}
              accessibilityLabel={t("mobile.agent.eventCheck.checkNowNamed", { name: check.name })}
              onPress={() => checkNow(check)}
            >
              <Typography.Paragraph>
                {t(busy.has(check.id) ? "mobile.agent.eventCheck.checking" : "mobile.agent.eventCheck.checkNow")}
              </Typography.Paragraph>
            </SettingsRow>
            <SettingsRow
              disabled={busy.has(check.id)}
              onPress={() => {
                setError(null);
                setEditingCheck(check);
              }}
            >
              <Typography.Paragraph>{t("common.edit")}</Typography.Paragraph>
            </SettingsRow>
            <SettingsRow disclosure={false} disabled={busy.has(check.id)} onPress={() => confirmDelete(check)}>
              <Typography.Paragraph className="text-danger-text">{t("common.delete")}</Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        ))
      )}

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="px-4 text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}

      {editingCheck ? (
        <EditEventCheckModal
          agent={agent}
          check={editingCheck}
          deliverySupported={deliverySupported}
          onClose={() => setEditingCheck(null)}
          onSave={async (updated) => {
            const saved = await checksApi.save(updated);
            replace({ ...saved, ...(editingCheck.health ? { health: editingCheck.health } : {}) });
            setEditingCheck(null);
          }}
          onDelete={async (target) => {
            await checksApi.remove({ agentId: agent.id, id: target.id });
            removeFromCache(target.id);
            setEditingCheck(null);
          }}
        />
      ) : null}

      {templatesOpen ? (
        <EventCheckTemplatesModal
          agent={agent}
          checksApi={checksApi}
          templatesApi={templatesApi}
          onClose={() => setTemplatesOpen(false)}
          onInstalled={async (created) => {
            queryClient.setQueryData<EventCheck[] | undefined>(queryKey, (list) =>
              list ? [created, ...list.filter((item) => item.id !== created.id)] : [created],
            );
            await queryClient.invalidateQueries({ queryKey, exact: true });
            setTemplatesOpen(false);
          }}
        />
      ) : null}
    </>
  );
}

/** Modal editor for an existing event check's name, instruction, active flag, interval, and delivery settings. */
function EditEventCheckModal({
  agent,
  check,
  deliverySupported,
  onClose,
  onSave,
  onDelete,
}: {
  agent: MobileAgent;
  check: EventCheck;
  deliverySupported: boolean;
  onClose: () => void;
  onSave: (input: Omit<EventCheck, "health" | "revision" | "nextCheckAt" | "createdAt" | "updatedAt">) => Promise<void>;
  onDelete: (check: EventCheck) => Promise<void>;
}) {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const foreground = String(useThemeColor("foreground"));
  const initialSeconds = scheduleToSeconds(check.schedule);

  const [name, setName] = useState(check.name);
  const [instruction, setInstruction] = useState(check.instruction);
  const [active, setActive] = useState(check.active);
  const [secondsText, setSecondsText] = useState(initialSeconds !== null ? String(initialSeconds) : "");
  const [intervalTouched, setIntervalTouched] = useState(false);
  const [digestSeconds, setDigestSeconds] = useState(check.delivery?.digestSeconds ?? 0);
  const [filtersText, setFiltersText] = useState(formatFiltersText(check.delivery?.itemFilters ?? []));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const digestOptions = useMemo(() => {
    const labelFor = (seconds: number): string => {
      if (seconds === 0) return t("agentSettings.eventCheck.digestOff");
      if (seconds >= 3600) return t("agentSettings.eventCheck.digestHours", { count: Math.round(seconds / 3600) });
      return t("agentSettings.eventCheck.digestMinutes", { count: Math.round(seconds / 60) });
    };
    const values = new Set<number>(DIGEST_CHOICES);
    values.add(digestSeconds);
    return Array.from(values)
      .sort((a, b) => a - b)
      .map((value) => ({ value, label: labelFor(value) }));
  }, [digestSeconds, t]);

  async function handleSave() {
    if (saving || deleting) return;
    setError(null);
    if (!name.trim() || !instruction.trim()) {
      setError(t("agentSettings.eventCheck.required"));
      return;
    }

    let schedule: EventCheckSchedule = check.schedule;
    if (intervalTouched || initialSeconds !== null) {
      const parsed = Number(secondsText.trim());
      if (!Number.isSafeInteger(parsed) || parsed < EVENT_CHECK_DEFAULT_INTERVAL_SECONDS) {
        setError(t("agentSettings.eventCheck.intervalInvalid", { min: EVENT_CHECK_DEFAULT_INTERVAL_SECONDS }));
        return;
      }
      if (intervalTouched) {
        schedule = {
          kind: "interval",
          amount: parsed,
          unit: "seconds",
          anchorAt: new Date().toISOString(),
        };
      }
    }

    let delivery: EventCheckDelivery | undefined;
    if (deliverySupported) {
      const parsedFilters = parseFiltersText(filtersText);
      if (!parsedFilters.ok) {
        setError(t("agentSettings.eventCheck.filtersInvalid"));
        return;
      }
      delivery = {
        digestSeconds,
        itemFilters: parsedFilters.filters,
      };
    }

    setSaving(true);
    try {
      const {
        health: _health,
        revision: _revision,
        nextCheckAt: _nextCheckAt,
        createdAt: _createdAt,
        updatedAt: _updatedAt,
        ...definition
      } = check;
      await onSave({
        ...definition,
        agentId: agent.id,
        name: name.trim(),
        instruction: instruction.trim(),
        active,
        schedule,
        ...(delivery ? { delivery } : {}),
      });
      void haptics.notification("success");
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("agentSettings.eventCheck.saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  function handleDelete() {
    Alert.alert(
      t("agentSettings.eventCheck.deleteTitle", { name: check.name }),
      t("agentSettings.eventCheck.deleteDescription"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("common.delete"),
          style: "destructive",
          onPress: () => {
            setDeleting(true);
            setError(null);
            void onDelete(check)
              .then(() => void haptics.notification("success"))
              .catch((cause: unknown) => {
                void haptics.notification("error");
                setError(errorMessage(cause, t("agentSettings.eventCheck.deleteFailed")));
              })
              .finally(() => setDeleting(false));
          },
        },
      ],
    );
  }

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View className="flex-1 bg-sheet">
        <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3">
          <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
            {t("agentSettings.eventCheck.check")}
          </Typography.Paragraph>
          <Button
            isIconOnly
            variant="ghost"
            size="sm"
            isDisabled={saving || deleting}
            accessibilityLabel={t("common.close")}
            onPress={onClose}
          >
            <X size={18} color={foreground} />
          </Button>
        </View>
        <ScrollView
          contentContainerClassName="gap-5 px-5 py-5 pb-safe-offset-5"
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
        >
          <SheetFormField
            appearance="soft"
            label={t("agentSettings.eventCheck.name")}
            value={name}
            editable={!saving && !deleting}
            onChangeText={setName}
          />
          <SheetFormField
            appearance="soft"
            label={t("agentSettings.eventCheck.instruction")}
            multiline
            value={instruction}
            editable={!saving && !deleting}
            onChangeText={setInstruction}
          />
          <SettingsSection title={t("agentSettings.eventCheck.timing")}>
            <SettingsRow>
              <SettingsSwitch
                value={active}
                disabled={saving || deleting}
                label={t("agentSettings.eventCheck.active")}
                dark={isDarkTheme(theme)}
                onValueChange={setActive}
              />
            </SettingsRow>
            <View className="px-4 py-3">
              <SheetFormField
                appearance="soft"
                label={t("agentSettings.eventCheck.seconds")}
                hint={t("agentSettings.eventCheck.intervalHelp", { min: EVENT_CHECK_DEFAULT_INTERVAL_SECONDS })}
                keyboardType="number-pad"
                value={secondsText}
                editable={!saving && !deleting}
                onChangeText={(value) => {
                  setIntervalTouched(true);
                  setSecondsText(value);
                }}
              />
            </View>
          </SettingsSection>

          {deliverySupported ? (
            <SettingsSection
              title={t("agentSettings.eventCheck.delivery")}
              footer={t("agentSettings.eventCheck.digestHelp")}
            >
              <SettingsRow
                disclosure={false}
                trailing={
                  <SettingsPicker<number>
                    value={digestSeconds}
                    options={digestOptions}
                    enabled={!saving && !deleting}
                    dark={isDarkTheme(theme)}
                    label={t("agentSettings.eventCheck.digest")}
                    onChange={setDigestSeconds}
                  />
                }
              >
                <Typography.Paragraph>{t("agentSettings.eventCheck.digest")}</Typography.Paragraph>
              </SettingsRow>
              <View className="px-4 py-3">
                <SheetFormField
                  appearance="soft"
                  label={t("agentSettings.eventCheck.filters")}
                  placeholder={t("agentSettings.eventCheck.filtersPlaceholder")}
                  hint={t("agentSettings.eventCheck.filtersHelp")}
                  multiline
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={filtersText}
                  editable={!saving && !deleting}
                  onChangeText={setFiltersText}
                />
              </View>
            </SettingsSection>
          ) : null}

          {error ? (
            <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
              {error}
            </Typography.Paragraph>
          ) : null}

          <View className="flex-row gap-3">
            <Button variant="secondary" className="flex-1" isDisabled={saving || deleting} onPress={onClose}>
              <Button.Label>{t("common.cancel")}</Button.Label>
            </Button>
            <Button
              variant="primary"
              className="flex-1"
              isDisabled={saving || deleting}
              onPress={() => void handleSave()}
            >
              <Button.Label>{t(saving ? "common.saving" : "common.save")}</Button.Label>
            </Button>
          </View>

          <SettingsSection>
            <SettingsRow disclosure={false} disabled={saving || deleting} onPress={handleDelete}>
              <Typography.Paragraph className="text-danger-text">
                {t(deleting ? "common.deleting" : "agentSettings.eventCheck.deleteRow")}
              </Typography.Paragraph>
            </SettingsRow>
          </SettingsSection>
        </ScrollView>
      </View>
    </Modal>
  );
}

/** Modal to browse host event-check templates and install one onto the agent. */
function EventCheckTemplatesModal({
  agent,
  checksApi,
  templatesApi,
  onClose,
  onInstalled,
}: {
  agent: MobileAgent;
  checksApi: ReturnType<typeof eventChecksApi>;
  templatesApi: ReturnType<typeof eventCheckTemplatesApi>;
  onClose: () => void;
  onInstalled: (check: EventCheck) => Promise<void>;
}) {
  const { t, errorMessage } = useText();
  const { theme } = useUniwind();
  const foreground = String(useThemeColor("foreground"));
  const [selected, setSelected] = useState<EventCheckTemplate | null>(null);
  const [name, setName] = useState("");
  const [accountLabel, setAccountLabel] = useState("");
  const [instruction, setInstruction] = useState("");
  const [intervalText, setIntervalText] = useState(String(EVENT_CHECK_DEFAULT_INTERVAL_SECONDS));
  const [configValues, setConfigValues] = useState<Record<string, string>>({});
  const [variableValues, setVariableValues] = useState<Record<string, string>>({});
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const templatesQuery = useQuery({
    queryKey: ["event-check-templates", agent.serverId],
    queryFn: () => templatesApi.list(),
    retry: false,
  });

  function pickTemplate(template: EventCheckTemplate) {
    void haptics.selection();
    setSelected(template);
    setName(template.name);
    setAccountLabel("");
    setInstruction(template.instruction);
    setIntervalText(String(template.intervalSeconds));
    setConfigValues(Object.fromEntries(template.configuration.map((field) => [field.name, field.value])));
    setVariableValues(Object.fromEntries(template.variables.map((variable) => [variable.name, ""])));
    setError(null);
  }

  async function installSelected() {
    if (!selected || installing) return;
    setError(null);
    const missing: string[] = [];
    if (!name.trim()) missing.push(t("agentSettings.eventCheck.name"));
    if (!accountLabel.trim()) missing.push(t("agentSettings.eventCheck.accountLabel"));
    if (!instruction.trim()) missing.push(t("agentSettings.eventCheck.instruction"));
    for (const field of selected.configuration) {
      if (field.required && !(configValues[field.name] ?? "").trim()) {
        missing.push(field.label);
      }
    }
    if (missing.length > 0) {
      setError(t("agentSettings.eventCheck.saveNeeds", { fields: missing.join(", ") }));
      return;
    }

    const intervalSeconds = Number(intervalText.trim());
    if (!Number.isSafeInteger(intervalSeconds) || intervalSeconds < EVENT_CHECK_DEFAULT_INTERVAL_SECONDS) {
      setError(t("agentSettings.eventCheck.intervalInvalid", { min: EVENT_CHECK_DEFAULT_INTERVAL_SECONDS }));
      return;
    }

    setInstalling(true);
    try {
      const created = await templatesApi.install({
        slug: selected.slug,
        agentId: agent.id,
        name: name.trim(),
        accountLabel: accountLabel.trim(),
        instruction: instruction.trim(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        intervalSeconds,
        accountActorIds: [],
        configuration: Object.fromEntries(
          selected.configuration.map((field) => [field.name, configValues[field.name] ?? field.value]),
        ),
      });
      if (checksApi.setEnvironment) {
        for (const variable of selected.variables) {
          const val = (variableValues[variable.name] ?? "").trim();
          if (val) {
            await checksApi.setEnvironment({
              agentId: agent.id,
              id: created.id,
              name: variable.name,
              value: val,
            });
          }
        }
      }
      void haptics.notification("success");
      await onInstalled(created);
    } catch (cause) {
      void haptics.notification("error");
      setError(errorMessage(cause, t("agentSettings.eventCheck.saveFailed")));
    } finally {
      setInstalling(false);
    }
  }

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View className="flex-1 bg-sheet">
        <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3">
          <View className="flex-row items-center gap-2">
            {selected ? (
              <Button
                isIconOnly
                variant="ghost"
                size="sm"
                isDisabled={installing}
                accessibilityLabel={t("common.back")}
                onPress={() => {
                  setSelected(null);
                  setError(null);
                }}
              >
                <ChevronLeft size={18} color={foreground} />
              </Button>
            ) : null}
            <Typography.Paragraph weight="semibold" style={typeScale.barTitle}>
              {selected ? selected.name : t("agentSettings.eventCheck.newCheck")}
            </Typography.Paragraph>
          </View>
          <Button
            isIconOnly
            variant="ghost"
            size="sm"
            isDisabled={installing}
            accessibilityLabel={t("common.close")}
            onPress={onClose}
          >
            <X size={18} color={foreground} />
          </Button>
        </View>

        <ScrollView
          contentContainerClassName="gap-5 px-5 py-5 pb-safe-offset-5"
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
        >
          {!selected ? (
            templatesQuery.isPending ? (
              <View className="flex-row items-center gap-3 py-4">
                <Spinner size="sm" />
                <Typography.Paragraph className="text-grouped-secondary">{t("common.loading")}</Typography.Paragraph>
              </View>
            ) : templatesQuery.isError ? (
              <View className="gap-3">
                <Typography.Paragraph accessibilityRole="alert" className="text-danger-text">
                  {t("agentSettings.eventCheck.loadFailed")}
                </Typography.Paragraph>
                <Button variant="secondary" onPress={() => void templatesQuery.refetch()}>
                  <Button.Label>{t("common.retry")}</Button.Label>
                </Button>
              </View>
            ) : !templatesQuery.data?.length ? (
              <Typography.Paragraph className="text-grouped-secondary">
                {t("agentSettings.eventCheck.empty")}
              </Typography.Paragraph>
            ) : (
              <SettingsSection>
                {templatesQuery.data.map((template) => (
                  <SettingsRow
                    key={template.slug}
                    supportingText={`${template.tagline} · v${template.version}`}
                    onPress={() => pickTemplate(template)}
                  >
                    <Typography.Paragraph weight="semibold">{template.name}</Typography.Paragraph>
                  </SettingsRow>
                ))}
              </SettingsSection>
            )
          ) : (
            <>
              <Typography.Paragraph type="body-sm" className="text-grouped-secondary">
                {selected.description}
              </Typography.Paragraph>
              <SheetFormField
                appearance="soft"
                label={t("agentSettings.eventCheck.name")}
                value={name}
                editable={!installing}
                onChangeText={setName}
              />
              <SheetFormField
                appearance="soft"
                label={t("agentSettings.eventCheck.accountLabel")}
                placeholder={selected.accountLabelHint}
                value={accountLabel}
                editable={!installing}
                onChangeText={setAccountLabel}
              />
              <SheetFormField
                appearance="soft"
                label={t("agentSettings.eventCheck.instruction")}
                multiline
                value={instruction}
                editable={!installing}
                onChangeText={setInstruction}
              />
              <SheetFormField
                appearance="soft"
                label={t("agentSettings.eventCheck.seconds")}
                hint={t("agentSettings.eventCheck.intervalHelp", { min: EVENT_CHECK_DEFAULT_INTERVAL_SECONDS })}
                keyboardType="number-pad"
                value={intervalText}
                editable={!installing}
                onChangeText={setIntervalText}
              />

              {selected.configuration.length > 0 ? (
                <SettingsSection title={t("agentSettings.eventCheck.configuration")}>
                  {selected.configuration.map((field) =>
                    field.type === "boolean" ? (
                      <SettingsRow key={field.name} supportingText={field.description || undefined}>
                        <SettingsSwitch
                          value={(configValues[field.name] ?? field.value) === "true"}
                          disabled={installing}
                          label={field.label}
                          dark={isDarkTheme(theme)}
                          onValueChange={(next) =>
                            setConfigValues((current) => ({ ...current, [field.name]: next ? "true" : "false" }))
                          }
                        />
                      </SettingsRow>
                    ) : (
                      <View key={field.name} className="px-4 py-3">
                        <SheetFormField
                          appearance="soft"
                          label={field.label}
                          hint={field.description || undefined}
                          value={configValues[field.name] ?? ""}
                          editable={!installing}
                          autoCapitalize="none"
                          autoCorrect={false}
                          onChangeText={(next) => setConfigValues((current) => ({ ...current, [field.name]: next }))}
                        />
                      </View>
                    ),
                  )}
                </SettingsSection>
              ) : null}

              {selected.variables.length > 0 ? (
                <SettingsSection
                  title={t("agentSettings.eventCheck.environment")}
                  footer={t("agentSettings.eventCheck.environmentHelp")}
                >
                  {selected.variables.map((variable) => (
                    <View key={variable.name} className="px-4 py-3">
                      <SheetFormField
                        appearance="soft"
                        label={variable.label}
                        placeholder={t("agentSettings.eventCheck.variablePlaceholder")}
                        hint={variable.hint || undefined}
                        secureTextEntry
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={variableValues[variable.name] ?? ""}
                        editable={!installing}
                        onChangeText={(next) => setVariableValues((current) => ({ ...current, [variable.name]: next }))}
                      />
                    </View>
                  ))}
                </SettingsSection>
              ) : null}

              {error ? (
                <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
                  {error}
                </Typography.Paragraph>
              ) : null}

              <Button variant="primary" isDisabled={installing} onPress={() => void installSelected()}>
                <Button.Label>{t(installing ? "common.saving" : "common.add")}</Button.Label>
              </Button>
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

import type { MediaAllowanceSettings, MediaAllowanceView } from "@openbot/contracts/media-allowance";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Switch,
} from "@openbot/ui";
import type { AgentProfile } from "@openbot/ui/data";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import type { MediaAllowanceCalls } from "./media-allowance-port";

const FLOW_PRESETS = [25, 50, 100, 250, 500, 1_000, 2_500, 5_000];
const MINIMAX_PRESETS = [5, 10, 15, 25, 50, 100];

/** The presets, with the saved value when it is none of them. */
function withValue(presets: readonly number[], value: number): number[] {
  return presets.includes(value) ? [...presets] : [...presets, value].sort((a, b) => a - b);
}

/**
 * The media section of an agent's settings: one switch, "Generate images, video and audio without
 * asking me", and the budget that goes with it. Each change saves at once. Owners and admins see it;
 * only the owner changes it (the host checks too).
 */
export function AgentMediaAllowanceSection(props: { agent: AgentProfile; calls: MediaAllowanceCalls; owner: boolean }) {
  const { t, errorMessage } = useText();
  const [view, setView] = createSignal<MediaAllowanceView | null>(null);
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
      setError(null);
      setSaving(false);
      calls.get(agentId).then(
        (loaded) => {
          if (generation === current) setView(loaded);
        },
        (failure: unknown) => {
          if (generation === current) setError(errorMessage(failure, t("agentSettings.media.loadFailed")));
        },
      );
    },
  );

  const locked = () => !props.owner || saving() || view() === null;

  async function save(change: Partial<MediaAllowanceSettings>): Promise<void> {
    const current = view();
    if (!current) return;
    const active = generation;
    setSaving(true);
    setError(null);
    try {
      const saved = await props.calls.save({ ...current.settings, ...change });
      if (generation === active) setView(saved);
    } catch (failure) {
      if (generation === active) setError(errorMessage(failure, t("agentSettings.media.saveFailed")));
    } finally {
      if (generation === active) setSaving(false);
    }
  }

  return (
    <SettingsSection title={t("agentSettings.media.title")} description={t("agentSettings.media.description")}>
      <SettingsGroup label={t("agentSettings.media.title")}>
        <SettingsRow
          layout="inline"
          controlId="agent-settings-media-allow"
          label={t("agentSettings.media.allow")}
          description={t("agentSettings.media.allowHint")}
          help={
            <>
              <Show when={!props.owner}>
                <span>{t("agentSettings.media.ownerOnly")}</span>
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
            id="agent-settings-media-allow"
            aria-label={t("agentSettings.media.allow")}
            checked={view()?.settings.enabled === true}
            disabled={locked()}
            onChange={(enabled) => void save({ enabled })}
          />
        </SettingsRow>
        <Show when={view()?.settings.enabled ? view() : undefined}>
          {(current) => (
            <>
              <SettingsRow
                label={t("agentSettings.media.flowCredits")}
                description={t("agentSettings.media.flowCreditsHint")}
              >
                <Select<number>
                  options={withValue(FLOW_PRESETS, current().settings.flowCreditsPerDay)}
                  value={current().settings.flowCreditsPerDay}
                  disabled={locked()}
                  onChange={(value) => {
                    if (value !== null && value !== current().settings.flowCreditsPerDay)
                      void save({ flowCreditsPerDay: value });
                  }}
                  itemComponent={(item) => (
                    <SelectItem item={item.item}>
                      {t("agentSettings.media.flowCreditsCount", { count: item.item.rawValue })}
                    </SelectItem>
                  )}
                >
                  <SelectTrigger aria-label={t("agentSettings.media.flowCredits")}>
                    <SelectValue<number>>
                      {(selected) =>
                        t("agentSettings.media.flowCreditsCount", {
                          count: selected.selectedOption() ?? current().settings.flowCreditsPerDay,
                        })
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent />
                </Select>
              </SettingsRow>
              <SettingsRow label={t("agentSettings.media.minimax")} description={t("agentSettings.media.minimaxHint")}>
                <Select<number>
                  options={withValue(MINIMAX_PRESETS, current().settings.minimaxWeeklyPercent)}
                  value={current().settings.minimaxWeeklyPercent}
                  disabled={locked()}
                  onChange={(value) => {
                    if (value !== null && value !== current().settings.minimaxWeeklyPercent)
                      void save({ minimaxWeeklyPercent: value });
                  }}
                  itemComponent={(item) => (
                    <SelectItem item={item.item}>
                      {t("agentSettings.media.minimaxPercent", { count: item.item.rawValue })}
                    </SelectItem>
                  )}
                >
                  <SelectTrigger aria-label={t("agentSettings.media.minimax")}>
                    <SelectValue<number>>
                      {(selected) =>
                        t("agentSettings.media.minimaxPercent", {
                          count: selected.selectedOption() ?? current().settings.minimaxWeeklyPercent,
                        })
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent />
                </Select>
              </SettingsRow>
              <SettingsRow
                label={t("agentSettings.media.used", {
                  credits: current().usage.flowCredits,
                  percent: Math.round(current().usage.minimaxPercent),
                })}
              />
            </>
          )}
        </Show>
      </SettingsGroup>
    </SettingsSection>
  );
}

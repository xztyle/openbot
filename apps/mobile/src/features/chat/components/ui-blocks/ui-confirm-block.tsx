import type { UiAction, UiActionStyle, UiConfirmBlock as UiConfirmSpec } from "@openbot/contracts/ui-blocks";
import { Button, type ButtonRootProps, Spinner, Typography } from "heroui-native";
import { type ReactNode, useEffect, useState } from "react";
import { View } from "react-native";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { type MobileUiBlockProps, resolveUiBlockState, sendUiBlockResponse, UiBlockCard } from "./ui-block-card";
import { UiHoldButton } from "./ui-hold-button";

const DEFAULT_HOLD_MS = 800;
const PREVIEW_COLLAPSED_HEIGHT = 160;

const BUTTON_VARIANT = {
  primary: "primary",
  secondary: "secondary",
  ghost: "ghost",
  danger: "danger",
} as const satisfies Record<UiActionStyle, NonNullable<ButtonRootProps["variant"]>>;

function actionStyle(action: UiAction): UiActionStyle {
  return action.style ?? "secondary";
}

function UiConfirmPreview({ children }: { children: ReactNode }) {
  const { t } = useText();
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);

  return (
    <View className="gap-1.5">
      <View
        accessibilityLabel={t("uiBlock.confirm.previewLabel")}
        className="overflow-hidden rounded-[18px] bg-control px-3 py-2.5"
        style={[{ borderCurve: "continuous" }, !expanded ? { maxHeight: PREVIEW_COLLAPSED_HEIGHT } : undefined]}
      >
        <View
          onLayout={({ nativeEvent }) => {
            if (!expanded) setClamped(nativeEvent.layout.height > PREVIEW_COLLAPSED_HEIGHT - 16);
          }}
        >
          {children}
        </View>
      </View>
      {clamped || expanded ? (
        <Button
          variant="ghost"
          size="sm"
          className="self-start px-1"
          accessibilityState={{ expanded }}
          onPress={() => {
            void haptics.selection();
            setExpanded((current) => !current);
          }}
        >
          <Button.Label className="text-accent-text">
            {expanded ? t("uiBlock.confirm.hideFullPreview") : t("uiBlock.confirm.showFullPreview")}
          </Button.Label>
        </Button>
      ) : null}
    </View>
  );
}

export interface UiConfirmBlockProps extends MobileUiBlockProps<UiConfirmSpec> {
  /** Renders `spec.preview` as safe Markdown. Falls back to plain text when omitted. */
  renderPreview?: (markdown: string) => ReactNode;
}

/** Native confirm block with optional fields, expandable preview, hold button, and two-step confirm. */
export function UiConfirmBlock({
  spec,
  state: givenState,
  onRespond,
  disabled,
  busy,
  error,
  onSkip,
  renderPreview,
}: UiConfirmBlockProps) {
  const { t } = useText();
  const state = resolveUiBlockState(givenState);
  const frozen = state.status !== "pending";
  const locked = frozen || disabled === true || busy === true;
  const holdMs = spec.confirmHold ?? DEFAULT_HOLD_MS;
  const holdsPrimary = spec.danger === true || spec.confirmHold !== undefined;
  const isHeld = (action: UiAction) =>
    actionStyle(action) === "danger" || (holdsPrimary && actionStyle(action) === "primary");
  const anyHeld = spec.actions.some(isHeld);
  const autoAnswer = state.autoAnswer;

  const [now, setNow] = useState(() => Date.now());
  const autoAt = frozen ? undefined : autoAnswer?.at;
  useEffect(() => {
    if (!autoAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [autoAt]);

  const secondsLeft = autoAt ? Math.max(0, Math.ceil((Date.parse(autoAt) - now) / 1_000)) : 0;
  const actionLabel = (action: UiAction) =>
    autoAnswer?.actionId === action.id && secondsLeft > 0
      ? t("uiBlock.confirm.autoActionLabel", { action: action.label, seconds: secondsLeft })
      : action.label;
  const outcome =
    autoAnswer?.done && state.outcome ? t("uiBlock.outcome.autoAnswered", { outcome: state.outcome }) : state.outcome;

  const [selected, setSelected] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState<UiAction | undefined>(undefined);

  const selectValue = (selectId: string, options: string[]): string => {
    const stored = frozen ? state.response?.values?.[selectId] : undefined;
    if (stored !== undefined) return String(stored);
    return selected[selectId] ?? options[0] ?? "";
  };

  const respond = (action: UiAction) => {
    if (locked) return;
    setConfirming(undefined);
    const values: Record<string, string> = {};
    for (const field of spec.fields ?? []) {
      if ("select" in field) values[field.select] = selected[field.select] ?? field.options[0] ?? "";
    }
    sendUiBlockResponse(
      spec,
      { actionId: action.id, ...(Object.keys(values).length > 0 ? { values } : {}) },
      onRespond,
    );
  };

  return (
    <UiBlockCard
      title={spec.title}
      status={state.status}
      outcome={outcome}
      danger={spec.danger}
      busy={busy}
      error={error}
      onSkip={disabled || autoAnswer ? undefined : onSkip}
    >
      {spec.fields?.length ? (
        <View className="gap-2">
          {spec.fields.map((field) =>
            "select" in field ? (
              <View key={field.select} className="gap-1.5">
                <Typography.Paragraph type="body-xs" className="text-text-secondary">
                  {field.label}
                </Typography.Paragraph>
                <View className="flex-row flex-wrap gap-1.5">
                  {field.options.map((option) => {
                    const active = selectValue(field.select, field.options) === option;
                    return (
                      <Button
                        key={option}
                        size="sm"
                        variant={active ? "primary" : "tertiary"}
                        className="rounded-full"
                        isDisabled={locked}
                        accessibilityState={{ selected: active, disabled: locked }}
                        onPress={() => {
                          void haptics.selection();
                          setSelected((current) => ({ ...current, [field.select]: option }));
                        }}
                      >
                        <Button.Label>{option}</Button.Label>
                      </Button>
                    );
                  })}
                </View>
              </View>
            ) : (
              <View key={`${field.label}:${field.value}`} className="gap-0.5">
                <Typography.Paragraph type="body-xs" className="text-text-secondary">
                  {field.label}
                </Typography.Paragraph>
                <Typography.Paragraph type="body-sm" weight="medium">
                  {field.value}
                </Typography.Paragraph>
              </View>
            ),
          )}
        </View>
      ) : null}

      {spec.preview ? (
        <UiConfirmPreview>
          {renderPreview ? (
            renderPreview(spec.preview)
          ) : (
            <Typography.Paragraph type="body-sm">{spec.preview}</Typography.Paragraph>
          )}
        </UiConfirmPreview>
      ) : null}

      {!frozen && confirming ? (
        <View className="gap-2.5 rounded-[18px] bg-control px-3 py-2.5" style={{ borderCurve: "continuous" }}>
          <Typography.Paragraph type="body-sm" weight="medium">
            {t("uiBlock.confirm.prompt", { action: confirming.label })}
          </Typography.Paragraph>
          <View className="flex-row flex-wrap items-center gap-2">
            <Button
              variant={BUTTON_VARIANT[actionStyle(confirming)]}
              size="sm"
              isDisabled={locked}
              onPress={() => {
                void haptics.selection();
                respond(confirming);
              }}
            >
              <Button.Label>{t("uiBlock.confirm.accept")}</Button.Label>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              isDisabled={busy === true}
              onPress={() => {
                void haptics.selection();
                setConfirming(undefined);
              }}
            >
              <Button.Label>{t("common.cancel")}</Button.Label>
            </Button>
          </View>
        </View>
      ) : null}

      {!frozen && !confirming ? (
        <View className="gap-2">
          <View className="flex-row flex-wrap items-center gap-2">
            {spec.actions.map((action) =>
              isHeld(action) ? (
                <UiHoldButton
                  key={action.id}
                  holdMs={holdMs}
                  variant={BUTTON_VARIANT[actionStyle(action)]}
                  disabled={locked}
                  label={action.label}
                  accessibilityHint={t("uiBlock.confirm.holdHint")}
                  onComplete={() => respond(action)}
                  onPressWithoutHold={() => setConfirming(action)}
                />
              ) : (
                <Button
                  key={action.id}
                  variant={BUTTON_VARIANT[actionStyle(action)]}
                  size="sm"
                  isDisabled={locked}
                  onPress={() => {
                    void haptics.selection();
                    if (action.confirm === true) setConfirming(action);
                    else respond(action);
                  }}
                >
                  <Button.Label>{actionLabel(action)}</Button.Label>
                </Button>
              ),
            )}
            {busy ? (
              <View className="flex-row items-center gap-1.5">
                <Spinner size="sm" />
                <Typography.Paragraph type="body-xs" className="text-text-secondary">
                  {t("common.sending")}
                </Typography.Paragraph>
              </View>
            ) : null}
          </View>
          {anyHeld ? (
            <Typography.Paragraph type="body-xs" className="text-text-secondary">
              {t("uiBlock.confirm.holdHint")}
            </Typography.Paragraph>
          ) : null}
        </View>
      ) : null}
    </UiBlockCard>
  );
}

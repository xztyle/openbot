import {
  isSecretFormField,
  UI_BLOCK_LIMITS,
  UI_BLOCK_SUBMIT_ACTION_ID,
  type UiBlockValue,
  type UiFormField,
  type UiFormBlock as UiFormSpec,
} from "@openbot/contracts/ui-blocks";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import { useState } from "react";
import { TextInput, View } from "react-native";
import { haptics } from "@/shared/lib/haptics";
import { selectionColorProps } from "@/shared/lib/selection-color";
import { useText } from "@/shared/lib/text";
import { type MobileUiBlockProps, resolveUiBlockState, sendUiBlockResponse, UiBlockCard } from "./ui-block-card";

const ISO_DATE_PLACEHOLDER = "YYYY-MM-DD";

function fieldLabel(field: UiFormField): string {
  return field.label ?? field.id;
}

/** Native form block supporting text, textarea, secret, select chips, segmented, and date fields. */
export function UiFormBlock({
  spec,
  state: givenState,
  onRespond,
  disabled,
  busy,
  error,
  onSkip,
}: MobileUiBlockProps<UiFormSpec>) {
  const { t } = useText();
  const [foreground, muted] = useThemeColor(["foreground", "muted"]);
  const state = resolveUiBlockState(givenState);
  const frozen = state.status !== "pending";
  const locked = frozen || disabled === true || busy === true;

  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(spec.fields.map((field) => [field.id, field.value ?? ""])),
  );
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [rejected, setRejected] = useState(false);

  const currentValue = (field: UiFormField): string => {
    const stored = frozen ? state.response?.values?.[field.id] : undefined;
    return typeof stored === "string" ? stored : (draft[field.id] ?? "");
  };

  const setValue = (field: UiFormField, value: string) => {
    setDraft((current) => ({ ...current, [field.id]: value }));
    setRejected(false);
    if (failed.has(field.id) && value.trim() !== "") {
      setFailed((current) => {
        const next = new Set(current);
        next.delete(field.id);
        return next;
      });
    }
  };

  const submit = () => {
    if (locked) return;
    const missing = spec.fields.filter((field) => field.required === true && currentValue(field).trim() === "");
    setFailed(new Set(missing.map((field) => field.id)));
    if (missing.length > 0) {
      void haptics.notification("error");
      return;
    }
    const values: Record<string, UiBlockValue> = {};
    for (const field of spec.fields) {
      const value = currentValue(field);
      if (value.trim() !== "") values[field.id] = field.kind === "date" ? value.trim() : value;
    }
    void haptics.selection();
    const accepted = sendUiBlockResponse(spec, { actionId: UI_BLOCK_SUBMIT_ACTION_ID, values }, onRespond);
    setRejected(!accepted);
    if (!accepted) void haptics.notification("error");
  };

  return (
    <UiBlockCard
      title={spec.title}
      status={state.status}
      outcome={state.outcome}
      busy={busy}
      error={rejected ? t("uiBlock.form.invalid") : error}
      onSkip={disabled ? undefined : onSkip}
    >
      <View className="gap-3">
        {spec.fields.map((field) => {
          const label = fieldLabel(field);
          const fieldError = failed.has(field.id) ? t("uiBlock.form.required") : undefined;
          const value = currentValue(field);
          const secret = isSecretFormField(field);

          return (
            <View key={field.id} className="gap-1.5">
              <View className="flex-row items-center gap-1">
                <Typography.Paragraph type="body-xs" weight="medium" className="text-text-secondary">
                  {label}
                </Typography.Paragraph>
                {field.required ? (
                  <Typography.Paragraph type="body-xs" className="text-danger-text" aria-hidden>
                    *
                  </Typography.Paragraph>
                ) : null}
              </View>

              {field.kind === "segmented" ? (
                <View className="flex-row flex-wrap gap-1 rounded-[14px] bg-control p-1">
                  {field.options.map((option) => {
                    const active = value === option;
                    return (
                      <Button
                        key={option}
                        variant={active ? "primary" : "ghost"}
                        size="sm"
                        className="flex-1"
                        isDisabled={locked}
                        accessibilityState={{ selected: active, disabled: locked }}
                        onPress={() => {
                          void haptics.selection();
                          setValue(field, active && field.required !== true ? "" : option);
                        }}
                      >
                        <Button.Label>{option}</Button.Label>
                      </Button>
                    );
                  })}
                </View>
              ) : field.kind === "select" ? (
                <View className="flex-row flex-wrap gap-1.5">
                  {!field.required ? (
                    <Button
                      variant={value === "" ? "primary" : "tertiary"}
                      size="sm"
                      className="rounded-full"
                      isDisabled={locked}
                      accessibilityState={{ selected: value === "", disabled: locked }}
                      onPress={() => {
                        void haptics.selection();
                        setValue(field, "");
                      }}
                    >
                      <Button.Label>{t("uiBlock.form.notSet")}</Button.Label>
                    </Button>
                  ) : null}
                  {field.options.map((option) => {
                    const active = value === option;
                    return (
                      <Button
                        key={option}
                        variant={active ? "primary" : "tertiary"}
                        size="sm"
                        className="rounded-full"
                        isDisabled={locked}
                        accessibilityState={{ selected: active, disabled: locked }}
                        onPress={() => {
                          void haptics.selection();
                          setValue(field, active && field.required !== true ? "" : option);
                        }}
                      >
                        <Button.Label>{option}</Button.Label>
                      </Button>
                    );
                  })}
                </View>
              ) : field.kind === "textarea" ? (
                <View className="rounded-[14px] bg-control px-3 py-2" style={{ borderCurve: "continuous" }}>
                  <TextInput
                    accessibilityLabel={label}
                    editable={!locked}
                    multiline
                    textAlignVertical="top"
                    maxLength={UI_BLOCK_LIMITS.fieldValue}
                    placeholder={"placeholder" in field ? field.placeholder : undefined}
                    placeholderTextColor={muted}
                    {...selectionColorProps(foreground)}
                    className="min-h-20 font-sans text-foreground"
                    value={value}
                    onChangeText={(next) => setValue(field, next)}
                  />
                </View>
              ) : field.kind === "date" ? (
                <View className="rounded-[14px] bg-control px-3" style={{ borderCurve: "continuous" }}>
                  <TextInput
                    accessibilityLabel={label}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!locked}
                    keyboardType="numbers-and-punctuation"
                    maxLength={10}
                    placeholder={ISO_DATE_PLACEHOLDER}
                    placeholderTextColor={muted}
                    {...selectionColorProps(foreground)}
                    className="min-h-11 font-sans text-foreground"
                    value={value}
                    onChangeText={(next) => setValue(field, next)}
                  />
                </View>
              ) : (
                <View className="rounded-[14px] bg-control px-3" style={{ borderCurve: "continuous" }}>
                  <TextInput
                    accessibilityLabel={label}
                    autoCapitalize={secret ? "none" : "sentences"}
                    autoCorrect={!secret}
                    editable={!locked}
                    maxLength={UI_BLOCK_LIMITS.fieldValue}
                    placeholder={"placeholder" in field ? field.placeholder : undefined}
                    placeholderTextColor={muted}
                    secureTextEntry={secret}
                    textContentType={secret ? "none" : undefined}
                    {...selectionColorProps(foreground)}
                    className="min-h-11 font-sans text-foreground"
                    value={value}
                    onChangeText={(next) => setValue(field, next)}
                  />
                </View>
              )}

              {fieldError ? (
                <Typography.Paragraph type="body-xs" className="text-danger-text" accessibilityRole="alert">
                  {fieldError}
                </Typography.Paragraph>
              ) : null}
            </View>
          );
        })}

        {!frozen ? (
          <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
            <Button variant="primary" size="sm" isDisabled={locked} onPress={submit}>
              <Button.Label>{spec.submit ?? t("uiBlock.form.submit")}</Button.Label>
            </Button>
            {busy ? (
              <View className="flex-row items-center gap-1.5">
                <Spinner size="sm" />
                <Typography.Paragraph type="body-xs" className="text-text-secondary">
                  {t("common.sending")}
                </Typography.Paragraph>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </UiBlockCard>
  );
}

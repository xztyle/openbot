import {
  UI_BLOCK_SUBMIT_ACTION_ID,
  UI_CHOICE_VALUES_KEY,
  type UiChoiceBlock as UiChoiceSpec,
} from "@openbot/contracts/ui-blocks";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import {
  type MobileUiBlockProps,
  optionLetter,
  resolveUiBlockState,
  sendUiBlockResponse,
  UiBlockCard,
} from "./ui-block-card";

/** Single-select or multi-select choice cards with a Send button. */
export function UiChoiceBlock({
  spec,
  state: givenState,
  onRespond,
  disabled,
  busy,
  error,
  onSkip,
}: MobileUiBlockProps<UiChoiceSpec>) {
  const { t } = useText();
  const [accentForeground] = useThemeColor(["accent-foreground"]);
  const state = resolveUiBlockState(givenState);
  const frozen = state.status !== "pending";
  const locked = frozen || disabled === true || busy === true;
  const multiple = spec.multiple === true;

  const [picked, setPicked] = useState<string[]>(() =>
    spec.options.filter((option) => option.selected === true).map((option) => option.id),
  );

  const stored = state.response?.values?.[UI_CHOICE_VALUES_KEY];
  const chosen = frozen && Array.isArray(stored) ? stored : picked;
  const isChosen = (id: string) => chosen.includes(id);

  const toggle = (id: string) => {
    if (locked) return;
    void haptics.selection();
    if (!multiple) setPicked([id]);
    else setPicked((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  };

  const submit = () => {
    if (locked || picked.length === 0) return;
    void haptics.selection();
    const selected = spec.options.filter((option) => picked.includes(option.id)).map((option) => option.id);
    sendUiBlockResponse(
      spec,
      { actionId: UI_BLOCK_SUBMIT_ACTION_ID, values: { [UI_CHOICE_VALUES_KEY]: selected } },
      onRespond,
    );
  };

  return (
    <UiBlockCard
      title={spec.title}
      status={state.status}
      outcome={state.outcome}
      busy={busy}
      error={error}
      onSkip={disabled ? undefined : onSkip}
    >
      <View className="gap-1.5" accessibilityLabel={spec.title}>
        {spec.options.map((option, index) => {
          const checked = isChosen(option.id);
          return (
            <Pressable
              key={option.id}
              accessibilityRole={multiple ? "checkbox" : "radio"}
              accessibilityState={{ checked, disabled: locked }}
              disabled={locked}
              onPress={() => toggle(option.id)}
              className={`min-h-12 flex-row items-center gap-3 rounded-[18px] px-2.5 py-2 ${checked ? "bg-control" : "bg-control/40"}`}
              style={({ pressed }) => ({
                borderCurve: "continuous",
                opacity: locked && !checked ? 0.55 : pressed ? 0.78 : 1,
              })}
            >
              <View
                className={`size-8 items-center justify-center rounded-xl ${checked ? "bg-accent" : "bg-control"}`}
                style={{ borderCurve: "continuous" }}
              >
                {checked ? (
                  <Check size={16} color={String(accentForeground)} strokeWidth={2.4} />
                ) : (
                  <Typography.Paragraph type="body-xs" weight="semibold" className="text-text-secondary">
                    {optionLetter(index)}
                  </Typography.Paragraph>
                )}
              </View>
              <Typography.Paragraph type="body-sm" weight="medium" className="min-w-0 flex-1">
                {option.label}
              </Typography.Paragraph>
              {option.meta ? (
                <Typography.Paragraph type="body-xs" className="text-text-secondary">
                  {option.meta}
                </Typography.Paragraph>
              ) : null}
            </Pressable>
          );
        })}
      </View>

      {!frozen ? (
        <View className="flex-row flex-wrap items-center gap-3 pt-0.5">
          <Button variant="primary" size="sm" isDisabled={locked || picked.length === 0} onPress={submit}>
            <Button.Label>{spec.submit ?? t("uiBlock.choice.submit")}</Button.Label>
          </Button>
          {picked.length === 0 ? (
            <Typography.Paragraph type="body-xs" className="text-text-secondary">
              {t("uiBlock.choice.noneSelected")}
            </Typography.Paragraph>
          ) : multiple ? (
            <Typography.Paragraph type="body-xs" className="text-text-secondary">
              {t("uiBlock.choice.selectedCount", { count: picked.length })}
            </Typography.Paragraph>
          ) : null}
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
    </UiBlockCard>
  );
}

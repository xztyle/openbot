import {
  UI_BLOCK_LIMITS,
  UI_BLOCK_TEXT_ACTION_ID,
  type UiQuickRepliesBlock as UiQuickRepliesSpec,
} from "@openbot/contracts/ui-blocks";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import { useState } from "react";
import { TextInput, View } from "react-native";
import { haptics } from "@/shared/lib/haptics";
import { selectionColorProps } from "@/shared/lib/selection-color";
import { useText } from "@/shared/lib/text";
import {
  type MobileUiBlockProps,
  resolveUiBlockState,
  sendUiBlockResponse,
  UiBlockFooter,
  UiBlockOutcome,
} from "./ui-block-card";

/** Horizontal/wrapped quick reply pills with optional free-text reply. */
export function UiQuickReplies({
  spec,
  state: givenState,
  onRespond,
  disabled,
  busy,
  error,
  onSkip,
}: MobileUiBlockProps<UiQuickRepliesSpec>) {
  const { t } = useText();
  const [foreground, muted] = useThemeColor(["foreground", "muted"]);
  const state = resolveUiBlockState(givenState);
  const frozen = state.status !== "pending";
  const locked = frozen || disabled === true || busy === true;
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState("");

  // A refused reply is not chosen: the user picks again.
  const chosen = frozen ? state.response?.actionId : error ? undefined : picked;

  const choose = (id: string) => {
    if (locked) return;
    void haptics.selection();
    if (sendUiBlockResponse(spec, { actionId: id }, onRespond)) setPicked(id);
  };

  const sendText = () => {
    const text = draft.trim();
    if (locked || text === "") return;
    void haptics.selection();
    if (sendUiBlockResponse(spec, { actionId: UI_BLOCK_TEXT_ACTION_ID, text }, onRespond)) {
      setPicked(UI_BLOCK_TEXT_ACTION_ID);
    }
  };

  return (
    <View
      className="w-full max-w-[92%] self-start gap-2.5"
      accessibilityLabel={spec.title ?? t("uiBlock.quick.label")}
      accessibilityState={{ busy: busy === true }}
    >
      {spec.title ? (
        <Typography.Paragraph type="body-sm" weight="medium">
          {spec.title}
        </Typography.Paragraph>
      ) : null}

      <View className="flex-row flex-wrap gap-2">
        {spec.options.map((option) => {
          const isChosen = chosen === option.id;
          const faded = chosen !== undefined && !isChosen;
          return (
            <Button
              key={option.id}
              variant={isChosen ? "primary" : "tertiary"}
              size="sm"
              className="rounded-full"
              style={faded ? { opacity: 0.45 } : undefined}
              isDisabled={locked}
              accessibilityState={{ selected: isChosen, disabled: locked }}
              onPress={() => choose(option.id)}
            >
              <Button.Label>{option.label}</Button.Label>
            </Button>
          );
        })}
      </View>

      {spec.allowText === true && !frozen ? (
        <View className="flex-row items-center gap-2 rounded-[18px] bg-control px-3 py-1.5">
          <TextInput
            accessibilityLabel={t("uiBlock.quick.textLabel")}
            editable={!locked}
            maxLength={UI_BLOCK_LIMITS.fieldValue}
            placeholder={t("uiBlock.quick.textPlaceholder")}
            placeholderTextColor={muted}
            {...selectionColorProps(foreground)}
            className="min-h-10 min-w-0 flex-1 font-sans text-foreground"
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={sendText}
          />
          <Button variant="primary" size="sm" isDisabled={locked || draft.trim() === ""} onPress={sendText}>
            <Button.Label>{t("uiBlock.quick.send")}</Button.Label>
          </Button>
        </View>
      ) : null}

      <UiBlockFooter status={state.status} error={error} onSkip={disabled ? undefined : onSkip} busy={busy} />
      {frozen && (chosen === UI_BLOCK_TEXT_ACTION_ID || state.status !== "answered") ? (
        <UiBlockOutcome status={state.status} outcome={state.outcome} />
      ) : null}
    </View>
  );
}

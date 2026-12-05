import type { NativeStackNavigationProp } from "expo-router/native-stack";
import { type ParamListBase, useNavigation } from "expo-router/react-navigation";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import { useEffect, useRef } from "react";
import { TextInput, type TextInputInstance, View } from "react-native";

import type { SheetFormFieldProps } from "@/shared/components/sheet-form-field.types";
import { APP_FONT } from "@/shared/lib/app-font";

/** Fallback delay when `autoFocus` mounts inside an already-settled sheet with no stack transition. */
const AUTO_FOCUS_FALLBACK_MS = 350;

export function SheetFormField({
  autoCapitalize,
  autoCorrect,
  autoFocus,
  editable,
  hint,
  trailing,
  inputMode,
  keyboardType,
  isRequired = false,
  label,
  maxLength,
  multiline = false,
  appearance = "default",
  hideLabel = false,
  textAlign,
  onChangeText,
  onSubmitEditing,
  placeholder,
  returnKeyType,
  secureTextEntry,
  value,
}: SheetFormFieldProps) {
  const [foreground, muted, border] = useThemeColor(["foreground", "muted", "border"]);
  const inputRef = useRef<TextInputInstance>(null);
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const minHeight = multiline ? 108 : 54;

  // Defer autoFocus until a presenting formSheet finishes transitioning so KeyboardAwareScrollView
  // measures the settled detent frame instead of jump-scrolling mid-presentation.
  useEffect(() => {
    if (!autoFocus || editable === false) return;
    let focused = false;
    const focusOnce = () => {
      if (focused) return;
      focused = true;
      inputRef.current?.focus();
    };
    const parent = navigation.getParent<NativeStackNavigationProp<ParamListBase> | undefined>();
    const unsubscribes = [
      navigation.addListener("transitionEnd", (event) => {
        if (event.data.closing) return;
        focusOnce();
      }),
      ...(parent
        ? [
            parent.addListener("transitionEnd", (event) => {
              if (event.data.closing) return;
              focusOnce();
            }),
          ]
        : []),
    ];
    const timer = setTimeout(focusOnce, AUTO_FOCUS_FALLBACK_MS);
    return () => {
      focused = true;
      clearTimeout(timer);
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [autoFocus, editable, navigation]);

  return (
    <View className="gap-2">
      {!hideLabel && (
        <Typography type="body-xs" className="px-4 text-grouped-secondary">
          {label}
          {isRequired ? " *" : ""}
        </Typography>
      )}
      <View
        className="bg-grouped"
        style={{
          borderColor: border,
          borderCurve: "continuous",
          borderRadius: 16,
          borderWidth: appearance === "soft" ? 0 : 1,
          minHeight,
          flexDirection: "row",
          alignItems: "center",
        }}
      >
        <TextInput
          ref={inputRef}
          accessibilityLabel={label}
          multiline={multiline}
          numberOfLines={multiline ? 4 : 1}
          textAlign={textAlign}
          textAlignVertical={multiline ? "top" : "center"}
          autoCapitalize={autoCapitalize}
          autoCorrect={autoCorrect}
          editable={editable}
          inputMode={inputMode}
          keyboardType={keyboardType}
          maxLength={maxLength}
          placeholder={placeholder}
          placeholderTextColor={muted}
          returnKeyType={returnKeyType}
          secureTextEntry={secureTextEntry}
          selectionColor={foreground}
          style={{
            flex: 1,
            minHeight,
            paddingHorizontal: 16,
            paddingVertical: multiline ? 14 : 12,
            color: String(foreground),
            fontFamily: APP_FONT,
            fontSize: 16,
          }}
          value={value}
          onChangeText={onChangeText}
          onSubmitEditing={onSubmitEditing ? () => onSubmitEditing() : undefined}
        />
        {trailing}
      </View>
      {hint ? (
        <View className="px-1">
          <Typography.Paragraph type="body-xs" className="text-text-secondary">
            {hint}
          </Typography.Paragraph>
        </View>
      ) : null}
    </View>
  );
}

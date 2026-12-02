import * as Clipboard from "expo-clipboard";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

const COPY_FEEDBACK_MS = 2000;

/**
 * Technical reference code of a failure, such as `signal/host_busy`, kept collapsed behind an
 * opt-in "Technical details" disclosure so non-technical owners never see raw error codes by
 * default. Renders nothing when the failure has no code.
 */
export function ErrorReference({
  reference,
  align,
  numberOfLines,
}: {
  reference: string | null | undefined;
  align?: "center";
  numberOfLines?: number;
}) {
  const { t } = useText();
  const muted = String(useThemeColor("muted"));
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  const [copiedFor, setCopiedFor] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  if (!reference) return null;

  const expanded = expandedFor === reference;
  const copied = copiedFor === reference;
  const compact = numberOfLines === 1;
  const detailsLabel = t("mobile.chat.error.technicalDetails");
  const codeLabel = t("error.reference.label", { code: reference });

  function toggle(): void {
    if (!reference) return;
    void haptics.selection();
    setExpandedFor((current) => (current === reference ? null : reference));
  }

  function copyCode(): void {
    if (!reference) return;
    const code = reference;
    void haptics.selection();
    void Clipboard.setStringAsync(code).then(
      () => {
        setCopiedFor(code);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedFor((current) => (current === code ? null : current));
        }, COPY_FEEDBACK_MS);
      },
      () => undefined,
    );
  }

  if (compact) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={expanded ? codeLabel : detailsLabel}
        hitSlop={8}
        onPress={toggle}
        className="shrink flex-row items-center gap-0.5"
      >
        {expanded ? (
          <Typography.Paragraph
            type="body-xs"
            align={align}
            className="shrink text-muted"
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            selectable
          >
            {codeLabel}
          </Typography.Paragraph>
        ) : (
          <>
            <ChevronRight size={11} color={muted} strokeWidth={2} />
            <Typography.Paragraph
              type="body-xs"
              align={align}
              className="shrink text-muted"
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
            >
              {detailsLabel}
            </Typography.Paragraph>
          </>
        )}
      </Pressable>
    );
  }

  return (
    <View className={align === "center" ? "items-center gap-1" : "items-start gap-1"}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        hitSlop={8}
        onPress={toggle}
        className="flex-row items-center gap-1"
      >
        {expanded ? (
          <ChevronDown size={12} color={muted} strokeWidth={2} />
        ) : (
          <ChevronRight size={12} color={muted} strokeWidth={2} />
        )}
        <Typography.Paragraph
          type="body-xs"
          align={align}
          className="text-muted"
          numberOfLines={numberOfLines}
          maxFontSizeMultiplier={1.2}
        >
          {detailsLabel}
        </Typography.Paragraph>
      </Pressable>
      {expanded ? (
        <View className={align === "center" ? "items-center gap-1" : "items-start gap-1"}>
          <Typography.Paragraph
            type="body-xs"
            align={align}
            className="text-muted"
            numberOfLines={numberOfLines}
            maxFontSizeMultiplier={1.2}
            selectable
          >
            {codeLabel}
          </Typography.Paragraph>
          <Pressable accessibilityRole="button" hitSlop={8} onPress={copyCode}>
            <Typography.Paragraph type="body-xs" align={align} className="text-accent" maxFontSizeMultiplier={1.2}>
              {t(copied ? "error.reference.copied" : "error.reference.copy")}
            </Typography.Paragraph>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

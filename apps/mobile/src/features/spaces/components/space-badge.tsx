import { avatarHueSwatch } from "@openbot/brand/bloub-avatar";
import type { AvatarHue } from "@openbot/contracts/ipc";
import { Typography } from "heroui-native";
import { memo } from "react";
import { View } from "react-native";

interface SpaceBadgeProps {
  name: string;
  icon: string | null;
  hue: AvatarHue | null;
  size?: number;
}

/** Compact rounded square mark for a space: shows its emoji or first letter, optionally tinted by its hue. */
export const SpaceBadge = memo(function SpaceBadge({ name, icon, hue, size = 28 }: SpaceBadgeProps) {
  const glyph = icon?.trim() || name.trim().slice(0, 1).toUpperCase() || "#";
  const tinted = hue !== null;
  const radius = Math.round(size * 0.28);
  const fontSize = Math.round(size * (icon?.trim() ? 0.54 : 0.46));

  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className={tinted ? "items-center justify-center" : "items-center justify-center bg-control"}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        borderCurve: "continuous",
        ...(tinted ? { backgroundColor: avatarHueSwatch(hue) } : undefined),
      }}
    >
      <Typography.Paragraph
        weight="semibold"
        numberOfLines={1}
        style={{
          fontSize,
          lineHeight: Math.round(fontSize * 1.2),
          ...(tinted ? { color: "#ffffff" } : undefined),
        }}
      >
        {glyph}
      </Typography.Paragraph>
    </View>
  );
});

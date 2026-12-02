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

/** First letters of up to two words, or first two characters of a single-word space name (matches Web `SpaceRail`). */
function spaceInitials(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  const letters = words.length > 1 ? words.slice(0, 2).map((word) => word[0]) : [...(words[0] ?? "")].slice(0, 2);
  return letters.join("").toLocaleUpperCase();
}

/** Compact rounded square mark for a space: shows its emoji or 2-letter initials, optionally tinted by its hue. */
export const SpaceBadge = memo(function SpaceBadge({ name, icon, hue, size = 28 }: SpaceBadgeProps) {
  const emoji = icon?.trim() ?? "";
  const glyph = emoji || spaceInitials(name) || "#";
  const tinted = hue !== null;
  const radius = Math.round(size * 0.28);
  const fontSize = Math.round(size * (emoji ? 0.54 : glyph.length > 1 ? 0.38 : 0.46));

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

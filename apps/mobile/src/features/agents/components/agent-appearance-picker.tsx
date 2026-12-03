import { AVATAR_HUE_CHOICES, avatarHueSwatch } from "@openbot/brand/bloub-avatar";
import { FACE_STYLES, rerollSeed, SKIN_TONES } from "@openbot/brand/faces";
import {
  AGENT_FACE_SEED_LIMIT,
  AGENT_FACE_SKINS,
  type AgentFaceSkin,
  type AgentFaceStyle,
} from "@openbot/contracts/agent-face";
import type { AvatarHue } from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import RotateCcw from "lucide-react-native/icons/rotate-ccw";
import Shuffle from "lucide-react-native/icons/shuffle";
import { memo, type ReactNode, useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import { useUniwind } from "uniwind";
import { AgentColorGlow, useAgentColorTransition } from "@/features/agents/components/agent-color-glow";
import { AtelierFaceThumbnail, resolveAtelierAgentHue } from "@/features/agents/components/atelier-face";
import { AvatarThumbnail, BloubAvatarPreview } from "@/features/agents/components/bloub-avatar";
import { createAvatarCandidates } from "@/features/agents/model/avatar-candidates";
import { useWorkspaceAppearance } from "@/features/workspace/components/workspace-theme-sync";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import type { AgentPhotoProps } from "./agent-photo";

const PREVIEW_SIZE = 144;
// Centred on the avatar. In a sheet with a clear header it reaches up behind the header's blur.
const GLOW_HEIGHT = 340;

export const HUE_LABELS = {
  0: "mobile.agent.appearance.hue.red",
  30: "mobile.agent.appearance.hue.orange",
  55: "mobile.agent.appearance.hue.yellow",
  100: "mobile.agent.appearance.hue.lime",
  150: "mobile.agent.appearance.hue.green",
  185: "mobile.agent.appearance.hue.cyan",
  215: "mobile.agent.appearance.hue.blue",
  245: "mobile.agent.appearance.hue.indigo",
  280: "mobile.agent.appearance.hue.violet",
  320: "mobile.agent.appearance.hue.magenta",
} as const satisfies Record<AvatarHue, MobileTextKey>;

export interface AgentFaceChange {
  faceStyle?: AgentFaceStyle | null;
  faceSeed?: string | null;
  faceSkin?: AgentFaceSkin | null;
}

interface AgentAppearancePickerProps extends AgentPhotoProps {
  seed: string;
  hue: AvatarHue | null;
  name: string;
  title?: string;
  nameField: ReactNode;
  photoField?: ReactNode;
  showFaces?: boolean;
  /** A glow in the agent colour behind the preview. */
  colorGlow?: boolean;
  disabled: boolean;
  onSeedChange: (seed: string) => void;
  onHueChange: (hue: AvatarHue | null) => void;
  /** Atelier face family override (`null` for workspace default). */
  faceStyle?: AgentFaceStyle | null;
  /** Atelier face re-roll seed override (`null` for agent seed). */
  faceSeed?: string | null;
  /** Atelier face skin tone override (`null` for workspace default). */
  faceSkin?: AgentFaceSkin | null;
  /** Saves an Atelier face change (family, re-roll seed, or skin tone). */
  onFaceChange?: (change: AgentFaceChange) => void;
}

/** Extracts the numeric re-roll index from a seed produced by `rerollSeed`, or 0 when absent. */
function rerollNumber(baseSeed: string, currentFaceSeed: string | null | undefined): number {
  if (!currentFaceSeed?.startsWith(`${baseSeed}#`)) return 0;
  const value = Number(currentFaceSeed.slice(baseSeed.length + 1));
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** Computes the next re-rolled face seed while staying within `AGENT_FACE_SEED_LIMIT`. */
function nextRerollSeed(seed: string, currentFaceSeed: string | null | undefined): string {
  const maxBaseLength = AGENT_FACE_SEED_LIMIT - 8;
  const base = seed.length > maxBaseLength ? seed.slice(0, maxBaseLength) : seed;
  return rerollSeed(base, rerollNumber(base, currentFaceSeed) + 1);
}

export function AgentAppearancePicker({
  agentId,
  serverId,
  imageUrl,
  seed,
  hue,
  name,
  title,
  nameField,
  photoField,
  showFaces = true,
  colorGlow = false,
  disabled,
  onSeedChange,
  onHueChange,
  faceStyle,
  faceSeed,
  faceSkin,
  onFaceChange,
}: AgentAppearancePickerProps) {
  const { t } = useText();
  const { theme: uniwindTheme } = useUniwind();
  const appearance = useWorkspaceAppearance(serverId);
  const useAtelierEditor = Boolean(onFaceChange);
  const [candidates, setCandidates] = useState(() => createAvatarCandidates(seed));
  const shuffle = useCallback(() => setCandidates((current) => createAvatarCandidates(seed, current)), [seed]);
  const targetColor = resolveAtelierAgentHue(seed, uniwindTheme).tile;
  const color = useAgentColorTransition(targetColor);

  return (
    <View className="gap-4">
      <View
        className="items-center gap-2"
        accessible
        accessibilityLabel={t("mobile.agent.appearance.preview", {
          name: name.trim() || t("mobile.agent.appearance.newAgent"),
        })}
      >
        {colorGlow ? <AgentColorGlow color={targetColor} centerY={PREVIEW_SIZE / 2} height={GLOW_HEIGHT} /> : null}
        <BloubAvatarPreview
          agentId={agentId}
          serverId={serverId}
          imageUrl={imageUrl}
          seed={seed}
          hue={hue}
          name={name}
          title={title}
          faceStyle={faceStyle}
          faceSeed={faceSeed}
          faceSkin={faceSkin}
          size={PREVIEW_SIZE}
          animatedColor={color}
        />
      </View>
      {nameField}
      {showFaces ? (
        useAtelierEditor && onFaceChange ? (
          <AtelierFaceOptions
            seed={seed}
            name={name}
            title={title}
            faceStyle={faceStyle ?? null}
            faceSeed={faceSeed ?? null}
            faceSkin={faceSkin ?? null}
            workspaceSkin={appearance?.skin}
            disabled={disabled}
            onFaceChange={onFaceChange}
            photoField={photoField}
          />
        ) : (
          <>
            <AvatarFaceOptions
              seeds={candidates.seeds}
              seed={seed}
              hue={hue}
              disabled={disabled}
              onSeedChange={onSeedChange}
              onShuffle={shuffle}
              photoField={photoField}
            />
            <AvatarHueOptions hue={hue} disabled={disabled} onHueChange={onHueChange} />
          </>
        )
      ) : photoField ? (
        <View className="flex-row flex-wrap items-center justify-center gap-2">{photoField}</View>
      ) : null}
    </View>
  );
}

const AtelierFaceOptions = memo(function AtelierFaceOptions({
  seed,
  name,
  title,
  faceStyle,
  faceSeed,
  faceSkin,
  workspaceSkin,
  disabled,
  onFaceChange,
  photoField,
}: {
  seed: string;
  name: string;
  title?: string;
  faceStyle: AgentFaceStyle | null;
  faceSeed: string | null;
  faceSkin: AgentFaceSkin | null;
  workspaceSkin?: AgentFaceSkin | "varied";
  disabled: boolean;
  onFaceChange: (change: AgentFaceChange) => void;
  photoField?: ReactNode;
}) {
  const { t } = useText();
  const foreground = useThemeColor("foreground");
  const hasCustomFace = Boolean(faceStyle || faceSeed || faceSkin);

  return (
    <View className="mt-2 gap-4">
      <View className="gap-2.5">
        <View className="flex-row items-center justify-between gap-2 px-1">
          <Typography type="body-sm" weight="semibold" className="text-foreground">
            {t("agentSettings.face.family")}
          </Typography>
          <View className="flex-row items-center gap-1.5">
            {hasCustomFace ? (
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                accessibilityLabel={t("agentSettings.face.reset")}
                isDisabled={disabled}
                onPress={() => {
                  void haptics.selection();
                  onFaceChange({ faceStyle: null, faceSeed: null, faceSkin: null });
                }}
              >
                <RotateCcw color={foreground} size={18} />
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              accessibilityLabel={t("agentSettings.face.newFace")}
              isDisabled={disabled}
              onPress={() => {
                void haptics.selection();
                onFaceChange({ faceSeed: nextRerollSeed(seed, faceSeed) });
              }}
            >
              <RefreshCw color={foreground} size={15} />
              <Button.Label>{t("agentSettings.face.newFace")}</Button.Label>
            </Button>
            {photoField}
          </View>
        </View>

        <View
          className="flex-row flex-wrap items-center justify-center gap-2.5"
          accessibilityRole="radiogroup"
          accessibilityLabel={t("agentSettings.face.family")}
        >
          {FACE_STYLES.map((family, index) => {
            const selected = faceStyle === family;
            return (
              <Pressable
                key={family}
                accessibilityRole="radio"
                accessibilityLabel={t("mobile.agent.appearance.face", { index: index + 1 })}
                accessibilityState={{ checked: selected, disabled }}
                disabled={disabled}
                onPress={() => {
                  void haptics.selection();
                  onFaceChange({ faceStyle: selected ? null : family });
                }}
                className={`items-center justify-center rounded-2xl border p-2 ${
                  selected ? "border-accent bg-accent/12" : "border-grouped-border bg-grouped"
                }`}
                style={({ pressed }) => ({ opacity: disabled ? 0.5 : pressed ? 0.75 : 1 })}
              >
                <AtelierFaceThumbnail
                  id={seed}
                  name={name}
                  title={title}
                  style={family}
                  faceSeed={faceSeed}
                  skin={faceSkin ?? workspaceSkin}
                  size={44}
                />
              </Pressable>
            );
          })}
        </View>
      </View>

      <View className="gap-2.5">
        <Typography type="body-sm" weight="semibold" className="px-1 text-foreground">
          {t("agentSettings.face.skin")}
        </Typography>
        <View
          className="flex-row flex-wrap items-center justify-center gap-2"
          accessibilityRole="radiogroup"
          accessibilityLabel={t("agentSettings.face.skin")}
        >
          <Button
            isIconOnly
            variant={faceSkin === null ? "secondary" : "ghost"}
            accessibilityRole="radio"
            accessibilityLabel={t("agentSettings.face.workspaceSkin")}
            accessibilityState={{ checked: faceSkin === null, disabled }}
            isDisabled={disabled}
            onPress={() => {
              void haptics.selection();
              onFaceChange({ faceSkin: null });
            }}
          >
            <Typography type="body-sm" weight="semibold" className="text-foreground">
              {t("agentSettings.avatar.autoInitial")}
            </Typography>
          </Button>
          {AGENT_FACE_SKINS.map((tone, index) => {
            const checked = faceSkin === tone;
            const swatch = SKIN_TONES[index] ?? SKIN_TONES[0];
            return (
              <Button
                key={tone}
                isIconOnly
                variant={checked ? "secondary" : "ghost"}
                accessibilityRole="radio"
                accessibilityLabel={`${t("agentSettings.face.skin")} ${tone}`}
                accessibilityState={{ checked, disabled }}
                isDisabled={disabled}
                onPress={() => {
                  void haptics.selection();
                  onFaceChange({ faceSkin: tone });
                }}
              >
                <View
                  className="size-6 rounded-full border border-grouped-border"
                  style={{ backgroundColor: swatch }}
                />
              </Button>
            );
          })}
        </View>
      </View>
    </View>
  );
});

// Memoized so typing in the name field does not re-render every choice.
const AvatarFaceOptions = memo(function AvatarFaceOptions({
  seeds,
  seed,
  hue,
  disabled,
  onSeedChange,
  onShuffle,
  photoField,
}: {
  seeds: string[];
  seed: string;
  hue: AvatarHue | null;
  disabled: boolean;
  onSeedChange: (seed: string) => void;
  onShuffle: () => void;
  photoField?: ReactNode;
}) {
  const { t } = useText();
  return (
    <View
      className="mt-4 flex-row flex-wrap items-center justify-center gap-2"
      accessibilityRole="radiogroup"
      accessibilityLabel={t("mobile.agent.appearance.faces")}
    >
      {seeds.map((candidate, index) => (
        <Button
          key={candidate}
          isIconOnly
          variant={seed === candidate ? "secondary" : "ghost"}
          accessibilityRole="radio"
          accessibilityLabel={t("mobile.agent.appearance.face", { index: index + 1 })}
          accessibilityState={{ checked: seed === candidate, disabled }}
          isDisabled={disabled}
          onPress={() => {
            void haptics.selection();
            onSeedChange(candidate);
          }}
        >
          {/* Android redraws each SVG in software on every frame of a colour fade, twelve at once here. */}
          <AvatarThumbnail seed={candidate} hue={hue} size={36} animateColor={!isAndroid} />
        </Button>
      ))}
      <Button
        isIconOnly
        variant="ghost"
        accessibilityLabel={t("mobile.agent.appearance.moreFaces")}
        isDisabled={disabled}
        onPress={() => {
          void haptics.selection();
          onShuffle();
        }}
      >
        <ShuffleIcon />
      </Button>
      {photoField}
    </View>
  );
});

const AvatarHueOptions = memo(function AvatarHueOptions({
  hue,
  disabled,
  onHueChange,
}: {
  hue: AvatarHue | null;
  disabled: boolean;
  onHueChange: (hue: AvatarHue | null) => void;
}) {
  const { t } = useText();
  return (
    <View
      className="mt-4 flex-row flex-wrap items-center justify-center gap-2"
      accessibilityRole="radiogroup"
      accessibilityLabel={t("mobile.agent.appearance.color")}
    >
      {AVATAR_HUE_CHOICES.map((option) => {
        // A stored hue 100 or 280 shows as its same-color choice.
        const checked = hue !== null && avatarHueSwatch(hue) === avatarHueSwatch(option.hue);
        return (
          <Button
            key={option.hue}
            isIconOnly
            variant={checked ? "secondary" : "ghost"}
            accessibilityRole="radio"
            accessibilityLabel={t(HUE_LABELS[option.hue])}
            accessibilityState={{ checked, disabled }}
            isDisabled={disabled}
            onPress={() => {
              void haptics.selection();
              onHueChange(option.hue);
            }}
          >
            <View className="size-6 rounded-full" style={{ backgroundColor: avatarHueSwatch(option.hue) }} />
          </Button>
        );
      })}
      <Button
        isIconOnly
        variant={hue === null ? "secondary" : "ghost"}
        accessibilityRole="radio"
        accessibilityLabel={t("mobile.agent.appearance.automatic")}
        accessibilityState={{ checked: hue === null, disabled }}
        isDisabled={disabled}
        onPress={() => {
          void haptics.selection();
          onHueChange(null);
        }}
      >
        <Typography type="body-sm" className="font-semibold text-foreground">
          {t("mobile.agent.appearance.automaticShort")}
        </Typography>
      </Button>
    </View>
  );
});

function ShuffleIcon() {
  const foreground = useThemeColor("foreground");
  return <Shuffle color={foreground} size={20} />;
}

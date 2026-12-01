import {
  type UiBlockResponse,
  type UiBlockSpec,
  type UiBlockState,
  type UiBlockStatus,
  validateUiBlockResponse,
} from "@openbot/contracts/ui-blocks";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import CircleCheck from "lucide-react-native/icons/circle-check";
import Clock3 from "lucide-react-native/icons/clock-3";
import X from "lucide-react-native/icons/x";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useCSSVariable } from "uniwind";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

const STATUS_LABEL = {
  pending: "uiBlock.status.pending",
  answered: "uiBlock.status.answered",
  expired: "uiBlock.status.expired",
  closed: "uiBlock.status.closed",
} as const satisfies Record<UiBlockStatus, MobileTextKey>;

export const PENDING_UI_BLOCK_STATE: UiBlockState = { status: "pending" };

export function resolveUiBlockState(state?: UiBlockState): UiBlockState {
  return state ?? PENDING_UI_BLOCK_STATE;
}

/** Checks the response against the spec and passes it to `onRespond`. Returns false when invalid. */
export function sendUiBlockResponse(
  spec: UiBlockSpec,
  response: UiBlockResponse,
  onRespond: (response: UiBlockResponse) => void,
): boolean {
  const valid = validateUiBlockResponse(spec, response);
  if (valid === null) return false;
  onRespond(valid);
  return true;
}

/** Letter badge for choice index: A, B, C... */
export function optionLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

export interface MobileUiBlockProps<Spec extends UiBlockSpec> {
  spec: Spec;
  state?: UiBlockState;
  onRespond: (response: UiBlockResponse) => void;
  disabled?: boolean;
  busy?: boolean;
  error?: string;
  onSkip?: () => void;
}

/** The line under a frozen block: the chosen answer or why no answer was stored. */
export function UiBlockOutcome({ status, outcome }: { status: UiBlockStatus; outcome?: string }) {
  const { t } = useText();
  const muted = useThemeColor("muted");
  const [successText] = useCSSVariable(["--openbot-success-text"]);
  const text =
    outcome ??
    (status === "expired" ? t("uiBlock.outcome.expired") : status === "closed" ? t("uiBlock.outcome.closed") : "");
  if (status === "pending" || text === "") return null;

  return (
    <View className="flex-row items-center gap-2 pt-1">
      {status === "answered" ? (
        <CircleCheck size={15} color={String(successText)} strokeWidth={2} />
      ) : status === "expired" ? (
        <Clock3 size={15} color={String(muted)} strokeWidth={2} />
      ) : (
        <X size={15} color={String(muted)} strokeWidth={2} />
      )}
      <Typography.Paragraph
        type="body-sm"
        weight={status === "answered" ? "medium" : "normal"}
        className={status === "answered" ? "min-w-0 flex-1 text-foreground" : "min-w-0 flex-1 text-text-secondary"}
      >
        {text}
      </Typography.Paragraph>
    </View>
  );
}

/** The end of an open block: error alert and optional Skip action. */
export function UiBlockFooter({
  status,
  error,
  onSkip,
  busy,
  disabled,
}: {
  status: UiBlockStatus;
  error?: string;
  onSkip?: () => void;
  busy?: boolean;
  disabled?: boolean;
}) {
  const { t } = useText();
  if (status !== "pending" || (!error && !onSkip)) return null;

  return (
    <View className="gap-2 pt-1">
      {error ? (
        <Typography.Paragraph type="body-xs" className="text-danger-text" accessibilityRole="alert">
          {error}
        </Typography.Paragraph>
      ) : null}
      {onSkip ? (
        <View className="flex-row justify-end">
          <Button
            variant="ghost"
            size="sm"
            isDisabled={busy === true || disabled === true}
            onPress={() => {
              void haptics.selection();
              onSkip();
            }}
          >
            <Button.Label className="text-text-secondary">{t("uiBlock.skip")}</Button.Label>
          </Button>
        </View>
      ) : null}
    </View>
  );
}

export interface UiBlockCardProps {
  title?: string;
  subtitle?: string;
  status: UiBlockStatus;
  outcome?: string;
  danger?: boolean;
  busy?: boolean;
  error?: string;
  onSkip?: () => void;
  children?: ReactNode;
}

/** Shared frame for interactive chat blocks: title, subtitle, status badge, body, footer, and outcome. */
export function UiBlockCard({
  title,
  subtitle,
  status,
  outcome,
  danger,
  busy,
  error,
  onSkip,
  children,
}: UiBlockCardProps) {
  const { t } = useText();
  const muted = useThemeColor("muted");
  const [warningText, successText, dangerColor] = useCSSVariable([
    "--openbot-warning-text",
    "--openbot-success-text",
    "--openbot-danger",
  ]);
  const statusLabel = t(STATUS_LABEL[status]);
  const statusColor =
    status === "pending" ? String(warningText) : status === "answered" ? String(successText) : String(muted);

  return (
    <View
      className="w-full max-w-[92%] self-start gap-3 rounded-[26px] bg-control/60 px-4 py-3.5"
      style={[
        { borderCurve: "continuous" },
        danger && status === "pending" ? { borderWidth: 1, borderColor: `${String(dangerColor)}55` } : undefined,
      ]}
      accessibilityState={{ busy: busy === true }}
    >
      <View className="flex-row items-start justify-between gap-2">
        <View className="min-w-0 flex-1 gap-0.5">
          {title ? (
            <Typography.Paragraph weight="semibold" accessibilityRole="header">
              {title}
            </Typography.Paragraph>
          ) : null}
          {subtitle ? (
            <Typography.Paragraph type="body-xs" className="text-text-secondary">
              {subtitle}
            </Typography.Paragraph>
          ) : null}
        </View>
        <View className="flex-row items-center gap-1 rounded-full bg-control px-2.5 py-1">
          {status === "pending" ? (
            <Spinner size="sm" color={statusColor} />
          ) : status === "answered" ? (
            <Check size={12} color={statusColor} strokeWidth={2.4} />
          ) : null}
          <Typography.Paragraph type="body-xs" weight="medium" style={{ color: statusColor }}>
            {statusLabel}
          </Typography.Paragraph>
        </View>
      </View>

      <View className="gap-2.5">{children}</View>

      <UiBlockFooter status={status} error={error} onSkip={onSkip} busy={busy} />
      <UiBlockOutcome status={status} outcome={outcome} />
    </View>
  );
}

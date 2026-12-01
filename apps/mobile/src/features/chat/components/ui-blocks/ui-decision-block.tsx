import { ownerDecisionView, type UiAction, type UiConfirmBlock as UiConfirmSpec } from "@openbot/contracts/ui-blocks";
import { isAdsManager, linkPlace } from "@openbot/team-client/ui-block-helpers";
import { Button, Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ExternalLink from "lucide-react-native/icons/external-link";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";
import { type MobileUiBlockProps, resolveUiBlockState, sendUiBlockResponse, UiBlockCard } from "./ui-block-card";

export interface UiDecisionBlockProps extends MobileUiBlockProps<UiConfirmSpec> {
  /** Renders `spec.preview` as safe Markdown. Falls back to plain text when omitted. */
  renderPreview?: (markdown: string) => ReactNode;
  /** Opens the card's external link. */
  onOpenLink?: (url: string) => void;
  /** True when the original call ended and the card still accepts a late answer. */
  lateAnswer?: boolean;
  /** Fallback agent name when the card does not include `Asked by`. */
  askerName?: string;
}

/** Native owner decision card (`request_decision`) with options, consequences, amount, and link. */
export function UiDecisionBlock({
  spec,
  state,
  onRespond,
  disabled,
  busy,
  error,
  onSkip,
  renderPreview,
  onOpenLink,
  lateAnswer,
  askerName,
}: UiDecisionBlockProps) {
  const { t, sourceText } = useText();
  const [foreground, accent, accentForeground] = useThemeColor(["foreground", "accent", "accent-foreground"]);
  const [warningText] = useCSSVariable(["--openbot-warning-text"]);
  const [technicalOpen, setTechnicalOpen] = useState(false);

  const view = ownerDecisionView(spec);
  const stored = resolveUiBlockState(state);
  const open = stored.status === "pending" || (lateAnswer === true && stored.status === "expired");
  const status = open ? "pending" : stored.status;
  const locked = !open || disabled === true || busy === true;
  const askedBy = view.askedBy ?? askerName;
  const asker = askedBy ?? t("uiBlock.decision.theAgent");

  const respond = (action: UiAction) => {
    if (locked) return;
    void haptics.selection();
    sendUiBlockResponse(spec, { actionId: action.id }, onRespond);
  };

  return (
    <UiBlockCard
      title={spec.title}
      subtitle={askedBy ? t("uiBlock.decision.askedBy", { name: askedBy }) : undefined}
      status={status}
      outcome={stored.outcome}
      busy={busy}
      error={error}
      onSkip={disabled || !open ? undefined : onSkip}
    >
      {view.escalated ? (
        <Typography.Paragraph type="body-xs" style={{ color: String(warningText) }}>
          {sourceText(view.escalated)}
        </Typography.Paragraph>
      ) : null}

      {open && lateAnswer === true && stored.status === "expired" ? (
        <Typography.Paragraph type="body-xs" className="text-text-secondary">
          {t("uiBlock.decision.lateNote", { name: asker })}
        </Typography.Paragraph>
      ) : null}

      {view.amount ? (
        <View className="flex-row items-center gap-2 self-start rounded-full bg-control px-3 py-1">
          <Typography.Paragraph type="body-xs" className="text-text-secondary">
            {t("uiBlock.decision.amount")}
          </Typography.Paragraph>
          <Typography.Paragraph type="body-sm" weight="semibold">
            {sourceText(view.amount)}
          </Typography.Paragraph>
        </View>
      ) : null}

      {view.preview ? (
        <View className="rounded-[18px] bg-control px-3 py-2.5" style={{ borderCurve: "continuous" }}>
          {renderPreview ? (
            renderPreview(view.preview)
          ) : (
            <Typography.Paragraph type="body-sm">{view.preview}</Typography.Paragraph>
          )}
        </View>
      ) : null}

      {view.link ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          isDisabled={!onOpenLink}
          onPress={() => {
            if (!view.link || !onOpenLink) return;
            void haptics.impact("soft");
            onOpenLink(view.link);
          }}
        >
          <ExternalLink size={14} color={String(foreground)} strokeWidth={2} />
          <Button.Label>
            {isAdsManager(view.link)
              ? t("uiBlock.decision.openCampaign", { place: linkPlace(view.link) })
              : t("uiBlock.decision.openLink", { place: linkPlace(view.link) })}
          </Button.Label>
        </Button>
      ) : null}

      {open ? (
        <View className="gap-2">
          <Typography.Paragraph type="body-xs" weight="medium" className="text-text-secondary">
            {lateAnswer === true && stored.status === "expired"
              ? t("uiBlock.decision.answerAnyway")
              : t("uiBlock.decision.choose")}
          </Typography.Paragraph>

          <View className="gap-2">
            {view.options.map((option) => (
              <Pressable
                key={option.action.id}
                accessibilityRole="button"
                accessibilityState={{ disabled: locked }}
                disabled={locked}
                onPress={() => respond(option.action)}
                className={
                  option.recommended
                    ? "gap-1 rounded-[18px] bg-accent px-3.5 py-3"
                    : "gap-1 rounded-[18px] bg-control px-3.5 py-3"
                }
                style={({ pressed }) => ({
                  borderCurve: "continuous",
                  opacity: locked ? 0.5 : pressed ? 0.78 : 1,
                })}
              >
                <View className="flex-row flex-wrap items-center justify-between gap-2">
                  <Typography.Paragraph
                    type="body-sm"
                    weight="semibold"
                    className="min-w-0 flex-1"
                    style={option.recommended ? { color: String(accentForeground) } : undefined}
                  >
                    {option.action.label}
                  </Typography.Paragraph>
                  {option.recommended ? (
                    <View
                      className="rounded-full px-2 py-0.5"
                      style={{ backgroundColor: `${String(accentForeground)}24` }}
                    >
                      <Typography.Paragraph
                        type="body-xs"
                        weight="semibold"
                        style={{ color: String(accentForeground) }}
                      >
                        {t("uiBlock.decision.recommended")}
                      </Typography.Paragraph>
                    </View>
                  ) : null}
                </View>
                {option.consequence ? (
                  <Typography.Paragraph
                    type="body-xs"
                    className={option.recommended ? undefined : "text-text-secondary"}
                    style={option.recommended ? { color: String(accentForeground), opacity: 0.9 } : undefined}
                  >
                    {option.consequence}
                  </Typography.Paragraph>
                ) : null}
              </Pressable>
            ))}
          </View>

          {view.others.length > 0 || busy ? (
            <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
              {view.others.map((action) => (
                <Button
                  key={action.id}
                  variant={action.style === "ghost" ? "ghost" : "tertiary"}
                  size="sm"
                  className="rounded-full"
                  isDisabled={locked}
                  onPress={() => respond(action)}
                >
                  <Button.Label>{action.label}</Button.Label>
                </Button>
              ))}
              {busy ? (
                <View className="flex-row items-center gap-1.5">
                  <Spinner size="sm" color={String(accent)} />
                  <Typography.Paragraph type="body-xs" className="text-text-secondary">
                    {t("common.sending")}
                  </Typography.Paragraph>
                </View>
              ) : null}
            </View>
          ) : null}

          <Typography.Paragraph type="body-xs" className="text-text-secondary">
            {t("uiBlock.decision.after", { name: asker })}
          </Typography.Paragraph>
        </View>
      ) : null}

      {view.ticket || view.link ? (
        <View className="gap-1.5 pt-0.5">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: technicalOpen }}
            onPress={() => {
              void haptics.selection();
              setTechnicalOpen((current) => !current);
            }}
          >
            <Typography.Paragraph type="body-xs" className="text-muted">
              {t("uiBlock.decision.technical")}
            </Typography.Paragraph>
          </Pressable>
          {technicalOpen ? (
            <View className="gap-1.5 rounded-[16px] bg-control px-3 py-2.5" style={{ borderCurve: "continuous" }}>
              {view.ticket ? (
                <View className="gap-0.5">
                  <Typography.Paragraph type="body-xs" className="text-muted">
                    {t("uiBlock.decision.ticket")}
                  </Typography.Paragraph>
                  <Typography.Paragraph type="body-xs" selectable>
                    {view.ticket}
                  </Typography.Paragraph>
                </View>
              ) : null}
              {view.link ? (
                <View className="gap-0.5">
                  <Typography.Paragraph type="body-xs" className="text-muted">
                    {t("uiBlock.decision.address")}
                  </Typography.Paragraph>
                  <Typography.Paragraph type="body-xs" selectable>
                    {view.link}
                  </Typography.Paragraph>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </UiBlockCard>
  );
}

import {
  BILLING_PLANS,
  type BillingInterval,
  type BillingPlanId,
  type BillingPortalRequest,
  type BillingServerPlan,
  type BillingState,
  type BillingSubscriptionStatus,
  isOpenBillingStatus,
  memberLimitForPlan,
  parseBillingSessionUrl,
  parseBillingState,
  siteLimitForPlan,
} from "@openbot/contracts/billing";
import type { HostedServerList, HostedServerSummary } from "@openbot/contracts/hosted-servers";
import { type LicenseState, parseLicenseState } from "@openbot/contracts/license";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { useLocalSearchParams } from "expo-router";
import { Chip, Skeleton, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import CreditCard from "lucide-react-native/icons/credit-card";
import Monitor from "lucide-react-native/icons/monitor";
import { useCallback, useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { type MobileSession, requestMobileAccount } from "@/features/auth/api/mobile-auth";
import { useMobileSession } from "@/features/auth/context/mobile-session-context";
import { hostedServerCalls } from "@/features/servers/api/hosted-servers";
import { TrailingValue } from "@/features/servers/components/trailing-value";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { useMobileWorkspace } from "@/features/workspace/context/mobile-workspace-context";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";

const PLAN_NAME_KEY = {
  starter: "billing.plan.starter",
  standard: "billing.plan.standard",
  pro: "billing.plan.pro",
} as const satisfies Record<BillingPlanId, MobileTextKey>;

const INTERVAL_KEY = {
  month: "billing.interval.month",
  year: "billing.interval.year",
} as const satisfies Record<BillingInterval, MobileTextKey>;

const DATE_FORMAT = { dateStyle: "medium" } as const satisfies Intl.DateTimeFormatOptions;

interface BillingSnapshot {
  billing: BillingState;
  license: LicenseState | null;
  hosted: HostedServerList | null;
}

function statusBadge(
  status: BillingSubscriptionStatus,
): { key: MobileTextKey; color: "accent" | "danger" | "warning" | "success" } | null {
  switch (status) {
    case "active":
      return { key: "mobile.server.routines.status.active", color: "success" };
    case "trialing":
      return { key: "billing.status.trialing", color: "accent" };
    case "past_due":
    case "unpaid":
      return { key: "billing.status.paymentFailed", color: "danger" };
    case "paused":
      return { key: "billing.status.paused", color: "warning" };
    case "canceled":
    case "incomplete_expired":
      return { key: "billing.license.status.ended", color: "danger" };
    default:
      return null;
  }
}

async function readBillingSnapshot(session: MobileSession, loadFailedText: string): Promise<BillingSnapshot> {
  const [billing, licenseResult, hostedResult] = await Promise.all([
    requestMobileAccount(session, "/v1/me/billing/", {}, parseBillingState, loadFailedText),
    requestMobileAccount(session, "/v1/me/license/", {}, parseLicenseState, loadFailedText).catch(() => null),
    hostedServerCalls(session)
      .list()
      .catch(() => null),
  ]);
  return { billing, license: licenseResult, hosted: hostedResult };
}

/**
 * Server settings > Billing: shows the server's plan, subscription status, seats and storage
 * limits, and the account license. App Store and Play Store rules forbid external purchases and
 * pricing links on mobile, so iOS and Android show informational status and desktop instructions
 * only (matching `HostedServerPlansScreen`). Portal opening is enabled only on non-store web.
 */
export function ServerBillingScreen() {
  const { t, format, errorMessage } = useText();
  const [foreground] = useThemeColor(["foreground"]);
  const { serverId } = useLocalSearchParams<{ serverId?: string }>();
  const { session } = useMobileSession();
  const { servers, activeServer, memberCountByServer } = useMobileWorkspace();

  const targetServerId = typeof serverId === "string" && serverId ? serverId : activeServer.id;
  const server = servers.find((item) => item.id === targetServerId) ?? activeServer;
  const memberCount = memberCountByServer[targetServerId];

  const [snapshot, setSnapshot] = useState<BillingSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await readBillingSnapshot(session, t("billing.loadFailed"));
      setSnapshot(next);
    } catch (caught: unknown) {
      setError(errorMessage(caught, t("billing.loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [errorMessage, session, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const portalPermitted = !isIOS && !isAndroid;

  const openPortal = useCallback(
    async (portal: BillingPortalRequest) => {
      if (!portalPermitted || !session || openingPortal) return;
      setOpeningPortal(true);
      setPortalError(null);
      try {
        const url = await requestMobileAccount(
          session,
          "/v1/me/billing/portal",
          { method: "POST", body: JSON.stringify(portal) },
          parseBillingSessionUrl,
          t("billing.portalFailed"),
        );
        await Linking.openURL(url);
        void haptics.notification("success");
      } catch (caught: unknown) {
        void haptics.notification("error");
        setPortalError(errorMessage(caught, t("billing.portalFailed")));
      } finally {
        setOpeningPortal(false);
      }
    },
    [errorMessage, openingPortal, portalPermitted, session, t],
  );

  if (!session) {
    return (
      <SettingsContent>
        <SettingsNote>{t("billing.unavailable")}</SettingsNote>
      </SettingsContent>
    );
  }

  if (loading && !snapshot) {
    return (
      <SettingsContent>
        <BillingLoading label={t("billing.loading")} />
      </SettingsContent>
    );
  }

  if (!snapshot) {
    return (
      <SettingsContent>
        {error ? (
          <Typography.Paragraph accessibilityRole="alert" className="px-4 text-danger-text">
            {error}
          </Typography.Paragraph>
        ) : null}
        <SettingsSection>
          <SettingsRow disclosure={false} onPress={() => void load()}>
            <Typography.Paragraph className="text-accent">{t("common.tryAgain")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      </SettingsContent>
    );
  }

  const { billing, license, hosted } = snapshot;

  if (!billing.available) {
    return (
      <SettingsContent>
        <SettingsNote>{t("billing.unavailable")}</SettingsNote>
      </SettingsContent>
    );
  }

  const currentPlan: BillingServerPlan | null =
    billing.servers.find((entry) => entry.serverId === targetServerId) ?? null;
  const currentHosted: HostedServerSummary | null =
    hosted?.servers.find((entry) => entry.serverId === targetServerId && entry.state !== "deleted") ?? null;
  const otherPlans = billing.servers.filter((entry) => entry.serverId !== targetServerId);
  const anyPaymentFailed = billing.servers.some((entry) => entry.status === "past_due" || entry.status === "unpaid");

  const planId: BillingPlanId | null = currentPlan?.plan ?? currentHosted?.plan ?? null;
  const planSpec = planId ? (BILLING_PLANS.find((candidate) => candidate.id === planId) ?? null) : null;
  const effectiveMemberLimit = server.memberLimit ?? memberLimitForPlan(planId);
  const effectiveStorageGb = planSpec?.storageGb ?? null;
  const effectiveSiteLimit = siteLimitForPlan(planId);

  const badge = currentPlan ? statusBadge(currentPlan.status) : null;

  const renewalText = (() => {
    if (!currentPlan) return null;
    if (currentHosted?.deletionScheduledAt != null) {
      return t("billing.lifecycle.deletesOn", { date: format.date(currentHosted.deletionScheduledAt, DATE_FORMAT) });
    }
    if (currentPlan.currentPeriodEnd === null) return null;
    const date = format.date(currentPlan.currentPeriodEnd, DATE_FORMAT);
    return currentPlan.cancelAtPeriodEnd ? t("billing.server.ends", { date }) : t("billing.server.renews", { date });
  })();

  const renewalFooter = (() => {
    if (!currentPlan) return undefined;
    if (currentHosted?.deletionScheduledAt != null) return t("billing.lifecycle.scheduledDescription");
    if (currentPlan.cancelAtPeriodEnd) return t("billing.lifecycle.dataStays");
    if (isOpenBillingStatus(currentPlan.status)) return t("billing.lifecycle.renews");
    return undefined;
  })();

  return (
    <SettingsContent>
      {anyPaymentFailed ? (
        <SettingsSection>
          <SettingsRow disclosure={false}>
            <Typography.Paragraph accessibilityRole="alert" className="text-danger-text">
              {t("billing.paymentFailed")}
            </Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("billing.servers.title")} footer={renewalFooter}>
        <SettingsRow disclosure={false} trailing={<TrailingValue value={server.name} />}>
          <Typography.Paragraph>{t("billing.lifecycle.serverLabel")}</Typography.Paragraph>
        </SettingsRow>

        {currentPlan && planSpec ? (
          <>
            <SettingsRow
              disclosure={false}
              supportingText={t(INTERVAL_KEY[currentPlan.interval])}
              trailing={
                badge ? (
                  <Chip size="sm" variant="soft" color={badge.color}>
                    <Chip.Label>{t(badge.key)}</Chip.Label>
                  </Chip>
                ) : undefined
              }
            >
              <Typography.Paragraph weight="semibold">
                {t("billing.server.summary", {
                  plan: t(PLAN_NAME_KEY[currentPlan.plan]),
                  size: effectiveStorageGb ?? planSpec.storageGb,
                })}
              </Typography.Paragraph>
            </SettingsRow>

            {renewalText ? (
              <SettingsRow disclosure={false} trailing={<TrailingValue value={renewalText} />}>
                <Typography.Paragraph>
                  {currentPlan.cancelAtPeriodEnd
                    ? t("billing.lifecycle.planEndsLabel")
                    : t("billing.lifecycle.renewalLabel")}
                </Typography.Paragraph>
              </SettingsRow>
            ) : null}
          </>
        ) : (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">{t("billing.empty")}</Typography.Paragraph>
          </SettingsRow>
        )}

        <SettingsRow
          disclosure={false}
          trailing={
            <TrailingValue
              value={
                memberCount !== undefined
                  ? t("mobile.server.members.limitCount", { count: memberCount, limit: effectiveMemberLimit })
                  : t("mobile.server.hosted.members", { count: effectiveMemberLimit })
              }
            />
          }
        >
          <Typography.Paragraph>{t("mobile.server.settings.members")}</Typography.Paragraph>
        </SettingsRow>

        {effectiveStorageGb !== null ? (
          <SettingsRow
            disclosure={false}
            trailing={<TrailingValue value={t("mobile.server.hosted.storage", { count: effectiveStorageGb })} />}
          >
            <Typography.Paragraph>{t("mobile.server.settings.storage")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}

        <SettingsRow disclosure={false} trailing={<TrailingValue value={format.number(effectiveSiteLimit)} />}>
          <Typography.Paragraph>{t("mobile.server.settings.sites")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>

      {license?.available ? <LicenseSummarySection licenseState={license} /> : null}

      {otherPlans.length > 0 ? (
        <SettingsSection title={t("billing.otherServers")}>
          {otherPlans.map((entry) => {
            const spec = BILLING_PLANS.find((candidate) => candidate.id === entry.plan);
            const entryBadge = statusBadge(entry.status);
            const detail = spec
              ? `${t("billing.server.summary", { plan: t(PLAN_NAME_KEY[entry.plan]), size: spec.storageGb })} · ${t(INTERVAL_KEY[entry.interval])}`
              : `${t(PLAN_NAME_KEY[entry.plan])} · ${t(INTERVAL_KEY[entry.interval])}`;
            return (
              <SettingsRow
                key={entry.subscriptionId}
                disclosure={false}
                supportingText={detail}
                trailing={
                  entryBadge ? (
                    <Chip size="sm" variant="soft" color={entryBadge.color}>
                      <Chip.Label>{t(entryBadge.key)}</Chip.Label>
                    </Chip>
                  ) : undefined
                }
              >
                <Typography.Paragraph numberOfLines={1}>
                  {entry.serverName ?? t("billing.server.unnamed")}
                </Typography.Paragraph>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      ) : null}

      {portalPermitted && billing.hasCustomer ? (
        <SettingsSection footer={portalError ?? undefined}>
          <SettingsRow
            disclosure={false}
            disabled={openingPortal}
            leading={<CreditCard color={foreground} size={20} strokeWidth={1.75} />}
            onPress={() => void openPortal({ flow: "manage" })}
          >
            <Typography.Paragraph className="text-accent">
              {openingPortal ? t("billing.opening") : t("billing.manage")}
            </Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : (
        <SettingsSection title={t("mobile.server.hosted.computer.title")}>
          <SettingsRow
            disclosure={false}
            leading={<CreditCard color={foreground} size={20} strokeWidth={1.75} />}
            supportingText={t("mobile.server.hosted.computer.changeHint")}
          >
            <Typography.Paragraph>{t("mobile.server.hosted.computer.change")}</Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            disclosure={false}
            leading={<Monitor color={foreground} size={20} strokeWidth={1.75} />}
            supportingText={t("mobile.server.hosted.computer.addHint")}
          >
            <Typography.Paragraph>{t("mobile.server.hosted.computer.add")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      )}
    </SettingsContent>
  );
}

function LicenseSummarySection({ licenseState }: { licenseState: LicenseState }) {
  const { t, format } = useText();
  const activeLicense = licenseState.license;

  if (activeLicense && isOpenBillingStatus(activeLicense.status)) {
    const badge = statusBadge(activeLicense.status);
    const overLimit = licenseState.used > activeLicense.users;
    const failedPayment = activeLicense.status === "past_due" || activeLicense.status === "unpaid";
    const periodText =
      activeLicense.currentPeriodEnd !== null
        ? activeLicense.cancelAtPeriodEnd
          ? t("billing.server.ends", { date: format.date(activeLicense.currentPeriodEnd, DATE_FORMAT) })
          : t("billing.server.renews", { date: format.date(activeLicense.currentPeriodEnd, DATE_FORMAT) })
        : null;

    return (
      <SettingsSection
        title={t("billing.license.title")}
        footer={
          failedPayment
            ? t("billing.license.paymentFailed")
            : overLimit
              ? t("billing.license.overLimit", { used: licenseState.used, users: activeLicense.users })
              : t("billing.license.users.description", { used: licenseState.used, users: activeLicense.users })
        }
      >
        <SettingsRow
          disclosure={false}
          supportingText={periodText ?? undefined}
          trailing={
            badge ? (
              <Chip size="sm" variant="soft" color={badge.color}>
                <Chip.Label>{t(badge.key)}</Chip.Label>
              </Chip>
            ) : undefined
          }
        >
          <Typography.Paragraph weight="semibold">{t("billing.license.work.title")}</Typography.Paragraph>
        </SettingsRow>
        <SettingsRow
          disclosure={false}
          trailing={
            <TrailingValue
              value={t("billing.license.work.used", { used: licenseState.used, users: activeLicense.users })}
            />
          }
        >
          <Typography.Paragraph>{t("billing.license.users.label")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    );
  }

  if (licenseState.coveredBy.length > 0) {
    const owners = licenseState.coveredBy.map((entry) => entry.ownerName ?? entry.ownerEmail).join(", ");
    return (
      <SettingsSection title={t("billing.license.title")}>
        <SettingsRow disclosure={false} supportingText={t("billing.license.covered.description", { owners })}>
          <Typography.Paragraph>{t("billing.license.covered.title")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
    );
  }

  const endedText =
    activeLicense?.currentPeriodEnd != null
      ? t("billing.license.ended", { date: format.date(activeLicense.currentPeriodEnd, DATE_FORMAT) })
      : t("billing.license.personal.description");

  return (
    <SettingsSection title={t("billing.license.title")}>
      <SettingsRow disclosure={false} supportingText={endedText}>
        <Typography.Paragraph>{t("billing.license.personal.title")}</Typography.Paragraph>
      </SettingsRow>
    </SettingsSection>
  );
}

function BillingLoading({ label }: { label: string }) {
  return (
    <View accessible accessibilityLabel={label} className="gap-6">
      <View className="gap-2">
        <Skeleton className="mx-4 h-3 w-24 rounded-full" />
        <View className="overflow-hidden rounded-grouped bg-grouped">
          {[0, 1, 2].map((index) => (
            <View key={index}>
              {index > 0 ? <View className="ml-4 h-px bg-grouped-border" /> : null}
              <View className="gap-2 px-4 py-3">
                <Skeleton className="h-4 w-32 rounded-full" />
                <Skeleton className="h-3 w-2/3 rounded-full" />
              </View>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

import {
  isPlaybookSlug,
  type ModelSavingsSnapshot,
  type PerformanceGrade,
  type PerformanceReview,
  PLAYBOOK_CONTENT_LIMIT,
  type PlaybookCandidate,
  type PlaybookProposal,
  type RolePlaybook,
  type RolePlaybooksSnapshot,
} from "@openbot/contracts/agent-efficiency";
import {
  addedLines,
  type LearningChange,
  type LearningDecision,
  type LearningReviewItem,
  type LearningSettings,
  type LearningSource,
  type LearningState,
  removedLines,
  SPACE_ENTITY_TYPES,
  type SpaceDecision,
  type SpaceEntity,
  type SpaceEntityType,
  type SpaceKnowledge,
} from "@openbot/contracts/agent-learning";
import { canAdministerServer } from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { hostEfficiencyCalls, type RemoveSpaceKnowledgeInput } from "@openbot/team-client/efficiency-port";
import { Stack, useLocalSearchParams } from "expo-router";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { Button, Input, Spinner, TextArea, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import BookOpen from "lucide-react-native/icons/book-open";
import Brain from "lucide-react-native/icons/brain";
import ClipboardCheck from "lucide-react-native/icons/clipboard-check";
import Download from "lucide-react-native/icons/download";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import Sparkles from "lucide-react-native/icons/sparkles";
import Trash2 from "lucide-react-native/icons/trash";
import X from "lucide-react-native/icons/x";
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  Keyboard,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  type ScrollViewProps,
  View,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable, useUniwind, withUniwind } from "uniwind";
import { refreshDecisionQueue } from "@/features/needs-you/model/use-decision-queue";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { createSpaceMembership } from "@/features/spaces/model/space-filter";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { openAgentChat as navigateToAgentChat } from "@/shared/lib/app-navigation";
import { mobileDeviceSeenStore, useDeviceSeenIds } from "@/shared/lib/device-seen-storage";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { type MobileText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

const StyledKeyboardAwareScrollView = withUniwind(KeyboardAwareScrollView);

function renderKeyboardAwareScroll(props: ScrollViewProps) {
  return (
    <KeyboardAwareScrollView
      {...props}
      bottomOffset={96}
      disableScrollOnKeyboardHide
      mode="insets"
      automaticallyAdjustKeyboardInsets={false}
    />
  );
}

export type ReviewsKnowledgeTab = "reviews" | "playbooks" | "learned" | "learning" | "knowledge";
type KnowledgeSubTab = "decisions" | "memory";
type EntityTypeFilter = SpaceEntityType | "all";

const TABS: readonly ReviewsKnowledgeTab[] = ["reviews", "playbooks", "learned", "learning", "knowledge"];

const TAB_LABEL = {
  reviews: "efficiency.view.tab.reviews",
  playbooks: "efficiency.view.tab.playbooks",
  learned: "workspace.learned.title",
  learning: "efficiency.view.tab.learning",
  knowledge: "workspace.knowledge.title",
} as const satisfies Record<ReviewsKnowledgeTab, MobileTextKey>;

const GRADE_ORDER = { poor: 0, watch: 1, good: 2, great: 3 } as const;

const GRADE_LABEL = {
  great: "efficiency.review.grade.great",
  good: "efficiency.review.grade.good",
  watch: "efficiency.review.grade.watch",
  poor: "efficiency.review.grade.poor",
} as const satisfies Record<PerformanceGrade, MobileTextKey>;

const SOURCE_LABEL = {
  dreaming: "efficiency.learning.source.dreaming",
  task: "efficiency.learning.source.task",
  loop: "efficiency.learning.source.loop",
} as const satisfies Record<LearningSource, MobileTextKey>;

const STATE_LABEL = {
  applied: "efficiency.learning.state.applied",
  "auto-applied": "efficiency.learning.state.autoApplied",
  dismissed: "efficiency.learning.state.dismissed",
  reverted: "efficiency.learning.state.reverted",
  stale: "efficiency.learning.state.stale",
} as const satisfies Record<Exclude<LearningState, "pending">, MobileTextKey>;

const ENTITY_TYPE_LABEL = {
  customer: "workspace.knowledge.type.customer",
  product: "workspace.knowledge.type.product",
  supplier: "workspace.knowledge.type.supplier",
  other: "workspace.knowledge.type.other",
} as const satisfies Record<SpaceEntityType, MobileTextKey>;

const KNOWLEDGE_SEARCH_DELAY_MS = 300;
const DIFF_PREVIEW_LINES = 14;
const LEARNED_WINDOW_MS = 7 * 24 * 60 * 60_000;

function isReviewsKnowledgeTab(value: string | undefined): value is ReviewsKnowledgeTab {
  return (
    value === "reviews" || value === "playbooks" || value === "learned" || value === "learning" || value === "knowledge"
  );
}

function formatLearningChange(change: LearningChange, t: MobileText["t"]): string {
  switch (change.type) {
    case "memory-update":
      return t("efficiency.learning.change.memoryUpdate", { before: change.before, after: change.after });
    case "memory-forget":
      return t("efficiency.learning.change.memoryForget", { before: change.before });
    case "instructions-add":
      return t("efficiency.learning.change.instructions", { text: change.text });
    case "playbook-add":
      return t("efficiency.learning.change.playbook", { slug: change.slug, text: change.text });
    case "skill-add":
      return t("efficiency.learning.change.skill", { name: change.name, text: change.text });
    case "skill-copy":
      return t("efficiency.learning.change.skillCopy", { name: change.name });
  }
}

function formatLearnedChange(change: LearningChange, t: MobileText["t"]): string {
  switch (change.type) {
    case "memory-update":
      return t("workspace.learned.change.update", { before: change.before, after: change.after });
    case "memory-forget":
      return t("workspace.learned.change.forget", { before: change.before });
    case "instructions-add":
      return t("workspace.learned.change.instructions", { text: change.text });
    case "playbook-add":
      return t("workspace.learned.change.playbook", { name: change.slug, text: change.text });
    case "skill-add":
      return t("workspace.learned.change.skill", { name: change.name, text: change.text });
    case "skill-copy":
      return t("workspace.learned.change.skillCopy", { name: change.name });
  }
}

function learningChangeKey(change: LearningChange): string {
  switch (change.type) {
    case "memory-update":
      return `mu:${change.memoryId}:${change.after}`;
    case "memory-forget":
      return `mf:${change.memoryId}:${change.before}`;
    case "instructions-add":
      return `ia:${change.text}`;
    case "playbook-add":
      return `pa:${change.playbookId}:${change.text}`;
    case "skill-add":
      return `sa:${change.skillId}:${change.text}`;
    case "skill-copy":
      return `sc:${change.fromAgentId}:${change.skillId}`;
  }
}

function keyLines(prefix: string, lines: readonly string[]): { key: string; text: string }[] {
  const seen = new Map<string, number>();
  return lines.map((text) => {
    const count = seen.get(text) ?? 0;
    seen.set(text, count + 1);
    return { key: `${prefix}:${text}:${count}`, text };
  });
}

type PlaybookModalState =
  | { mode: "closed" }
  | { mode: "view"; playbookId: string }
  | { mode: "edit"; id?: string; slug: string; roles: string; content: string };

function playbookDiffLines(
  existing: RolePlaybook | undefined,
  proposal: PlaybookProposal,
): { lines: { key: string; text: string }[]; isDiff: boolean } {
  if (!existing) {
    return {
      lines: keyLines(
        proposal.id,
        proposal.content.split("\n").map((line) => line.trimEnd()),
      ),
      isDiff: false,
    };
  }
  const removed = removedLines(existing.content, proposal.content).map((line) => `- ${line}`);
  const added = addedLines(existing.content, proposal.content).map((line) => `+ ${line}`);
  const combined = [...removed, ...added];
  if (combined.length > 0) return { lines: keyLines(proposal.id, combined), isDiff: true };
  return {
    lines: keyLines(
      proposal.id,
      proposal.content.split("\n").map((line) => line.trimEnd()),
    ),
    isDiff: false,
  };
}

function gradeBadgeClasses(grade: PerformanceGrade): { container: string; text: string } {
  switch (grade) {
    case "great":
    case "good":
      return { container: "rounded-full bg-accent/15 px-2.5 py-0.5", text: "text-accent-text" };
    case "watch":
      return { container: "rounded-full bg-control px-2.5 py-0.5", text: "text-text-secondary" };
    case "poor":
      return { container: "rounded-full bg-danger/15 px-2.5 py-0.5", text: "text-danger-text" };
  }
}

function ReviewRowSeparator() {
  return <View className="h-3" />;
}

const MobileReviewCard = memo(function MobileReviewCard({
  review,
  agentName,
  busy,
  draftText,
  onDraftChange,
  onOpenAgent,
  onDecide,
}: {
  review: PerformanceReview;
  agentName: string;
  busy: boolean;
  draftText: string | undefined;
  onDraftChange: (reviewId: string, text: string) => void;
  onOpenAgent: (agentId: string) => void;
  onDecide: (reviewId: string, decision: "approve" | "dismiss", editedText?: string) => Promise<void>;
}) {
  const { t, format } = useText();
  const [editingFocused, setEditingFocused] = useState(false);
  const proposal = review.proposal;
  const proposalText = draftText ?? proposal?.text ?? "";
  const badge = gradeBadgeClasses(review.grade);
  const card = review.scorecard;

  return (
    <View className="gap-2.5 rounded-2xl bg-grouped p-4">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.workspace.needsYou.openChat", { name: agentName })}
            onPress={() => onOpenAgent(review.agentId)}
            className="min-w-0 shrink"
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            <Typography.Paragraph
              weight="semibold"
              numberOfLines={1}
              className="text-accent-text"
              style={typeScale.rowTitle}
            >
              {agentName}
            </Typography.Paragraph>
          </Pressable>
          <View className={badge.container}>
            <Typography.Paragraph className={badge.text} weight="medium" style={typeScale.small}>
              {t(GRADE_LABEL[review.grade])}
            </Typography.Paragraph>
          </View>
        </View>
        <Typography.Paragraph className="text-muted" style={typeScale.small}>
          {format.date(Date.parse(review.createdAt), { dateStyle: "medium" })}
        </Typography.Paragraph>
      </View>

      <Typography.Paragraph style={typeScale.body}>{review.summary}</Typography.Paragraph>

      <View className="gap-0.5">
        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
          {t("efficiency.review.counts", {
            turns: format.number(card.turns),
            failed: format.number(card.failedTurns),
            praise: format.number(card.praise),
            complaints: format.number(card.complaints),
            cost: format.number(card.costUsd, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
          })}
        </Typography.Paragraph>
        {card.ticketsDone > 0 || card.ticketsReopened > 0 ? (
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t("efficiency.review.tickets", {
              done: format.number(card.ticketsDone),
              reopened: format.number(card.ticketsReopened),
            })}
          </Typography.Paragraph>
        ) : null}
        {card.smallModelShare !== null ? (
          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
            {t("efficiency.review.small", { share: format.number(Math.round(card.smallModelShare * 100)) })}
          </Typography.Paragraph>
        ) : null}
      </View>

      {proposal ? (
        <View className="gap-2 rounded-xl bg-background/70 p-3">
          <Typography.Paragraph className="text-muted" weight="medium" style={typeScale.small}>
            {t("efficiency.review.proposal")}
          </Typography.Paragraph>
          {proposal.state === "pending" ? (
            <>
              <TextArea
                value={proposalText}
                editable={!busy}
                accessibilityLabel={t("efficiency.review.proposal")}
                onFocus={() => setEditingFocused(true)}
                onBlur={() => setEditingFocused(false)}
                onChangeText={(text) => onDraftChange(review.id, text)}
                className="min-h-20 rounded-xl bg-grouped px-3 py-2 font-sans text-body"
              />
              <View className="flex-row flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  isDisabled={busy || !proposalText.trim()}
                  onPress={() => {
                    Keyboard.dismiss();
                    const trimmed = proposalText.trim();
                    const edited = trimmed && trimmed !== proposal.text ? trimmed : undefined;
                    void onDecide(review.id, "approve", edited);
                  }}
                >
                  <Button.Label>{t("efficiency.review.approve")}</Button.Label>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  isDisabled={busy}
                  onPress={() => {
                    Keyboard.dismiss();
                    void onDecide(review.id, "dismiss");
                  }}
                >
                  <Button.Label>{t("efficiency.review.dismiss")}</Button.Label>
                </Button>
                {editingFocused ? (
                  <Button variant="ghost" size="sm" onPress={() => Keyboard.dismiss()}>
                    <Button.Label>{t("common.done")}</Button.Label>
                  </Button>
                ) : null}
              </View>
            </>
          ) : (
            <>
              <Typography.Paragraph style={typeScale.preview}>{proposal.text}</Typography.Paragraph>
              <Typography.Paragraph className="text-muted" style={typeScale.small}>
                {t(proposal.state === "approved" ? "efficiency.review.approved" : "efficiency.review.dismissed")}
              </Typography.Paragraph>
            </>
          )}
        </View>
      ) : null}
    </View>
  );
});

const EMPTY_REVIEWS: readonly PerformanceReview[] = [];

type KnowledgeListItem =
  | { kind: "decision"; key: string; decision: SpaceDecision }
  | { kind: "entity"; key: string; entity: SpaceEntity };

const EMPTY_KNOWLEDGE_ITEMS: readonly KnowledgeListItem[] = [];

/**
 * Combined mobile Reviews, Playbooks, What agents learned, Learning, and Knowledge screen.
 * Supports `initialTab` so `/business/knowledge` opens directly on Knowledge.
 */
export function ReviewsKnowledgeScreen({ initialTab = "reviews" }: { initialTab?: ReviewsKnowledgeTab }) {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const [mutedColor, foregroundColor, accentForegroundColor] = useThemeColor([
    "muted",
    "foreground",
    "accent-foreground",
  ]);
  const muted = String(mutedColor);
  const fgColor = String(foregroundColor);
  const accentFgColor = String(accentForegroundColor);
  const dangerTextColor = String(useCSSVariable("--openbot-danger-text"));
  const params = useLocalSearchParams<{ serverId?: string; tab?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const servers = useMobileWorkspaceSelector((current) => current.servers);
  const allAgents = useMobileWorkspaceSelector((current) => current.agents);

  const serverId = (Array.isArray(params.serverId) ? params.serverId[0] : params.serverId) ?? activeServer.id;
  const server = servers.find((candidate) => candidate.id === serverId);
  const spaces = useServerSpaces(serverId);
  const online = Boolean(server && showsOnline(server));
  const forkHost = useIsForkHost(serverId);
  const isAdmin = Boolean(server && canAdministerServer(server.role));
  const canAccess = online && forkHost && isAdmin;

  const paramTab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  const [tab, setTab] = useState<ReviewsKnowledgeTab>(() => (isReviewsKnowledgeTab(paramTab) ? paramTab : initialTab));
  useEffect(() => {
    if (isReviewsKnowledgeTab(paramTab)) setTab(paramTab);
  }, [paramTab]);

  // Efficiency & learning state
  const [reviews, setReviews] = useState<PerformanceReview[] | null>(null);
  const [weeklyEnabled, setWeeklyEnabled] = useState(true);
  const [savings, setSavings] = useState<ModelSavingsSnapshot | null>(null);
  const [playbooks, setPlaybooks] = useState<RolePlaybooksSnapshot | null>(null);
  const [playbookModal, setPlaybookModal] = useState<PlaybookModalState>({ mode: "closed" });
  const [playbookModalError, setPlaybookModalError] = useState<string | null>(null);
  const [expandedProposalIds, setExpandedProposalIds] = useState<Record<string, boolean>>({});
  const [fullContentProposalIds, setFullContentProposalIds] = useState<Record<string, boolean>>({});
  const [learningItems, setLearningItems] = useState<LearningReviewItem[] | null>(null);
  const [learningSettings, setLearningSettings] = useState<LearningSettings | null>(null);
  const [learningError, setLearningError] = useState<string | null>(null);
  const keptList = useDeviceSeenIds("learned-ok", serverId);
  const keptIds = useMemo(() => new Set(keptList), [keptList]);
  const [loadingEfficiency, setLoadingEfficiency] = useState(false);
  const [efficiencyError, setEfficiencyError] = useState<string | null>(null);

  // Knowledge state
  const [knowledgeSubTab, setKnowledgeSubTab] = useState<KnowledgeSubTab>("decisions");
  const [entityFilter, setEntityFilter] = useState<EntityTypeFilter>("all");
  const [knowledgeQuery, setKnowledgeQuery] = useState("");
  const [knowledge, setKnowledge] = useState<SpaceKnowledge | null>(null);
  const [loadingKnowledge, setLoadingKnowledge] = useState(false);
  const [knowledgeError, setKnowledgeError] = useState<string | null>(null);

  const [busyId, setBusyId] = useState<string | null>(null);
  const busyIdRef = useRef<string | null>(null);
  const updateBusyId = useCallback((next: string | null) => {
    busyIdRef.current = next;
    setBusyId(next);
  }, []);
  const [reviewDrafts, setReviewDrafts] = useState<Record<string, string>>({});
  const handleReviewDraftChange = useCallback((reviewId: string, text: string) => {
    setReviewDrafts((current) => ({ ...current, [reviewId]: text }));
  }, []);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const efficiencySeq = useRef(0);
  const knowledgeSeq = useRef(0);

  const serverAgents = useMemo(() => allAgents.filter((agent) => agent.serverId === serverId), [allAgents, serverId]);
  const agentNameById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent.name])), [serverAgents]);
  const spaceNameById = useMemo(
    () => new Map(spaces.data.spaces.map((space) => [space.id, space.name])),
    [spaces.data.spaces],
  );
  const agentName = useCallback(
    (agentId: string | null) =>
      agentId ? (agentNameById.get(agentId) ?? t("workspace.member.aiTitle")) : t("workspace.knowledge.byOwner"),
    [agentNameById, t],
  );
  const learningActorName = useCallback(
    (item: LearningReviewItem) => {
      if (item.agentId) return agentNameById.get(item.agentId) ?? t("workspace.member.aiTitle");
      if (item.spaceId) return spaceNameById.get(item.spaceId) ?? t("workspace.today.learning");
      return t("workspace.today.learning");
    },
    [agentNameById, spaceNameById, t],
  );

  // Reset server-scoped state when switching servers.
  useEffect(() => {
    void serverId;
    efficiencySeq.current += 1;
    knowledgeSeq.current += 1;
    setReviews(null);
    setSavings(null);
    setPlaybooks(null);
    setPlaybookModal({ mode: "closed" });
    setPlaybookModalError(null);
    setExpandedProposalIds({});
    setFullContentProposalIds({});
    setLearningItems(null);
    setLearningSettings(null);
    setLearningError(null);
    setEfficiencyError(null);
    setReviewDrafts({});
    setKnowledgeQuery("");
    setEntityFilter("all");
    setKnowledge(null);
    setKnowledgeError(null);
    setStatusMessage(null);
  }, [serverId]);

  const membership = useMemo(() => createSpaceMembership(spaces), [spaces]);
  const calls = useCallback(() => hostEfficiencyCalls(() => actions.teamApi(serverId)), [actions, serverId]);
  const openAgentChat = useCallback(
    (agentId: string) => {
      void haptics.impact("soft");
      actions.spacesStore.followConversation(serverId, { agentId });
      navigateToAgentChat(agentId);
    },
    [actions.spacesStore, serverId],
  );
  const modalNavTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (modalNavTimerRef.current !== null) {
        clearTimeout(modalNavTimerRef.current);
        modalNavTimerRef.current = null;
      }
    };
  }, []);

  const loadEfficiency = useCallback(async () => {
    if (!canAccess) return;
    const seq = ++efficiencySeq.current;
    setLoadingEfficiency(true);
    try {
      const api = calls();
      const [reviewsPage, modelSavings, rolePlaybooks] = await Promise.all([
        api.reviews({}),
        api.modelSavings(),
        api.playbooks(),
      ]);
      if (seq !== efficiencySeq.current) return;
      setReviews(reviewsPage.reviews);
      setWeeklyEnabled(reviewsPage.enabled !== false);
      setSavings(modelSavings);
      setPlaybooks(rolePlaybooks);
      setEfficiencyError(null);
      try {
        const learningPage = await api.learning({});
        if (seq !== efficiencySeq.current) return;
        setLearningItems(learningPage.items);
        setLearningSettings(learningPage.settings);
        setLearningError(null);
      } catch (learningCause) {
        if (seq !== efficiencySeq.current) return;
        setLearningError(errorMessage(learningCause, t("efficiency.view.loadFailed")));
      }
    } catch (cause) {
      if (seq === efficiencySeq.current) {
        setEfficiencyError(errorMessage(cause, t("efficiency.view.loadFailed")));
      }
    } finally {
      if (seq === efficiencySeq.current) setLoadingEfficiency(false);
    }
  }, [calls, canAccess, errorMessage, t]);

  const loadKnowledge = useCallback(
    async (spaceId: string, queryText: string) => {
      if (!canAccess) return;
      const seq = ++knowledgeSeq.current;
      setLoadingKnowledge(true);
      try {
        const result = await calls().knowledge(spaceId, queryText);
        if (seq !== knowledgeSeq.current) return;
        setKnowledge(result);
        setKnowledgeError(null);
      } catch (cause) {
        if (seq === knowledgeSeq.current) {
          setKnowledgeError(errorMessage(cause, t("workspace.knowledge.loadFailed")));
        }
      } finally {
        if (seq === knowledgeSeq.current) setLoadingKnowledge(false);
      }
    },
    [calls, canAccess, errorMessage, t],
  );

  useEffect(() => {
    if (!canAccess) return;
    void loadEfficiency();
  }, [canAccess, loadEfficiency]);

  useEffect(() => {
    if (!canAccess || tab !== "knowledge") return;
    const timer = setTimeout(
      () => {
        void loadKnowledge(spaces.currentSpaceId, knowledgeQuery);
      },
      knowledgeQuery.trim() ? KNOWLEDGE_SEARCH_DELAY_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [canAccess, knowledgeQuery, loadKnowledge, spaces.currentSpaceId, tab]);

  const handleRefresh = useCallback(async () => {
    if (!canAccess) return;
    setRefreshing(true);
    try {
      if (tab === "knowledge") {
        await loadKnowledge(spaces.currentSpaceId, knowledgeQuery);
      } else {
        await loadEfficiency();
      }
    } finally {
      setRefreshing(false);
    }
  }, [canAccess, knowledgeQuery, loadEfficiency, loadKnowledge, spaces.currentSpaceId, tab]);

  // Filtered & sorted data
  const scopedReviews = useMemo(
    () =>
      (reviews ?? [])
        .filter((review) => membership.agentInCurrent(review.agentId))
        .sort((left, right) => {
          const pending = Number(right.proposal?.state === "pending") - Number(left.proposal?.state === "pending");
          return pending || GRADE_ORDER[left.grade] - GRADE_ORDER[right.grade];
        }),
    [membership, reviews],
  );
  const pendingReviewCount = useMemo(
    () => scopedReviews.filter((review) => review.proposal?.state === "pending").length,
    [scopedReviews],
  );

  const scopedLearning = useMemo(
    () =>
      (learningItems ?? []).filter((item) =>
        item.agentId === null
          ? item.spaceId === null || item.spaceId === spaces.currentSpaceId
          : membership.agentInCurrent(item.agentId),
      ),
    [learningItems, membership, spaces.currentSpaceId],
  );
  const learningPending = useMemo(() => scopedLearning.filter((item) => item.state === "pending"), [scopedLearning]);
  const learningDone = useMemo(
    () => scopedLearning.filter((item) => item.state !== "pending").slice(0, 20),
    [scopedLearning],
  );
  const learnedFeed = useMemo(() => {
    const since = Date.now() - LEARNED_WINDOW_MS;
    return scopedLearning.filter((item) => {
      const createdAtMs = Date.parse(item.createdAt);
      if (!Number.isFinite(createdAtMs) || createdAtMs < since) return false;
      return (
        (item.state === "auto-applied" && item.kind === "memory" && !keptIds.has(item.id)) || item.state === "pending"
      );
    });
  }, [keptIds, scopedLearning]);

  const sortedDecisions = useMemo<SpaceDecision[]>(
    () => [...(knowledge?.decisions ?? [])].sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
    [knowledge?.decisions],
  );
  const filteredEntities = useMemo<SpaceEntity[]>(
    () =>
      (knowledge?.entities ?? [])
        .filter((entity) => entityFilter === "all" || entity.type === entityFilter)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    [entityFilter, knowledge?.entities],
  );

  // Actions
  const handleToggleWeekly = useCallback(
    (next: boolean) => {
      setWeeklyEnabled(next);
      void haptics.selection();
      void calls()
        .reviews({ enabled: next })
        .catch(() => {
          setWeeklyEnabled(!next);
          void haptics.notification("error");
        });
    },
    [calls],
  );

  const handleDecideReview = useCallback(
    async (reviewId: string, decision: "approve" | "dismiss", editedText?: string) => {
      if (busyIdRef.current) return;
      updateBusyId(reviewId);
      try {
        const updated = await calls().decideReview({
          reviewId,
          decision,
          ...(editedText ? { text: editedText } : {}),
        });
        setReviews((current) => (current ?? []).map((item) => (item.id === updated.id ? updated : item)));
        setReviewDrafts((current) => {
          if (!(reviewId in current)) return current;
          const next = { ...current };
          delete next[reviewId];
          return next;
        });
        void refreshDecisionQueue(serverId);
        void haptics.notification("success");
      } catch (cause) {
        void haptics.notification("error");
        Alert.alert(t("efficiency.review.decideFailed"), errorMessage(cause, t("efficiency.review.decideFailed")));
      } finally {
        updateBusyId(null);
      }
    },
    [calls, errorMessage, serverId, t, updateBusyId],
  );

  const handleDecidePlaybook = useCallback(
    async (proposalId: string, decision: "approve" | "dismiss") => {
      if (busyIdRef.current) return;
      updateBusyId(proposalId);
      try {
        const nextSnapshot = await calls().decidePlaybook(proposalId, decision);
        setPlaybooks(nextSnapshot);
        void refreshDecisionQueue(serverId);
        void haptics.notification("success");
      } catch (cause) {
        void haptics.notification("error");
        Alert.alert(t("efficiency.playbooks.saveFailed"), errorMessage(cause, t("efficiency.playbooks.saveFailed")));
      } finally {
        updateBusyId(null);
      }
    },
    [calls, errorMessage, serverId, t, updateBusyId],
  );

  const openNewPlaybook = useCallback(() => {
    void haptics.impact("soft");
    setPlaybookModalError(null);
    setPlaybookModal({ mode: "edit", slug: "", roles: "", content: "" });
  }, []);

  const openViewPlaybook = useCallback((book: RolePlaybook) => {
    void haptics.impact("soft");
    setPlaybookModalError(null);
    setPlaybookModal({ mode: "view", playbookId: book.id });
  }, []);

  const openEditPlaybook = useCallback((book: RolePlaybook) => {
    void haptics.impact("soft");
    setPlaybookModalError(null);
    setPlaybookModal({
      mode: "edit",
      id: book.id,
      slug: book.slug,
      roles: book.roles.join(", "),
      content: book.content,
    });
  }, []);

  const closePlaybookModal = useCallback(() => {
    if (busyId === "playbook-save" || busyId?.startsWith("playbook-remove:")) return;
    setPlaybookModal({ mode: "closed" });
    setPlaybookModalError(null);
  }, [busyId]);

  const handleSavePlaybook = useCallback(async () => {
    if (playbookModal.mode !== "edit" || busyIdRef.current) return;
    const normalizedSlug = playbookModal.slug.trim().toLowerCase();
    const roles = playbookModal.roles
      .split(",")
      .map((role) => role.trim())
      .filter(Boolean);
    if (!isPlaybookSlug(normalizedSlug) || roles.length === 0 || !playbookModal.content.trim()) {
      setPlaybookModalError(t("efficiency.playbooks.saveFailed"));
      return;
    }
    updateBusyId("playbook-save");
    setPlaybookModalError(null);
    try {
      const nextSnapshot = await calls().savePlaybook({
        ...(playbookModal.id ? { id: playbookModal.id } : {}),
        slug: normalizedSlug,
        roles,
        content: playbookModal.content,
      });
      setPlaybooks(nextSnapshot);
      void refreshDecisionQueue(serverId);
      void haptics.notification("success");
      setPlaybookModal({ mode: "closed" });
    } catch (cause) {
      void haptics.notification("error");
      setPlaybookModalError(errorMessage(cause, t("efficiency.playbooks.saveFailed")));
    } finally {
      updateBusyId(null);
    }
  }, [calls, errorMessage, playbookModal, serverId, t, updateBusyId]);

  const executeRemovePlaybook = useCallback(
    async (playbookId: string) => {
      if (busyIdRef.current) return;
      updateBusyId(`playbook-remove:${playbookId}`);
      setPlaybookModalError(null);
      try {
        const nextSnapshot = await calls().removePlaybook(playbookId);
        setPlaybooks(nextSnapshot);
        void refreshDecisionQueue(serverId);
        void haptics.notification("success");
        setPlaybookModal((current) => {
          if (current.mode === "view" && current.playbookId === playbookId) return { mode: "closed" };
          if (current.mode === "edit" && current.id === playbookId) return { mode: "closed" };
          return current;
        });
      } catch (cause) {
        void haptics.notification("error");
        const message = errorMessage(cause, t("efficiency.playbooks.saveFailed"));
        if (playbookModal.mode !== "closed") {
          setPlaybookModalError(message);
        } else {
          Alert.alert(t("efficiency.playbooks.saveFailed"), message);
        }
      } finally {
        updateBusyId(null);
      }
    },
    [calls, errorMessage, playbookModal.mode, serverId, t, updateBusyId],
  );

  const confirmRemovePlaybook = useCallback(
    (book: { id: string; slug: string }) => {
      void haptics.notification("warning");
      Alert.alert(t("efficiency.playbooks.remove"), book.slug, [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("efficiency.playbooks.remove"),
          style: "destructive",
          onPress: () => void executeRemovePlaybook(book.id),
        },
      ]);
    },
    [executeRemovePlaybook, t],
  );

  const handleImportCandidate = useCallback(
    async (candidate: PlaybookCandidate) => {
      const agentId = candidate.agentIds[0];
      if (!agentId || busyIdRef.current) return;
      updateBusyId(`import:${candidate.slug}`);
      try {
        const nextSnapshot = await calls().importPlaybook({
          agentId,
          slug: candidate.slug,
          roles: [candidate.suggestedRole ?? candidate.slug],
        });
        setPlaybooks(nextSnapshot);
        void refreshDecisionQueue(serverId);
        void haptics.notification("success");
      } catch (cause) {
        void haptics.notification("error");
        Alert.alert(t("efficiency.playbooks.saveFailed"), errorMessage(cause, t("efficiency.playbooks.saveFailed")));
      } finally {
        updateBusyId(null);
      }
    },
    [calls, errorMessage, serverId, t, updateBusyId],
  );

  const handleUpdateLearningSettings = useCallback(
    (change: Partial<LearningSettings>) => {
      if (!learningSettings) return;
      const previous = learningSettings;
      setLearningSettings({ ...previous, ...change });
      void haptics.selection();
      void calls()
        .learning({ settings: change })
        .then(
          (page) => setLearningSettings(page.settings),
          () => {
            setLearningSettings(previous);
            void haptics.notification("error");
          },
        );
    },
    [calls, learningSettings],
  );

  const executeLearningDecision = useCallback(
    async (item: LearningReviewItem, decision: LearningDecision) => {
      if (busyIdRef.current) return;
      updateBusyId(item.id);
      try {
        const updated = await calls().decideLearning(item.id, decision);
        setLearningItems((current) => (current ?? []).map((entry) => (entry.id === updated.id ? updated : entry)));
        void refreshDecisionQueue(serverId);
        void haptics.notification("success");
        if (decision === "revert") setStatusMessage(t("workspace.learned.reverted"));
      } catch (cause) {
        void haptics.notification("error");
        Alert.alert(t("efficiency.learning.decideFailed"), errorMessage(cause, t("efficiency.learning.decideFailed")));
      } finally {
        updateBusyId(null);
      }
    },
    [calls, errorMessage, serverId, t, updateBusyId],
  );

  const confirmRevertLearning = useCallback(
    (item: LearningReviewItem) => {
      const summary = item.changes.map((change) => formatLearnedChange(change, t)).join("\n");
      Alert.alert(t("workspace.learned.revert"), summary || item.title, [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("workspace.learned.revert"),
          style: "destructive",
          onPress: () => void executeLearningDecision(item, "revert"),
        },
      ]);
    },
    [executeLearningDecision, t],
  );

  const executeRemoveKnowledge = useCallback(
    async (input: Omit<RemoveSpaceKnowledgeInput, "spaceId">) => {
      if (busyIdRef.current) return;
      updateBusyId(input.id);
      const spaceId = spaces.currentSpaceId;
      const seq = ++knowledgeSeq.current;
      try {
        const next = await calls().removeKnowledge({ ...input, spaceId });
        if (knowledgeQuery.trim()) {
          void loadKnowledge(spaceId, knowledgeQuery);
        } else if (seq === knowledgeSeq.current && spaceId === spaces.currentSpaceId) {
          setKnowledge(next);
        }
        void haptics.notification("success");
        setStatusMessage(t("workspace.knowledge.removed"));
      } catch (cause) {
        void haptics.notification("error");
        Alert.alert(t("workspace.knowledge.removeFailed"), errorMessage(cause, t("workspace.knowledge.removeFailed")));
      } finally {
        updateBusyId(null);
      }
    },
    [calls, errorMessage, knowledgeQuery, loadKnowledge, spaces.currentSpaceId, t, updateBusyId],
  );

  const confirmRemoveKnowledge = useCallback(
    (title: string, message: string, input: Omit<RemoveSpaceKnowledgeInput, "spaceId">) => {
      Alert.alert(title, message, [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("common.remove"),
          style: "destructive",
          onPress: () => void executeRemoveKnowledge(input),
        },
      ]);
    },
    [executeRemoveKnowledge, t],
  );

  const reviewsHeader = useMemo(
    () => (
      <View className="gap-5 pb-4">
        {statusMessage ? (
          <View className="flex-row items-center justify-between rounded-xl bg-grouped px-3 py-2">
            <Typography.Paragraph className="min-w-0 flex-1 text-text-secondary" style={typeScale.caption}>
              {statusMessage}
            </Typography.Paragraph>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              hitSlop={8}
              onPress={() => setStatusMessage(null)}
            >
              <X size={14} color={muted} />
            </Pressable>
          </View>
        ) : null}

        {efficiencyError ? (
          <View className="flex-row items-center justify-between gap-2 rounded-2xl bg-grouped p-4">
            <Typography.Paragraph className="min-w-0 flex-1 text-danger-text" style={typeScale.caption}>
              {efficiencyError}
            </Typography.Paragraph>
            <Button variant="ghost" size="sm" onPress={() => void loadEfficiency()}>
              <Button.Label>{t("common.retry")}</Button.Label>
            </Button>
          </View>
        ) : null}

        {savings ? (
          <View className="gap-1.5 rounded-2xl bg-grouped p-4">
            <Typography.Paragraph weight="semibold" style={typeScale.rowTitle}>
              {t("efficiency.savings.title", { days: format.number(savings.days) })}
            </Typography.Paragraph>
            {savings.autoTurns > 0 ? (
              <Typography.Paragraph style={typeScale.preview}>
                {t("efficiency.savings.line", {
                  auto: format.number(savings.autoTurns),
                  turns: format.number(savings.turns),
                  small: format.number(savings.smallTurns),
                  cost: format.number(savings.costUsd, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
                  fixed: format.number(savings.fixedCostUsd, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
                })}
              </Typography.Paragraph>
            ) : (
              <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
                {t("efficiency.savings.none")}
              </Typography.Paragraph>
            )}
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("efficiency.savings.switches", { count: format.number(savings.warmSwitches) })}
            </Typography.Paragraph>
          </View>
        ) : null}

        <SettingsSection footer={t("efficiency.view.weeklyHint")}>
          <SettingsRow>
            <SettingsSwitch
              value={weeklyEnabled}
              disabled={!canAccess}
              label={t("efficiency.view.weekly")}
              dark={isDarkTheme(theme)}
              onValueChange={handleToggleWeekly}
            />
          </SettingsRow>
        </SettingsSection>

        {pendingReviewCount > 0 ? (
          <Typography.Paragraph weight="medium" className="px-1 text-accent-text" style={typeScale.caption}>
            {t("efficiency.view.pending", { count: pendingReviewCount })}
          </Typography.Paragraph>
        ) : null}
      </View>
    ),
    [
      canAccess,
      efficiencyError,
      format,
      handleToggleWeekly,
      loadEfficiency,
      muted,
      pendingReviewCount,
      savings,
      statusMessage,
      t,
      theme,
      weeklyEnabled,
    ],
  );

  const reviewKeyExtractor = useCallback((review: PerformanceReview) => review.id, []);

  const renderReviewItem = useCallback(
    ({ item }: { item: PerformanceReview }) => (
      <MobileReviewCard
        review={item}
        agentName={agentName(item.agentId)}
        busy={busyId === item.id}
        draftText={reviewDrafts[item.id]}
        onDraftChange={handleReviewDraftChange}
        onOpenAgent={openAgentChat}
        onDecide={handleDecideReview}
      />
    ),
    [agentName, busyId, handleDecideReview, handleReviewDraftChange, openAgentChat, reviewDrafts],
  );

  const renderPlaybooksTab = () => {
    const proposals = playbooks?.proposals ?? [];
    const books = playbooks?.playbooks ?? [];
    const candidates = playbooks?.candidates ?? [];
    const bookById = new Map(books.map((book) => [book.id, book]));

    return (
      <View className="gap-5">
        <View className="gap-3">
          <Typography.Paragraph className="px-1 text-text-secondary" style={typeScale.preview}>
            {t("efficiency.playbooks.hint")}
          </Typography.Paragraph>
          {playbooks !== null ? (
            <View className="flex-row items-center">
              <Button variant="primary" size="sm" isDisabled={busyId !== null} onPress={openNewPlaybook}>
                <Plus size={14} color={accentFgColor} strokeWidth={2} />
                <Button.Label>{t("efficiency.playbooks.new")}</Button.Label>
              </Button>
            </View>
          ) : null}
        </View>

        {loadingEfficiency && playbooks === null ? (
          <View className="items-center py-10">
            <Spinner />
          </View>
        ) : playbooks === null ? null : (
          <>
            {proposals.length > 0 ? (
              <View className="gap-3">
                <Typography.Paragraph weight="semibold" className="px-1 text-muted" style={typeScale.caption}>
                  {t("efficiency.playbooks.proposals")}
                </Typography.Paragraph>
                {proposals.map((proposal) => {
                  const target = bookById.get(proposal.playbookId);
                  const diff = playbookDiffLines(target, proposal);
                  const hasMoreLines = diff.lines.length > DIFF_PREVIEW_LINES;
                  const isExpanded = Boolean(expandedProposalIds[proposal.id]);
                  const showFullContent = Boolean(fullContentProposalIds[proposal.id]);
                  const visibleLines =
                    isExpanded || !hasMoreLines ? diff.lines : diff.lines.slice(0, DIFF_PREVIEW_LINES);
                  const isBusy = busyId === proposal.id;
                  return (
                    <View key={proposal.id} className="gap-2.5 rounded-2xl bg-grouped p-4">
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("mobile.workspace.needsYou.openChat", {
                          name: agentName(proposal.agentId),
                        })}
                        onPress={() => openAgentChat(proposal.agentId)}
                        className="self-start"
                        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                      >
                        <Typography.Paragraph weight="semibold" className="text-accent-text" style={typeScale.rowTitle}>
                          {t("efficiency.playbooks.proposalBy", {
                            agent: agentName(proposal.agentId),
                            slug: target?.slug ?? "",
                          })}
                        </Typography.Paragraph>
                      </Pressable>
                      {proposal.note ? (
                        <Typography.Paragraph style={typeScale.preview}>{proposal.note}</Typography.Paragraph>
                      ) : null}
                      {visibleLines.length > 0 ? (
                        <View className="gap-1 rounded-xl bg-background/80 p-3">
                          {visibleLines.map((line) => (
                            <Typography.Paragraph
                              key={line.key}
                              selectable
                              className={
                                line.text.startsWith("+ ")
                                  ? "text-accent-text"
                                  : line.text.startsWith("- ")
                                    ? "text-danger-text"
                                    : "text-text-secondary"
                              }
                              style={typeScale.caption}
                            >
                              {line.text || " "}
                            </Typography.Paragraph>
                          ))}
                        </View>
                      ) : null}
                      {hasMoreLines || diff.isDiff ? (
                        <View className="flex-row flex-wrap items-center gap-2">
                          {hasMoreLines ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onPress={() => {
                                void haptics.selection();
                                setExpandedProposalIds((current) => ({
                                  ...current,
                                  [proposal.id]: !current[proposal.id],
                                }));
                              }}
                            >
                              <Button.Label>
                                {t(isExpanded ? "workspace.message.showLess" : "workspace.message.showMore")}
                              </Button.Label>
                            </Button>
                          ) : null}
                          {diff.isDiff ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onPress={() => {
                                void haptics.selection();
                                setFullContentProposalIds((current) => ({
                                  ...current,
                                  [proposal.id]: !current[proposal.id],
                                }));
                              }}
                            >
                              <Button.Label>
                                {t(showFullContent ? "workspace.today.lessDetail" : "workspace.today.moreDetail")}
                              </Button.Label>
                            </Button>
                          ) : null}
                        </View>
                      ) : null}
                      {diff.isDiff && showFullContent ? (
                        <View className="gap-1.5 rounded-xl bg-background/80 p-3">
                          <Typography.Paragraph weight="medium" className="text-muted" style={typeScale.small}>
                            {t("efficiency.playbooks.content")}
                          </Typography.Paragraph>
                          <Typography.Paragraph selectable className="text-text-secondary" style={typeScale.caption}>
                            {proposal.content}
                          </Typography.Paragraph>
                        </View>
                      ) : null}
                      <View className="flex-row flex-wrap items-center gap-2 pt-1">
                        <Button
                          variant="primary"
                          size="sm"
                          isDisabled={isBusy}
                          onPress={() => void handleDecidePlaybook(proposal.id, "approve")}
                        >
                          <Button.Label>{t("efficiency.playbooks.approve")}</Button.Label>
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          isDisabled={isBusy}
                          onPress={() => void handleDecidePlaybook(proposal.id, "dismiss")}
                        >
                          <Button.Label>{t("efficiency.playbooks.dismiss")}</Button.Label>
                        </Button>
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {books.length === 0 && proposals.length === 0 && candidates.length === 0 ? (
              <View className="items-center gap-3 rounded-2xl bg-grouped px-6 py-10">
                <BookOpen size={26} color={muted} strokeWidth={1.6} />
                <Typography.Paragraph align="center" className="text-text-secondary">
                  {t("efficiency.playbooks.empty")}
                </Typography.Paragraph>
              </View>
            ) : books.length > 0 ? (
              <View className="gap-3">
                <Typography.Paragraph weight="semibold" className="px-1 text-muted" style={typeScale.caption}>
                  {t("efficiency.playbooks.title")}
                </Typography.Paragraph>
                {books.map((book) => {
                  const isRemoving = busyId === `playbook-remove:${book.id}`;
                  return (
                    <View key={book.id} className="gap-2 rounded-2xl bg-grouped p-4">
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => openViewPlaybook(book)}
                        className="gap-1"
                        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                      >
                        <View className="flex-row items-center justify-between gap-2">
                          <Typography.Paragraph weight="semibold" style={typeScale.rowTitle}>
                            {book.slug}
                          </Typography.Paragraph>
                          <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                            {t("efficiency.playbooks.agents", { count: book.agentIds.length })}
                          </Typography.Paragraph>
                        </View>
                        <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
                          {book.roles.join(", ")}
                        </Typography.Paragraph>
                      </Pressable>
                      {book.agentIds.length > 0 ? (
                        <View className="flex-row flex-wrap items-center gap-1.5">
                          {book.agentIds.map((id) => (
                            <Pressable
                              key={id}
                              accessibilityRole="button"
                              accessibilityLabel={t("mobile.workspace.needsYou.openChat", { name: agentName(id) })}
                              onPress={() => openAgentChat(id)}
                              className="rounded-full bg-control px-2.5 py-0.5"
                              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                            >
                              <Typography.Paragraph
                                weight="medium"
                                className="text-accent-text"
                                style={typeScale.small}
                              >
                                {agentName(id)}
                              </Typography.Paragraph>
                            </Pressable>
                          ))}
                        </View>
                      ) : null}
                      <View className="flex-row flex-wrap items-center gap-2 pt-1">
                        <Button
                          variant="secondary"
                          size="sm"
                          isDisabled={busyId !== null}
                          onPress={() => openEditPlaybook(book)}
                        >
                          <Pencil size={13} color={fgColor} strokeWidth={2} />
                          <Button.Label>{t("efficiency.playbooks.edit")}</Button.Label>
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          isDisabled={busyId !== null}
                          onPress={() => confirmRemovePlaybook(book)}
                        >
                          <Button.Label className="text-danger-text">
                            {isRemoving ? t("common.removing") : t("efficiency.playbooks.remove")}
                          </Button.Label>
                        </Button>
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {candidates.length > 0 ? (
              <View className="gap-3">
                <Typography.Paragraph weight="semibold" className="px-1 text-muted" style={typeScale.caption}>
                  {t("efficiency.playbooks.candidates")}
                </Typography.Paragraph>
                {candidates.map((candidate) => {
                  const isImporting = busyId === `import:${candidate.slug}`;
                  return (
                    <View key={candidate.slug} className="gap-2.5 rounded-2xl bg-grouped p-4">
                      <View className="gap-0.5">
                        <Typography.Paragraph weight="semibold" style={typeScale.rowTitle}>
                          {t("efficiency.playbooks.candidate", {
                            slug: candidate.slug,
                            count: candidate.agentIds.length,
                          })}
                        </Typography.Paragraph>
                        {candidate.suggestedRole ? (
                          <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                            {candidate.suggestedRole}
                          </Typography.Paragraph>
                        ) : null}
                      </View>
                      <View className="flex-row items-center">
                        <Button
                          variant="secondary"
                          size="sm"
                          isDisabled={busyId !== null || !candidate.agentIds[0]}
                          onPress={() => void handleImportCandidate(candidate)}
                        >
                          <Download size={14} color={fgColor} strokeWidth={2} />
                          <Button.Label>
                            {isImporting ? t("common.saving") : t("efficiency.playbooks.make")}
                          </Button.Label>
                        </Button>
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : null}
          </>
        )}
      </View>
    );
  };

  const renderLearnedTab = () => (
    <View className="gap-4">
      {learningError ? (
        <View className="flex-row items-center justify-between gap-2 rounded-2xl bg-grouped p-4">
          <Typography.Paragraph className="min-w-0 flex-1 text-danger-text" style={typeScale.caption}>
            {learningError}
          </Typography.Paragraph>
          <Button variant="ghost" size="sm" onPress={() => void loadEfficiency()}>
            <Button.Label>{t("common.retry")}</Button.Label>
          </Button>
        </View>
      ) : null}

      {loadingEfficiency && learningItems === null ? (
        <View className="items-center py-10">
          <Spinner />
        </View>
      ) : learningItems === null ? null : learnedFeed.length === 0 ? (
        <View className="items-center gap-3 rounded-2xl bg-grouped px-6 py-10">
          <Sparkles size={26} color={muted} strokeWidth={1.6} />
          <Typography.Paragraph align="center" className="text-text-secondary">
            {t("efficiency.learning.empty")}
          </Typography.Paragraph>
        </View>
      ) : (
        <View className="gap-3">
          {learnedFeed.map((item) => {
            const isApplied = item.state === "auto-applied" || item.state === "applied";
            const canRevert = item.kind === "memory" && isApplied;
            const isBusy = busyId === item.id;
            const actorLabel = learningActorName(item);
            return (
              <View key={item.id} className="gap-2 rounded-2xl bg-grouped p-4">
                <View className="flex-row items-center justify-between gap-2">
                  {item.agentId ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("mobile.workspace.needsYou.openChat", { name: actorLabel })}
                      onPress={() => {
                        if (item.agentId) openAgentChat(item.agentId);
                      }}
                      className="min-w-0 flex-1"
                      style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                    >
                      <Typography.Paragraph
                        weight="semibold"
                        numberOfLines={1}
                        className="text-accent-text"
                        style={typeScale.rowTitle}
                      >
                        {actorLabel}
                      </Typography.Paragraph>
                    </Pressable>
                  ) : (
                    <Typography.Paragraph
                      weight="semibold"
                      numberOfLines={1}
                      className="min-w-0 flex-1"
                      style={typeScale.rowTitle}
                    >
                      {actorLabel}
                    </Typography.Paragraph>
                  )}
                  <Typography.Paragraph className="text-muted" style={typeScale.small}>
                    {format.date(Date.parse(item.createdAt), { dateStyle: "medium" })}
                  </Typography.Paragraph>
                </View>

                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {t(isApplied ? "workspace.learned.applied" : "workspace.learned.proposed")}
                </Typography.Paragraph>

                <View className="gap-1">
                  {item.changes.map((change) => (
                    <Typography.Paragraph key={`${item.id}-${learningChangeKey(change)}`} style={typeScale.preview}>
                      {formatLearnedChange(change, t)}
                    </Typography.Paragraph>
                  ))}
                </View>

                {item.note ? (
                  <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                    {item.note}
                  </Typography.Paragraph>
                ) : null}

                <View className="flex-row flex-wrap items-center gap-2 pt-1">
                  {item.state === "pending" ? (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        isDisabled={isBusy}
                        onPress={() => void executeLearningDecision(item, "accept")}
                      >
                        <Button.Label>{t("workspace.today.apply")}</Button.Label>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        isDisabled={isBusy}
                        onPress={() => void executeLearningDecision(item, "dismiss")}
                      >
                        <Button.Label>{t("workspace.today.dismiss")}</Button.Label>
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        isDisabled={isBusy}
                        onPress={() => {
                          void haptics.selection();
                          mobileDeviceSeenStore.add("learned-ok", serverId, item.id);
                        }}
                      >
                        <Button.Label>{t("workspace.learned.keep")}</Button.Label>
                      </Button>
                      {canRevert ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          isDisabled={isBusy}
                          onPress={() => confirmRevertLearning(item)}
                        >
                          <Button.Label className="text-danger-text">{t("workspace.learned.revert")}</Button.Label>
                        </Button>
                      ) : null}
                    </>
                  )}
                </View>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );

  const renderLearningCard = (item: LearningReviewItem) => {
    const canUndo = item.kind === "memory" && (item.state === "applied" || item.state === "auto-applied");
    const isBusy = busyId === item.id;
    return (
      <View key={item.id} className="gap-2 rounded-2xl bg-grouped p-4">
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
            {item.agentId ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("mobile.workspace.needsYou.openChat", { name: learningActorName(item) })}
                onPress={() => {
                  if (item.agentId) openAgentChat(item.agentId);
                }}
                style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
              >
                <Typography.Paragraph weight="semibold" className="text-accent-text" style={typeScale.rowTitle}>
                  {learningActorName(item)}
                </Typography.Paragraph>
              </Pressable>
            ) : (
              <Typography.Paragraph weight="semibold" style={typeScale.rowTitle}>
                {learningActorName(item)}
              </Typography.Paragraph>
            )}
            <Typography.Paragraph className="text-muted" style={typeScale.small}>
              {t(SOURCE_LABEL[item.source])}
            </Typography.Paragraph>
            {item.ref ? (
              <Typography.Paragraph className="text-muted" style={typeScale.small}>
                {item.ref}
              </Typography.Paragraph>
            ) : null}
          </View>
          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {format.date(Date.parse(item.createdAt), { dateStyle: "medium" })}
          </Typography.Paragraph>
        </View>

        <Typography.Paragraph weight="medium" style={typeScale.body}>
          {item.title}
        </Typography.Paragraph>
        {item.note ? (
          <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
            {item.note}
          </Typography.Paragraph>
        ) : null}

        <View className="gap-1">
          {item.changes.map((change) => (
            <Typography.Paragraph key={`${item.id}-${learningChangeKey(change)}`} style={typeScale.preview}>
              {formatLearningChange(change, t)}
            </Typography.Paragraph>
          ))}
        </View>

        <View className="flex-row flex-wrap items-center gap-2 pt-1">
          {item.state === "pending" ? (
            <>
              <Button
                variant="primary"
                size="sm"
                isDisabled={isBusy}
                onPress={() => void executeLearningDecision(item, "accept")}
              >
                <Button.Label>{t("efficiency.learning.accept")}</Button.Label>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                isDisabled={isBusy}
                onPress={() => void executeLearningDecision(item, "dismiss")}
              >
                <Button.Label>{t("efficiency.learning.dismiss")}</Button.Label>
              </Button>
            </>
          ) : (
            <>
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t(STATE_LABEL[item.state])}
              </Typography.Paragraph>
              {canUndo ? (
                <Button variant="ghost" size="sm" isDisabled={isBusy} onPress={() => confirmRevertLearning(item)}>
                  <Button.Label className="text-danger-text">{t("efficiency.learning.revert")}</Button.Label>
                </Button>
              ) : null}
            </>
          )}
        </View>
      </View>
    );
  };

  const renderLearningTab = () => (
    <View className="gap-5">
      <Typography.Paragraph className="px-1 text-text-secondary" style={typeScale.preview}>
        {t("efficiency.learning.hint")}
      </Typography.Paragraph>

      {learningSettings ? (
        <SettingsSection>
          <SettingsRow>
            <SettingsSwitch
              value={learningSettings.dreaming}
              disabled={!canAccess}
              label={t("efficiency.learning.dreaming")}
              dark={isDarkTheme(theme)}
              onValueChange={(dreaming) => handleUpdateLearningSettings({ dreaming })}
            />
          </SettingsRow>
          <SettingsRow>
            <SettingsSwitch
              value={learningSettings.taskLearning}
              disabled={!canAccess}
              label={t("efficiency.learning.taskLearning")}
              dark={isDarkTheme(theme)}
              onValueChange={(taskLearning) => handleUpdateLearningSettings({ taskLearning })}
            />
          </SettingsRow>
        </SettingsSection>
      ) : null}

      {learningError ? (
        <View className="flex-row items-center justify-between gap-2 rounded-2xl bg-grouped p-4">
          <Typography.Paragraph className="min-w-0 flex-1 text-danger-text" style={typeScale.caption}>
            {learningError}
          </Typography.Paragraph>
          <Button variant="ghost" size="sm" onPress={() => void loadEfficiency()}>
            <Button.Label>{t("common.retry")}</Button.Label>
          </Button>
        </View>
      ) : null}

      {loadingEfficiency && learningItems === null ? (
        <View className="items-center py-10">
          <Spinner />
        </View>
      ) : learningItems === null ? null : (
        <>
          {learningPending.length > 0 ? (
            <View className="gap-3">
              <Typography.Paragraph weight="medium" className="px-1 text-accent-text" style={typeScale.caption}>
                {t("efficiency.learning.pending", { count: learningPending.length })}
              </Typography.Paragraph>
              {learningPending.map(renderLearningCard)}
            </View>
          ) : (
            <View className="items-center gap-3 rounded-2xl bg-grouped px-6 py-8">
              <Brain size={26} color={muted} strokeWidth={1.6} />
              <Typography.Paragraph align="center" className="text-text-secondary">
                {t("efficiency.learning.empty")}
              </Typography.Paragraph>
            </View>
          )}

          {learningDone.length > 0 ? (
            <View className="gap-3">
              <Typography.Paragraph weight="semibold" className="px-1 text-muted" style={typeScale.caption}>
                {t("efficiency.learning.recent")}
              </Typography.Paragraph>
              {learningDone.map(renderLearningCard)}
            </View>
          ) : null}
        </>
      )}
    </View>
  );

  const knowledgeListData = useMemo<readonly KnowledgeListItem[]>(() => {
    if (knowledge === null) return EMPTY_KNOWLEDGE_ITEMS;
    if (knowledgeSubTab === "decisions") {
      return sortedDecisions.map((decision) => ({ kind: "decision" as const, key: `d:${decision.id}`, decision }));
    }
    return filteredEntities.map((entity) => ({ kind: "entity" as const, key: `e:${entity.id}`, entity }));
  }, [filteredEntities, knowledge, knowledgeSubTab, sortedDecisions]);

  const knowledgeKeyExtractor = useCallback((item: KnowledgeListItem) => item.key, []);

  const renderKnowledgeItem = useCallback(
    ({ item }: { item: KnowledgeListItem }) => {
      if (item.kind === "decision") {
        const { decision } = item;
        return (
          <View className="gap-2 rounded-2xl bg-grouped p-4">
            <View className="flex-row items-start justify-between gap-2">
              <Typography.Paragraph weight="semibold" className="min-w-0 flex-1" style={typeScale.rowTitle}>
                {decision.decision}
              </Typography.Paragraph>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("workspace.knowledge.removeDecision")}
                disabled={busyId === decision.id}
                hitSlop={8}
                onPress={() =>
                  confirmRemoveKnowledge(t("workspace.knowledge.removeDecision"), decision.decision, {
                    kind: "decision",
                    id: decision.id,
                  })
                }
                className="size-8 items-center justify-center rounded-full"
                style={({ pressed }) => ({ opacity: pressed || busyId === decision.id ? 0.5 : 1 })}
              >
                <Trash2 size={16} color={muted} />
              </Pressable>
            </View>

            <Typography.Paragraph style={typeScale.preview}>{decision.why}</Typography.Paragraph>

            {decision.alternatives ? (
              <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                {`${t("workspace.knowledge.alternatives")} ${decision.alternatives}`}
              </Typography.Paragraph>
            ) : null}

            {decision.outcome ? (
              <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                {decision.outcomeAt
                  ? `${t("workspace.knowledge.outcome")} ${decision.outcome} · ${format.date(new Date(decision.outcomeAt), { dateStyle: "medium" })}`
                  : `${t("workspace.knowledge.outcome")} ${decision.outcome}`}
              </Typography.Paragraph>
            ) : null}

            {decision.agentId ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("mobile.workspace.needsYou.openChat", { name: agentName(decision.agentId) })}
                onPress={() => {
                  if (decision.agentId) openAgentChat(decision.agentId);
                }}
                className="self-start"
                style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
              >
                <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.small}>
                  {t("workspace.knowledge.decidedBy", {
                    name: agentName(decision.agentId),
                    date: format.date(new Date(decision.createdAt), { dateStyle: "medium" }),
                  })}
                </Typography.Paragraph>
              </Pressable>
            ) : (
              <Typography.Paragraph className="text-muted" style={typeScale.small}>
                {t("workspace.knowledge.decidedBy", {
                  name: agentName(decision.agentId),
                  date: format.date(new Date(decision.createdAt), { dateStyle: "medium" }),
                })}
              </Typography.Paragraph>
            )}
          </View>
        );
      }

      const { entity } = item;
      return (
        <View className="gap-2.5 rounded-2xl bg-grouped p-4">
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
              <Typography.Paragraph weight="semibold" style={typeScale.rowTitle}>
                {entity.name}
              </Typography.Paragraph>
              <View className="rounded-full bg-control px-2 py-0.5">
                <Typography.Paragraph className="text-muted" style={typeScale.small}>
                  {t(ENTITY_TYPE_LABEL[entity.type])}
                </Typography.Paragraph>
              </View>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("workspace.knowledge.removeEntity", { name: entity.name })}
              disabled={busyId === entity.id}
              hitSlop={8}
              onPress={() =>
                confirmRemoveKnowledge(t("workspace.knowledge.removeEntity", { name: entity.name }), entity.name, {
                  kind: "entity",
                  id: entity.id,
                })
              }
              className="size-8 items-center justify-center rounded-full"
              style={({ pressed }) => ({ opacity: pressed || busyId === entity.id ? 0.5 : 1 })}
            >
              <Trash2 size={16} color={muted} />
            </Pressable>
          </View>

          <View className="gap-1.5">
            {entity.facts.map((fact) => (
              <View
                key={fact.id}
                className="flex-row items-start justify-between gap-2 rounded-xl bg-background/60 px-3 py-2"
              >
                <View className="min-w-0 flex-1 gap-0.5">
                  <Typography.Paragraph style={typeScale.preview}>{fact.text}</Typography.Paragraph>
                  {fact.agentId ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("mobile.workspace.needsYou.openChat", {
                        name: agentName(fact.agentId),
                      })}
                      onPress={() => {
                        if (fact.agentId) openAgentChat(fact.agentId);
                      }}
                      className="self-start"
                      style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                    >
                      <Typography.Paragraph weight="medium" className="text-accent-text" style={typeScale.small}>
                        {agentName(fact.agentId)}
                      </Typography.Paragraph>
                    </Pressable>
                  ) : null}
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("workspace.knowledge.removeFact")}
                  disabled={busyId === fact.id}
                  hitSlop={8}
                  onPress={() =>
                    confirmRemoveKnowledge(t("workspace.knowledge.removeFact"), fact.text, {
                      kind: "fact",
                      id: fact.id,
                      entityId: entity.id,
                    })
                  }
                  className="size-7 items-center justify-center rounded-full"
                  style={({ pressed }) => ({ opacity: pressed || busyId === fact.id ? 0.5 : 1 })}
                >
                  <Trash2 size={14} color={muted} />
                </Pressable>
              </View>
            ))}
          </View>

          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {t("workspace.knowledge.updated", {
              date: format.date(new Date(entity.updatedAt), { dateStyle: "medium" }),
            })}
          </Typography.Paragraph>
        </View>
      );
    },
    [agentName, busyId, confirmRemoveKnowledge, format, muted, openAgentChat, t],
  );

  const knowledgeHeader = useMemo(
    () => (
      <View className="gap-4 pb-3">
        {statusMessage ? (
          <View className="flex-row items-center justify-between rounded-xl bg-grouped px-3 py-2">
            <Typography.Paragraph className="min-w-0 flex-1 text-text-secondary" style={typeScale.caption}>
              {statusMessage}
            </Typography.Paragraph>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              hitSlop={8}
              onPress={() => setStatusMessage(null)}
            >
              <X size={14} color={muted} />
            </Pressable>
          </View>
        ) : null}

        <Typography.Paragraph className="px-1 text-text-secondary" style={typeScale.preview}>
          {t("workspace.knowledge.subtitle")}
        </Typography.Paragraph>

        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1">
            <Input
              value={knowledgeQuery}
              onChangeText={setKnowledgeQuery}
              onSubmitEditing={() => {
                Keyboard.dismiss();
                void loadKnowledge(spaces.currentSpaceId, knowledgeQuery);
              }}
              placeholder={t("workspace.knowledge.search")}
              accessibilityLabel={t("workspace.knowledge.search")}
              returnKeyType="search"
              className="min-h-10 rounded-xl bg-grouped px-3 font-sans text-body"
            />
          </View>
          {loadingKnowledge && knowledge !== null ? <Spinner size="sm" /> : null}
          {knowledgeQuery.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("workspace.view.clearFilters")}
              onPress={() => setKnowledgeQuery("")}
              className="size-9 items-center justify-center rounded-full bg-control"
            >
              <X size={16} color={muted} />
            </Pressable>
          ) : null}
        </View>

        <View className="flex-row items-center gap-2">
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: knowledgeSubTab === "decisions" }}
            onPress={() => {
              void haptics.selection();
              setKnowledgeSubTab("decisions");
            }}
            className={
              knowledgeSubTab === "decisions"
                ? "rounded-full bg-foreground/15 px-3 py-1.5"
                : "rounded-full bg-control/70 px-3 py-1.5"
            }
          >
            <Typography.Paragraph
              weight={knowledgeSubTab === "decisions" ? "semibold" : "medium"}
              style={typeScale.caption}
            >
              {t("workspace.knowledge.tab.decisions", { count: knowledge?.decisions.length ?? 0 })}
            </Typography.Paragraph>
          </Pressable>
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: knowledgeSubTab === "memory" }}
            onPress={() => {
              void haptics.selection();
              setKnowledgeSubTab("memory");
            }}
            className={
              knowledgeSubTab === "memory"
                ? "rounded-full bg-foreground/15 px-3 py-1.5"
                : "rounded-full bg-control/70 px-3 py-1.5"
            }
          >
            <Typography.Paragraph
              weight={knowledgeSubTab === "memory" ? "semibold" : "medium"}
              style={typeScale.caption}
            >
              {t("workspace.knowledge.tab.memory", { count: knowledge?.entities.length ?? 0 })}
            </Typography.Paragraph>
          </Pressable>
        </View>

        {knowledgeError ? (
          <View className="flex-row items-center justify-between gap-2 rounded-2xl bg-grouped p-4">
            <Typography.Paragraph className="min-w-0 flex-1 text-danger-text" style={typeScale.caption}>
              {knowledgeError}
            </Typography.Paragraph>
            <Button variant="ghost" size="sm" onPress={() => void loadKnowledge(spaces.currentSpaceId, knowledgeQuery)}>
              <Button.Label>{t("common.retry")}</Button.Label>
            </Button>
          </View>
        ) : null}

        {knowledge !== null && knowledgeSubTab === "memory" ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="flex-row items-center gap-2"
          >
            {(["all", ...SPACE_ENTITY_TYPES] as const).map((typeKey) => {
              const active = entityFilter === typeKey;
              return (
                <Pressable
                  key={typeKey}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    void haptics.selection();
                    setEntityFilter(typeKey);
                  }}
                  className={active ? "rounded-full bg-accent px-3 py-1" : "rounded-full bg-control px-3 py-1"}
                >
                  <Typography.Paragraph
                    weight={active ? "semibold" : "medium"}
                    className={active ? "text-accent-foreground" : "text-foreground"}
                    style={typeScale.caption}
                  >
                    {typeKey === "all" ? t("workspace.knowledge.type.all") : t(ENTITY_TYPE_LABEL[typeKey])}
                  </Typography.Paragraph>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}
      </View>
    ),
    [
      entityFilter,
      knowledge,
      knowledgeError,
      knowledgeQuery,
      knowledgeSubTab,
      loadKnowledge,
      loadingKnowledge,
      muted,
      spaces.currentSpaceId,
      statusMessage,
      t,
    ],
  );

  const knowledgeEmpty = useMemo(() => {
    if (loadingKnowledge && knowledge === null) {
      return (
        <View className="items-center py-10">
          <Spinner />
        </View>
      );
    }
    if (knowledge === null) return null;
    if (knowledgeSubTab === "decisions") {
      return (
        <View className="items-center gap-2 rounded-2xl bg-grouped px-6 py-10">
          <Typography.Paragraph align="center" className="text-text-secondary">
            {t(knowledgeQuery.trim() ? "workspace.knowledge.noMatch" : "workspace.knowledge.noDecisions")}
          </Typography.Paragraph>
        </View>
      );
    }
    const hasFilter = entityFilter !== "all";
    return (
      <View className="items-center gap-3 rounded-2xl bg-grouped px-6 py-10">
        <Typography.Paragraph align="center" className="text-text-secondary">
          {t(knowledgeQuery.trim() || hasFilter ? "workspace.knowledge.noMatch" : "workspace.knowledge.noMemory")}
        </Typography.Paragraph>
        {hasFilter ? (
          <Button
            variant="secondary"
            size="sm"
            onPress={() => {
              void haptics.selection();
              setEntityFilter("all");
            }}
          >
            <Button.Label>{t("workspace.view.clearFilters")}</Button.Label>
          </Button>
        ) : null}
      </View>
    );
  }, [entityFilter, knowledge, knowledgeQuery, knowledgeSubTab, loadingKnowledge, t]);

  const unavailableMessage = !server
    ? t("mobile.server.unavailable")
    : !online
      ? t("mobile.browser.status.offline")
      : !forkHost
        ? t("error.team.workspaceUnsupported")
        : !isAdmin
          ? t("error.team.adminRequired")
          : null;

  const screenTitle = t(TAB_LABEL[tab]);

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: isIOS ? headerHeight : 0 }}>
      <Stack.Screen options={{ title: screenTitle }} />
      {canAccess ? (
        <View className="border-b border-grouped-border/40 py-2.5">
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="flex-row items-center gap-2 px-4"
          >
            {TABS.map((tabId) => {
              const active = tab === tabId;
              return (
                <Pressable
                  key={tabId}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    void haptics.selection();
                    setTab(tabId);
                  }}
                  className={active ? "rounded-full bg-accent px-3.5 py-1.5" : "rounded-full bg-control px-3.5 py-1.5"}
                >
                  <Typography.Paragraph
                    weight={active ? "semibold" : "medium"}
                    className={active ? "text-accent-foreground" : "text-foreground"}
                    style={typeScale.caption}
                  >
                    {t(TAB_LABEL[tabId])}
                  </Typography.Paragraph>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      {!unavailableMessage && tab === "reviews" ? (
        <FlatList
          className="flex-1"
          data={reviews === null ? EMPTY_REVIEWS : scopedReviews}
          extraData={busyId}
          keyExtractor={reviewKeyExtractor}
          renderItem={renderReviewItem}
          ItemSeparatorComponent={ReviewRowSeparator}
          ListHeaderComponent={reviewsHeader}
          ListEmptyComponent={
            loadingEfficiency && reviews === null ? (
              <View className="items-center py-10">
                <Spinner />
              </View>
            ) : reviews === null ? undefined : (
              <View className="items-center gap-3 rounded-2xl bg-grouped px-6 py-10">
                <ClipboardCheck size={26} color={muted} strokeWidth={1.6} />
                <Typography.Paragraph align="center" className="text-text-secondary">
                  {t("efficiency.view.empty")}
                </Typography.Paragraph>
              </View>
            )
          }
          renderScrollComponent={renderKeyboardAwareScroll}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          refreshControl={
            canAccess ? <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} /> : undefined
          }
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: insets.bottom + 32 }}
          initialNumToRender={8}
          maxToRenderPerBatch={8}
          windowSize={5}
        />
      ) : !unavailableMessage && tab === "knowledge" ? (
        <FlatList
          className="flex-1"
          data={knowledgeListData}
          extraData={busyId}
          keyExtractor={knowledgeKeyExtractor}
          renderItem={renderKnowledgeItem}
          ItemSeparatorComponent={ReviewRowSeparator}
          ListHeaderComponent={knowledgeHeader}
          ListEmptyComponent={knowledgeEmpty ?? undefined}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          refreshControl={
            canAccess ? <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} /> : undefined
          }
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: insets.bottom + 32 }}
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews={isAndroid}
        />
      ) : (
        <StyledKeyboardAwareScrollView
          className="flex-1"
          bottomOffset={24}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          refreshControl={
            canAccess ? <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} /> : undefined
          }
          contentContainerClassName="gap-4 px-4 pt-4"
          contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        >
          {unavailableMessage ? (
            <View className="rounded-2xl bg-grouped px-5 py-8">
              <Typography.Paragraph align="center" className="text-text-secondary" style={typeScale.preview}>
                {unavailableMessage}
              </Typography.Paragraph>
            </View>
          ) : (
            <>
              {statusMessage ? (
                <View className="flex-row items-center justify-between rounded-xl bg-grouped px-3 py-2">
                  <Typography.Paragraph className="min-w-0 flex-1 text-text-secondary" style={typeScale.caption}>
                    {statusMessage}
                  </Typography.Paragraph>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("common.close")}
                    hitSlop={8}
                    onPress={() => setStatusMessage(null)}
                  >
                    <X size={14} color={muted} />
                  </Pressable>
                </View>
              ) : null}

              {efficiencyError ? (
                <View className="flex-row items-center justify-between gap-2 rounded-2xl bg-grouped p-4">
                  <Typography.Paragraph className="min-w-0 flex-1 text-danger-text" style={typeScale.caption}>
                    {efficiencyError}
                  </Typography.Paragraph>
                  <Button variant="ghost" size="sm" onPress={() => void loadEfficiency()}>
                    <Button.Label>{t("common.retry")}</Button.Label>
                  </Button>
                </View>
              ) : null}

              {tab === "playbooks" ? renderPlaybooksTab() : null}
              {tab === "learned" ? renderLearnedTab() : null}
              {tab === "learning" ? renderLearningTab() : null}
            </>
          )}
        </StyledKeyboardAwareScrollView>
      )}

      {/* Playbook View / Edit / Create Modal */}
      {(() => {
        const viewedPlaybook =
          playbookModal.mode === "view"
            ? (playbooks?.playbooks.find((item) => item.id === playbookModal.playbookId) ?? null)
            : null;
        const modalVisible = playbookModal.mode === "edit" || viewedPlaybook !== null;
        const isSavingPlaybook = busyId === "playbook-save";
        const isRemovingPlaybook =
          playbookModal.mode === "view"
            ? busyId === `playbook-remove:${playbookModal.playbookId}`
            : playbookModal.mode === "edit" && playbookModal.id
              ? busyId === `playbook-remove:${playbookModal.id}`
              : false;
        const canSavePlaybook =
          playbookModal.mode === "edit" &&
          busyId === null &&
          playbookModal.slug.trim().length > 0 &&
          playbookModal.roles
            .split(",")
            .map((role) => role.trim())
            .filter(Boolean).length > 0 &&
          playbookModal.content.trim().length > 0;

        return (
          <Modal
            visible={modalVisible}
            animationType="slide"
            presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
            onRequestClose={closePlaybookModal}
          >
            <View className="flex-1 bg-sheet" style={{ paddingTop: isIOS ? 0 : insets.top }}>
              {playbookModal.mode === "view" && viewedPlaybook ? (
                <>
                  <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
                    <Button variant="ghost" size="sm" isDisabled={isRemovingPlaybook} onPress={closePlaybookModal}>
                      <Button.Label>{t("common.close")}</Button.Label>
                    </Button>
                    <Typography.Paragraph
                      weight="semibold"
                      numberOfLines={1}
                      className="min-w-0 flex-1 px-2 text-center"
                      style={typeScale.barTitle}
                    >
                      {viewedPlaybook.slug}
                    </Typography.Paragraph>
                    <Button
                      variant="primary"
                      size="sm"
                      isDisabled={busyId !== null}
                      onPress={() => openEditPlaybook(viewedPlaybook)}
                    >
                      <Button.Label>{t("efficiency.playbooks.edit")}</Button.Label>
                    </Button>
                  </View>

                  <ScrollView
                    className="flex-1"
                    contentContainerClassName="gap-5 px-4 py-4"
                    contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
                  >
                    {playbookModalError ? (
                      <Typography.Paragraph
                        accessibilityRole="alert"
                        className="px-1 text-danger-text"
                        style={typeScale.small}
                      >
                        {playbookModalError}
                      </Typography.Paragraph>
                    ) : null}

                    <View className="gap-2 rounded-grouped bg-grouped p-4">
                      <View className="flex-row items-center justify-between gap-2">
                        <Typography.Paragraph weight="semibold" style={typeScale.rowTitle}>
                          {viewedPlaybook.slug}
                        </Typography.Paragraph>
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {t("efficiency.playbooks.agents", { count: viewedPlaybook.agentIds.length })}
                        </Typography.Paragraph>
                      </View>
                      <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
                        {viewedPlaybook.roles.join(", ")}
                      </Typography.Paragraph>
                      {viewedPlaybook.agentIds.length > 0 ? (
                        <View className="flex-row flex-wrap items-center gap-1.5 pt-1">
                          {viewedPlaybook.agentIds.map((id) => (
                            <Pressable
                              key={id}
                              accessibilityRole="button"
                              accessibilityLabel={t("mobile.workspace.needsYou.openChat", { name: agentName(id) })}
                              onPress={() => {
                                closePlaybookModal();
                                if (modalNavTimerRef.current !== null) clearTimeout(modalNavTimerRef.current);
                                modalNavTimerRef.current = setTimeout(() => {
                                  modalNavTimerRef.current = null;
                                  openAgentChat(id);
                                }, 320);
                              }}
                              className="rounded-full bg-control px-2.5 py-0.5"
                              style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                            >
                              <Typography.Paragraph
                                weight="medium"
                                className="text-accent-text"
                                style={typeScale.small}
                              >
                                {agentName(id)}
                              </Typography.Paragraph>
                            </Pressable>
                          ))}
                        </View>
                      ) : null}
                    </View>

                    <View className="gap-2">
                      <Typography type="body-xs" className="px-4 text-grouped-secondary">
                        {t("efficiency.playbooks.content")}
                      </Typography>
                      <View className="rounded-grouped bg-grouped p-4">
                        <Typography.Paragraph selectable style={typeScale.caption}>
                          {viewedPlaybook.content}
                        </Typography.Paragraph>
                      </View>
                    </View>

                    <SettingsSection>
                      <SettingsRow
                        disclosure={false}
                        disabled={busyId !== null}
                        leading={<Trash2 size={17} color={dangerTextColor} strokeWidth={1.8} />}
                        onPress={() => confirmRemovePlaybook(viewedPlaybook)}
                      >
                        <Typography.Paragraph className="text-danger-text">
                          {isRemovingPlaybook ? t("common.removing") : t("efficiency.playbooks.remove")}
                        </Typography.Paragraph>
                      </SettingsRow>
                    </SettingsSection>
                  </ScrollView>
                </>
              ) : playbookModal.mode === "edit" ? (
                <>
                  <View className="flex-row items-center justify-between border-b border-grouped-border px-4 py-3.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      isDisabled={isSavingPlaybook || isRemovingPlaybook}
                      onPress={closePlaybookModal}
                    >
                      <Button.Label>{t("efficiency.playbooks.cancel")}</Button.Label>
                    </Button>
                    <Typography.Paragraph
                      weight="semibold"
                      numberOfLines={1}
                      className="min-w-0 flex-1 px-2 text-center"
                      style={typeScale.barTitle}
                    >
                      {playbookModal.id ? playbookModal.slug : t("efficiency.playbooks.new")}
                    </Typography.Paragraph>
                    <Button
                      variant="primary"
                      size="sm"
                      isDisabled={!canSavePlaybook}
                      onPress={() => void handleSavePlaybook()}
                    >
                      <Button.Label>
                        {isSavingPlaybook ? t("common.saving") : t("efficiency.playbooks.save")}
                      </Button.Label>
                    </Button>
                  </View>

                  <StyledKeyboardAwareScrollView
                    className="flex-1"
                    bottomOffset={24}
                    contentContainerClassName="gap-4 px-4 py-4"
                    contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
                    keyboardDismissMode="interactive"
                    keyboardShouldPersistTaps="handled"
                  >
                    {playbookModalError ? (
                      <Typography.Paragraph
                        accessibilityRole="alert"
                        className="px-1 text-danger-text"
                        style={typeScale.small}
                      >
                        {playbookModalError}
                      </Typography.Paragraph>
                    ) : null}

                    <SheetFormField
                      label={t("efficiency.playbooks.slug")}
                      isRequired
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoFocus={playbookModal.id === undefined}
                      editable={!isSavingPlaybook && !isRemovingPlaybook && playbookModal.id === undefined}
                      value={playbookModal.slug}
                      onChangeText={(slug) => {
                        setPlaybookModalError(null);
                        setPlaybookModal((current) => (current.mode === "edit" ? { ...current, slug } : current));
                      }}
                    />

                    <SheetFormField
                      label={t("efficiency.playbooks.roles")}
                      isRequired
                      editable={!isSavingPlaybook && !isRemovingPlaybook}
                      value={playbookModal.roles}
                      onChangeText={(roles) => {
                        setPlaybookModalError(null);
                        setPlaybookModal((current) => (current.mode === "edit" ? { ...current, roles } : current));
                      }}
                    />

                    <SheetFormField
                      label={t("efficiency.playbooks.content")}
                      isRequired
                      multiline
                      editable={!isSavingPlaybook && !isRemovingPlaybook}
                      maxLength={PLAYBOOK_CONTENT_LIMIT}
                      value={playbookModal.content}
                      onChangeText={(content) => {
                        setPlaybookModalError(null);
                        setPlaybookModal((current) => (current.mode === "edit" ? { ...current, content } : current));
                      }}
                    />

                    {playbookModal.id ? (
                      <SettingsSection>
                        <SettingsRow
                          disclosure={false}
                          disabled={busyId !== null}
                          leading={<Trash2 size={17} color={dangerTextColor} strokeWidth={1.8} />}
                          onPress={() => {
                            if (playbookModal.id) {
                              confirmRemovePlaybook({ id: playbookModal.id, slug: playbookModal.slug });
                            }
                          }}
                        >
                          <Typography.Paragraph className="text-danger-text">
                            {isRemovingPlaybook ? t("common.removing") : t("efficiency.playbooks.remove")}
                          </Typography.Paragraph>
                        </SettingsRow>
                      </SettingsSection>
                    ) : null}
                  </StyledKeyboardAwareScrollView>
                </>
              ) : null}
            </View>
          </Modal>
        );
      })()}
    </View>
  );
}

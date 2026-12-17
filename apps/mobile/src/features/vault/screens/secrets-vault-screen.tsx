import {
  canAdministerServer,
  isSecretTag,
  normalizeSecretFolder,
  SECRET_KINDS,
  SECRET_SPACE_SCOPE_PREFIX,
  type SecretAccess,
  type SecretActor,
  type SecretAuditAction,
  type SecretCard,
  type SecretDetail,
  type SecretFolderAccess,
  type SecretHealth,
  type SecretKind,
  type SecretOverview,
  type SecretRequest,
  type SecretSummary,
  type SecretVaultCall,
  type SecretVaultResult,
  secretFolderAncestors,
  secretHealth,
  secretScopeKind,
  secretSpaceScope,
  type TrashedSecret,
  WORKSPACE_SECRET_NAME_PATTERN,
} from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams } from "expo-router";
import { Button, Chip, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ArchiveRestore from "lucide-react-native/icons/archive-restore";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Copy from "lucide-react-native/icons/copy";
import Eye from "lucide-react-native/icons/eye";
import EyeOff from "lucide-react-native/icons/eye-off";
import Folder from "lucide-react-native/icons/folder";
import KeyRound from "lucide-react-native/icons/key-round";
import LockKeyhole from "lucide-react-native/icons/lock-keyhole";
import Plus from "lucide-react-native/icons/plus";
import RotateCcw from "lucide-react-native/icons/rotate-ccw";
import Search from "lucide-react-native/icons/search";
import Trash2 from "lucide-react-native/icons/trash";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCSSVariable, useUniwind } from "uniwind";
import { checkDeviceUnlock } from "@/features/app-lock/model/app-lock";
import { HeaderAddAction } from "@/features/servers/components/header-add-action";
import { SettingsSwitch } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { CardModal, CardsTab } from "@/features/vault/components/vault-cards";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  type MobileAgent,
  useIsForkHost,
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { showsOnline } from "@/features/workspace/model/server-status";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

type VaultTab = "secrets" | "cards" | "requests" | "trash";
type ScopeFilter = "all" | "shared" | "space" | "agent";

const REVEAL_SECONDS = 10;
const CLIPBOARD_CLEAR_MS = 60_000;

let clipboardClearTimer: ReturnType<typeof setTimeout> | null = null;
let clipboardAppStateSub: ReturnType<typeof AppState.addEventListener> | null = null;
let pendingClipboardSecret: { value: string; expiresAt: number } | null = null;

function clearScheduledClipboardSecret(assumeActive = false): void {
  if (clipboardClearTimer) {
    clearTimeout(clipboardClearTimer);
    clipboardClearTimer = null;
  }
  if (Platform.OS === "android" && !assumeActive && AppState.currentState !== "active") {
    return;
  }
  if (clipboardAppStateSub) {
    clipboardAppStateSub.remove();
    clipboardAppStateSub = null;
  }
  const entry = pendingClipboardSecret;
  pendingClipboardSecret = null;
  if (!entry) return;
  void Clipboard.getStringAsync()
    .then((current) => {
      if (current === entry.value) return Clipboard.setStringAsync("");
    })
    .catch(() => undefined);
}

/**
 * Copies a secret with platform-native privacy flags and automatic expiration after 60 seconds:
 * - iOS: `localOnly` (blocks Universal Clipboard) + native `expiresAt`.
 * - Android: `isSensitive` (blocks clipboard previews) + JS timer/foreground expiration fallback.
 */
async function copySecretToClipboard(value: string): Promise<void> {
  const expiresAt = Date.now() + CLIPBOARD_CLEAR_MS;
  await Clipboard.setStringAsync(value, {
    android: { isSensitive: true },
    ios: { localOnly: true, expiresAt: new Date(expiresAt) },
  });
  if (!isAndroid) return;
  if (clipboardClearTimer) clearTimeout(clipboardClearTimer);
  if (clipboardAppStateSub) clipboardAppStateSub.remove();
  pendingClipboardSecret = { value, expiresAt };
  clipboardClearTimer = setTimeout(() => clearScheduledClipboardSecret(), CLIPBOARD_CLEAR_MS);
  clipboardAppStateSub = AppState.addEventListener("change", (nextState) => {
    if (nextState === "active" && pendingClipboardSecret && Date.now() >= pendingClipboardSecret.expiresAt) {
      clearScheduledClipboardSecret(true);
    }
  });
}

const SCOPE_FILTER_LABELS = {
  all: "secrets.filter.all",
  shared: "secrets.filter.shared",
  space: "secrets.filter.space",
  agent: "secrets.filter.agent",
} as const satisfies Record<ScopeFilter, MobileTextKey>;

const TYPE_LABELS = {
  key: "secrets.type.key",
  password: "secrets.type.password",
  token: "secrets.type.token",
  code: "secrets.type.code",
  other: "secrets.type.other",
} as const satisfies Record<SecretKind, MobileTextKey>;

const HEALTH_LABELS = {
  expired: "secrets.status.expired",
  expiring: "secrets.status.expiring",
  "rotate-due": "secrets.status.rotateDue",
  "rotate-soon": "secrets.status.rotateSoon",
  unused: "secrets.status.unused",
  ok: "secrets.status.ok",
} as const satisfies Record<SecretHealth, MobileTextKey>;

const WHO_LABELS = {
  owner: "secrets.who.owner",
  person: "secrets.who.person",
  agent: "secrets.who.agent",
  routine: "secrets.who.routine",
  host: "secrets.who.host",
} as const satisfies Record<SecretActor["kind"], MobileTextKey>;

const DATE_TIME_FORMAT = { dateStyle: "medium", timeStyle: "short" } as const satisfies Intl.DateTimeFormatOptions;
const DATE_ONLY_FORMAT = { dateStyle: "medium" } as const satisfies Intl.DateTimeFormatOptions;

function healthChipColor(health: SecretHealth): "danger" | "warning" | "default" | "success" {
  if (health === "expired" || health === "rotate-due") return "danger";
  if (health === "expiring" || health === "rotate-soon") return "warning";
  if (health === "unused") return "default";
  return "success";
}

function secretDisplayName(secret: Pick<SecretSummary, "label" | "name">): string {
  return secret.label || secret.name;
}

function collectKnownFolders(secrets: readonly SecretSummary[]): string[] {
  const paths = new Set<string>();
  for (const secret of secrets) {
    const parts = (secret.folder ?? "").split("/").filter(Boolean);
    for (let idx = 1; idx <= parts.length; idx += 1) {
      paths.add(parts.slice(0, idx).join("/"));
    }
  }
  return [...paths].sort((left, right) => left.localeCompare(right));
}

function inFolder(secret: Pick<SecretSummary, "folder">, folder: string): boolean {
  if (!folder) return true;
  const own = secret.folder ?? "";
  return own === folder || own.startsWith(`${folder}/`);
}

function parseCommaTags(text: string): string[] {
  return [
    ...new Set(
      text
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ];
}

function formatAuditSummary(action: SecretAuditAction, who: string, t: ReturnType<typeof useText>["t"]): string {
  switch (action) {
    case "created":
      return t("secrets.history.created", { who });
    case "changed":
      return t("secrets.history.changed", { who });
    case "rolled-back":
      return t("secrets.history.rolledBack", { who });
    case "revealed":
      return t("secrets.history.revealed", { who });
    case "copied":
      return t("secrets.history.copied", { who });
    case "used":
      return t("secrets.history.used", { who });
    case "blocked":
      return t("secrets.history.blocked", { who });
    case "access-changed":
      return t("secrets.history.accessChanged", { who });
    case "settings-changed":
      return t("secrets.history.settingsChanged", { who });
    case "deleted":
      return t("secrets.history.deleted", { who });
    case "restored":
      return t("secrets.history.restored", { who });
    case "purged":
      return t("secrets.history.purged", { who });
    case "expired":
      return t("secrets.history.expired");
    case "exported":
      return t("secrets.history.exported", { who });
    case "imported":
      return t("secrets.history.imported", { who });
    case "requested":
      return t("secrets.history.requested", { who });
    case "reminded":
      return t("secrets.history.reminded");
  }
}

/**
 * Mobile Secrets Vault (`/business/secrets`):
 * - Segmented tabs: Secrets, Requests, Trash
 * - Scope and folder filters + search bar + Add secret modal
 * - Secret detail modal with biometric/passcode-gated Reveal & Copy (auto-hide timer),
 *   Edit details, Access grants, Versions history with rollback, Audit trail, and Move to trash
 * - Security: secret values are never logged and are cleared from memory when hidden or closed.
 */
export function SecretsVaultScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ serverId?: string }>();
  const actions = useMobileWorkspaceActions();
  const activeServer = useMobileWorkspaceSelector((state) => state.activeServer);
  const servers = useMobileWorkspaceSelector((state) => state.servers);
  const agents = useMobileWorkspaceSelector((state) => state.agents);

  const serverId = typeof params.serverId === "string" && params.serverId ? params.serverId : activeServer.id;
  const server = servers.find((item) => item.id === serverId) ?? activeServer;
  const online = showsOnline(server);
  const forkHost = useIsForkHost(serverId);
  const isOwner = server.role === "owner";
  const isAdmin = canAdministerServer(server.role);
  const available = online && forkHost && isAdmin;

  const spaces = useServerSpaces(serverId);
  const spaceList = useMemo(
    () => spaces.data.spaces.map((space) => ({ id: space.id, name: space.name })),
    [spaces.data.spaces],
  );
  const serverAgents = useMemo(
    () => agents.filter((agent) => agent.serverId === serverId).sort((a, b) => a.name.localeCompare(b.name)),
    [agents, serverId],
  );
  const agentsById = useMemo(() => new Map(serverAgents.map((agent) => [agent.id, agent])), [serverAgents]);
  const spacesById = useMemo(() => new Map(spaceList.map((space) => [space.id, space])), [spaceList]);

  const [foreground, muted, accentForeground] = useThemeColor(["foreground", "muted", "accent-foreground"]);
  const fgColor = String(foreground);
  const mutedColor = String(muted);
  const accentFgColor = String(accentForeground);
  const colorScheme = isDarkTheme(theme) ? "dark" : "light";

  const [tab, setTab] = useState<VaultTab>("secrets");
  const [overviewState, setOverviewState] = useState<{ serverId: string; data: SecretOverview } | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState("");
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [folderFilter, setFolderFilter] = useState("");

  // Modals
  const [createOpen, setCreateOpen] = useState(false);
  /** The card being added (card null) or changed; null while no card form is open. */
  const [cardForm, setCardForm] = useState<{ card: SecretCard | null } | null>(null);
  const [selectedRef, setSelectedRef] = useState<{ scope: string; name: string } | null>(null);

  const prevServerIdRef = useRef(serverId);
  const overviewRequestRef = useRef(0);
  const overview = overviewState?.serverId === serverId ? overviewState.data : null;

  useEffect(() => {
    if (prevServerIdRef.current === serverId) return;
    prevServerIdRef.current = serverId;
    overviewRequestRef.current += 1;
    setOverviewState(null);
    setLoadError(null);
    setSelectedRef(null);
    setCreateOpen(false);
    setCardForm(null);
  }, [serverId]);

  useEffect(() => {
    return () => {
      overviewRequestRef.current += 1;
    };
  }, []);

  const callVault = useCallback(
    (input: SecretVaultCall): Promise<SecretVaultResult> => actions.channelsApi(serverId).workspaceVault(input),
    [actions, serverId],
  );

  const loadOverview = useCallback(
    async (silent = false) => {
      if (!available) {
        setLoading(false);
        return;
      }
      const requestId = overviewRequestRef.current + 1;
      overviewRequestRef.current = requestId;
      if (!silent) setLoading(true);
      setLoadError(null);
      try {
        const result = await callVault({ kind: "overview" });
        if (overviewRequestRef.current !== requestId) return;
        if (result.kind === "overview") setOverviewState({ serverId, data: result });
      } catch (caught: unknown) {
        if (overviewRequestRef.current !== requestId) return;
        setLoadError(errorMessage(caught, t("secrets.loadFailed")));
      } finally {
        if (overviewRequestRef.current === requestId) setLoading(false);
      }
    },
    [available, callVault, errorMessage, serverId, t],
  );

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (!available) {
        await actions.refreshServer(serverId);
      } else {
        await loadOverview(true);
      }
    } catch {
      // Server status surfaces any reconnection failure.
    } finally {
      setRefreshing(false);
    }
  }, [actions, available, loadOverview, serverId]);

  const scopeLabel = useCallback(
    (scope: string, access?: SecretAccess): string => {
      const kind = secretScopeKind(scope);
      if (kind === "shared") {
        return access && !access.everyone ? t("secrets.scope.sharedListed") : t("secrets.scope.shared");
      }
      if (kind === "space") {
        const id = scope.slice(SECRET_SPACE_SCOPE_PREFIX.length);
        const space = spacesById.get(id);
        return space ? t("secrets.scope.space", { name: space.name }) : t("secrets.scope.unknownSpace");
      }
      const agent = agentsById.get(scope);
      return agent ? t("secrets.scope.agent", { name: agent.name }) : t("secrets.scope.unknownAgent");
    },
    [agentsById, spacesById, t],
  );

  const actorLabel = useCallback(
    (actor: SecretActor | undefined): string => {
      if (!actor) return t("secrets.who.host");
      if (actor.name) return actor.name;
      if (actor.kind === "agent" && actor.id) {
        const agent = agentsById.get(actor.id);
        if (agent) return agent.name;
      }
      return t(WHO_LABELS[actor.kind]);
    },
    [agentsById, t],
  );

  const formatAgo = useCallback(
    (at: number): string => {
      const elapsed = Math.max(0, Date.now() - at);
      const minutes = Math.floor(elapsed / 60_000);
      if (minutes < 1) return t("secrets.ago.now");
      if (minutes < 60) return t("secrets.ago.minutes", { count: minutes });
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return t("secrets.ago.hours", { count: hours });
      const days = Math.floor(hours / 24);
      if (days < 31) return t("secrets.ago.days", { count: days });
      const months = Math.floor(days / 30.4);
      if (months < 12) return t("secrets.ago.months", { count: months });
      return t("secrets.ago.years", { count: Math.floor(days / 365) });
    },
    [t],
  );

  const secrets = overview?.secrets ?? [];
  const requests = overview?.requests ?? [];
  const trash = overview?.trash ?? [];
  const cards = overview?.cards;
  const folderAccessList = overview?.folders ?? [];

  const knownFolders = useMemo(() => collectKnownFolders(secrets), [secrets]);

  const folderMenuActions = useMemo<MenuAction[]>(() => {
    const items: MenuAction[] = [{ id: "__all__", title: t("secrets.folder.all") }];
    for (const path of knownFolders) {
      items.push({ id: path, title: path });
    }
    return items;
  }, [knownFolders, t]);

  const filteredSecrets = useMemo(() => {
    const words = search.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
    return secrets
      .filter((secret) => {
        if (scopeFilter !== "all" && secretScopeKind(secret.scope) !== scopeFilter) return false;
        if (!inFolder(secret, folderFilter)) return false;
        if (words.length === 0) return true;
        const haystack = [
          secret.name,
          secret.label,
          secret.folder,
          secret.note,
          scopeLabel(secret.scope, secret.access),
          ...secret.tags.map((tag) => `#${tag}`),
        ]
          .filter(Boolean)
          .join(" ")
          .toLocaleLowerCase();
        return words.every((word) => haystack.includes(word.replace(/^#/u, "")) || haystack.includes(word));
      })
      .sort((left, right) => secretDisplayName(left).localeCompare(secretDisplayName(right)));
  }, [folderFilter, scopeFilter, scopeLabel, search, secrets]);

  const filtersActive = search.trim() !== "" || scopeFilter !== "all" || folderFilter !== "";

  const keepMountedOffline = !online && isAdmin && overview !== null;

  if (!available && !keepMountedOffline) {
    const unavailableText = !online
      ? t("mobile.server.unavailable")
      : !forkHost
        ? t("error.team.workspaceUnsupported")
        : t("secrets.value.ownerOnly");
    return (
      <ScrollView
        className="flex-1 bg-background"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-3 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
      >
        <Typography.Paragraph className="text-muted">{unavailableText}</Typography.Paragraph>
        {!online ? (
          <View className="self-start">
            <Button size="sm" variant="secondary" isDisabled={refreshing} onPress={() => void onRefresh()}>
              <Button.Label>{refreshing ? t("mobile.server.settings.refreshing") : t("common.tryAgain")}</Button.Label>
            </Button>
          </View>
        ) : null}
      </ScrollView>
    );
  }

  const tabItems: { id: VaultTab; label: string; count: number }[] = [
    { id: "secrets", label: t("secrets.stat.total"), count: secrets.length },
    ...(cards ? [{ id: "cards" as const, label: t("secrets.cards.title"), count: cards.length }] : []),
    { id: "requests", label: t("secrets.requests.title"), count: requests.length },
    { id: "trash", label: t("secrets.trash.title"), count: trash.length },
  ];

  return (
    <KeyboardAvoidingView className="flex-1 bg-background" behavior={isIOS ? "padding" : undefined}>
      <HeaderAddAction
        label={tab === "cards" ? t("secrets.cards.add") : t("secrets.new")}
        onPress={() => (tab === "cards" ? setCardForm({ card: null }) : setCreateOpen(true))}
      />

      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
      >
        {!online ? (
          <View
            accessibilityRole="alert"
            className="flex-row items-center justify-between gap-3 rounded-grouped bg-grouped px-4 py-3"
            style={{ borderCurve: "continuous" }}
          >
            <View className="min-w-0 flex-1 gap-0.5">
              <Typography.Paragraph weight="semibold" style={typeScale.small}>
                {t("mobile.workspace.status.offline")}
              </Typography.Paragraph>
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t("mobile.server.unavailable")}
              </Typography.Paragraph>
            </View>
            <Button size="sm" variant="secondary" isDisabled={refreshing} onPress={() => void onRefresh()}>
              <Button.Label>{t("common.tryAgain")}</Button.Label>
            </Button>
          </View>
        ) : null}

        <Typography.Paragraph className="text-text-secondary" style={typeScale.small}>
          {t("secrets.description")}
        </Typography.Paragraph>

        {/* Segmented tabs: Secrets | Requests | Trash */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="flex-row items-center gap-2"
        >
          {tabItems.map((item) => {
            const active = tab === item.id;
            return (
              <Pressable
                key={item.id}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                className={`flex-row items-center gap-1.5 rounded-full px-3.5 py-2 ${
                  active ? "bg-accent" : "bg-grouped"
                }`}
                style={{ borderCurve: "continuous" }}
                onPress={() => {
                  void haptics.selection();
                  setTab(item.id);
                }}
              >
                <Typography.Paragraph
                  weight={active ? "semibold" : "medium"}
                  className={active ? "text-accent-foreground" : "text-foreground"}
                  style={typeScale.small}
                >
                  {item.label}
                </Typography.Paragraph>
                {item.count > 0 ? (
                  <Typography.Paragraph
                    weight="semibold"
                    className={active ? "text-accent-foreground" : "text-muted"}
                    style={typeScale.caption}
                  >
                    {format.number(item.count)}
                  </Typography.Paragraph>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>

        {loading && !overview ? (
          <View className="items-center py-12">
            <ActivityIndicator />
          </View>
        ) : loadError && !overview ? (
          <View className="items-center gap-3 rounded-grouped bg-grouped p-5" style={{ borderCurve: "continuous" }}>
            <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" align="center">
              {loadError}
            </Typography.Paragraph>
            <Button size="sm" onPress={() => void loadOverview()}>
              <Button.Label>{t("common.tryAgain")}</Button.Label>
            </Button>
          </View>
        ) : tab === "secrets" ? (
          <View className="gap-3">
            {/* Search bar */}
            <View
              className="flex-row items-center gap-2 rounded-2xl bg-grouped px-3.5 py-2.5"
              style={{ borderCurve: "continuous" }}
            >
              <Search size={16} color={mutedColor} strokeWidth={1.75} />
              <TextInput
                className="flex-1 text-foreground"
                style={typeScale.body}
                placeholder={t("secrets.searchPlaceholder")}
                placeholderTextColor={mutedColor}
                accessibilityLabel={t("secrets.search")}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                value={search}
                onChangeText={setSearch}
              />
              {search.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mobile.search.clear")}
                  onPress={() => setSearch("")}
                >
                  <X size={16} color={mutedColor} strokeWidth={1.75} />
                </Pressable>
              ) : null}
            </View>

            {/* Scope + Folder filters */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="flex-row items-center gap-2"
            >
              {(["all", "shared", "space", "agent"] as const).map((scope) => {
                const selected = scopeFilter === scope;
                return (
                  <Pressable
                    key={scope}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    className={`rounded-full px-3 py-1.5 ${selected ? "bg-foreground" : "bg-grouped"}`}
                    onPress={() => {
                      void haptics.selection();
                      setScopeFilter(scope);
                    }}
                  >
                    <Typography.Paragraph
                      weight={selected ? "semibold" : "medium"}
                      className={selected ? "text-background" : "text-foreground"}
                      style={typeScale.caption}
                    >
                      {t(SCOPE_FILTER_LABELS[scope])}
                    </Typography.Paragraph>
                  </Pressable>
                );
              })}

              {knownFolders.length > 0 ? (
                <MenuView
                  actions={folderMenuActions}
                  onPressAction={({ nativeEvent }) => {
                    void haptics.selection();
                    setFolderFilter(nativeEvent.event === "__all__" ? "" : nativeEvent.event);
                  }}
                >
                  <View className="flex-row items-center gap-1 rounded-full bg-grouped px-3 py-1.5">
                    <Folder size={13} color={fgColor} strokeWidth={1.75} />
                    <Typography.Paragraph weight="medium" style={typeScale.caption} numberOfLines={1}>
                      {folderFilter || t("secrets.folder.all")}
                    </Typography.Paragraph>
                    <ChevronDown size={13} color={mutedColor} strokeWidth={1.75} />
                  </View>
                </MenuView>
              ) : null}
            </ScrollView>

            {secrets.length === 0 ? (
              <View
                className="items-center gap-3 rounded-grouped bg-grouped px-5 py-8"
                style={{ borderCurve: "continuous" }}
              >
                <KeyRound size={28} color={mutedColor} strokeWidth={1.5} />
                <Typography.Paragraph weight="semibold" align="center">
                  {t("secrets.empty")}
                </Typography.Paragraph>
                <Typography.Paragraph className="text-muted" align="center" style={typeScale.small}>
                  {t("secrets.emptyHint")}
                </Typography.Paragraph>
                <Button size="sm" onPress={() => setCreateOpen(true)}>
                  <Plus size={15} color={accentFgColor} strokeWidth={2} />
                  <Button.Label>{t("secrets.new")}</Button.Label>
                </Button>
              </View>
            ) : filteredSecrets.length === 0 ? (
              <View
                className="items-center gap-3 rounded-grouped bg-grouped px-5 py-8"
                style={{ borderCurve: "continuous" }}
              >
                <Typography.Paragraph weight="semibold" align="center">
                  {t("secrets.noMatch")}
                </Typography.Paragraph>
                <Typography.Paragraph className="text-muted" align="center" style={typeScale.small}>
                  {t("secrets.noMatchHint")}
                </Typography.Paragraph>
                {filtersActive ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => {
                      setSearch("");
                      setScopeFilter("all");
                      setFolderFilter("");
                    }}
                  >
                    <Button.Label>{t("secrets.clearFilters")}</Button.Label>
                  </Button>
                ) : null}
              </View>
            ) : (
              <View className="gap-2.5">
                {filteredSecrets.map((secret) => {
                  const health = secretHealth(secret, Date.now());
                  const display = secretDisplayName(secret);
                  return (
                    <Pressable
                      key={`${secret.scope}:${secret.name}`}
                      accessibilityRole="button"
                      accessibilityLabel={t("secrets.row.open", { name: display })}
                      className="gap-2 rounded-grouped bg-grouped p-3.5"
                      style={({ pressed }) => ({ borderCurve: "continuous", opacity: pressed ? 0.7 : 1 })}
                      onPress={() => {
                        void haptics.impact("soft");
                        setSelectedRef({ scope: secret.scope, name: secret.name });
                      }}
                    >
                      <View className="flex-row items-center justify-between gap-2">
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Typography.Paragraph weight="semibold" numberOfLines={1}>
                            {display}
                          </Typography.Paragraph>
                          {secret.label ? (
                            <Typography.Paragraph className="text-muted" style={typeScale.caption} numberOfLines={1}>
                              {secret.name}
                            </Typography.Paragraph>
                          ) : null}
                        </View>
                        <View className="flex-row items-center gap-1.5">
                          <Chip size="sm" variant="soft" color={healthChipColor(health)}>
                            <Chip.Label>{t(HEALTH_LABELS[health])}</Chip.Label>
                          </Chip>
                          <ChevronRight size={16} color={mutedColor} strokeWidth={1.75} />
                        </View>
                      </View>

                      <View className="flex-row flex-wrap items-center gap-2">
                        <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                          {t(TYPE_LABELS[secret.type])}
                        </Typography.Paragraph>
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {scopeLabel(secret.scope, secret.access)}
                        </Typography.Paragraph>
                        {secret.folder ? (
                          <View className="flex-row items-center gap-1">
                            <Folder size={12} color={mutedColor} strokeWidth={1.75} />
                            <Typography.Paragraph className="text-muted" style={typeScale.caption} numberOfLines={1}>
                              {secret.folder}
                            </Typography.Paragraph>
                          </View>
                        ) : null}
                      </View>

                      <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                        {secret.lastUsedAt !== undefined
                          ? t("secrets.row.used", { time: formatAgo(secret.lastUsedAt) })
                          : t("secrets.row.neverUsed")}
                      </Typography.Paragraph>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
        ) : tab === "cards" && cards ? (
          <CardsTab
            cards={cards}
            ready={overview?.cardsReady !== false}
            isOwner={isOwner}
            spaces={spaceList}
            onAdd={() => setCardForm({ card: null })}
            onOpen={(card) => setCardForm({ card })}
          />
        ) : tab === "requests" ? (
          <RequestsTab
            requests={requests}
            isOwner={isOwner}
            agentsById={agentsById}
            callVault={callVault}
            onChanged={() => void loadOverview(true)}
          />
        ) : (
          <TrashTab
            trash={trash}
            isOwner={isOwner}
            formatAgo={formatAgo}
            callVault={callVault}
            onChanged={() => void loadOverview(true)}
          />
        )}
      </ScrollView>

      <CardModal
        visible={cardForm !== null}
        card={cardForm?.card ?? null}
        spaces={spaceList}
        callVault={callVault}
        onClose={() => setCardForm(null)}
        onSaved={() => {
          setCardForm(null);
          void loadOverview(true);
        }}
      />

      <CreateSecretModal
        visible={createOpen}
        agents={serverAgents}
        spaces={spaceList}
        knownFolders={knownFolders}
        existing={secrets}
        callVault={callVault}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          void loadOverview(true);
        }}
      />

      {selectedRef ? (
        <SecretDetailModal
          scope={selectedRef.scope}
          name={selectedRef.name}
          isOwner={isOwner}
          agents={serverAgents}
          spaces={spaceList}
          folders={folderAccessList}
          colorScheme={colorScheme}
          scopeLabel={scopeLabel}
          actorLabel={actorLabel}
          callVault={callVault}
          onClose={() => setSelectedRef(null)}
          onChanged={() => void loadOverview(true)}
        />
      ) : null}
    </KeyboardAvoidingView>
  );
}

// --- Requests Tab -----------------------------------------------------------------------------------

function RequestsTab({
  requests,
  isOwner,
  agentsById,
  callVault,
  onChanged,
}: {
  requests: readonly SecretRequest[];
  isOwner: boolean;
  agentsById: ReadonlyMap<string, MobileAgent>;
  callVault: (call: SecretVaultCall) => Promise<SecretVaultResult>;
  onChanged: () => void;
}) {
  const { t, errorMessage } = useText();
  const [muted] = useThemeColor(["muted"]);
  const mutedColor = String(muted);
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (requests.length === 0) {
    return (
      <View className="items-center gap-2 rounded-grouped bg-grouped px-5 py-8" style={{ borderCurve: "continuous" }}>
        <Typography.Paragraph className="text-muted" align="center" style={typeScale.small}>
          {t("secrets.history.empty")}
        </Typography.Paragraph>
      </View>
    );
  }

  async function submitFill(request: Extract<SecretRequest, { kind: "fill" }>) {
    const value = (draftValues[request.requestId] ?? "").trim();
    if (!value || busyId) return;
    setBusyId(request.requestId);
    setError(null);
    try {
      await callVault({ kind: "fill", requestId: request.requestId, value });
      // Clear secret value from local state immediately after sending.
      setDraftValues((current) => {
        const next = { ...current };
        delete next[request.requestId];
        return next;
      });
      void haptics.notification("success");
      onChanged();
    } catch (caught: unknown) {
      void haptics.notification("error");
      setError(errorMessage(caught, t("secrets.requests.failed")));
    } finally {
      setBusyId(null);
    }
  }

  async function submitApprove(request: Extract<SecretRequest, { kind: "approve" }>, decision: "accept" | "decline") {
    if (!isOwner || busyId) return;
    setBusyId(request.requestId);
    setError(null);
    try {
      await callVault({ kind: "approve", requestId: request.requestId, decision });
      void haptics.notification("success");
      onChanged();
    } catch (caught: unknown) {
      void haptics.notification("error");
      setError(errorMessage(caught, t("secrets.requests.failed")));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <View className="gap-3">
      <Typography.Paragraph className="text-muted" style={typeScale.small}>
        {t("secrets.requests.description")}
      </Typography.Paragraph>

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.small}>
          {error}
        </Typography.Paragraph>
      ) : null}

      {requests.map((request) => {
        const agentName = agentsById.get(request.agentId)?.name ?? t("secrets.scope.unknownAgent");
        const busy = busyId === request.requestId;

        if (request.kind === "fill") {
          const draft = draftValues[request.requestId] ?? "";
          return (
            <View
              key={request.requestId}
              className="gap-3 rounded-grouped bg-grouped p-4"
              style={{ borderCurve: "continuous" }}
            >
              <Typography.Paragraph weight="semibold">
                {request.shared
                  ? t("secrets.requests.fillShared", { agent: agentName, name: request.name })
                  : t("secrets.requests.fill", { agent: agentName, name: request.name })}
              </Typography.Paragraph>
              <TextInput
                className="rounded-xl bg-background px-3.5 py-2.5 text-foreground"
                style={typeScale.body}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={t("secrets.requests.fillLabel", { name: request.name })}
                placeholderTextColor={mutedColor}
                accessibilityLabel={t("secrets.requests.fillLabel", { name: request.name })}
                editable={!busy}
                value={draft}
                onChangeText={(value) => setDraftValues((current) => ({ ...current, [request.requestId]: value }))}
              />
              <Button size="sm" isDisabled={busy || draft.trim() === ""} onPress={() => void submitFill(request)}>
                <Button.Label>{busy ? t("common.saving") : t("secrets.requests.save")}</Button.Label>
              </Button>
            </View>
          );
        }

        return (
          <View
            key={request.requestId}
            className="gap-3 rounded-grouped bg-grouped p-4"
            style={{ borderCurve: "continuous" }}
          >
            <Typography.Paragraph weight="semibold">
              {t("secrets.requests.approve", { agent: agentName, name: request.name, site: request.site })}
            </Typography.Paragraph>
            {!isOwner ? (
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t("secrets.value.ownerOnly")}
              </Typography.Paragraph>
            ) : (
              <View className="flex-row items-center gap-2">
                <Button
                  size="sm"
                  className="flex-1"
                  isDisabled={busy}
                  onPress={() => void submitApprove(request, "accept")}
                >
                  <Button.Label>{t("secrets.requests.allow")}</Button.Label>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  className="flex-1"
                  isDisabled={busy}
                  onPress={() => void submitApprove(request, "decline")}
                >
                  <Button.Label>{t("secrets.requests.deny")}</Button.Label>
                </Button>
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

// --- Trash Tab --------------------------------------------------------------------------------------

function TrashTab({
  trash,
  isOwner,
  formatAgo,
  callVault,
  onChanged,
}: {
  trash: readonly TrashedSecret[];
  isOwner: boolean;
  formatAgo: (at: number) => string;
  callVault: (call: SecretVaultCall) => Promise<SecretVaultResult>;
  onChanged: () => void;
}) {
  const { t, errorMessage } = useText();
  const [foreground] = useThemeColor(["foreground"]);
  const dangerColor = String(useCSSVariable("--openbot-danger"));
  const fgColor = String(foreground);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (trash.length === 0) {
    return (
      <View className="items-center gap-2 rounded-grouped bg-grouped px-5 py-8" style={{ borderCurve: "continuous" }}>
        <Typography.Paragraph className="text-muted" align="center" style={typeScale.small}>
          {t("secrets.trash.description")}
        </Typography.Paragraph>
      </View>
    );
  }

  async function restore(item: TrashedSecret) {
    const key = `${item.scope}:${item.name}`;
    if (busyKey) return;
    setBusyKey(key);
    setError(null);
    try {
      await callVault({ kind: "restore", scope: item.scope, name: item.name });
      void haptics.notification("success");
      onChanged();
    } catch (caught: unknown) {
      void haptics.notification("error");
      setError(errorMessage(caught, t("secrets.failed")));
    } finally {
      setBusyKey(null);
    }
  }

  function confirmPurge(item: TrashedSecret) {
    if (!isOwner || busyKey) return;
    const display = item.label || item.name;
    Alert.alert(t("secrets.trash.purgeTitle", { name: display }), t("secrets.trash.purgeDescription"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("secrets.trash.purge"),
        style: "destructive",
        onPress: () => {
          const key = `${item.scope}:${item.name}`;
          setBusyKey(key);
          setError(null);
          void callVault({ kind: "purge", scope: item.scope, name: item.name })
            .then(() => {
              void haptics.notification("success");
              onChanged();
            })
            .catch((caught: unknown) => {
              void haptics.notification("error");
              setError(errorMessage(caught, t("secrets.failed")));
            })
            .finally(() => setBusyKey(null));
        },
      },
    ]);
  }

  return (
    <View className="gap-3">
      <Typography.Paragraph className="text-muted" style={typeScale.small}>
        {t("secrets.trash.description")}
      </Typography.Paragraph>

      {error ? (
        <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.small}>
          {error}
        </Typography.Paragraph>
      ) : null}

      {trash.map((item) => {
        const key = `${item.scope}:${item.name}`;
        const busy = busyKey === key;
        const display = item.label || item.name;
        return (
          <View key={key} className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
            <View className="gap-0.5">
              <Typography.Paragraph weight="semibold">{display}</Typography.Paragraph>
              {item.label ? (
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {item.name}
                </Typography.Paragraph>
              ) : null}
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {t("secrets.trash.deleted", { time: formatAgo(item.deletedAt) })}
              </Typography.Paragraph>
            </View>

            <View className="flex-row items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                className="flex-1"
                isDisabled={busy}
                onPress={() => void restore(item)}
              >
                <ArchiveRestore size={14} color={fgColor} strokeWidth={1.75} />
                <Button.Label>{t("secrets.trash.restore")}</Button.Label>
              </Button>
              {isOwner ? (
                <Button
                  size="sm"
                  variant="danger-soft"
                  className="flex-1"
                  isDisabled={busy}
                  onPress={() => confirmPurge(item)}
                >
                  <Trash2 size={14} color={dangerColor} strokeWidth={1.75} />
                  <Button.Label>{t("secrets.trash.purge")}</Button.Label>
                </Button>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

// --- Add New Secret Modal ---------------------------------------------------------------------------

function CreateSecretModal({
  visible,
  agents,
  spaces,
  knownFolders,
  existing,
  callVault,
  onClose,
  onCreated,
}: {
  visible: boolean;
  agents: readonly MobileAgent[];
  spaces: readonly { id: string; name: string }[];
  knownFolders: readonly string[];
  existing: readonly SecretSummary[];
  callVault: (call: SecretVaultCall) => Promise<SecretVaultResult>;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const [muted] = useThemeColor(["muted"]);
  const mutedColor = String(muted);

  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [showValue, setShowValue] = useState(false);
  const [scope, setScope] = useState("shared");
  const [type, setType] = useState<SecretKind>("key");
  const [label, setLabel] = useState("");
  const [folder, setFolder] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resetForm = useCallback(() => {
    setName("");
    setValue("");
    setShowValue(false);
    setScope("shared");
    setType("key");
    setLabel("");
    setFolder("");
    setNote("");
    setError(null);
  }, []);

  useEffect(() => {
    if (!visible) resetForm();
  }, [resetForm, visible]);

  useEffect(() => {
    if (!visible) return;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") setShowValue(false);
    });
    return () => subscription.remove();
  }, [visible]);

  const scopeActions = useMemo<MenuAction[]>(() => {
    const items: MenuAction[] = [{ id: "shared", title: t("secrets.create.scopeShared") }];
    for (const space of spaces) {
      items.push({ id: secretSpaceScope(space.id), title: t("secrets.create.scopeSpace", { name: space.name }) });
    }
    for (const agent of agents) {
      items.push({ id: agent.id, title: t("secrets.create.scopeAgent", { name: agent.name }) });
    }
    return items;
  }, [agents, spaces, t]);

  const scopeTitle = useMemo(() => {
    const match = scopeActions.find((item) => item.id === scope);
    return match ? match.title : t("secrets.create.scopeShared");
  }, [scope, scopeActions, t]);

  const folderMenuActions = useMemo<MenuAction[]>(() => {
    const items: MenuAction[] = [];
    for (const path of knownFolders) {
      items.push({ id: path, title: path });
    }
    return items;
  }, [knownFolders]);

  async function submit() {
    if (saving) return;
    const trimmedName = name.trim().toUpperCase();
    if (!WORKSPACE_SECRET_NAME_PATTERN.test(trimmedName)) {
      setError(t("secrets.create.nameInvalid"));
      return;
    }
    if (existing.some((item) => item.scope === scope && item.name === trimmedName)) {
      setError(t("secrets.create.nameTaken"));
      return;
    }
    if (value.trim() === "") {
      setError(t("agentSettings.eventCheck.required"));
      return;
    }
    const normalizedFolder = folder.trim() ? normalizeSecretFolder(folder) : "";
    if (normalizedFolder === null) {
      setError(t("secrets.details.folderInvalid"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await callVault({
        kind: "save",
        scope,
        name: trimmedName,
        value,
        type,
        ...(label.trim() ? { label: label.trim() } : {}),
        ...(normalizedFolder ? { folder: normalizedFolder } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      // Immediately clear secret value before closing.
      setValue("");
      void haptics.notification("success");
      onCreated();
    } catch (caught: unknown) {
      void haptics.notification("error");
      setError(errorMessage(caught, t("secrets.failed")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView
        className="flex-1 bg-background"
        behavior={isIOS ? "padding" : "height"}
        style={{ paddingTop: isAndroid ? insets.top + 12 : insets.top > 0 ? 12 : 16 }}
      >
        <View className="flex-row items-center justify-between border-b border-grouped-border px-4 pb-3">
          <Button variant="ghost" size="sm" onPress={onClose}>
            <Button.Label>{t("common.cancel")}</Button.Label>
          </Button>
          <Typography.Heading type="h5">{t("secrets.create.title")}</Typography.Heading>
          <Button
            size="sm"
            isDisabled={saving || name.trim() === "" || value.trim() === ""}
            onPress={() => void submit()}
          >
            <Button.Label>{saving ? t("common.saving") : t("common.save")}</Button.Label>
          </Button>
        </View>

        <ScrollView
          className="flex-1"
          contentContainerClassName="gap-4 px-4 py-4"
          contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
          keyboardShouldPersistTaps="handled"
        >
          <Typography.Paragraph className="text-muted" style={typeScale.small}>
            {t("secrets.create.description")}
          </Typography.Paragraph>

          {error ? (
            <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.small}>
              {error}
            </Typography.Paragraph>
          ) : null}

          <View className="gap-1.5">
            <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
              {t("secrets.create.name")}
            </Typography.Paragraph>
            <TextInput
              className="rounded-2xl bg-grouped px-4 py-3 text-foreground"
              style={typeScale.body}
              autoCapitalize="characters"
              autoCorrect={false}
              placeholder={t("secrets.create.namePlaceholder")}
              placeholderTextColor={mutedColor}
              accessibilityLabel={t("secrets.create.name")}
              editable={!saving}
              value={name}
              onChangeText={(next) => {
                setName(next);
                setError(null);
              }}
            />
            <Typography.Paragraph className="px-1 text-muted" style={typeScale.caption}>
              {t("secrets.create.nameDescription")}
            </Typography.Paragraph>
          </View>

          <View className="gap-1.5">
            <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
              {t("secrets.create.value")}
            </Typography.Paragraph>
            <View className="flex-row items-center rounded-2xl bg-grouped pr-3">
              <TextInput
                className="flex-1 px-4 py-3 text-foreground"
                style={typeScale.body}
                secureTextEntry={!showValue}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={t("secrets.create.value")}
                editable={!saving}
                value={value}
                onChangeText={(next) => {
                  setValue(next);
                  setError(null);
                }}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={showValue ? t("secrets.value.hide") : t("secrets.value.show")}
                onPress={() => setShowValue((prev) => !prev)}
              >
                {showValue ? (
                  <EyeOff size={18} color={mutedColor} strokeWidth={1.75} />
                ) : (
                  <Eye size={18} color={mutedColor} strokeWidth={1.75} />
                )}
              </Pressable>
            </View>
          </View>

          <View className="gap-1.5">
            <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
              {t("secrets.create.scope")}
            </Typography.Paragraph>
            <MenuView
              actions={scopeActions}
              onPressAction={({ nativeEvent }) => {
                void haptics.selection();
                setScope(nativeEvent.event);
              }}
            >
              <View className="flex-row items-center justify-between rounded-2xl bg-grouped px-4 py-3">
                <Typography.Paragraph numberOfLines={1}>{scopeTitle}</Typography.Paragraph>
                <ChevronDown size={16} color={mutedColor} strokeWidth={1.75} />
              </View>
            </MenuView>
          </View>

          <View className="gap-1.5">
            <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
              {t("secrets.create.type")}
            </Typography.Paragraph>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="flex-row items-center gap-2"
            >
              {SECRET_KINDS.map((kind) => {
                const active = type === kind;
                return (
                  <Pressable
                    key={kind}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: active }}
                    className={`rounded-full px-3.5 py-2 ${active ? "bg-accent" : "bg-grouped"}`}
                    onPress={() => {
                      void haptics.selection();
                      setType(kind);
                    }}
                  >
                    <Typography.Paragraph
                      weight={active ? "semibold" : "medium"}
                      className={active ? "text-accent-foreground" : "text-foreground"}
                      style={typeScale.caption}
                    >
                      {t(TYPE_LABELS[kind])}
                    </Typography.Paragraph>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>

          <View className="gap-1.5">
            <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
              {t("secrets.create.label")}
            </Typography.Paragraph>
            <TextInput
              className="rounded-2xl bg-grouped px-4 py-3 text-foreground"
              style={typeScale.body}
              placeholder={t("secrets.details.labelDescription")}
              placeholderTextColor={mutedColor}
              accessibilityLabel={t("secrets.create.label")}
              editable={!saving}
              value={label}
              onChangeText={setLabel}
            />
          </View>

          <View className="gap-1.5">
            <View className="flex-row items-center justify-between px-1">
              <Typography.Paragraph className="text-grouped-secondary" style={typeScale.caption}>
                {t("secrets.create.folder")}
              </Typography.Paragraph>
              {folderMenuActions.length > 0 ? (
                <MenuView
                  actions={folderMenuActions}
                  onPressAction={({ nativeEvent }) => {
                    void haptics.selection();
                    setFolder(nativeEvent.event);
                  }}
                >
                  <Typography.Paragraph className="text-accent" style={typeScale.caption}>
                    {t("secrets.folder.existing")}
                  </Typography.Paragraph>
                </MenuView>
              ) : null}
            </View>
            <TextInput
              className="rounded-2xl bg-grouped px-4 py-3 text-foreground"
              style={typeScale.body}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={t("secrets.create.folderPlaceholder")}
              placeholderTextColor={mutedColor}
              accessibilityLabel={t("secrets.create.folder")}
              editable={!saving}
              value={folder}
              onChangeText={setFolder}
            />
          </View>

          <View className="gap-1.5">
            <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
              {t("secrets.details.note")}
            </Typography.Paragraph>
            <TextInput
              className="min-h-24 rounded-2xl bg-grouped px-4 py-3 text-foreground"
              style={typeScale.body}
              multiline
              textAlignVertical="top"
              accessibilityLabel={t("secrets.details.note")}
              editable={!saving}
              value={note}
              onChangeText={setNote}
            />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// --- Secret Detail Modal ----------------------------------------------------------------------------

function SecretDetailModal({
  scope,
  name,
  isOwner,
  agents,
  spaces,
  folders,
  colorScheme,
  scopeLabel,
  actorLabel,
  callVault,
  onClose,
  onChanged,
}: {
  scope: string;
  name: string;
  isOwner: boolean;
  agents: readonly MobileAgent[];
  spaces: readonly { id: string; name: string }[];
  folders: readonly SecretFolderAccess[];
  colorScheme: "light" | "dark";
  scopeLabel: (scope: string, access?: SecretAccess) => string;
  actorLabel: (actor: SecretActor | undefined) => string;
  callVault: (call: SecretVaultCall) => Promise<SecretVaultResult>;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { t, format, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const [foreground, muted] = useThemeColor(["foreground", "muted"]);
  const dangerColor = String(useCSSVariable("--openbot-danger"));
  const fgColor = String(foreground);
  const mutedColor = String(muted);

  const [detail, setDetail] = useState<SecretDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Ephemeral revealed value with strict auto-hide timer (never logged).
  const [revealed, setRevealed] = useState<{ value: string; version?: number; left: number } | null>(null);
  const [copiedBanner, setCopiedBanner] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const revealRequestIdRef = useRef(0);

  // Change value inline state
  const [changingValue, setChangingValue] = useState(false);
  const [newValue, setNewValue] = useState("");

  // Edit metadata state
  const [editLabel, setEditLabel] = useState("");
  const [editType, setEditType] = useState<SecretKind>("key");
  const [editFolder, setEditFolder] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editNote, setEditNote] = useState("");

  const clearRevealed = useCallback(() => {
    revealRequestIdRef.current += 1;
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setRevealed(null);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        clearRevealed();
        setNewValue("");
        setChangingValue(false);
      }
    });
    return () => {
      mountedRef.current = false;
      subscription.remove();
      clearRevealed();
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, [clearRevealed]);

  const loadDetail = useCallback(
    async (options?: { preserveEdits?: boolean }) => {
      const preserveEdits = options?.preserveEdits === true;
      if (!preserveEdits) setLoading(true);
      setLoadError(null);
      try {
        const result = await callVault({ kind: "detail", scope, name });
        if (result.kind === "detail") {
          setDetail(result.detail);
          if (!preserveEdits) {
            const s = result.detail.secret;
            setEditLabel(s.label ?? "");
            setEditType(s.type);
            setEditFolder(s.folder ?? "");
            setEditTags(s.tags.join(", "));
            setEditNote(s.note ?? "");
          }
        }
      } catch (caught: unknown) {
        if (!preserveEdits) setLoadError(errorMessage(caught, t("secrets.detail.loadFailed")));
      } finally {
        if (!preserveEdits) setLoading(false);
      }
    },
    [callVault, errorMessage, name, scope, t],
  );

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const handleClose = useCallback(() => {
    clearRevealed();
    setNewValue("");
    onClose();
  }, [clearRevealed, onClose]);

  /**
   * Biometric/passcode verification gate required before EVERY Reveal or Copy operation.
   * Uses `checkDeviceUnlock` from App Lock so Face ID / Touch ID transitions do not trigger lockout.
   */
  const requireDeviceAuth = useCallback(
    async (promptMessage: string): Promise<boolean> => {
      const result = await checkDeviceUnlock(promptMessage, currentText().t("common.cancel"));
      if (result === "success") return true;
      if (result === "cancel") return false;
      void haptics.notification("error");
      if (result === "unavailable") {
        Alert.alert(t("mobile.appLock.lock.confirmTitle"), t("mobile.appLock.device.unavailable"));
      } else {
        Alert.alert(t("mobile.appLock.lock.confirmTitle"), t("secrets.failed"));
      }
      return false;
    },
    [t],
  );

  const revealSecret = useCallback(
    async (version?: number) => {
      if (!isOwner || busy) return;
      const display = detail ? secretDisplayName(detail.secret) : name;
      const verified = await requireDeviceAuth(t("secrets.reveal.title", { name: display }));
      if (!verified || !mountedRef.current) return;
      const requestId = revealRequestIdRef.current + 1;
      revealRequestIdRef.current = requestId;
      setBusy(true);
      setActionError(null);
      try {
        const result = await callVault({
          kind: "reveal",
          scope,
          name,
          purpose: "show",
          ...(version !== undefined ? { version } : {}),
        });
        if (result.kind !== "value") return;
        if (!mountedRef.current || revealRequestIdRef.current !== requestId || AppState.currentState !== "active") {
          return;
        }
        clearRevealed();
        setRevealed({ value: result.value, left: REVEAL_SECONDS, ...(version !== undefined ? { version } : {}) });
        timerRef.current = setInterval(() => {
          setRevealed((current) => {
            if (!current || current.left <= 1) {
              if (timerRef.current) {
                clearInterval(timerRef.current);
                timerRef.current = null;
              }
              return null;
            }
            return { ...current, left: current.left - 1 };
          });
        }, 1000);
        void haptics.notification("success");
        void loadDetail({ preserveEdits: true });
      } catch (caught: unknown) {
        if (!mountedRef.current) return;
        void haptics.notification("error");
        setActionError(errorMessage(caught, t("secrets.failed")));
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [busy, callVault, clearRevealed, detail, errorMessage, isOwner, loadDetail, name, requireDeviceAuth, scope, t],
  );

  const copySecret = useCallback(
    async (version?: number) => {
      if (!isOwner || busy) return;
      const display = detail ? secretDisplayName(detail.secret) : name;
      const verified = await requireDeviceAuth(t("secrets.copy.title", { name: display }));
      if (!verified) return;
      setBusy(true);
      setActionError(null);
      try {
        const result = await callVault({
          kind: "reveal",
          scope,
          name,
          purpose: "copy",
          ...(version !== undefined ? { version } : {}),
        });
        if (result.kind !== "value") return;
        await copySecretToClipboard(result.value);
        setCopiedBanner(true);
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => setCopiedBanner(false), 2500);
        void haptics.notification("success");
        void loadDetail({ preserveEdits: true });
      } catch (caught: unknown) {
        void haptics.notification("error");
        setActionError(errorMessage(caught, t("secrets.failed")));
      } finally {
        setBusy(false);
      }
    },
    [busy, callVault, detail, errorMessage, isOwner, loadDetail, name, requireDeviceAuth, scope, t],
  );

  async function saveNewValue() {
    if (busy || newValue.trim() === "") return;
    setBusy(true);
    setActionError(null);
    try {
      await callVault({ kind: "save", scope, name, value: newValue });
      setNewValue("");
      setChangingValue(false);
      clearRevealed();
      void haptics.notification("success");
      onChanged();
      await loadDetail({ preserveEdits: true });
    } catch (caught: unknown) {
      void haptics.notification("error");
      setActionError(errorMessage(caught, t("secrets.failed")));
    } finally {
      setBusy(false);
    }
  }

  async function saveDetails() {
    if (busy || !detail) return;
    const normalizedFolder = editFolder.trim() ? normalizeSecretFolder(editFolder) : "";
    if (normalizedFolder === null) {
      setActionError(t("secrets.details.folderInvalid"));
      return;
    }
    const parsedTags = parseCommaTags(editTags);
    if (!parsedTags.every(isSecretTag)) {
      setActionError(t("secrets.details.tagsInvalid"));
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      await callVault({
        kind: "update",
        scope,
        name,
        type: editType,
        label: editLabel.trim(),
        folder: normalizedFolder,
        tags: parsedTags,
        note: editNote.trim(),
      });
      void haptics.notification("success");
      onChanged();
      await loadDetail();
    } catch (caught: unknown) {
      void haptics.notification("error");
      setActionError(errorMessage(caught, t("secrets.failed")));
    } finally {
      setBusy(false);
    }
  }

  async function updateAccess(nextAccess: SecretAccess) {
    if (!isOwner || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await callVault({ kind: "update", scope, name, access: nextAccess });
      void haptics.notification("success");
      onChanged();
      await loadDetail({ preserveEdits: true });
    } catch (caught: unknown) {
      void haptics.notification("error");
      setActionError(errorMessage(caught, t("secrets.failed")));
    } finally {
      setBusy(false);
    }
  }

  function confirmRollback(version: number) {
    if (busy) return;
    Alert.alert(t("secrets.versions.restoreTitle", { version }), t("secrets.versions.restoreDescription"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("secrets.versions.restoreConfirm"),
        onPress: () => {
          setBusy(true);
          setActionError(null);
          void callVault({ kind: "rollback", scope, name, version })
            .then(async () => {
              clearRevealed();
              void haptics.notification("success");
              onChanged();
              await loadDetail({ preserveEdits: true });
            })
            .catch((caught: unknown) => {
              void haptics.notification("error");
              setActionError(errorMessage(caught, t("secrets.failed")));
            })
            .finally(() => setBusy(false));
        },
      },
    ]);
  }

  function confirmDelete() {
    if (busy) return;
    const display = detail ? secretDisplayName(detail.secret) : name;
    Alert.alert(t("secrets.delete.title", { name: display }), t("secrets.delete.description"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("secrets.delete.confirm"),
        style: "destructive",
        onPress: () => {
          setBusy(true);
          setActionError(null);
          void callVault({ kind: "delete", scope, name })
            .then(() => {
              clearRevealed();
              void haptics.notification("success");
              onChanged();
              onClose();
            })
            .catch((caught: unknown) => {
              void haptics.notification("error");
              setActionError(errorMessage(caught, t("secrets.failed")));
            })
            .finally(() => setBusy(false));
        },
      },
    ]);
  }

  const secret = detail?.secret ?? null;
  const scopeKind = secretScopeKind(scope);
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const spacesById = useMemo(() => new Map(spaces.map((space) => [space.id, space])), [spaces]);

  const addAgentActions = useMemo<MenuAction[]>(() => {
    const granted = new Set(secret?.access.agents ?? []);
    const items: MenuAction[] = [];
    for (const agent of agents) {
      if (agent.id === scope || granted.has(agent.id)) continue;
      items.push({ id: agent.id, title: agent.name });
    }
    return items;
  }, [agents, scope, secret?.access.agents]);

  const addSpaceActions = useMemo<MenuAction[]>(() => {
    const granted = new Set(secret?.access.spaces ?? []);
    const ownSpaceId = scope.startsWith(SECRET_SPACE_SCOPE_PREFIX)
      ? scope.slice(SECRET_SPACE_SCOPE_PREFIX.length)
      : null;
    const items: MenuAction[] = [];
    for (const space of spaces) {
      if (space.id === ownSpaceId || granted.has(space.id)) continue;
      items.push({ id: space.id, title: space.name });
    }
    return items;
  }, [scope, secret?.access.spaces, spaces]);

  const inheritedFolders = useMemo(() => {
    if (!secret?.folder) return [];
    const ancestors = secretFolderAncestors(secret.folder);
    return folders.filter(
      (entry) => ancestors.includes(entry.path) && (entry.agents.length > 0 || entry.spaces.length > 0),
    );
  }, [folders, secret?.folder]);

  const detailsDirty = Boolean(
    secret &&
      (editLabel.trim() !== (secret.label ?? "") ||
        editType !== secret.type ||
        editFolder.trim() !== (secret.folder ?? "") ||
        parseCommaTags(editTags).join(",") !== secret.tags.join(",") ||
        editNote.trim() !== (secret.note ?? "")),
  );

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={handleClose}>
      <KeyboardAvoidingView
        className="flex-1 bg-background"
        behavior={isIOS ? "padding" : "height"}
        style={{ paddingTop: isAndroid ? insets.top + 12 : insets.top > 0 ? 12 : 16 }}
      >
        <View className="flex-row items-center justify-between border-b border-grouped-border px-4 pb-3">
          <Button variant="ghost" size="sm" onPress={handleClose}>
            <Button.Label>{t("secrets.detail.close")}</Button.Label>
          </Button>
          <Typography.Heading type="h5" numberOfLines={1} className="max-w-52">
            {secret ? secretDisplayName(secret) : name}
          </Typography.Heading>
          <View className="w-12" />
        </View>

        <ScrollView
          className="flex-1"
          contentContainerClassName="gap-5 px-4 py-4"
          contentContainerStyle={{ paddingBottom: insets.bottom + 36 }}
          keyboardShouldPersistTaps="handled"
        >
          {loading && !detail ? (
            <View className="items-center py-12">
              <ActivityIndicator />
            </View>
          ) : loadError && !detail ? (
            <View className="items-center gap-3 rounded-grouped bg-grouped p-5" style={{ borderCurve: "continuous" }}>
              <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" align="center">
                {loadError}
              </Typography.Paragraph>
              <Button size="sm" onPress={() => void loadDetail()}>
                <Button.Label>{t("common.tryAgain")}</Button.Label>
              </Button>
            </View>
          ) : detail && secret ? (
            <>
              {/* Header metadata */}
              <View className="gap-2 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                <Typography.Heading type="h4">{secretDisplayName(secret)}</Typography.Heading>
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {secret.name}
                </Typography.Paragraph>
                <View className="flex-row flex-wrap items-center gap-1.5 pt-1">
                  <Chip size="sm" variant="soft" color={healthChipColor(secretHealth(secret, Date.now()))}>
                    <Chip.Label>{t(HEALTH_LABELS[secretHealth(secret, Date.now())])}</Chip.Label>
                  </Chip>
                  <Chip size="sm" variant="soft">
                    <Chip.Label>{t(TYPE_LABELS[secret.type])}</Chip.Label>
                  </Chip>
                  <Chip size="sm" variant="soft">
                    <Chip.Label>{scopeLabel(secret.scope, secret.access)}</Chip.Label>
                  </Chip>
                  {secret.folder ? (
                    <Chip size="sm" variant="soft">
                      <Chip.Label>{secret.folder}</Chip.Label>
                    </Chip>
                  ) : null}
                </View>
                {secretHealth(secret, Date.now()) === "expired" && secret.expiresAt !== undefined ? (
                  <Typography.Paragraph className="pt-1 text-danger-text" style={typeScale.small}>
                    {t("secrets.rotation.expiredNotice", {
                      date: format.date(secret.expiresAt, DATE_ONLY_FORMAT),
                    })}
                  </Typography.Paragraph>
                ) : null}
              </View>

              {actionError ? (
                <Typography.Paragraph
                  accessibilityRole="alert"
                  className="px-1 text-danger-text"
                  style={typeScale.small}
                >
                  {actionError}
                </Typography.Paragraph>
              ) : null}

              {/* Value section (biometric/passcode gated Reveal & Copy + Change value) */}
              <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph weight="semibold">{t("secrets.value.title")}</Typography.Paragraph>

                <View className="flex-row items-center gap-2 rounded-xl bg-background px-3.5 py-3">
                  <LockKeyhole size={16} color={mutedColor} strokeWidth={1.75} />
                  {revealed ? (
                    <Typography.Paragraph selectable className="flex-1" style={typeScale.small}>
                      {revealed.value}
                    </Typography.Paragraph>
                  ) : (
                    <Typography.Paragraph className="flex-1 text-muted" accessibilityLabel={t("secrets.value.masked")}>
                      {"••••••••••••"}
                    </Typography.Paragraph>
                  )}
                </View>

                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {revealed
                    ? revealed.version !== undefined
                      ? `${t("secrets.versions.item", { version: revealed.version })} · ${t("secrets.value.hidesIn", { count: revealed.left })}`
                      : t("secrets.value.hidesIn", { count: revealed.left })
                    : copiedBanner
                      ? t("secrets.value.copied", { name: secretDisplayName(secret) })
                      : isOwner
                        ? t("secrets.versions.item", { version: secret.version })
                        : t("secrets.value.ownerOnly")}
                </Typography.Paragraph>

                <View className="flex-row flex-wrap items-center gap-2">
                  {isOwner ? (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        isDisabled={busy}
                        onPress={() => (revealed ? clearRevealed() : void revealSecret())}
                      >
                        {revealed ? (
                          <EyeOff size={15} color={fgColor} strokeWidth={1.75} />
                        ) : (
                          <Eye size={15} color={fgColor} strokeWidth={1.75} />
                        )}
                        <Button.Label>{revealed ? t("secrets.value.hide") : t("secrets.value.show")}</Button.Label>
                      </Button>
                      <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => void copySecret()}>
                        <Copy size={15} color={fgColor} strokeWidth={1.75} />
                        <Button.Label>{t("secrets.value.copy")}</Button.Label>
                      </Button>
                    </>
                  ) : null}
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={busy}
                    onPress={() => {
                      setChangingValue((prev) => !prev);
                      setNewValue("");
                    }}
                  >
                    <Button.Label>{t("secrets.value.change")}</Button.Label>
                  </Button>
                </View>

                {changingValue ? (
                  <View className="gap-2.5 border-t border-grouped-border pt-3">
                    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                      {t("secrets.change.description")}
                    </Typography.Paragraph>
                    <TextInput
                      className="rounded-xl bg-background px-3.5 py-2.5 text-foreground"
                      style={typeScale.body}
                      secureTextEntry
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={t("secrets.change.value")}
                      placeholderTextColor={mutedColor}
                      accessibilityLabel={t("secrets.change.value")}
                      editable={!busy}
                      value={newValue}
                      onChangeText={setNewValue}
                    />
                    <View className="flex-row items-center gap-2">
                      <Button size="sm" isDisabled={busy || newValue.trim() === ""} onPress={() => void saveNewValue()}>
                        <Button.Label>{t("secrets.change.submit")}</Button.Label>
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => {
                          setChangingValue(false);
                          setNewValue("");
                        }}
                      >
                        <Button.Label>{t("common.cancel")}</Button.Label>
                      </Button>
                    </View>
                  </View>
                ) : null}
              </View>

              {/* Edit details section */}
              <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph weight="semibold">{t("secrets.details.title")}</Typography.Paragraph>

                <View className="gap-1">
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("secrets.details.label")}
                  </Typography.Paragraph>
                  <TextInput
                    className="rounded-xl bg-background px-3.5 py-2.5 text-foreground"
                    style={typeScale.body}
                    accessibilityLabel={t("secrets.details.label")}
                    editable={!busy}
                    value={editLabel}
                    onChangeText={setEditLabel}
                  />
                </View>

                <View className="gap-1.5">
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("secrets.details.type")}
                  </Typography.Paragraph>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerClassName="flex-row items-center gap-1.5"
                  >
                    {SECRET_KINDS.map((kind) => {
                      const active = editType === kind;
                      return (
                        <Pressable
                          key={kind}
                          accessibilityRole="radio"
                          accessibilityState={{ checked: active }}
                          className={`rounded-full px-3 py-1.5 ${active ? "bg-accent" : "bg-background"}`}
                          onPress={() => {
                            void haptics.selection();
                            setEditType(kind);
                          }}
                        >
                          <Typography.Paragraph
                            weight={active ? "semibold" : "medium"}
                            className={active ? "text-accent-foreground" : "text-foreground"}
                            style={typeScale.caption}
                          >
                            {t(TYPE_LABELS[kind])}
                          </Typography.Paragraph>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>

                <View className="gap-1">
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("secrets.details.folder")}
                  </Typography.Paragraph>
                  <TextInput
                    className="rounded-xl bg-background px-3.5 py-2.5 text-foreground"
                    style={typeScale.body}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={t("secrets.create.folderPlaceholder")}
                    placeholderTextColor={mutedColor}
                    accessibilityLabel={t("secrets.details.folder")}
                    editable={!busy}
                    value={editFolder}
                    onChangeText={setEditFolder}
                  />
                </View>

                <View className="gap-1">
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("secrets.details.tags")}
                  </Typography.Paragraph>
                  <TextInput
                    className="rounded-xl bg-background px-3.5 py-2.5 text-foreground"
                    style={typeScale.body}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={t("secrets.details.tagsDescription")}
                    placeholderTextColor={mutedColor}
                    accessibilityLabel={t("secrets.details.tags")}
                    editable={!busy}
                    value={editTags}
                    onChangeText={setEditTags}
                  />
                </View>

                <View className="gap-1">
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("secrets.details.note")}
                  </Typography.Paragraph>
                  <TextInput
                    className="min-h-20 rounded-xl bg-background px-3.5 py-2.5 text-foreground"
                    style={typeScale.body}
                    multiline
                    textAlignVertical="top"
                    accessibilityLabel={t("secrets.details.note")}
                    editable={!busy}
                    value={editNote}
                    onChangeText={setEditNote}
                  />
                </View>

                {detailsDirty ? (
                  <Button size="sm" isDisabled={busy} onPress={() => void saveDetails()}>
                    <Button.Label>{busy ? t("common.saving") : t("secrets.details.save")}</Button.Label>
                  </Button>
                ) : null}
              </View>

              {/* Access grants section */}
              <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph weight="semibold">{t("secrets.access.title")}</Typography.Paragraph>
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {scopeKind === "shared"
                    ? t("secrets.access.sharedScope")
                    : scopeKind === "space"
                      ? t("secrets.access.spaceScope", { name: scopeLabel(scope) })
                      : t("secrets.access.agentScope", { name: scopeLabel(scope) })}
                </Typography.Paragraph>

                {scopeKind === "shared" ? (
                  <View className="gap-1">
                    <SettingsSwitch
                      value={secret.access.everyone}
                      disabled={!isOwner || busy}
                      label={t("secrets.access.everyone")}
                      dark={colorScheme === "dark"}
                      onValueChange={(next) => {
                        void haptics.selection();
                        void updateAccess({ ...secret.access, everyone: next });
                      }}
                    />
                    <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                      {t("secrets.access.everyoneDescription")}
                    </Typography.Paragraph>
                  </View>
                ) : null}

                {scopeKind !== "shared" || !secret.access.everyone ? (
                  <>
                    {/* Granted agents */}
                    <View className="gap-2">
                      <View className="flex-row items-center justify-between">
                        <Typography.Paragraph weight="medium" style={typeScale.small}>
                          {t("secrets.access.agents")}
                        </Typography.Paragraph>
                        {isOwner && addAgentActions.length > 0 ? (
                          <MenuView
                            actions={addAgentActions}
                            onPressAction={({ nativeEvent }) => {
                              void haptics.selection();
                              void updateAccess({
                                ...secret.access,
                                agents: [...secret.access.agents, nativeEvent.event],
                              });
                            }}
                          >
                            <Typography.Paragraph weight="semibold" className="text-accent" style={typeScale.caption}>
                              {t("secrets.access.addAgent")}
                            </Typography.Paragraph>
                          </MenuView>
                        ) : null}
                      </View>
                      {secret.access.agents.length === 0 ? (
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {t("secrets.access.none")}
                        </Typography.Paragraph>
                      ) : (
                        <View className="flex-row flex-wrap gap-1.5">
                          {secret.access.agents.map((agentId) => {
                            const labelText = agentsById.get(agentId)?.name ?? t("secrets.scope.unknownAgent");
                            return (
                              <Pressable
                                key={agentId}
                                disabled={!isOwner || busy}
                                accessibilityRole="button"
                                accessibilityLabel={t("secrets.access.remove", { name: labelText })}
                                className="flex-row items-center gap-1 rounded-full bg-background px-3 py-1.5"
                                onPress={() => {
                                  void haptics.selection();
                                  void updateAccess({
                                    ...secret.access,
                                    agents: secret.access.agents.filter((id) => id !== agentId),
                                  });
                                }}
                              >
                                <Typography.Paragraph style={typeScale.caption}>{labelText}</Typography.Paragraph>
                                {isOwner ? <X size={12} color={mutedColor} strokeWidth={2} /> : null}
                              </Pressable>
                            );
                          })}
                        </View>
                      )}
                    </View>

                    {/* Granted spaces */}
                    <View className="gap-2">
                      <View className="flex-row items-center justify-between">
                        <Typography.Paragraph weight="medium" style={typeScale.small}>
                          {t("secrets.access.spaces")}
                        </Typography.Paragraph>
                        {isOwner && addSpaceActions.length > 0 ? (
                          <MenuView
                            actions={addSpaceActions}
                            onPressAction={({ nativeEvent }) => {
                              void haptics.selection();
                              void updateAccess({
                                ...secret.access,
                                spaces: [...secret.access.spaces, nativeEvent.event],
                              });
                            }}
                          >
                            <Typography.Paragraph weight="semibold" className="text-accent" style={typeScale.caption}>
                              {t("secrets.access.addSpace")}
                            </Typography.Paragraph>
                          </MenuView>
                        ) : null}
                      </View>
                      {secret.access.spaces.length === 0 ? (
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {t("secrets.access.none")}
                        </Typography.Paragraph>
                      ) : (
                        <View className="flex-row flex-wrap gap-1.5">
                          {secret.access.spaces.map((spaceId) => {
                            const labelText = spacesById.get(spaceId)?.name ?? t("secrets.scope.unknownSpace");
                            return (
                              <Pressable
                                key={spaceId}
                                disabled={!isOwner || busy}
                                accessibilityRole="button"
                                accessibilityLabel={t("secrets.access.remove", { name: labelText })}
                                className="flex-row items-center gap-1 rounded-full bg-background px-3 py-1.5"
                                onPress={() => {
                                  void haptics.selection();
                                  void updateAccess({
                                    ...secret.access,
                                    spaces: secret.access.spaces.filter((id) => id !== spaceId),
                                  });
                                }}
                              >
                                <Typography.Paragraph style={typeScale.caption}>{labelText}</Typography.Paragraph>
                                {isOwner ? <X size={12} color={mutedColor} strokeWidth={2} /> : null}
                              </Pressable>
                            );
                          })}
                        </View>
                      )}
                    </View>
                  </>
                ) : null}

                {inheritedFolders.map((folderEntry) => (
                  <Typography.Paragraph key={folderEntry.path} className="text-muted" style={typeScale.caption}>
                    {t("secrets.access.inherited", { folder: folderEntry.path })}
                  </Typography.Paragraph>
                ))}

                {!isOwner ? (
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("secrets.access.ownerOnly")}
                  </Typography.Paragraph>
                ) : null}
              </View>

              {/* Versions history section */}
              <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph weight="semibold">{t("secrets.versions.title")}</Typography.Paragraph>
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {t("secrets.versions.description")}
                </Typography.Paragraph>

                <View className="gap-2.5">
                  {detail.versions.map((ver) => (
                    <View
                      key={ver.version}
                      className="flex-row items-center justify-between gap-2 rounded-xl bg-background px-3 py-2.5"
                    >
                      <View className="min-w-0 flex-1 gap-0.5">
                        <View className="flex-row items-center gap-1.5">
                          <Typography.Paragraph weight="semibold" style={typeScale.small}>
                            {t("secrets.versions.item", { version: ver.version })}
                          </Typography.Paragraph>
                          {ver.current ? (
                            <Chip size="sm" variant="soft" color="accent">
                              <Chip.Label>{t("secrets.versions.current")}</Chip.Label>
                            </Chip>
                          ) : null}
                        </View>
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {t("secrets.versions.by", {
                            date: format.date(ver.createdAt, DATE_TIME_FORMAT),
                            who: actorLabel(ver.by),
                          })}
                        </Typography.Paragraph>
                      </View>
                      <View className="flex-row items-center gap-1.5">
                        {isOwner && !ver.current ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            isDisabled={busy}
                            onPress={() => void revealSecret(ver.version)}
                          >
                            <Button.Label>{t("secrets.versions.show")}</Button.Label>
                          </Button>
                        ) : null}
                        {!ver.current ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            isDisabled={busy}
                            onPress={() => confirmRollback(ver.version)}
                          >
                            <RotateCcw size={13} color={fgColor} strokeWidth={1.75} />
                            <Button.Label>{t("secrets.versions.restore")}</Button.Label>
                          </Button>
                        ) : null}
                      </View>
                    </View>
                  ))}
                </View>
              </View>

              {/* Audit trail section */}
              <View className="gap-3 rounded-grouped bg-grouped p-4" style={{ borderCurve: "continuous" }}>
                <Typography.Paragraph weight="semibold">{t("secrets.history.title")}</Typography.Paragraph>
                <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                  {t("secrets.history.description")}
                </Typography.Paragraph>

                {detail.audit.length === 0 ? (
                  <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                    {t("secrets.history.empty")}
                  </Typography.Paragraph>
                ) : (
                  <View className="gap-2">
                    {detail.audit.map((row) => (
                      <View
                        key={`${row.at}-${row.action}-${row.actor.kind}-${row.actor.id ?? row.actor.name ?? ""}-${row.detail ?? ""}`}
                        className="gap-0.5 rounded-xl bg-background px-3 py-2"
                      >
                        <Typography.Paragraph style={typeScale.small}>
                          {formatAuditSummary(row.action, actorLabel(row.actor), t)}
                        </Typography.Paragraph>
                        {row.detail ? (
                          <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                            {row.detail}
                          </Typography.Paragraph>
                        ) : null}
                        <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                          {format.date(row.at, DATE_TIME_FORMAT)}
                        </Typography.Paragraph>
                      </View>
                    ))}
                  </View>
                )}
              </View>

              {/* Move to trash */}
              <Button variant="danger-soft" isDisabled={busy} onPress={confirmDelete}>
                <Trash2 size={16} color={dangerColor} strokeWidth={1.75} />
                <Button.Label>{t("secrets.delete.action")}</Button.Label>
              </Button>
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

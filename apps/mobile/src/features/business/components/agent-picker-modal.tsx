import type { AvatarHue } from "@openbot/contracts/ipc";
import { Spinner, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import Search from "lucide-react-native/icons/search";
import Users from "lucide-react-native/icons/users";
import X from "lucide-react-native/icons/x";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, KeyboardAvoidingView, Modal, Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BloubAvatarThumbnail } from "@/features/agents/components/bloub-avatar";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

export interface AgentPickerItem {
  id: string;
  name: string;
  title?: string | null;
  subtitle?: string | null;
  serverId?: string;
  avatarHue?: AvatarHue | null;
  avatarSeed?: string;
}

type PickerListEntry = { kind: "all"; key: "__all__" } | { kind: "agent"; key: string; agent: AgentPickerItem };

const ALL_ROW_KEY = "__all__" as const;

const AgentPickerAllRow = memo(function AgentPickerAllRow({
  label,
  selected,
  disabled,
  accentColor,
  mutedColor,
  onPress,
}: {
  label: string;
  selected: boolean;
  disabled: boolean;
  accentColor: string;
  mutedColor: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      className="flex-row items-center gap-3 rounded-2xl bg-grouped px-4 py-3"
      style={({ pressed }) => ({
        borderCurve: "continuous",
        opacity: pressed || disabled ? 0.6 : 1,
      })}
    >
      <View className="size-9 items-center justify-center rounded-full bg-default">
        <Users size={18} color={selected ? accentColor : mutedColor} strokeWidth={2} />
      </View>
      <Typography.Paragraph weight={selected ? "semibold" : "medium"} numberOfLines={1} className="min-w-0 flex-1">
        {label}
      </Typography.Paragraph>
      {selected ? <Check size={18} color={accentColor} strokeWidth={2.2} /> : null}
    </Pressable>
  );
});

const AgentPickerRow = memo(function AgentPickerRow({
  agent,
  fallbackServerId,
  selected,
  disabled,
  accentColor,
  onSelect,
}: {
  agent: AgentPickerItem;
  fallbackServerId?: string;
  selected: boolean;
  disabled: boolean;
  accentColor: string;
  onSelect: (agentId: string) => void;
}) {
  const handlePress = useCallback(() => {
    onSelect(agent.id);
  }, [agent.id, onSelect]);

  const secondaryText = agent.subtitle?.trim() || agent.title?.trim() || "";

  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={handlePress}
      className="flex-row items-center gap-3 rounded-2xl bg-grouped px-4 py-3"
      style={({ pressed }) => ({
        borderCurve: "continuous",
        opacity: pressed || disabled ? 0.6 : 1,
      })}
    >
      <BloubAvatarThumbnail
        agentId={agent.id}
        serverId={agent.serverId ?? fallbackServerId}
        hue={agent.avatarHue ?? null}
        seed={agent.avatarSeed ?? agent.id}
        name={agent.name}
        title={agent.title ?? undefined}
        size={36}
      />
      <View className="min-w-0 flex-1 gap-0.5">
        <Typography.Paragraph weight="semibold" numberOfLines={1}>
          {agent.name}
        </Typography.Paragraph>
        {secondaryText ? (
          <Typography.Paragraph className="text-text-secondary" numberOfLines={1} style={typeScale.caption}>
            {secondaryText}
          </Typography.Paragraph>
        ) : null}
      </View>
      {selected ? <Check size={18} color={accentColor} strokeWidth={2.2} /> : null}
    </Pressable>
  );
});

function PickerRowSeparator() {
  return <View className="h-1.5" />;
}

export interface AgentPickerListContentProps {
  agents: readonly AgentPickerItem[];
  serverId?: string;
  selectedId: string | null;
  onSelect: (agentId: string | null) => void;
  hint?: string;
  error?: string | null;
  searchPlaceholder?: string;
  allowAll?: boolean;
  allOptionLabel?: string;
  busy?: boolean;
  active?: boolean;
}

/**
 * Searchable, virtualized agent picker body without an outer `<Modal>`.
 * Use inline inside an existing `<Modal>` to avoid nested iOS modals.
 */
export function AgentPickerListContent({
  agents,
  serverId,
  selectedId,
  onSelect,
  hint,
  error,
  searchPlaceholder,
  allowAll = false,
  allOptionLabel,
  busy = false,
  active = true,
}: AgentPickerListContentProps) {
  const { t } = useText();
  const insets = useSafeAreaInsets();
  const [foreground, muted, controlBackground, accent] = useThemeColor(["foreground", "muted", "default", "accent"]);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!active) {
      setQuery("");
    }
  }, [active]);

  const foregroundStr = String(foreground);
  const mutedStr = String(muted);
  const accentStr = String(accent);
  const resolvedAllLabel = allOptionLabel ?? t("mobile.server.usage.allAgents");

  const entries = useMemo<PickerListEntry[]>(() => {
    if (!active) return [];
    const needle = query.trim().toLowerCase();
    const list: PickerListEntry[] = [];
    if (allowAll && (!needle || resolvedAllLabel.toLowerCase().includes(needle))) {
      list.push({ kind: "all", key: ALL_ROW_KEY });
    }
    for (const agent of agents) {
      if (needle) {
        const hay = `${agent.name} ${agent.title ?? ""} ${agent.subtitle ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      list.push({ kind: "agent", key: agent.id, agent });
    }
    return list;
  }, [active, agents, allowAll, query, resolvedAllLabel]);

  const handleSelectAll = useCallback(() => {
    if (busy) return;
    void haptics.selection();
    onSelect(null);
  }, [busy, onSelect]);

  const handleSelectAgent = useCallback(
    (agentId: string) => {
      if (busy) return;
      void haptics.selection();
      onSelect(agentId);
    },
    [busy, onSelect],
  );

  const keyExtractor = useCallback((item: PickerListEntry) => item.key, []);

  const renderItem = useCallback(
    ({ item }: { item: PickerListEntry }) => {
      if (item.kind === "all") {
        return (
          <AgentPickerAllRow
            label={resolvedAllLabel}
            selected={selectedId === null}
            disabled={busy}
            accentColor={accentStr}
            mutedColor={mutedStr}
            onPress={handleSelectAll}
          />
        );
      }
      return (
        <AgentPickerRow
          agent={item.agent}
          fallbackServerId={serverId}
          selected={selectedId === item.agent.id}
          disabled={busy}
          accentColor={accentStr}
          onSelect={handleSelectAgent}
        />
      );
    },
    [accentStr, busy, handleSelectAgent, handleSelectAll, mutedStr, resolvedAllLabel, selectedId, serverId],
  );

  return (
    <View className="flex-1">
      <View className="gap-2.5 px-4 pb-2 pt-3">
        {hint ? (
          <Typography.Paragraph className="text-text-secondary" style={typeScale.preview}>
            {hint}
          </Typography.Paragraph>
        ) : null}

        <View
          className="flex-row items-center gap-2 rounded-2xl px-3 py-2"
          style={{ backgroundColor: controlBackground, borderCurve: "continuous" }}
        >
          <Search size={17} color={mutedStr} strokeWidth={2} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            editable={!busy}
            placeholder={searchPlaceholder ?? t("workspace.fleet.search")}
            placeholderTextColor={mutedStr}
            accessibilityLabel={searchPlaceholder ?? t("workspace.fleet.search")}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="never"
            style={{ flex: 1, color: foregroundStr, fontSize: 15, paddingVertical: 2 }}
          />
          {query.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              disabled={busy}
              hitSlop={8}
              onPress={() => setQuery("")}
              style={({ pressed }) => ({ opacity: pressed || busy ? 0.5 : 1 })}
            >
              <X size={16} color={mutedStr} strokeWidth={2} />
            </Pressable>
          ) : null}
        </View>

        {busy ? (
          <View className="flex-row items-center gap-2 py-1">
            <Spinner size="sm" />
            <Typography.Paragraph className="text-muted" style={typeScale.caption}>
              {t("common.saving")}
            </Typography.Paragraph>
          </View>
        ) : null}

        {error ? (
          <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.caption}>
            {error}
          </Typography.Paragraph>
        ) : null}
      </View>

      <FlatList
        className="flex-1"
        data={entries}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        ItemSeparatorComponent={PickerRowSeparator}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        initialNumToRender={16}
        maxToRenderPerBatch={16}
        windowSize={7}
        removeClippedSubviews={isAndroid}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 6,
          paddingBottom: Math.max(insets.bottom, 16) + 16,
        }}
        ListEmptyComponent={
          <View className="items-center py-10">
            <Typography.Paragraph className="text-muted" style={typeScale.small}>
              {t("workspace.search.noResultsTitle")}
            </Typography.Paragraph>
          </View>
        }
      />
    </View>
  );
}

export interface AgentPickerModalProps {
  visible: boolean;
  agents: readonly AgentPickerItem[];
  serverId?: string;
  selectedId: string | null;
  onSelect: (agentId: string | null) => void;
  onClose: () => void;
  title?: string;
  hint?: string;
  error?: string | null;
  searchPlaceholder?: string;
  allowAll?: boolean;
  allOptionLabel?: string;
  busy?: boolean;
  keepOpenOnSelect?: boolean;
}

/**
 * Reusable searchable, virtualized agent picker modal for business screens with 100+ agents.
 */
export function AgentPickerModal({
  visible,
  agents,
  serverId,
  selectedId,
  onSelect,
  onClose,
  title,
  hint,
  error,
  searchPlaceholder,
  allowAll = false,
  allOptionLabel,
  busy = false,
  keepOpenOnSelect = false,
}: AgentPickerModalProps) {
  const { t } = useText();
  const insets = useSafeAreaInsets();
  const [background, foreground, border] = useThemeColor(["background", "foreground", "border"]);
  const foregroundStr = String(foreground);

  const handleRequestClose = useCallback(() => {
    if (busy) return;
    onClose();
  }, [busy, onClose]);

  const handleClosePress = useCallback(() => {
    if (busy) return;
    void haptics.selection();
    onClose();
  }, [busy, onClose]);

  const handleSelect = useCallback(
    (agentId: string | null) => {
      if (busy) return;
      onSelect(agentId);
      if (!keepOpenOnSelect) {
        onClose();
      }
    },
    [busy, keepOpenOnSelect, onClose, onSelect],
  );

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle={isIOS ? "pageSheet" : "fullScreen"}
      onRequestClose={handleRequestClose}
    >
      <KeyboardAvoidingView behavior={isIOS ? "padding" : undefined} className="flex-1">
        <View
          className="flex-1"
          style={{
            backgroundColor: background,
            paddingTop: isAndroid ? insets.top : 0,
          }}
        >
          <View
            className="flex-row items-center justify-between gap-3 border-b px-4 py-3"
            style={{ borderBottomColor: border }}
          >
            <Typography.Heading type="h5" numberOfLines={1} className="min-w-0 flex-1">
              {title ?? t("workflow.agent.choose")}
            </Typography.Heading>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              disabled={busy}
              hitSlop={8}
              onPress={handleClosePress}
              className="size-9 items-center justify-center rounded-full"
              style={({ pressed }) => ({ opacity: pressed || busy ? 0.5 : 1 })}
            >
              <X size={20} color={foregroundStr} strokeWidth={2} />
            </Pressable>
          </View>

          <AgentPickerListContent
            active={visible}
            agents={agents}
            serverId={serverId}
            selectedId={selectedId}
            onSelect={handleSelect}
            hint={hint}
            error={error}
            searchPlaceholder={searchPlaceholder}
            allowAll={allowAll}
            allOptionLabel={allOptionLabel}
            busy={busy}
          />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export interface AgentPickerTriggerProps {
  selectedAgent: AgentPickerItem | null | undefined;
  serverId?: string;
  fallbackLabel: string;
  label?: string;
  active?: boolean;
  compact?: boolean;
  disabled?: boolean;
  onPress: () => void;
}

/**
 * Compact trigger button that displays the selected agent thumbnail and opens `AgentPickerModal`.
 */
export function AgentPickerTrigger({
  selectedAgent,
  serverId,
  fallbackLabel,
  label,
  active = false,
  compact = false,
  disabled = false,
  onPress,
}: AgentPickerTriggerProps) {
  const [mutedColor, accentFgColor] = useThemeColor(["muted", "accent-foreground"]);
  const displayName = selectedAgent?.name ?? fallbackLabel;
  const iconColor = active ? String(accentFgColor) : String(mutedColor);

  const button = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ? `${label}: ${displayName}` : displayName}
      disabled={disabled}
      onPress={() => {
        void haptics.selection();
        onPress();
      }}
      className={
        compact
          ? active
            ? "flex-row items-center gap-1.5 rounded-full bg-accent px-3 py-1.5"
            : "flex-row items-center gap-1.5 rounded-full bg-grouped px-3 py-1.5"
          : active
            ? "flex-row items-center justify-between gap-2 rounded-2xl bg-accent px-3.5 py-2.5"
            : "flex-row items-center justify-between gap-2 rounded-2xl bg-grouped px-3.5 py-2.5"
      }
      style={({ pressed }) => ({
        borderCurve: "continuous",
        opacity: pressed || disabled ? 0.65 : 1,
      })}
    >
      <View className={compact ? "flex-row items-center gap-1.5" : "min-w-0 flex-1 flex-row items-center gap-2.5"}>
        {selectedAgent ? (
          <BloubAvatarThumbnail
            agentId={selectedAgent.id}
            serverId={selectedAgent.serverId ?? serverId}
            hue={selectedAgent.avatarHue ?? null}
            seed={selectedAgent.avatarSeed ?? selectedAgent.id}
            name={selectedAgent.name}
            title={selectedAgent.title ?? undefined}
            size={compact ? 18 : 24}
          />
        ) : null}
        <Typography.Paragraph
          weight={active || !compact ? "semibold" : "medium"}
          numberOfLines={1}
          className={active ? "text-accent-foreground" : "text-foreground"}
          style={compact ? typeScale.caption : typeScale.small}
        >
          {displayName}
        </Typography.Paragraph>
      </View>
      <ChevronDown size={compact ? 14 : 16} color={iconColor} strokeWidth={2} />
    </Pressable>
  );

  if (!label) return button;
  return (
    <View className="gap-1.5">
      <Typography.Paragraph className="px-2 text-grouped-secondary" style={typeScale.caption}>
        {label}
      </Typography.Paragraph>
      {button}
    </View>
  );
}

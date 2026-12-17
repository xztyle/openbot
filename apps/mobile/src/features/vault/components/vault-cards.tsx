import type { SecretCard, SecretVaultCall, SecretVaultResult } from "@openbot/contracts/ipc";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import CreditCard from "lucide-react-native/icons/credit-card";
import Plus from "lucide-react-native/icons/plus";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, KeyboardAvoidingView, Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid, isIOS } from "@/shared/lib/platform";
import { currentText, useText } from "@/shared/lib/text";
import { typeScale } from "@/shared/lib/type-scale";

interface VaultSpace {
  id: string;
  name: string;
}

const BRAND_NAME = { visa: "Visa", mastercard: "Mastercard", amex: "American Express", discover: "Discover" } as const;

const twoDigits = (value: number) => String(value).padStart(2, "0");
const expiryText = (month: number, year: number) => `${twoDigits(month)}/${twoDigits(year % 100)}`;

/** `MM/YY` or `MM/YYYY`, or null when the text is not a date. */
function parseExpiry(text: string): { month: number; year: number } | null {
  const match = /^\s*(\d{1,2})\s*\/\s*(\d{2}|\d{4})\s*$/u.exec(text);
  if (!match?.[1] || !match[2]) return null;
  const month = Number(match[1]);
  const year = match[2].length === 2 ? 2000 + Number(match[2]) : Number(match[2]);
  return month >= 1 && month <= 12 ? { month, year } : null;
}

function cardTitle(card: SecretCard, t: ReturnType<typeof useText>["t"]): string {
  return (
    card.label ||
    t("vault.maskedCard", { brand: card.brand ? BRAND_NAME[card.brand] : t("vault.kind.card"), last4: card.last4 })
  );
}

/** The payment cards of the Vault, each with the space it belongs to. A tap opens the card to change it. */
export function CardsTab({
  cards,
  ready,
  isOwner,
  spaces,
  onAdd,
  onOpen,
}: {
  cards: readonly SecretCard[];
  ready: boolean;
  isOwner: boolean;
  spaces: readonly VaultSpace[];
  onAdd: () => void;
  onOpen: (card: SecretCard) => void;
}) {
  const { t } = useText();
  const [muted, accentForeground] = useThemeColor(["muted", "accent-foreground"]);
  const belongsTo = (card: SecretCard) =>
    card.spaceId === undefined
      ? t("secrets.cards.allSpaces")
      : t("vault.belongsToSpace", {
          space: spaces.find((space) => space.id === card.spaceId)?.name ?? t("secrets.scope.unknownSpace"),
        });
  return (
    <View className="gap-3">
      <Typography.Paragraph className="text-muted" style={typeScale.small}>
        {t("secrets.cards.description")}
      </Typography.Paragraph>
      {cards.length === 0 ? (
        <View className="items-center gap-3 rounded-grouped bg-grouped px-5 py-8" style={{ borderCurve: "continuous" }}>
          <CreditCard size={28} color={String(muted)} strokeWidth={1.5} />
          <Typography.Paragraph weight="semibold" align="center">
            {t("secrets.cards.empty")}
          </Typography.Paragraph>
          {!ready ? (
            <Typography.Paragraph className="text-muted" align="center" style={typeScale.small}>
              {t("secrets.cards.unavailable")}
            </Typography.Paragraph>
          ) : isOwner ? (
            <Button size="sm" onPress={onAdd}>
              <Plus size={15} color={String(accentForeground)} strokeWidth={2} />
              <Button.Label>{t("secrets.cards.add")}</Button.Label>
            </Button>
          ) : null}
        </View>
      ) : (
        <View className="gap-2.5">
          {cards.map((card) => (
            <Pressable
              key={card.id}
              accessibilityRole="button"
              accessibilityLabel={t("vault.edit", { name: cardTitle(card, t) })}
              disabled={!isOwner}
              className="gap-1 rounded-grouped bg-grouped p-3.5"
              style={({ pressed }) => ({ borderCurve: "continuous", opacity: pressed ? 0.7 : 1 })}
              onPress={() => {
                void haptics.impact("soft");
                onOpen(card);
              }}
            >
              <Typography.Paragraph weight="semibold" numberOfLines={1}>
                {cardTitle(card, t)}
              </Typography.Paragraph>
              <Typography.Paragraph className="text-text-secondary" style={typeScale.caption}>
                {t("vault.cardSummary", { last4: card.last4, expiry: expiryText(card.expMonth, card.expYear) })}
              </Typography.Paragraph>
              <Typography.Paragraph className="text-muted" style={typeScale.caption}>
                {belongsTo(card)}
              </Typography.Paragraph>
            </Pressable>
          ))}
        </View>
      )}
      {!isOwner ? (
        <Typography.Paragraph className="px-1 text-muted" style={typeScale.caption}>
          {t("secrets.cards.ownerOnly")}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
}

/**
 * Adds or changes a card. The number and the security code go only to the host, in the one call that
 * saves the card; this screen forgets them as soon as it closes. A saved number is never shown, only replaced.
 */
export function CardModal({
  visible,
  card,
  spaces,
  callVault,
  onClose,
  onSaved,
}: {
  visible: boolean;
  /** The card to change; null makes a new one. */
  card: SecretCard | null;
  spaces: readonly VaultSpace[];
  callVault: (call: SecretVaultCall) => Promise<SecretVaultResult>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, errorMessage } = useText();
  const insets = useSafeAreaInsets();
  const [muted] = useThemeColor(["muted"]);
  const mutedColor = String(muted);
  const [label, setLabel] = useState("");
  const [nameOnCard, setNameOnCard] = useState("");
  const [number, setNumber] = useState("");
  const [securityCode, setSecurityCode] = useState("");
  const [expiry, setExpiry] = useState("");
  const [spaceId, setSpaceId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setNumber("");
      setSecurityCode("");
      return;
    }
    setLabel(card?.label ?? "");
    setNameOnCard(card?.nameOnCard ?? "");
    setExpiry(card ? expiryText(card.expMonth, card.expYear) : "");
    setSpaceId(card?.spaceId ?? "");
    setError(null);
  }, [card, visible]);

  const spaceActions = useMemo<MenuAction[]>(
    () => [
      { id: "", title: t("vault.belongsToAll") },
      ...spaces.map((space): MenuAction => ({ id: space.id, title: space.name })),
    ],
    [spaces, t],
  );
  const spaceTitle = spaceActions.find((item) => item.id === spaceId)?.title ?? t("vault.belongsToAll");
  const digits = number.replace(/\D/gu, "");
  const parsedExpiry = parseExpiry(expiry);
  const ready =
    (digits.length >= 12 || (digits.length === 0 && card !== null)) &&
    (securityCode === "" || /^\d{3,4}$/u.test(securityCode.trim())) &&
    parsedExpiry !== null;

  const submit = useCallback(async () => {
    if (saving || !parsedExpiry || !ready) return;
    setSaving(true);
    setError(null);
    try {
      await callVault({
        kind: "card-save",
        id: card?.id ?? null,
        spaceId: spaceId === "" ? null : spaceId,
        label: label.trim(),
        nameOnCard: nameOnCard.trim(),
        number: digits === "" ? null : digits,
        securityCode: securityCode.trim() === "" ? null : securityCode.trim(),
        expMonth: parsedExpiry.month,
        expYear: parsedExpiry.year,
      });
      setNumber("");
      setSecurityCode("");
      void haptics.notification("success");
      onSaved();
    } catch (caught: unknown) {
      void haptics.notification("error");
      setError(errorMessage(caught, t("secrets.cards.saveFailed")));
    } finally {
      setSaving(false);
    }
  }, [
    callVault,
    card,
    digits,
    errorMessage,
    label,
    nameOnCard,
    onSaved,
    parsedExpiry,
    ready,
    saving,
    securityCode,
    spaceId,
    t,
  ]);

  const remove = () => {
    if (!card) return;
    const text = currentText();
    Alert.alert(text.t("secrets.cards.removeTitle"), text.t("secrets.cards.removeDescription"), [
      { text: text.t("common.cancel"), style: "cancel" },
      {
        text: text.t("secrets.cards.remove"),
        style: "destructive",
        onPress: () => {
          setSaving(true);
          callVault({ kind: "card-remove", id: card.id })
            .then(() => {
              void haptics.notification("success");
              onSaved();
            })
            .catch((caught: unknown) => setError(errorMessage(caught, t("secrets.failed"))))
            .finally(() => setSaving(false));
        },
      },
    ]);
  };

  const field = (
    key: string,
    labelText: string,
    value: string,
    onChange: (next: string) => void,
    options: { secure?: boolean; numeric?: boolean; max?: number; placeholder?: string } = {},
  ) => (
    <View key={key} className="gap-1.5">
      <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
        {labelText}
      </Typography.Paragraph>
      <TextInput
        className="rounded-2xl bg-grouped px-4 py-3 text-foreground"
        style={typeScale.body}
        secureTextEntry={options.secure === true}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={options.numeric ? "number-pad" : "default"}
        maxLength={options.max}
        placeholder={options.placeholder ?? (options.secure && card ? t("vault.placeholder.saved") : undefined)}
        placeholderTextColor={mutedColor}
        accessibilityLabel={labelText}
        editable={!saving}
        value={value}
        onChangeText={(next) => {
          onChange(next);
          setError(null);
        }}
      />
    </View>
  );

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
          <Typography.Heading type="h5">{card ? cardTitle(card, t) : t("vault.newCard")}</Typography.Heading>
          <Button size="sm" isDisabled={saving || !ready} onPress={() => void submit()}>
            <Button.Label>{saving ? t("common.saving") : t("common.save")}</Button.Label>
          </Button>
        </View>
        <ScrollView
          className="flex-1"
          contentContainerClassName="gap-4 px-4 py-4"
          contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
          keyboardShouldPersistTaps="handled"
        >
          {error ? (
            <Typography.Paragraph accessibilityRole="alert" className="text-danger-text" style={typeScale.small}>
              {error}
            </Typography.Paragraph>
          ) : null}
          {field("label", t("vault.field.label"), label, setLabel, { placeholder: t("vault.placeholder.cardLabel") })}
          {field("name", t("vault.field.nameOnCard"), nameOnCard, setNameOnCard)}
          {field("number", t("vault.field.number"), number, setNumber, { secure: true, numeric: true, max: 23 })}
          {field("expiry", t("vault.field.expiry"), expiry, setExpiry, {
            numeric: true,
            max: 7,
            placeholder: t("vault.placeholder.expiry"),
          })}
          {field("code", t("vault.field.securityCode"), securityCode, setSecurityCode, {
            secure: true,
            numeric: true,
            max: 4,
          })}
          <View className="gap-1.5">
            <Typography.Paragraph className="px-1 text-grouped-secondary" style={typeScale.caption}>
              {t("vault.field.belongsTo")}
            </Typography.Paragraph>
            <MenuView
              actions={spaceActions}
              onPressAction={({ nativeEvent }) => {
                void haptics.selection();
                setSpaceId(nativeEvent.event);
              }}
            >
              <View className="flex-row items-center justify-between rounded-2xl bg-grouped px-4 py-3">
                <Typography.Paragraph numberOfLines={1}>{spaceTitle}</Typography.Paragraph>
                <ChevronDown size={16} color={mutedColor} strokeWidth={1.75} />
              </View>
            </MenuView>
            <Typography.Paragraph className="px-1 text-muted" style={typeScale.caption}>
              {t("vault.belongsToHint")}
            </Typography.Paragraph>
          </View>
          {card ? (
            <Button variant="danger-soft" isDisabled={saving} onPress={remove}>
              <Button.Label>{t("secrets.cards.remove")}</Button.Label>
            </Button>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

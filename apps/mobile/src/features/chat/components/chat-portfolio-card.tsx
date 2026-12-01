import {
  type ChatCard,
  type ChatCardAnswer,
  type ChatCardSpec,
  chatCardAnswerText,
} from "@openbot/contracts/portfolio";
import { hostPortfolioCalls, type PortfolioCalls } from "@openbot/team-client/portfolio-port";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Check from "lucide-react-native/icons/check";
import X from "lucide-react-native/icons/x";
import { useEffect, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { useMobileWorkspaceReader } from "@/features/workspace/context/mobile-workspace-context";
import { haptics } from "@/shared/lib/haptics";
import { selectionColorProps } from "@/shared/lib/selection-color";
import { useText } from "@/shared/lib/text";

/** Batches card reads that mount in the same frame for one server into a single host call. */
const pendingBatches = new Map<string, { ids: Set<string>; promise: Promise<Map<string, ChatCard>> }>();

function readServerCard(serverId: string, calls: PortfolioCalls, cardId: string): Promise<ChatCard | null> {
  let batch = pendingBatches.get(serverId);
  if (!batch) {
    const ids = new Set<string>();
    const promise = Promise.resolve().then(async () => {
      pendingBatches.delete(serverId);
      const cards = await calls.cards([...ids]);
      return new Map(cards.map((card) => [card.id, card]));
    });
    batch = { ids, promise };
    pendingBatches.set(serverId, batch);
  }
  batch.ids.add(cardId);
  return batch.promise.then((cards) => cards.get(cardId) ?? null);
}

/**
 * Interactive portfolio card (`[card:<uuid>]`) rendered inside an agent or channel chat.
 * On hosts without portfolio routes (or for non-admin members who get 403/404), it stays hidden.
 */
export function ChatPortfolioCard({
  cardId,
  serverId,
  canSend,
}: {
  cardId: string;
  serverId: string;
  canSend: boolean;
}) {
  const workspace = useMobileWorkspaceReader();
  const { t, errorMessage } = useText();
  const [card, setCard] = useState<ChatCard | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const current = workspace();
    if (!current.isForkHost(serverId)) return;
    const calls = hostPortfolioCalls(() => workspace().teamApi(serverId));
    void readServerCard(serverId, calls, cardId).then(
      (loaded) => {
        if (active) setCard(loaded);
      },
      () => {
        if (active) setCard(null);
      },
    );
    return () => {
      active = false;
    };
  }, [serverId, cardId, workspace]);

  async function submit(answer: ChatCardAnswer) {
    if (!card || busy || !canSend || card.status !== "open") return;
    setBusy(true);
    setError(null);
    void haptics.selection();
    try {
      const calls = hostPortfolioCalls(() => workspace().teamApi(serverId));
      const updated = await calls.answerCard(card.id, answer);
      setCard(updated);
      void haptics.notification("success");
    } catch (failure) {
      void haptics.notification("error");
      setError(errorMessage(failure, t("mobile.chat.card.answerFailed")));
    } finally {
      setBusy(false);
    }
  }

  if (!card) return null;
  const frozen = card.status !== "open";
  const locked = frozen || busy || !canSend;

  return (
    <View
      className="w-full gap-2.5 rounded-[22px] bg-control/60 px-4 py-3"
      style={{ borderCurve: "continuous" }}
      accessibilityState={{ busy }}
    >
      <View className="flex-row items-center justify-between gap-2">
        <Typography.Paragraph weight="semibold" className="min-w-0 flex-1">
          {card.spec.title}
        </Typography.Paragraph>
        {frozen ? (
          <Typography.Paragraph type="body-xs" className="text-muted">
            {t(card.status === "answered" ? "mobile.chat.card.answered" : "mobile.chat.card.closed")}
          </Typography.Paragraph>
        ) : null}
      </View>
      {card.spec.detail ? (
        <Typography.Paragraph type="body-sm" className="text-text-secondary">
          {card.spec.detail}
        </Typography.Paragraph>
      ) : null}
      {frozen && card.answer ? (
        <Typography.Paragraph type="body-sm" weight="medium">
          {chatCardAnswerText(card.spec, card.answer)}
        </Typography.Paragraph>
      ) : (
        <CardBody spec={card.spec} locked={locked} busy={busy} onSubmit={submit} />
      )}
      {error ? (
        <Typography.Paragraph type="body-xs" className="text-danger-text">
          {error}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
}

function CardBody({
  spec,
  locked,
  busy,
  onSubmit,
}: {
  spec: ChatCardSpec;
  locked: boolean;
  busy: boolean;
  onSubmit: (answer: ChatCardAnswer) => Promise<void>;
}) {
  switch (spec.type) {
    case "approve":
      return <ApproveCardBody spec={spec} locked={locked} busy={busy} onSubmit={onSubmit} />;
    case "choice":
      return <ChoiceCardBody spec={spec} locked={locked} busy={busy} onSubmit={onSubmit} />;
    case "form":
      return <FormCardBody spec={spec} locked={locked} busy={busy} onSubmit={onSubmit} />;
    case "table":
      return <TableCardBody spec={spec} locked={locked} busy={busy} onSubmit={onSubmit} />;
  }
}

function ApproveCardBody({
  spec,
  locked,
  onSubmit,
}: {
  spec: Extract<ChatCardSpec, { type: "approve" }>;
  locked: boolean;
  busy: boolean;
  onSubmit: (answer: ChatCardAnswer) => Promise<void>;
}) {
  const { t } = useText();
  return (
    <View className="flex-row flex-wrap gap-2">
      <Button variant="primary" size="sm" isDisabled={locked} onPress={() => void onSubmit({ approved: true })}>
        <Button.Label>{spec.approveLabel ?? t("mobile.chat.card.approve")}</Button.Label>
      </Button>
      <Button variant="tertiary" size="sm" isDisabled={locked} onPress={() => void onSubmit({ approved: false })}>
        <Button.Label>{spec.rejectLabel ?? t("mobile.chat.card.reject")}</Button.Label>
      </Button>
    </View>
  );
}

function ChoiceCardBody({
  spec,
  locked,
  busy,
  onSubmit,
}: {
  spec: Extract<ChatCardSpec, { type: "choice" }>;
  locked: boolean;
  busy: boolean;
  onSubmit: (answer: ChatCardAnswer) => Promise<void>;
}) {
  const { t } = useText();
  const [selected, setSelected] = useState<string[]>([]);
  const [foreground] = useThemeColor(["foreground"]);

  const toggle = (id: string) => {
    if (locked) return;
    void haptics.selection();
    if (!spec.multiple) {
      void onSubmit({ selected: [id] });
      return;
    }
    setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  };

  return (
    <View className="gap-2">
      {spec.options.map((option) => {
        const picked = selected.includes(option.id);
        return (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityState={{ disabled: locked, selected: picked }}
            disabled={locked}
            onPress={() => toggle(option.id)}
            className={`flex-row items-center gap-2 rounded-2xl px-3 py-2.5 ${picked ? "bg-accent/15" : "bg-control"}`}
          >
            <View className="min-w-0 flex-1 gap-0.5">
              <Typography.Paragraph type="body-sm" weight="medium">
                {option.label}
              </Typography.Paragraph>
              {option.detail ? (
                <Typography.Paragraph type="body-xs" className="text-text-secondary">
                  {option.detail}
                </Typography.Paragraph>
              ) : null}
            </View>
            {spec.multiple && picked ? <Check size={16} color={String(foreground)} strokeWidth={2.2} /> : null}
          </Pressable>
        );
      })}
      {spec.multiple ? (
        <Button
          variant="primary"
          size="sm"
          isDisabled={locked || selected.length === 0}
          onPress={() => void onSubmit({ selected })}
          className="self-start"
        >
          <Button.Label>{busy ? t("mobile.chat.card.sending") : t("mobile.chat.card.send")}</Button.Label>
        </Button>
      ) : null}
    </View>
  );
}

function FormCardBody({
  spec,
  locked,
  busy,
  onSubmit,
}: {
  spec: Extract<ChatCardSpec, { type: "form" }>;
  locked: boolean;
  busy: boolean;
  onSubmit: (answer: ChatCardAnswer) => Promise<void>;
}) {
  const { t } = useText();
  const [muted, foreground] = useThemeColor(["muted", "foreground"]);
  const [values, setValues] = useState<Record<string, string>>({});
  const ready = spec.fields.every((field) => !field.required || Boolean(values[field.id]?.trim()));

  return (
    <View className="gap-2.5">
      {spec.fields.map((field) => (
        <View key={field.id} className="gap-1">
          <Typography.Paragraph type="body-xs" className="text-text-secondary">
            {field.label}
          </Typography.Paragraph>
          {field.kind === "select" && field.options?.length ? (
            <View className="flex-row flex-wrap gap-1.5">
              {field.options.map((option) => {
                const chosen = values[field.id] === option;
                return (
                  <Button
                    key={option}
                    size="sm"
                    variant={chosen ? "primary" : "tertiary"}
                    isDisabled={locked}
                    onPress={() => {
                      void haptics.selection();
                      setValues((current) => ({ ...current, [field.id]: option }));
                    }}
                  >
                    <Button.Label>{option}</Button.Label>
                  </Button>
                );
              })}
            </View>
          ) : (
            <TextInput
              value={values[field.id] ?? ""}
              onChangeText={(next) => setValues((current) => ({ ...current, [field.id]: next }))}
              editable={!locked}
              keyboardType={field.kind === "number" ? "numeric" : "default"}
              placeholder={field.label}
              placeholderTextColor={String(muted)}
              accessibilityLabel={field.label}
              {...selectionColorProps(String(foreground))}
              className="min-h-10 rounded-xl bg-control px-3 py-2 font-sans text-[15px]"
              style={{ color: String(foreground) }}
            />
          )}
        </View>
      ))}
      <Button
        variant="primary"
        size="sm"
        isDisabled={locked || !ready}
        className="self-start"
        onPress={() => {
          const trimmed: Record<string, string> = {};
          for (const [key, value] of Object.entries(values)) {
            if (value.trim()) trimmed[key] = value.trim();
          }
          void onSubmit({ values: trimmed });
        }}
      >
        <Button.Label>
          {busy ? t("mobile.chat.card.sending") : (spec.submitLabel ?? t("mobile.chat.card.send"))}
        </Button.Label>
      </Button>
    </View>
  );
}

function TableCardBody({
  spec,
  locked,
  busy,
  onSubmit,
}: {
  spec: Extract<ChatCardSpec, { type: "table" }>;
  locked: boolean;
  busy: boolean;
  onSubmit: (answer: ChatCardAnswer) => Promise<void>;
}) {
  const { t } = useText();
  const [foreground] = useThemeColor(["foreground"]);
  const [rows, setRows] = useState<Record<string, "approve" | "reject">>({});
  const [picked, setPicked] = useState<string[]>([]);
  const each = spec.mode === "approve-each";
  const ready = each ? spec.rows.every((row) => rows[row.id] !== undefined) : picked.length > 0;

  return (
    <View className="gap-2">
      {spec.rows.map((row) => {
        const decision = rows[row.id];
        const isPicked = picked.includes(row.id);
        const cells = row.cells.map((value, columnIndex) => ({
          id: `${row.id}:${spec.columns[columnIndex] ?? `col${columnIndex}`}:${columnIndex}`,
          label: spec.columns[columnIndex],
          value,
          primary: columnIndex === 0,
        }));
        return (
          <View key={row.id} className="gap-2 rounded-2xl bg-control px-3 py-2.5">
            <View className="gap-1">
              {cells.map((cell) => (
                <View key={cell.id} className="flex-row items-baseline gap-2">
                  {cell.label ? (
                    <Typography.Paragraph type="body-xs" className="text-muted">
                      {cell.label}
                    </Typography.Paragraph>
                  ) : null}
                  <Typography.Paragraph type="body-sm" weight={cell.primary ? "medium" : "normal"} className="shrink">
                    {cell.value}
                  </Typography.Paragraph>
                </View>
              ))}
            </View>
            <View className="flex-row gap-2">
              {each ? (
                <>
                  <Button
                    size="sm"
                    variant={decision === "approve" ? "primary" : "tertiary"}
                    isDisabled={locked}
                    accessibilityLabel={t("mobile.chat.card.approve")}
                    onPress={() => {
                      void haptics.selection();
                      setRows((current) => ({ ...current, [row.id]: "approve" }));
                    }}
                  >
                    <Check size={15} color={String(foreground)} strokeWidth={2.2} />
                  </Button>
                  <Button
                    size="sm"
                    variant={decision === "reject" ? "danger-soft" : "tertiary"}
                    isDisabled={locked}
                    accessibilityLabel={t("mobile.chat.card.reject")}
                    onPress={() => {
                      void haptics.selection();
                      setRows((current) => ({ ...current, [row.id]: "reject" }));
                    }}
                  >
                    <X size={15} color={String(foreground)} strokeWidth={2.2} />
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant={isPicked ? "primary" : "tertiary"}
                  isDisabled={locked}
                  onPress={() => {
                    void haptics.selection();
                    if (spec.mode === "pick-one") setPicked([row.id]);
                    else
                      setPicked((current) =>
                        current.includes(row.id) ? current.filter((id) => id !== row.id) : [...current, row.id],
                      );
                  }}
                >
                  <Button.Label>{t(isPicked ? "mobile.chat.card.picked" : "mobile.chat.card.pick")}</Button.Label>
                </Button>
              )}
            </View>
          </View>
        );
      })}
      <View className="flex-row flex-wrap gap-2">
        <Button
          variant="primary"
          size="sm"
          isDisabled={locked || !ready}
          onPress={() =>
            void onSubmit(
              each ? { rows } : { selected: spec.rows.filter((row) => picked.includes(row.id)).map((row) => row.id) },
            )
          }
        >
          <Button.Label>{busy ? t("mobile.chat.card.sending") : t("mobile.chat.card.send")}</Button.Label>
        </Button>
        {each ? (
          <Button
            variant="ghost"
            size="sm"
            isDisabled={locked}
            onPress={() => {
              void haptics.selection();
              setRows(Object.fromEntries(spec.rows.map((row) => [row.id, "approve" as const])));
            }}
          >
            <Button.Label>{t("mobile.chat.card.approveAll")}</Button.Label>
          </Button>
        ) : null}
      </View>
    </View>
  );
}

import { parseTrustApprovalCard, plainTrustAction } from "@openbot/contracts/agent-approvals";
import { type AgentAdminSettings, agentPermissionLevel, agentPermissionUpdate } from "@openbot/contracts/ipc";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Folder from "lucide-react-native/icons/folder";
import ShieldAlert from "lucide-react-native/icons/shield-alert";
import { memo, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { showWarningAlert } from "@/features/analytics/failure-reports";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import {
  approvalIsPartial,
  InactiveRequestError,
  type PendingApproval,
} from "@/features/workspace/model/pending-approvals";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { haptics } from "@/shared/lib/haptics";
import { type MobileText, useText } from "@/shared/lib/text";

export type ApprovalDecision = "accept" | "decline";
type PendingAction = ApprovalDecision | "always";

/**
 * A command that only wraps its body in a login shell, such as `/bin/zsh -lc "…"`. The body shows
 * only when the shell reads it literally: single quotes, or double quotes with no escape, variable or
 * substitution. Any other command shows as the host sent it.
 */
const SHELL_WRAPPER = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c (?:'([^']*)'|"([^"\\$`]*)")$/su;
const HOME_FOLDER = /^(?:\/Users|\/home)\/[^/]+(?=\/|$)/u;
const MAIL_DRAFT_PATTERN =
  /^From:[ \t]*([^\r\n]+)\r?\nTo:[ \t]*([^\r\n]+)\r?\nSubject:[ \t]*([^\r\n]+)\r?\n\r?\n([\s\S]*)$/u;

interface MailDraftApproval {
  from: string;
  to: string;
  subject: string;
  body: string;
}

function parseMailDraftApproval(command: string | null | undefined): MailDraftApproval | null {
  if (!command) return null;
  const match = MAIL_DRAFT_PATTERN.exec(command);
  if (!match) return null;
  const [, from, to, subject, body] = match;
  if (!from || !to || !subject) return null;
  return { from: from.trim(), to: to.trim(), subject: subject.trim(), body: body?.trim() ?? "" };
}

/** The technical text of a trust card: the tool names of its action lines, then the raw call. */
function trustTechnicalText(trust: { action: string[]; details: string }): string {
  return [...trust.action.map((line) => plainTrustAction(line).technical ?? ""), trust.details]
    .filter(Boolean)
    .join("\n");
}

export function approvalTitle(approval: PendingApproval, t: MobileText["t"]): string {
  if (
    approval.kind === "permissions" &&
    (parseTrustApprovalCard(approval.command) || parseMailDraftApproval(approval.command))
  )
    return t("mobile.chat.approval.title.trust");
  if (approval.kind === "command") return t("mobile.chat.approval.title.command");
  if (approval.kind === "file-change") return t("mobile.chat.approval.title.fileChange");
  return t("mobile.chat.approval.title.permissions");
}

function commandText(command: string) {
  const match = SHELL_WRAPPER.exec(command);
  return match?.[1] ?? match?.[2] ?? command;
}

function shortPath(path: string) {
  return path.replace(HOME_FOLDER, "~");
}

/**
 * An approval that an agent waits on, answered from the phone. It shows what the desktop card shows
 * and says what each answer does on the host. When an older host sends a truncated snapshot copy, it
 * notes that only the start is shown and keeps Allow available.
 */
export const ChatApprovalCard = memo(function ChatApprovalCard({
  approval,
  agentName,
  showAgentName,
  serverId,
  serverName,
  canAnswer,
  respond,
}: {
  approval: PendingApproval;
  agentName: string;
  /** In a channel, several agents can ask. In an agent's own chat, the name is the chat's. */
  showAgentName: boolean;
  serverId: string;
  serverName: string;
  canAnswer: boolean;
  respond: (decision: ApprovalDecision) => Promise<void>;
}) {
  const { t, errorMessage, sourceText } = useText();
  const workspace = useMobileWorkspaceActions();
  const canManageAccess = useMobileWorkspaceSelector((current) => current.canManageAgentAccess(serverId));
  const serverRole = useMobileWorkspaceSelector(
    (current) => current.servers.find((server) => server.id === serverId)?.role,
  );
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const [foreground, muted] = useThemeColor(["foreground", "muted"]);
  const [warningText] = useCSSVariable(["--openbot-warning-text"]);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [technical, setTechnical] = useState(false);
  const busyRef = useRef(false);
  // A trust card: the agent's purpose, the fixed action line, the amount, and the raw call behind
  // the technical details, as on the desktop and the web.
  const trust = approval.kind === "permissions" ? parseTrustApprovalCard(approval.command) : null;
  const mailDraft = approval.kind === "permissions" && !trust ? parseMailDraftApproval(approval.command) : null;
  const trustDetails = trust ? trustTechnicalText(trust) : "";
  const commandDetails = approval.kind === "command" && approval.command ? commandText(approval.command) : "";
  const hasTechnicalDetails = Boolean(trustDetails || commandDetails);
  const reasonLines = (approval.reason ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const partial = approvalIsPartial(approval);
  const ownerOnly = Boolean(trust || mailDraft);
  const ownerOnlyBlocked = ownerOnly && serverRole !== undefined && serverRole !== "owner";
  const disabled = !canAnswer || ownerOnlyBlocked || pending !== null;
  const adminKey = queryKeys.agentRecord(queryScope, serverId, approval.agentId, "admin");
  const allowAlwaysAllowQuery = !trust && !mailDraft && !partial && canManageAccess && canAnswer && !ownerOnlyBlocked;
  const adminSettings = useQuery({
    queryKey: adminKey,
    queryFn: () => workspace.loadAgentAdminSettings(approval.agentId, serverId),
    enabled: allowAlwaysAllowQuery,
    retry: false,
    staleTime: 30_000,
  });
  const canAlwaysAllow =
    allowAlwaysAllowQuery &&
    adminSettings.data !== null &&
    adminSettings.data !== undefined &&
    agentPermissionLevel(adminSettings.data) === "ask";
  const permissions = approval.kind === "permissions" ? approval.permissions : null;
  const permissionDetails = permissions
    ? [
        ...(permissions.network ? [t("mobile.chat.approval.network")] : []),
        ...permissions.fileSystem.read.map((path) => t("mobile.chat.approval.read", { path: shortPath(path) })),
        ...permissions.fileSystem.write.map((path) => t("mobile.chat.approval.write", { path: shortPath(path) })),
      ]
    : [];
  const names = { name: agentName, server: serverName };
  // Trust and mail-draft cards carry action-specific copy in their body/reason lines; showing the
  // generic permissions effect would misstate what Allow and Deny do.
  const effect =
    approval.kind === "command"
      ? t("mobile.chat.approval.effect.command", names)
      : approval.kind === "file-change"
        ? t("mobile.chat.approval.effect.fileChange", names)
        : trust || mailDraft
          ? null
          : t("mobile.chat.approval.effect.permissions", names);
  const showNonCommandBody =
    (!trust && approval.kind !== "command" && Boolean(approval.command)) ||
    approval.kind === "file-change" ||
    permissionDetails.length > 0;

  async function answer(decision: ApprovalDecision) {
    if (disabled || busyRef.current) return;
    busyRef.current = true;
    void haptics.selection();
    setPending(decision);
    setFailed(null);
    try {
      await respond(decision);
      void haptics.notification("success");
    } catch (error) {
      void haptics.notification("error");
      if (error instanceof InactiveRequestError) {
        // The card is gone with its request. The alert says why the answer did not count.
        showWarningAlert(
          "turn",
          t("mobile.chat.approval.inactiveTitle"),
          errorMessage(error, t("mobile.workspace.error.approvalInactive")),
        );
        return;
      }
      setFailed(errorMessage(error, t("mobile.chat.approval.sendFailed")));
    } finally {
      busyRef.current = false;
      setPending(null);
    }
  }

  async function grantAlwaysAllow() {
    if (disabled || busyRef.current) return;
    busyRef.current = true;
    void haptics.selection();
    setPending("always");
    setFailed(null);
    let accepted = false;
    try {
      // Answer this request first: moving to Full access auto-approves waiting cards, so answering
      // after the update would find this request gone.
      await respond("accept");
      accepted = true;
      const saved = await workspace.updateAgentAdminSettings(agentPermissionUpdate(approval.agentId, "full"), serverId);
      queryClient.setQueryData<AgentAdminSettings | null>(adminKey, saved);
      void haptics.notification("success");
    } catch (error) {
      void haptics.notification("error");
      if (error instanceof InactiveRequestError) {
        showWarningAlert(
          "turn",
          t("mobile.chat.approval.inactiveTitle"),
          errorMessage(error, t("mobile.workspace.error.approvalInactive")),
        );
        return;
      }
      const message = errorMessage(error, t("mobile.chat.approval.grantFailed"));
      if (accepted) {
        // The card unmounts once respond("accept") completes, so inline state would be lost.
        showWarningAlert("turn", t("mobile.chat.approval.alwaysAllow"), message);
        return;
      }
      setFailed(message);
    } finally {
      busyRef.current = false;
      setPending(null);
    }
  }

  function confirmAlwaysAllow() {
    if (disabled || busyRef.current) return;
    void haptics.selection();
    Alert.alert(
      t("mobile.chat.approval.alwaysAllowTitle", { name: agentName }),
      t("mobile.chat.approval.alwaysAllowBody", { name: agentName, server: serverName }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("mobile.chat.approval.alwaysAllow"),
          style: "destructive",
          onPress: () => void grantAlwaysAllow(),
        },
      ],
    );
  }

  return (
    <View
      className="w-full gap-2.5"
      accessibilityLabel={t("mobile.chat.approval.label")}
      accessibilityState={{ busy: pending !== null }}
    >
      <View
        className="max-w-[88%] self-start gap-2.5 rounded-[30px] bg-control/60 px-4 py-3"
        style={{ borderCurve: "circular" }}
      >
        <View className="gap-1">
          {showAgentName ? (
            <Typography.Paragraph type="body-xs" className="text-text-secondary" numberOfLines={1}>
              {t("mobile.chat.approval.from", { name: agentName })}
            </Typography.Paragraph>
          ) : null}
          <View className="flex-row items-center gap-2">
            <ShieldAlert color={String(warningText)} size={16} strokeWidth={2.2} />
            <Typography.Paragraph weight="semibold" className="min-w-0 flex-1" accessibilityRole="header">
              {approvalTitle(approval, t)}
            </Typography.Paragraph>
          </View>
          {trust?.purpose ? (
            <View className="gap-0.5">
              {trust.purposeBy === "atelier" ? (
                <Typography.Paragraph type="body-xs" className="text-muted">
                  {t("mobile.chat.approval.atelierSummary")}
                </Typography.Paragraph>
              ) : null}
              <Typography.Paragraph>{trust.purpose}</Typography.Paragraph>
            </View>
          ) : null}
          {trust?.action.map((line) => (
            <Typography.Paragraph key={line} type="body-sm" className="text-text-secondary">
              {sourceText(plainTrustAction(line).shown)}
            </Typography.Paragraph>
          ))}
          {trust?.amount ? (
            <Typography.Paragraph type="body-sm" weight="medium">
              {t("mobile.chat.approval.amount", { amount: sourceText(trust.amount) })}
            </Typography.Paragraph>
          ) : null}
          {reasonLines.map((line) =>
            trust ? (
              <Typography.Paragraph key={line} type="body-xs" className="text-muted">
                {sourceText(line)}
              </Typography.Paragraph>
            ) : (
              <Typography.Paragraph key={line}>{sourceText(line)}</Typography.Paragraph>
            ),
          )}
        </View>

        {hasTechnicalDetails ? (
          <View className="gap-1.5">
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: technical }}
              onPress={() => {
                void haptics.selection();
                setTechnical((open) => !open);
              }}
            >
              <Typography.Paragraph type="body-xs" className="text-muted">
                {t("mobile.chat.approval.technical")}
              </Typography.Paragraph>
            </Pressable>
            {technical ? (
              <View className="gap-2 rounded-[18px] bg-control px-3 py-2.5" style={{ borderCurve: "continuous" }}>
                <Typography.Code
                  selectable
                  className="bg-transparent p-0"
                  style={{ color: foreground, fontSize: 13, lineHeight: 19 }}
                >
                  {trustDetails || commandDetails}
                </Typography.Code>
                {commandDetails && approval.cwd ? (
                  <View className="flex-row items-center gap-1.5">
                    <Folder color={String(muted)} size={12} />
                    <Typography.Paragraph
                      type="body-xs"
                      className="min-w-0 flex-1 text-muted"
                      numberOfLines={1}
                      selectable
                    >
                      {shortPath(approval.cwd)}
                    </Typography.Paragraph>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}

        {showNonCommandBody ? (
          <View className="gap-2 rounded-[18px] bg-control px-3 py-2.5" style={{ borderCurve: "continuous" }}>
            {mailDraft ? (
              <View className="gap-1.5">
                <View className="gap-0.5">
                  <Typography.Paragraph type="body-xs" className="text-text-secondary" selectable>
                    {t("mobile.chat.approval.mailFrom", { value: mailDraft.from })}
                  </Typography.Paragraph>
                  <Typography.Paragraph type="body-xs" className="text-text-secondary" selectable>
                    {t("mobile.chat.approval.mailTo", { value: mailDraft.to })}
                  </Typography.Paragraph>
                  <Typography.Paragraph type="body-xs" weight="medium" selectable>
                    {t("mobile.chat.approval.mailSubject", { value: mailDraft.subject })}
                  </Typography.Paragraph>
                </View>
                {mailDraft.body ? (
                  <Typography.Paragraph type="body-sm" selectable>
                    {mailDraft.body}
                  </Typography.Paragraph>
                ) : null}
              </View>
            ) : approval.command && !trust && approval.kind !== "command" ? (
              <Typography.Code
                selectable
                className="bg-transparent p-0"
                style={{ color: foreground, fontSize: 13, lineHeight: 19 }}
              >
                {approval.kind === "permissions"
                  ? // A trust card's lines are source text from the host, such as a money card's effect.
                    approval.command
                      .split("\n")
                      .map((line) => sourceText(line))
                      .join("\n")
                  : commandText(approval.command)}
              </Typography.Code>
            ) : null}
            {approval.kind === "file-change" ? (
              <View className="gap-0.5">
                <Typography.Paragraph type="body-xs" className="text-muted">
                  {t("mobile.chat.approval.files")}
                </Typography.Paragraph>
                <Typography.Paragraph type="body-sm" weight="medium" selectable>
                  {approval.grantRoot ? shortPath(approval.grantRoot) : t("mobile.chat.approval.agentWorkspace")}
                </Typography.Paragraph>
              </View>
            ) : null}
            {permissionDetails.length ? (
              <View className="gap-1" accessibilityLabel={t("mobile.chat.approval.permissions")}>
                {permissionDetails.map((detail) => (
                  <Typography.Paragraph key={detail} type="body-sm" selectable>
                    {detail}
                  </Typography.Paragraph>
                ))}
              </View>
            ) : null}
            {approval.kind !== "command" && approval.command && approval.cwd ? (
              <View className="flex-row items-center gap-1.5">
                <Folder color={String(muted)} size={12} />
                <Typography.Paragraph type="body-xs" className="min-w-0 flex-1 text-muted" numberOfLines={1} selectable>
                  {shortPath(approval.cwd)}
                </Typography.Paragraph>
              </View>
            ) : null}
          </View>
        ) : null}

        {partial ? (
          <Typography.Paragraph type="body-xs" className="text-text-secondary">
            {t("workspace.agentTalk.truncated")}
          </Typography.Paragraph>
        ) : null}

        {effect ? (
          <Typography.Paragraph type="body-xs" className="text-text-secondary">
            {effect}
          </Typography.Paragraph>
        ) : null}
      </View>

      {/* Answer pills under the bubble, as the quick replies of the chat design. */}
      <View className="flex-row flex-wrap gap-2">
        <Button
          size="sm"
          variant="tertiary"
          className="rounded-full"
          isDisabled={disabled}
          onPress={() => void answer("accept")}
        >
          <Button.Label className="font-sans font-semibold">
            {pending === "accept" ? t("common.sending") : t("mobile.chat.approval.allow")}
          </Button.Label>
        </Button>
        {canAlwaysAllow ? (
          <Button
            size="sm"
            variant="tertiary"
            className="rounded-full"
            isDisabled={disabled}
            onPress={confirmAlwaysAllow}
          >
            <Button.Label className="font-sans font-semibold">
              {pending === "always" ? t("common.sending") : t("mobile.chat.approval.alwaysAllow")}
            </Button.Label>
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="tertiary"
          className="rounded-full"
          isDisabled={disabled}
          onPress={() => void answer("decline")}
        >
          <Button.Label className="font-sans font-semibold">
            {pending === "decline" ? t("common.sending") : t("mobile.chat.approval.deny")}
          </Button.Label>
        </Button>
      </View>
      {ownerOnlyBlocked ? (
        <Typography.Paragraph type="body-xs" className="text-text-secondary">
          {t("error.backend.approvalOwnerOnly")}
        </Typography.Paragraph>
      ) : !canAnswer ? (
        <Typography.Paragraph type="body-xs" className="text-text-secondary">
          {t("mobile.chat.approval.reconnect", { server: serverName })}
        </Typography.Paragraph>
      ) : null}
      {failed ? (
        <Typography.Paragraph type="body-xs" className="text-danger-text" accessibilityRole="alert">
          {failed}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
});

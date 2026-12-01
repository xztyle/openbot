import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { PERMANENT_INVITE_EXPIRES_AT_MS } from "@openbot/contracts/invite-links";
import { normalizeEmailAddress } from "@openbot/contracts/validation";
import { runTeamEffect } from "@openbot/team-client";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import Check from "lucide-react-native/icons/check";
import Link from "lucide-react-native/icons/link";
import Mail from "lucide-react-native/icons/mail";
import Repeat from "lucide-react-native/icons/repeat";
import { useMemo, useState } from "react";
import { Alert, Share, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { useCSSVariable, useUniwind } from "uniwind";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { SERVER_ROLE_KEYS, SERVER_ROLE_LABEL_KEYS } from "@/features/servers/model/server-role";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import { isDarkTheme } from "@/features/settings/model/appearance";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { SheetSaveAction } from "@/shared/components/sheet-save-action";
import { haptics } from "@/shared/lib/haptics";
import { isIOS } from "@/shared/lib/platform";
import { currentText, useText } from "@/shared/lib/text";

const EMAIL_PLACEHOLDER = "name@example.com";

type InviteMethod = "email" | "link" | "permanent";

const METHOD_TEXT = {
  email: { title: "mobile.server.members.email", icon: Mail },
  link: { title: "mobile.server.members.inviteLink", icon: Link },
  permanent: { title: "mobile.server.members.permanentLink", icon: Repeat },
} as const;

const EXPIRY_FORMAT = { month: "short", day: "numeric", hour: "numeric", minute: "numeric" } as const;

/**
 * Server sheet > Members > Invite people: an email invitation, a one-time link or a permanent link.
 * The header action sends or creates it. The links that still work are below, and a tap revokes one.
 */
export function ServerInviteScreen() {
  const { t, format, errorMessage } = useText();
  const { theme } = useUniwind();
  const muted = String(useCSSVariable("--openbot-text-grouped-secondary"));
  const accent = String(useCSSVariable("--openbot-accent"));
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const {
    server,
    teamDirectory,
    canManage,
    invites,
    pendingInvites,
    activeMembers,
    memberLimit,
    membersFull,
    action,
    perform,
  } = useServerMembers(serverId);
  const [method, setMethod] = useState<InviteMethod>("link");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const [created, setCreated] = useState<{
    inviteId: string;
    inviteUrl: string;
    expiresAt: number;
    email?: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  if (!server || !canManage)
    return (
      <SettingsContent>
        <SettingsNote>
          {t(server ? "mobile.server.members.inviteNotAllowed" : "mobile.server.unavailable")}
        </SettingsNote>
      </SettingsContent>
    );
  const links = pendingInvites?.filter((invite) => !invite.email) ?? [];
  const permanentCount = links.filter((invite) => invite.permanent).length;
  const permanentLimitReached = method === "permanent" && permanentCount >= INPUT_LIMITS.maxPermanentInvites;
  const normalizedEmail = normalizeEmailAddress(email);
  const inviteUsed = Boolean(
    created &&
      invites.data?.some((invite) => invite.inviteId === created.inviteId && !invite.permanent && invite.usedAt),
  );
  const host = { hostId: server.id, devicePublicKey: server.publicKey, name: server.name };

  function choose(next: InviteMethod) {
    if (next === method) return;
    void haptics.selection();
    setMethod(next);
    setCreated(null);
    setCopied(false);
    action.reset();
  }

  function invite() {
    void perform(async () => {
      if (method === "email") {
        if (!normalizedEmail) throw new Error(currentText().t("mobile.server.members.invalidEmail"));
        const sent = await runTeamEffect(teamDirectory.sendInviteEmail(host, { role, email: normalizedEmail }));
        setCreated({ ...sent, email: normalizedEmail });
        setEmail("");
      } else {
        setCreated(
          await runTeamEffect(
            teamDirectory.createInvite(host, { role, ...(method === "permanent" ? { permanent: true } : {}) }),
          ),
        );
      }
      setCopied(false);
    });
  }

  function copy(url: string) {
    void Clipboard.setStringAsync(url)
      .then(() => {
        setCopied(true);
        void haptics.notification("success");
      })
      .catch((error: unknown) => {
        void haptics.notification("error");
        const text = currentText();
        showFailureAlert(
          error,
          "other",
          text.t("mobile.server.members.copyFailed"),
          text.t("mobile.server.members.copyFailedBody"),
        );
      });
  }

  const createdNote = created
    ? inviteUsed
      ? t("mobile.server.members.inviteUsed")
      : created.email
        ? t("mobile.server.members.inviteSent", { email: created.email })
        : created.expiresAt >= PERMANENT_INVITE_EXPIRES_AT_MS
          ? t("mobile.server.members.permanentCreated")
          : t("mobile.server.members.oneTimeCreated", { date: format.date(created.expiresAt, EXPIRY_FORMAT) })
    : null;

  return (
    <SettingsContent>
      <SheetSaveAction
        dirty={method !== "email" || email.trim() !== ""}
        canSave={(method !== "email" || Boolean(normalizedEmail)) && !permanentLimitReached && !membersFull}
        pending={action.isPending}
        label={method === "email" ? t("mobile.server.members.send") : t("mobile.server.members.create")}
        pendingLabel={t("mobile.server.members.inviting")}
        onSave={invite}
      />
      <SettingsSection title={t("mobile.server.members.inviteWith")}>
        {(["email", "link", "permanent"] as const).map((choice) => {
          const Icon = METHOD_TEXT[choice].icon;
          return (
            <SettingsRow
              key={choice}
              checked={choice === method}
              disabled={action.isPending}
              disclosure={false}
              leading={<Icon size={20} color={muted} strokeWidth={1.75} />}
              supportingText={
                choice === "email"
                  ? t("mobile.server.members.emailHint")
                  : choice === "permanent"
                    ? t("mobile.server.members.permanentHint", { limit: INPUT_LIMITS.maxPermanentInvites })
                    : t("mobile.server.members.linkHint")
              }
              trailing={choice === method ? <Check size={18} color={accent} strokeWidth={2} /> : null}
              onPress={() => choose(choice)}
            >
              <Typography.Paragraph>{t(METHOD_TEXT[choice].title)}</Typography.Paragraph>
            </SettingsRow>
          );
        })}
      </SettingsSection>
      {method === "email" ? (
        <SheetFormField
          label={t("mobile.server.members.email")}
          isRequired
          placeholder={EMAIL_PLACEHOLDER}
          autoCapitalize="none"
          autoCorrect={false}
          inputMode="email"
          returnKeyType="send"
          editable={!action.isPending}
          value={email}
          onChangeText={(value) => {
            setEmail(value);
            if (action.error) action.reset();
          }}
          onSubmitEditing={() => {
            if (normalizedEmail && !membersFull && !action.isPending) invite();
          }}
        />
      ) : null}
      <SettingsSection
        footer={
          membersFull
            ? t("mobile.server.members.full", { limit: memberLimit })
            : permanentLimitReached
              ? t("mobile.server.members.permanentLimit")
              : activeMembers
                ? t("mobile.server.members.limitCount", { count: activeMembers.length, limit: memberLimit })
                : undefined
        }
      >
        <SettingsRow
          disclosure={false}
          trailing={
            <SettingsPicker
              value={role}
              options={[
                { value: "member", label: t(SERVER_ROLE_LABEL_KEYS.member) },
                { value: "admin", label: t(SERVER_ROLE_LABEL_KEYS.admin) },
              ]}
              enabled={!action.isPending}
              dark={isDarkTheme(theme)}
              label={t("mobile.server.members.role")}
              onChange={(value) => {
                void haptics.selection();
                setRole(value);
              }}
            />
          }
        >
          <Typography.Paragraph>{t("mobile.server.members.role")}</Typography.Paragraph>
        </SettingsRow>
      </SettingsSection>
      {action.error ? (
        <Typography.Paragraph accessibilityRole="alert" className="-mt-4 px-4 text-danger-text" type="body-xs">
          {errorMessage(action.error, t("mobile.server.members.updateFailed"))}
        </Typography.Paragraph>
      ) : null}
      {created && !created.email ? (
        <SettingsSection title={t("mobile.server.members.newLink")} footer={createdNote}>
          {!inviteUsed ? <InviteQrCode value={created.inviteUrl} label={t("mobile.server.join.scan")} /> : null}
          <SettingsRow disclosure={false}>
            <Typography.Paragraph
              selectable
              numberOfLines={1}
              ellipsizeMode="middle"
              className="text-grouped-secondary"
            >
              {created.inviteUrl}
            </Typography.Paragraph>
          </SettingsRow>
          <SettingsRow disclosure={false} disabled={inviteUsed} onPress={() => copy(created.inviteUrl)}>
            <Typography.Paragraph className="text-accent">
              {copied ? t("common.copied") : t("mobile.server.members.copyLink")}
            </Typography.Paragraph>
          </SettingsRow>
          <SettingsRow
            disclosure={false}
            disabled={inviteUsed}
            onPress={() =>
              // The share sheet is the user's own action: closing it is not a failure.
              void Share.share(isIOS ? { url: created.inviteUrl } : { message: created.inviteUrl }).catch(
                () => undefined,
              )
            }
          >
            <Typography.Paragraph className="text-accent">{t("mobile.server.members.shareLink")}</Typography.Paragraph>
          </SettingsRow>
        </SettingsSection>
      ) : createdNote ? (
        <SettingsNote>{createdNote}</SettingsNote>
      ) : null}
      {links.length > 0 || invites.isError ? (
        <SettingsSection
          title={t("mobile.server.members.activeLinks")}
          footer={invites.isError ? t("mobile.server.members.invitationsLoadFailed") : undefined}
        >
          {links.map((link) => (
            <SettingsRow
              key={link.inviteId}
              disabled={action.isPending}
              disclosure={false}
              leading={
                link.permanent ? (
                  <Repeat size={20} color={muted} strokeWidth={1.75} />
                ) : (
                  <Link size={20} color={muted} strokeWidth={1.75} />
                )
              }
              supportingText={
                link.permanent
                  ? t("mobile.server.members.permanentInviteRow", {
                      role: t(SERVER_ROLE_KEYS[link.role]),
                      uses: link.useCount,
                    })
                  : t("mobile.server.members.inviteRow", { role: t(SERVER_ROLE_KEYS[link.role]) })
              }
              onPress={() =>
                Alert.alert(t("mobile.server.members.revokeTitle"), t("mobile.server.members.revokeBody"), [
                  { text: t("common.cancel"), style: "cancel" },
                  {
                    text: t("mobile.server.members.revoke"),
                    style: "destructive",
                    onPress: () =>
                      void perform(async () => {
                        await runTeamEffect(teamDirectory.revokeInvite(link.inviteId));
                        if (created?.inviteId === link.inviteId) setCreated(null);
                      }),
                  },
                ])
              }
            >
              <Typography.Paragraph>
                {link.permanent ? t("mobile.server.members.permanentLink") : t("mobile.server.members.inviteLink")}
              </Typography.Paragraph>
            </SettingsRow>
          ))}
        </SettingsSection>
      ) : null}
    </SettingsContent>
  );
}

const QR_SIZE = 196;
const QR_QUIET_ZONE = 4;

/** EC level M parameters for ISO/IEC 18004 QR versions 1–14: [totalCodewords, ecPerBlock, blocks]. */
const QR_LEVEL_M_VERSIONS: readonly (readonly [number, number, number])[] = [
  [26, 10, 1],
  [44, 16, 1],
  [70, 26, 1],
  [100, 18, 2],
  [134, 24, 2],
  [172, 16, 4],
  [196, 18, 4],
  [242, 22, 4],
  [292, 22, 5],
  [346, 26, 5],
  [404, 30, 5],
  [466, 22, 8],
  [532, 22, 9],
  [581, 24, 9],
];

const QR_ALIGNMENT_CENTERS: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
];

function gfMultiply(left: number, right: number): number {
  let result = 0;
  let a = left;
  let b = right;
  for (let bit = 0; bit < 8; bit += 1) {
    if ((b & 1) !== 0) result ^= a;
    const high = a & 0x80;
    a = (a << 1) & 0xff;
    if (high !== 0) a ^= 0x1d;
    b >>= 1;
  }
  return result;
}

function reedSolomonGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  let root = 1;
  for (let index = 0; index < degree; index += 1) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j += 1) {
      const coeff = poly[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ coeff;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMultiply(coeff, root);
    }
    poly = next;
    root = gfMultiply(root, 2);
  }
  return poly;
}

function reedSolomonRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const generator = reedSolomonGenerator(ecCount);
  const remainder = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = (data[i] ?? 0) ^ (remainder[0] ?? 0);
    for (let j = 0; j < ecCount - 1; j += 1) {
      remainder[j] = remainder[j + 1] ?? 0;
    }
    remainder[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j += 1) {
      remainder[j] = (remainder[j] ?? 0) ^ gfMultiply(generator[j + 1] ?? 0, factor);
    }
  }
  return remainder;
}

function qrBchCode(value: number, bits: number, generator: number): number {
  let rem = value << bits;
  const topBit = 1 << (bits + 5);
  for (let shift = 5; shift >= 0; shift -= 1) {
    if ((rem & (topBit >> (5 - shift))) !== 0) rem ^= generator << shift;
  }
  return (value << bits) | rem;
}

function qrMaskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

function encodeQrSvgPath(value: string): { size: number; path: string } | null {
  const bytes = new TextEncoder().encode(value);
  let version = 0;
  let totalCodewords = 0;
  let ecPerBlock = 0;
  let blockCount = 0;
  let dataCodewords = 0;

  for (let index = 0; index < QR_LEVEL_M_VERSIONS.length; index += 1) {
    const entry = QR_LEVEL_M_VERSIONS[index];
    if (!entry) continue;
    const candidateVersion = index + 1;
    const candidateData = entry[0] - entry[1] * entry[2];
    const headerBits = 4 + (candidateVersion < 10 ? 8 : 16);
    if (headerBits + bytes.length * 8 <= candidateData * 8) {
      version = candidateVersion;
      totalCodewords = entry[0];
      ecPerBlock = entry[1];
      blockCount = entry[2];
      dataCodewords = candidateData;
      break;
    }
  }
  if (version === 0) return null;

  // Build byte-mode bit stream.
  const bits: number[] = [];
  const pushBits = (val: number, length: number) => {
    for (let shift = length - 1; shift >= 0; shift -= 1) bits.push((val >> shift) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, version < 10 ? 8 : 16);
  for (let i = 0; i < bytes.length; i += 1) pushBits(bytes[i] ?? 0, 8);
  const capacityBits = dataCodewords * 8;
  pushBits(0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const padBytes = [0xec, 0x11];
  let padIndex = 0;
  while (bits.length < capacityBits) {
    pushBits(padBytes[padIndex % 2] ?? 0xec, 8);
    padIndex += 1;
  }

  const data = new Uint8Array(dataCodewords);
  for (let i = 0; i < dataCodewords; i += 1) {
    let byte = 0;
    for (let bit = 0; bit < 8; bit += 1) byte = (byte << 1) | (bits[i * 8 + bit] ?? 0);
    data[i] = byte;
  }

  // Split into RS blocks and interleave data + error correction codewords.
  const shortBlocks = blockCount - (dataCodewords % blockCount);
  const shortLen = Math.floor(dataCodewords / blockCount);
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let block = 0; block < blockCount; block += 1) {
    const len = shortLen + (block >= shortBlocks ? 1 : 0);
    const slice = data.subarray(offset, offset + len);
    offset += len;
    dataBlocks.push(slice);
    ecBlocks.push(reedSolomonRemainder(slice, ecPerBlock));
  }

  const codewords = new Uint8Array(totalCodewords);
  let cwIndex = 0;
  const maxDataLen = shortLen + (shortBlocks < blockCount ? 1 : 0);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) {
        codewords[cwIndex] = block[i] ?? 0;
        cwIndex += 1;
      }
    }
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (const block of ecBlocks) {
      codewords[cwIndex] = block[i] ?? 0;
      cwIndex += 1;
    }
  }

  // Place function patterns on the matrix.
  const dim = version * 4 + 17;
  const modules = new Uint8Array(dim * dim);
  const isFunction = new Uint8Array(dim * dim);
  const setFn = (row: number, col: number, dark: boolean) => {
    if (row < 0 || row >= dim || col < 0 || col >= dim) return;
    const idx = row * dim + col;
    modules[idx] = dark ? 1 : 0;
    isFunction[idx] = 1;
  };

  const drawFinder = (centerRow: number, centerCol: number) => {
    for (let dr = -4; dr <= 4; dr += 1) {
      for (let dc = -4; dc <= 4; dc += 1) {
        const dist = Math.max(Math.abs(dr), Math.abs(dc));
        setFn(centerRow + dr, centerCol + dc, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(3, dim - 4);
  drawFinder(dim - 4, 3);

  const centers = QR_ALIGNMENT_CENTERS[version - 1] ?? [];
  for (const r of centers) {
    for (const c of centers) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= dim - 9) || (r >= dim - 9 && c <= 8)) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          setFn(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  for (let i = 0; i < dim; i += 1) {
    if (isFunction[6 * dim + i] === 0) setFn(6, i, i % 2 === 0);
    if (isFunction[i * dim + 6] === 0) setFn(i, 6, i % 2 === 0);
  }
  setFn(dim - 8, 8, true);

  // Reserve format info slots.
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = dim - 8; i < dim; i += 1) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }

  // Version info for versions >= 7.
  if (version >= 7) {
    const vBits = qrBchCode(version, 12, 0x1f25);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((vBits >> i) & 1) !== 0;
      const a = Math.floor(i / 3);
      const b = dim - 11 + (i % 3);
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  // Place data bits in zigzag columns.
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  for (let right = dim - 1; right >= 1; right -= 2) {
    const colBase = right === 6 ? 5 : right;
    const upward = ((dim - 1 - colBase) >> 1) % 2 === 0;
    for (let vert = 0; vert < dim; vert += 1) {
      const row = upward ? dim - 1 - vert : vert;
      for (let delta = 0; delta < 2; delta += 1) {
        const col = colBase - delta;
        const idx = row * dim + col;
        if (isFunction[idx] !== 0) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const cw = codewords[bitIndex >> 3] ?? 0;
          dark = ((cw >> (7 - (bitIndex & 7))) & 1) !== 0;
          bitIndex += 1;
        }
        modules[idx] = dark ? 1 : 0;
      }
    }
    if (right === 6) right = 5;
  }

  // Pick the lowest-penalty mask (0–7).
  const writeFormat = (grid: Uint8Array, mask: number) => {
    // EC level M = 0b00
    const formatBits = qrBchCode(mask, 10, 0x537) ^ 0x5412;
    const set = (row: number, col: number, bit: number) => {
      grid[row * dim + col] = (formatBits >> bit) & 1;
    };
    for (let i = 0; i <= 5; i += 1) set(i, 8, i);
    set(7, 8, 6);
    set(8, 8, 7);
    set(8, 7, 8);
    for (let i = 9; i < 15; i += 1) set(8, 14 - i, i);
    for (let i = 0; i < 8; i += 1) set(8, dim - 1 - i, i);
    for (let i = 8; i < 15; i += 1) set(dim - 15 + i, 8, i);
    grid[(dim - 8) * dim + 8] = 1;
  };

  let bestGrid: Uint8Array | null = null;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = new Uint8Array(modules);
    for (let r = 0; r < dim; r += 1) {
      for (let c = 0; c < dim; c += 1) {
        const idx = r * dim + c;
        if (isFunction[idx] === 0 && qrMaskBit(mask, r, c)) {
          candidate[idx] = (candidate[idx] ?? 0) ^ 1;
        }
      }
    }
    writeFormat(candidate, mask);
    let penalty = 0;
    let darkCount = 0;
    for (let r = 0; r < dim; r += 1) {
      let runLen = 1;
      let prev = candidate[r * dim] ?? 0;
      darkCount += prev;
      for (let c = 1; c < dim; c += 1) {
        const cur = candidate[r * dim + c] ?? 0;
        darkCount += cur;
        if (cur === prev) {
          runLen += 1;
          if (runLen === 5) penalty += 3;
          else if (runLen > 5) penalty += 1;
        } else {
          prev = cur;
          runLen = 1;
        }
      }
    }
    for (let c = 0; c < dim; c += 1) {
      let runLen = 1;
      let prev = candidate[c] ?? 0;
      for (let r = 1; r < dim; r += 1) {
        const cur = candidate[r * dim + c] ?? 0;
        if (cur === prev) {
          runLen += 1;
          if (runLen === 5) penalty += 3;
          else if (runLen > 5) penalty += 1;
        } else {
          prev = cur;
          runLen = 1;
        }
      }
    }
    for (let r = 0; r < dim - 1; r += 1) {
      for (let c = 0; c < dim - 1; c += 1) {
        const v = candidate[r * dim + c] ?? 0;
        if (
          v === (candidate[r * dim + c + 1] ?? 0) &&
          v === (candidate[(r + 1) * dim + c] ?? 0) &&
          v === (candidate[(r + 1) * dim + c + 1] ?? 0)
        ) {
          penalty += 3;
        }
      }
    }
    const balance = Math.floor(Math.abs(darkCount * 20 - dim * dim * 10) / (dim * dim));
    penalty += balance * 10;
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestGrid = candidate;
    }
  }

  if (!bestGrid) return null;
  let path = "";
  for (let row = 0; row < dim; row += 1) {
    for (let col = 0; col < dim; col += 1) {
      if ((bestGrid[row * dim + col] ?? 0) !== 0) {
        path += `M${col + QR_QUIET_ZONE} ${row + QR_QUIET_ZONE}h1v1h-1z`;
      }
    }
  }
  return { size: dim + QR_QUIET_ZONE * 2, path };
}

function InviteQrCode({ value, label }: { value: string; label: string }) {
  const qr = useMemo(() => encodeQrSvgPath(value), [value]);
  if (!qr) return null;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} className="items-center px-4 py-5">
      <View className="overflow-hidden rounded-2xl bg-white p-2">
        <Svg width={QR_SIZE} height={QR_SIZE} viewBox={`0 0 ${qr.size} ${qr.size}`}>
          <Rect width={qr.size} height={qr.size} fill="#ffffff" />
          <Path d={qr.path} fill="#000000" />
        </Svg>
      </View>
    </View>
  );
}

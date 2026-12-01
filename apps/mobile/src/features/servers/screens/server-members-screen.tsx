import { router, useLocalSearchParams } from "expo-router";
import { Typography } from "heroui-native";
import { useState } from "react";
import { HeaderAddAction } from "@/features/servers/components/header-add-action";
import { SERVER_ROLE_LABEL_KEYS } from "@/features/servers/model/server-role";
import { useServerMembers } from "@/features/servers/model/use-server-members";
import { memberRoleNames, useServerRoles } from "@/features/servers/model/use-server-roles";
import {
  SettingsContent,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "@/features/settings/components/settings-content";
import { ProfileAvatar } from "@/shared/components/profile-avatar";
import { SheetFormField } from "@/shared/components/sheet-form-field";
import { useText } from "@/shared/lib/text";

/**
 * Server sheet > Members: the people of the server and the email invitations that wait for an
 * answer. An owner or admin opens a person to manage them, and invites people with the header "+".
 */
export function ServerMembersScreen() {
  const { t } = useText();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const { server, canManage, members, invites, activeMembers, pendingInvites, memberLimit, refresh } =
    useServerMembers(serverId);
  const roles = useServerRoles(serverId);
  const [search, setSearch] = useState("");
  if (!server)
    return (
      <SettingsContent>
        <SettingsNote>{t("mobile.server.unavailable")}</SettingsNote>
      </SettingsContent>
    );
  const invited = pendingInvites?.filter((invite) => invite.email) ?? [];
  const totalCount = (activeMembers?.length ?? 0) + invited.length;
  const query = search.trim().toLocaleLowerCase();

  const memberRows = (activeMembers ?? []).map((member) => {
    const name = member.name || member.email;
    const self = member.membershipId === server.membershipId;
    // Roles apply only to a member: an owner or admin can use all agents.
    const customRoles = member.role === "member" ? memberRoleNames(roles.list, member.membershipId) : [];
    const roleLabel = customRoles.length > 0 ? customRoles.join(" · ") : t(SERVER_ROLE_LABEL_KEYS[member.role]);
    const haystack = [name, member.email, member.role, roleLabel, ...customRoles].join(" ").toLocaleLowerCase();
    return { member, name, self, roleLabel, haystack };
  });

  const filteredMembers = query ? memberRows.filter((row) => row.haystack.includes(query)) : memberRows;
  const invitedLabel = t("mobile.server.members.invited");
  const filteredInvites = query
    ? invited.filter((invite) => `${invite.email ?? ""} ${invitedLabel}`.toLocaleLowerCase().includes(query))
    : invited;

  const label = (role: string) => (
    <Typography.Paragraph className="text-grouped-secondary">{role}</Typography.Paragraph>
  );
  return (
    <SettingsContent>
      {canManage ? (
        <HeaderAddAction
          label={t("mobile.server.members.invitePeople")}
          onPress={() => router.push({ pathname: "/server-settings/invite", params: { serverId } })}
        />
      ) : null}
      {totalCount > 0 ? (
        <SheetFormField
          label={t("common.search")}
          hideLabel
          placeholder={t("common.search")}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          value={search}
          onChangeText={setSearch}
        />
      ) : null}
      <SettingsSection
        title={
          activeMembers
            ? t("mobile.server.members.limitCount", { count: activeMembers.length, limit: memberLimit })
            : undefined
        }
        footer={
          members.isError
            ? t("mobile.server.members.loadFailed")
            : invites.isError
              ? t("mobile.server.members.invitationsLoadFailed")
              : undefined
        }
      >
        {members.isPending && !members.isError ? (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("mobile.server.members.loading")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
        {filteredMembers.map(({ member, name, self, roleLabel }) => (
          <SettingsRow
            key={member.membershipId}
            disclosure={false}
            leading={<ProfileAvatar neutral name={name} size={36} />}
            trailing={label(roleLabel)}
            accessibilityLabel={t("mobile.server.members.rowLabel", { name, role: roleLabel })}
            onPress={() =>
              router.push({
                pathname: "/server-settings/member",
                params: { serverId, membershipId: member.membershipId },
              })
            }
          >
            <Typography.Paragraph numberOfLines={1}>
              {self ? t("mobile.server.members.you", { name }) : name}
            </Typography.Paragraph>
          </SettingsRow>
        ))}
        {filteredInvites.map((invite) => (
          <SettingsRow
            key={invite.inviteId}
            disclosure={false}
            leading={<ProfileAvatar neutral name={invite.email ?? ""} size={36} />}
            trailing={label(invitedLabel)}
            accessibilityLabel={t("mobile.server.members.rowLabel", {
              name: invite.email ?? "",
              role: invitedLabel,
            })}
            onPress={() =>
              router.push({ pathname: "/server-settings/member", params: { serverId, inviteId: invite.inviteId } })
            }
          >
            <Typography.Paragraph numberOfLines={1}>{invite.email}</Typography.Paragraph>
          </SettingsRow>
        ))}
        {members.isSuccess && totalCount === 0 ? (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("mobile.server.members.empty")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
        {members.isSuccess &&
        totalCount > 0 &&
        query !== "" &&
        filteredMembers.length === 0 &&
        filteredInvites.length === 0 ? (
          <SettingsRow disclosure={false}>
            <Typography.Paragraph className="text-grouped-secondary">
              {t("workspace.search.noPeople")}
            </Typography.Paragraph>
          </SettingsRow>
        ) : null}
        {members.isError || invites.isError ? (
          <SettingsRow disclosure={false} disabled={members.isFetching || invites.isFetching} onPress={refresh}>
            <Typography.Paragraph className="text-accent">{t("mobile.server.members.retry")}</Typography.Paragraph>
          </SettingsRow>
        ) : null}
      </SettingsSection>
    </SettingsContent>
  );
}

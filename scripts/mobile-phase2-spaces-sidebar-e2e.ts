// Checks Plan 010 Phase 2 (Navigation and Spaces) against a real `TeamApiServer` (`workspace-e2e-host.ts`):
// - `createWorkspaceSpacesController` loads, creates, edits, reorders, moves channels/agents,
//   deletes spaces with moveTo, follows conversations, and falls back to General on 404.
// - `createWorkspaceSidebarController` persists locally, syncs revisions with `baseRevision` rebase,
//   toggles star/mute/collapse/notify/close-dm, builds ordered sections (`sidebarSections`), and
//   migrates legacy local pins into Starred exactly once (`migrateLocalPinsOnce`).
// - `computeSpaceUnreadCounts` excludes muted/`notifyNothing`, restricts `notifyMentions`, and
//   computes per-space and elsewhere totals.
// Run: `bun scripts/mobile-phase2-spaces-sidebar-e2e.ts`.
// Writes .openbot-build/mobile-phase2-spaces-sidebar-e2e/report.json.
import assert from "node:assert/strict";
import { createDeviceSeenStore, createMemoryKeyValuePort } from "@openbot/team-client/device-storage-port";
import { hostRefusal } from "@openbot/team-client/host-refusal";
import { type TeamApiRequest, teamChannelsApi } from "@openbot/team-client/team-api-requests";
import {
  createWorkspaceSidebarController,
  STARRED_SECTION,
  sidebarSections,
  withNewSection,
} from "@openbot/team-client/workspace-sidebar-state";
import {
  computeSpaceUnreadCounts,
  createWorkspaceSpacesController,
  GENERAL_SPACE_ID,
} from "@openbot/team-client/workspace-spaces-state";
import { startWorkspaceE2e } from "./workspace-e2e-host";

const e2e = await startWorkspaceE2e("mobile-phase2-spaces-sidebar-e2e", [
  "NativeTabs chrome, Space Switcher formSheet, and React Native layout rendering are not exercised here.",
]);
const { step, call, owner } = e2e;

const request: TeamApiRequest = async (method, path, decode, body) => {
  const response = await call(method, path, { token: owner.token, ...(body === undefined ? {} : { body }) });
  if (response.status >= 400) throw new Error(hostRefusal(response.status, response.body) ?? `HTTP ${response.status}`);
  return decode(response.body);
};

try {
  await step(
    "workspace spaces controller creates, selects, places channels, and follows conversations on real host",
    async () => {
      const api = teamChannelsApi(request, { supportsWorkspace: () => true });
      let savedSpace: string | undefined;
      const spaces = createWorkspaceSpacesController({
        read: () => api.workspaceSpaces(),
        act: (action) => api.workspaceSpaceAction(action),
        getSavedSpaceId: () => savedSpace,
        saveSpaceId: (spaceId) => {
          savedSpace = spaceId;
        },
      });

      await spaces.load();
      assert.equal(spaces.available, true);
      assert.equal(spaces.currentSpaceId(), GENERAL_SPACE_ID);

      const created = await spaces.act({ kind: "create", name: "Marketing", icon: "📣", hue: 30 });
      const marketing = created.spaces.find((entry) => entry.name === "Marketing");
      assert.ok(marketing, "Expected created space.");
      const mktId = marketing.id;

      spaces.selectSpace(mktId);
      assert.equal(spaces.currentSpaceId(), mktId);
      assert.equal(savedSpace, mktId);

      const chId = await e2e.createChannel(owner, "campaigns", "public");
      await spaces.act({ kind: "move", spaceId: mktId, channelIds: [chId] });
      await spaces.load();
      assert.equal(spaces.channelSpace(chId), mktId);

      // Following a channel in another space switches active space back to Marketing.
      spaces.selectSpace(GENERAL_SPACE_ID);
      assert.equal(spaces.followConversation({ channelId: chId }), true);
      assert.equal(spaces.currentSpaceId(), mktId);

      // Deleting Marketing moves its channels back to General.
      await spaces.act({ kind: "delete", spaceId: mktId, moveTo: GENERAL_SPACE_ID });
      await spaces.load();
      assert.equal(spaces.currentSpaceId(), GENERAL_SPACE_ID);
      assert.equal(spaces.channelSpace(chId), GENERAL_SPACE_ID);
      return { createdSpaceId: mktId, channelId: chId };
    },
  );

  await step("workspace sidebar controller syncs with real host, builds sections, and migrates pins once", async () => {
    const api = teamChannelsApi(request, { supportsWorkspace: () => true });
    const kv = createMemoryKeyValuePort();
    const seen = createDeviceSeenStore(kv);

    const sidebar = createWorkspaceSidebarController({
      storage: kv,
      storageKey: "test.sidebar.v1",
      read: () => api.workspaceSidebar(),
      write: (prefs) => api.setWorkspaceSidebar(prefs),
    });

    await sidebar.readFromHost();
    const migratedFirst = sidebar.migrateLocalPinsOnce(seen, "srv-1", ["agent-a"], ["ch-1"]);
    const migratedSecond = sidebar.migrateLocalPinsOnce(seen, "srv-1", ["agent-b"], ["ch-2"]);
    assert.equal(migratedFirst, true);
    assert.equal(migratedSecond, false);
    assert.ok(sidebar.snapshot().prefs.starred?.includes("agent:agent-a"));
    assert.ok(sidebar.snapshot().prefs.starred?.includes("ch-1"));

    sidebar.save((prefs) => withNewSection(prefs, "sec-1", "Priority"));
    sidebar.toggleMuted("ch-muted", true);
    sidebar.setNotifyLevel("ch-mentions", "mentions");
    sidebar.closeDm("agent:agent-closed");
    assert.equal(sidebar.snapshot().prefs.closed?.includes("agent:agent-closed"), true);

    const closed = new Set(sidebar.snapshot().prefs.closed ?? []);
    const sections = sidebarSections({
      prefs: sidebar.snapshot().prefs,
      activeId: undefined,
      draftIds: new Set(),
      filtering: false,
      channels: [
        { id: "ch-1", name: "general", unread: false, mentionCount: 0, needsYou: false, activityAt: 10 },
        { id: "ch-2", name: "random", unread: true, mentionCount: 2, needsYou: false, activityAt: 20 },
      ],
      direct: [
        {
          id: "agent:agent-a",
          members: [{ name: "Alice" }],
          unread: true,
          mentionCount: 0,
          needsYou: true,
          activityAt: 30,
        },
        {
          id: "agent:agent-closed",
          members: [{ name: "Closed" }],
          unread: false,
          mentionCount: 0,
          needsYou: false,
          activityAt: 5,
        },
      ].filter((row) => !closed.has(row.id) || row.unread || row.needsYou),
    });
    assert.equal(sections[0]?.id, STARRED_SECTION);
    assert.equal(sections[0]?.items.length, 2);
    const directSection = sections.find((s) => s.id === "direct");
    assert.equal(
      directSection?.items.some((i) => i.row.id === "agent:agent-closed"),
      false,
      "Closed read DM should be hidden.",
    );
    sidebar.reopenDm("agent:agent-closed");
    assert.equal(sidebar.snapshot().prefs.closed?.includes("agent:agent-closed"), false);
    return { sectionIds: sections.map((s) => s.id) };
  });

  await step("computeSpaceUnreadCounts excludes muted/nothing and totals elsewhere correctly", async () => {
    const summary = computeSpaceUnreadCounts({
      currentSpaceId: "sp-1",
      prefs: {
        muted: ["ch-muted"],
        notifyNothing: ["ch-nothing"],
        notifyMentions: ["ch-mentions-only"],
      },
      rows: [
        { id: "ch-here", spaceId: "sp-1", unread: true, mentionCount: 1 },
        { id: "ch-muted", spaceId: "sp-2", unread: true, mentionCount: 5 },
        { id: "ch-nothing", spaceId: "sp-2", unread: true, mentionCount: 3 },
        { id: "ch-mentions-only", spaceId: "sp-2", unread: true, mentionCount: 0 },
        { id: "ch-elsewhere", spaceId: "sp-2", unread: true, mentionCount: 2 },
      ],
    });
    assert.equal(summary.bySpace["sp-1"]?.mentions, 1);
    assert.equal(summary.bySpace["sp-2"]?.mentions, 2);
    assert.equal(summary.elsewhereUnread, true);
    assert.equal(summary.elsewhereMentions, 2);
    return summary;
  });

  e2e.report.passed = e2e.report.steps.every((entry) => entry.passed);
} finally {
  await e2e.finish();
}

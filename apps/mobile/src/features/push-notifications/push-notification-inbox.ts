import { pushNotificationKeys } from "@openbot/team-client/push-notification-seal";
import { Directory, File, Paths } from "expo-file-system";
import { liveActivityHostKeys } from "@/features/live-activity/model/live-activity-keys";
import { APP_GROUP } from "@/shared/lib/app-identity";
import { isAndroid } from "@/shared/lib/platform";
import {
  openPushInboxEntries,
  type PushInboxRecord,
  type PushNotificationPreview,
  parsePushInboxRecord,
} from "./push-notification-inbox-model";

const INBOX_FOLDER = "push-notification-inbox";

function inboxDirectory(): Directory | null {
  if (isAndroid) return null;
  const container = Paths.appleSharedContainers[APP_GROUP];
  return container ? new Directory(container, INBOX_FOLDER) : null;
}

export function drainPushNotificationInbox(secret: Uint8Array): PushNotificationPreview[] {
  const directory = inboxDirectory();
  if (!directory?.exists) return [];
  const records: PushInboxRecord[] = [];
  for (const entry of directory.list()) {
    if (!(entry instanceof File) || !entry.name.endsWith(".json")) continue;
    try {
      const record = parsePushInboxRecord(entry.textSync());
      if (record) records.push(record);
    } catch {
      // Ignore unreadable or partially written inbox records; the file is deleted below.
    }
    try {
      entry.delete();
    } catch {
      // Best-effort cleanup; the extension prunes old files on subsequent pushes.
    }
  }
  if (!records.length) return [];
  return openPushInboxEntries(records, (serverId) =>
    pushNotificationKeys(liveActivityHostKeys(secret, serverId).secret),
  );
}

export function clearPushNotificationInbox(): void {
  const directory = inboxDirectory();
  if (!directory?.exists) return;
  try {
    directory.delete();
  } catch {
    // Best-effort cleanup when clearing the inbox directory.
  }
}

export function removePushNotificationInboxForServer(serverId: string): void {
  const directory = inboxDirectory();
  if (!directory?.exists) return;
  for (const entry of directory.list()) {
    if (!(entry instanceof File) || !entry.name.endsWith(".json")) continue;
    try {
      const record = parsePushInboxRecord(entry.textSync());
      if (record?.serverId === serverId) entry.delete();
    } catch {
      // Ignore unreadable files while scanning for a removed server.
    }
  }
}

export function retainPushNotificationInboxServers(ids: readonly string[]): void {
  const kept = new Set(ids);
  const directory = inboxDirectory();
  if (!directory?.exists) return;
  for (const entry of directory.list()) {
    if (!(entry instanceof File) || !entry.name.endsWith(".json")) continue;
    try {
      const record = parsePushInboxRecord(entry.textSync());
      if (!record || !kept.has(record.serverId)) entry.delete();
    } catch {
      // Ignore unreadable files while pruning removed servers.
    }
  }
}

import {
  decodeDashboardSnapshot,
  decodeMachineAlertSettings,
  decodeMachineMetrics,
  decodeStorageDisk,
  type MachineAlertSettings,
  type OpenBotDesktopApi,
} from "@openbot/contracts/ipc";
import { DASHBOARD_CAPABILITY, DASHBOARD_ROUTES } from "@openbot/contracts/team-protocol/dashboard-v1";
import {
  MACHINE_RESOURCES_CAPABILITY,
  MACHINE_RESOURCES_ROUTES,
} from "@openbot/contracts/team-protocol/machine-resources-v1";
import { STORAGE_DISK_CAPABILITY, STORAGE_DISK_ROUTES } from "@openbot/contracts/team-protocol/storage-disk-v1";
import { decodeTeamProtocolV2Json } from "@openbot/contracts/team-protocol/v2";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { currentText } from "@openbot/ui/text";
import type { FilesPort } from "../files/files-port";
import type { SidebarCardsPort } from "../sidebar/sidebar-port";

export function webMachineCalls(
  request: (serverId: string) => TeamApiRequest,
  hasCapability: (capability: string) => boolean,
): SidebarCardsPort & {
  storage: Pick<OpenBotDesktopApi["storage"], "getDashboard" | "changeDashboard">;
  hostAdmin: NonNullable<FilesPort["hostAdmin"]>;
} {
  async function alerts(serverId: string, settings?: MachineAlertSettings) {
    if (!hasCapability(MACHINE_RESOURCES_CAPABILITY))
      throw new Error(currentText().t("error.team.machineResourcesUnsupported"));
    if (!settings) return request(serverId)("POST", MACHINE_RESOURCES_ROUTES.alerts, decodeMachineAlertSettings, {});
    const { diskPercent, memoryPercent, cpuPercent, responsibleMemberId } = settings;
    return request(serverId)("POST", MACHINE_RESOURCES_ROUTES.updateAlerts, decodeMachineAlertSettings, {
      diskPercent,
      memoryPercent,
      cpuPercent,
      responsibleMemberId,
    });
  }
  return {
    storage: {
      getDisk: async (serverId) =>
        hasCapability(STORAGE_DISK_CAPABILITY)
          ? request(serverId)("POST", STORAGE_DISK_ROUTES.disk, decodeStorageDisk, {})
          : null,
      getMachineMetrics: async (serverId) =>
        hasCapability(MACHINE_RESOURCES_CAPABILITY)
          ? request(serverId)("POST", MACHINE_RESOURCES_ROUTES.metrics, decodeMachineMetrics, {})
          : null,
      getDashboard: async (serverId) =>
        hasCapability(DASHBOARD_CAPABILITY)
          ? request(serverId)("POST", DASHBOARD_ROUTES.read, decodeDashboardSnapshot, {})
          : null,
      changeDashboard: async (action, serverId) => {
        if (!hasCapability(DASHBOARD_CAPABILITY)) throw new Error(currentText().t("error.team.dashboardUnsupported"));
        return request(serverId)(
          "POST",
          DASHBOARD_ROUTES.actions,
          decodeDashboardSnapshot,
          decodeTeamProtocolV2Json(action),
        );
      },
    },
    hostAdmin: {
      getMachineAlerts: (serverId) => alerts(serverId),
      setMachineAlerts: (settings, serverId) => alerts(serverId, settings),
    },
  };
}

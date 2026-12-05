import type { DashboardCard } from "@openbot/contracts/ipc";
import { DashboardView } from "@openbot/ui/features/dashboard/DashboardView";
import type { DashboardPort } from "./dashboard-port";
import { createDashboardStore } from "./dashboard-store";

export function DashboardScreen(props: {
  serverId: string;
  port: () => DashboardPort;
  agentName: (agentId: string) => string | undefined;
  onAskUpdate: (card: DashboardCard) => void;
  onOpenWindow?: (() => void) | undefined;
}) {
  const store = createDashboardStore(() => props.serverId, props.port);
  return (
    <div class="dashboard-window-page">
      <DashboardView
        cards={store.cards()}
        loaded={store.ready()}
        agentName={props.agentName}
        onMove={(cardId, beforeCardId) => store.change({ type: "move", cardId, beforeCardId })}
        onResize={(cardId, cols, rows) => store.change({ type: "resize", cardId, cols, rows })}
        onRemove={(cardId) => store.change({ type: "remove", cardId })}
        onAskUpdate={props.onAskUpdate}
        onOpenWindow={props.onOpenWindow}
      />
    </div>
  );
}

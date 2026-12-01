import { ConnectedScreen } from "@/features/agents/screens/connected-screen";
import { useIsForkHost, useMobileWorkspaceSelector } from "@/features/workspace/context/mobile-workspace-context";
import { WorkspaceChatTabScreen } from "@/features/workspace/screens/workspace-chat-tab-screen";

export default function ChatTabRoute() {
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  const forkHost = useIsForkHost(activeServer.id);
  return forkHost ? <WorkspaceChatTabScreen /> : <ConnectedScreen />;
}

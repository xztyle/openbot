import { ConnectedScreen } from "@/features/agents/screens/connected-screen";
import { useServerSpaces } from "@/features/workspace/components/use-workspace-spaces";
import {
  useMobileWorkspaceReader,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { WorkspaceChatTabScreen } from "@/features/workspace/screens/workspace-chat-tab-screen";

export default function ChatTabRoute() {
  const workspace = useMobileWorkspaceReader();
  const activeServer = useMobileWorkspaceSelector((current) => current.activeServer);
  // Subscribe to spaces state so this route re-evaluates `isForkHost` as soon as server capabilities load.
  useServerSpaces(activeServer.id);
  const forkHost = workspace().isForkHost(activeServer.id);
  return forkHost ? <WorkspaceChatTabScreen /> : <ConnectedScreen />;
}

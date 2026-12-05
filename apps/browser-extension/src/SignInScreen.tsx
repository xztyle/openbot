import type { CentralAuthState } from "@openbot/contracts/ipc";
import { AccountLogin } from "@openbot/ui/features/account/AccountLogin";

interface SignInScreenProps {
  login: CentralAuthState;
  onRetry: () => Promise<void>;
  onRequestEmailCode: (email: string) => Promise<void>;
  onVerifyEmailCode: (challengeId: string, code: string) => Promise<void>;
  onReset: () => Promise<void>;
}

const variant = import.meta.env.DEV ? "dev" : "production";

export function SignInScreen(props: SignInScreenProps) {
  return (
    <div class="ext-login">
      <AccountLogin
        variant={variant}
        state={props.login}
        onRetry={props.onRetry}
        onRequestEmailCode={props.onRequestEmailCode}
        onVerifyEmailCode={props.onVerifyEmailCode}
        onReset={props.onReset}
      />
    </div>
  );
}

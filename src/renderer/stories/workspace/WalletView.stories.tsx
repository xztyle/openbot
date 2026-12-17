import { WalletView } from "@openbot/ui/features/wallet/WalletView";
import { createSignal } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import {
  ACTIVITY,
  ACTIVITY_EMPTY,
  AGENT_NAMES,
  PORTFOLIO,
  PORTFOLIO_EMPTY,
  PORTFOLIO_SOLANA,
  WALLETS,
} from "./wallet-fixtures";
import { LIGHT, PHONE, PHONE_VIEWPORTS, StoryFrame } from "./workspace-story";

const meta = {
  title: "Workspace/WalletView",
  component: WalletView,
  parameters: { layout: "fullscreen", ...PHONE_VIEWPORTS },
} satisfies Meta<typeof WalletView>;
export default meta;
type Story = StoryObj<typeof meta>;

const base = {
  wallets: WALLETS,
  walletId: "wallet-general",
  onWalletChange: fn(),
  portfolio: PORTFOLIO,
  activity: ACTIVITY,
  agentName: (id: string) => AGENT_NAMES[id] ?? id,
  onRefresh: fn(),
  onOpenSettings: fn(),
  onBack: fn(),
} satisfies Story["args"];

function Frame(props: { args: Story["args"] }) {
  const [walletId, setWalletId] = createSignal(props.args?.walletId ?? "wallet-general");
  const solana = () => walletId() === "wallet-sol";
  return (
    <StoryFrame>
      <WalletView
        {...base}
        {...props.args}
        walletId={walletId()}
        onWalletChange={setWalletId}
        portfolio={solana() ? PORTFOLIO_SOLANA : (props.args?.portfolio ?? PORTFOLIO)}
        activity={solana() ? ACTIVITY_EMPTY : (props.args?.activity ?? ACTIVITY)}
      />
    </StoryFrame>
  );
}

const render: Story["render"] = (args) => <Frame args={args} />;

export const Dark: Story = { args: base, render };
export const Light: Story = { ...LIGHT, args: base, render };
export const Phone: Story = { ...PHONE, args: base, render };

/** A wallet with no money and no history: the coins show at zero and the lists explain themselves. */
export const Empty: Story = {
  args: { ...base, portfolio: PORTFOLIO_EMPTY, activity: ACTIVITY_EMPTY },
  render,
};

/** The first read runs. */
export const Loading: Story = { args: { ...base, portfolio: null, activity: null, loading: true }, render };

/** The host did not answer. */
export const Failed: Story = {
  args: { ...base, portfolio: null, activity: null, error: "The host did not answer." },
  render,
};

/** A network did not answer: its balances are left out and the view says so. */
export const OneNetworkDown: Story = {
  args: {
    ...base,
    portfolio: {
      ...PORTFOLIO,
      assets: PORTFOLIO.assets.filter((asset) => asset.networkId !== "arbitrum"),
      failed: [{ networkId: "arbitrum", error: "The balance could not be read now. Try again later." }],
    },
  },
  render,
};

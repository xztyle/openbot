import type { SecretOverview } from "@openbot/contracts/ipc";
import { SecretsVault } from "@openbot/ui/features/secrets/SecretsVault";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { LIGHT, StoryFrame } from "./workspace-story";

const OVERVIEW: SecretOverview = {
  secrets: [],
  trash: [],
  requests: [],
  cardsReady: true,
  cards: [
    {
      id: "c1",
      label: "Company card",
      nameOnCard: "Alejandro Cruz",
      brand: "visa",
      last4: "4242",
      expMonth: 8,
      expYear: 2029,
    },
    {
      id: "c2",
      label: "Ads budget",
      nameOnCard: "Alejandro Cruz",
      brand: "mastercard",
      last4: "1881",
      expMonth: 3,
      expYear: 2028,
      spaceId: "uo",
    },
  ],
};

const view = (width: string, overview: SecretOverview) => () => (
  <StoryFrame width={width}>
    <SecretsVault
      overview={overview}
      agents={[]}
      spaces={[
        { id: "uo", name: "Online University" },
        { id: "ms", name: "Market Sniper" },
      ]}
      owner
      call={fn(async () => ({ kind: "done" as const }))}
      copyValue={async () => undefined}
      refresh={() => undefined}
    />
  </StoryFrame>
);

const meta = {
  title: "Workspace/Vault cards",
  component: SecretsVault,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SecretsVault>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Under Keys and passwords: the cards, each with the space it belongs to, and Add a card. */
export const Dark: Story = { render: view("720px", OVERVIEW) };
export const Light: Story = { ...LIGHT, render: view("720px", OVERVIEW) };
export const Phone: Story = { render: view("390px", OVERVIEW) };
export const Unavailable: Story = { render: view("390px", { ...OVERVIEW, cards: [], cardsReady: false }) };

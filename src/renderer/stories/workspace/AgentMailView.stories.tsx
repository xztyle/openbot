import { AgentMailView } from "@openbot/ui/features/mail/AgentMailView";
import { createSignal } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { LIST, LIST_EMPTY, MAILBOXES, openThread } from "./mail-fixtures";
import { LIGHT, PHONE, PHONE_VIEWPORTS, StoryFrame } from "./workspace-story";

const meta = {
  title: "Workspace/AgentMailView",
  component: AgentMailView,
  parameters: { layout: "fullscreen", ...PHONE_VIEWPORTS },
} satisfies Meta<typeof AgentMailView>;
export default meta;
type Story = StoryObj<typeof meta>;

const base = {
  mailboxes: MAILBOXES,
  mailboxId: "mb-office",
  onMailboxChange: fn(),
  query: "",
  onQueryChange: fn(),
  list: LIST,
  threadId: null,
  onThreadChange: fn(),
  open: null,
  onRefresh: fn(),
  onOpenAgent: fn(),
  onBack: fn(),
} satisfies Story["args"];

function Frame(props: { args: Story["args"] }) {
  const [threadId, setThreadId] = createSignal<string | null>(props.args?.threadId ?? null);
  const [query, setQuery] = createSignal(props.args?.query ?? "");
  return (
    <StoryFrame>
      <AgentMailView
        {...base}
        {...props.args}
        query={query()}
        onQueryChange={setQuery}
        threadId={threadId()}
        onThreadChange={setThreadId}
        open={threadId() ? openThread(threadId() ?? "") : null}
      />
    </StoryFrame>
  );
}

const render: Story["render"] = (args) => <Frame args={args} />;

export const Dark: Story = { args: { ...base, threadId: "mt_invoice" }, render };
export const Light: Story = { ...LIGHT, args: { ...base, threadId: "mt_invoice" }, render };
export const Phone: Story = { ...PHONE, args: base, render };
export const PhoneThread: Story = { ...PHONE, args: { ...base, threadId: "mt_invoice" }, render };
/** A received mail that Cloudflare could not confirm, with attachments and a cut text. */
export const Forged: Story = { args: { ...base, threadId: "mt_forged" }, render };
/** A thread whose older messages were not kept. */
export const OlderDropped: Story = { args: { ...base, threadId: "mt_demo" }, render };
export const NoMessages: Story = { args: { ...base, threadId: "mt_old" }, render };
export const Empty: Story = { args: { ...base, list: LIST_EMPTY }, render };
export const NoMatch: Story = { args: { ...base, list: LIST_EMPTY, query: "invoice" }, render };
export const Loading: Story = { args: { ...base, list: null, loading: true }, render };
export const Failed: Story = { args: { ...base, list: null, error: "The host did not answer." }, render };

import type {
  AgentMailReadList,
  AgentMailReadMailbox,
  AgentMailReadMessage,
  AgentMailReadOpen,
  AgentMailReadThread,
} from "@openbot/contracts/team-protocol/agent-mail-read-v1";
import { NOW } from "./workspace-fixtures";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const MAILBOXES = [
  { id: "mb-office", address: "office@delynith.com", agentId: "agent-office", agentName: "Office Manager" },
  { id: "mb-sales", address: "ventas@aprendivo.com", agentId: "agent-sales", agentName: "Sales" },
] as const;

const mailbox = (index: 0 | 1): AgentMailReadMailbox => ({ ...MAILBOXES[index], spaceId: "space-main" });

export const THREADS: AgentMailReadThread[] = [
  {
    id: "mt_invoice",
    peer: "billing@cloudhost.example",
    subject: "Your invoice for November is ready",
    snippet: "Hello, your invoice #4821 for 129.00 USD is attached. Pay by 30 November to avoid a late fee.",
    lastAt: NOW - 25 * MINUTE,
    lastDirection: "in",
    messages: 2,
    olderDropped: false,
  },
  {
    id: "mt_demo",
    peer: "Marta Ruiz <marta@pastelesmarta.example>",
    subject: "Re: Pedido de 40 tartas para el sábado",
    snippet: "Perfecto, gracias. Confirmamos la entrega a las 10:00 en la dirección de siempre.",
    lastAt: NOW - 3 * HOUR,
    lastDirection: "out",
    messages: 3,
    olderDropped: true,
  },
  {
    id: "mt_forged",
    peer: "security@bank-login.example",
    subject: "Urgent: confirm your account today",
    snippet: "We noticed unusual activity. Click the link below and enter your password to keep your account open.",
    lastAt: NOW - 1 * DAY,
    lastDirection: "in",
    messages: 1,
    olderDropped: false,
  },
  {
    id: "mt_old",
    peer: "ana@clientelarga.example",
    subject: "",
    snippet: "",
    lastAt: NOW - 9 * DAY,
    lastDirection: "none",
    messages: 0,
    olderDropped: true,
  },
];

const EMPTY_THREAD: AgentMailReadThread = {
  id: "mt_none",
  peer: "",
  subject: "",
  snippet: "",
  lastAt: 0,
  lastDirection: "none",
  messages: 0,
  olderDropped: false,
};

export const LIST: AgentMailReadList = { mailbox: mailbox(0), total: THREADS.length, threads: THREADS };
export const LIST_EMPTY: AgentMailReadList = { mailbox: mailbox(0), total: 0, threads: [] };

const invoice: AgentMailReadMessage[] = [
  {
    direction: "in",
    from: "CloudHost Billing <billing@cloudhost.example>",
    to: "office@delynith.com",
    subject: "Your invoice for November is ready",
    at: NOW - 2 * HOUR,
    text: 'Hello,\n\nYour invoice #4821 for 129.00 USD is ready. You can read it at https://billing.cloudhost.example/invoices/4821?token=0f8a4d5e6c7b8a9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f.\n\nPay by 30 November to avoid a late fee.\n\n<img src="https://tracker.example/pixel.gif"> <b>This is not bold</b>\n\nThanks,\nCloudHost',
    truncated: false,
    senderUnconfirmed: false,
    attachments: [{ name: "invoice-4821.pdf", size: 48_211 }],
  },
  {
    direction: "out",
    from: "office@delynith.com",
    to: "billing@cloudhost.example",
    subject: "Re: Your invoice for November is ready",
    at: NOW - 25 * MINUTE,
    text: "Hi,\n\nThanks. The owner approves the payment. Please send the receipt to this address when it clears.\n\nOffice at Delynith",
    truncated: false,
    senderUnconfirmed: false,
    attachments: [],
  },
];

const forged: AgentMailReadMessage[] = [
  {
    direction: "in",
    from: "Security <security@bank-login.example>",
    to: "office@delynith.com",
    subject: "Urgent: confirm your account today",
    at: NOW - 1 * DAY,
    text: "We noticed unusual activity. Click the link below and enter your password to keep your account open:\n\nhttp://bank-login.example/verify",
    truncated: true,
    senderUnconfirmed: true,
    attachments: [
      { name: "form.html", size: 2_100 },
      {
        name: "a-very-long-attachment-name-for-the-quarterly-report-of-the-whole-company-final-v3.xlsx",
        size: 912_000,
      },
    ],
  },
];

const demo: AgentMailReadMessage[] = [
  {
    direction: "in",
    from: "Marta Ruiz <marta@pastelesmarta.example>",
    to: "office@delynith.com",
    subject: "Pedido de 40 tartas para el sábado",
    at: NOW - 5 * HOUR,
    text: "Hola, quería confirmar el pedido de 40 tartas para el sábado.\n¿Podéis entregarlas a las 10:00?",
    truncated: false,
    senderUnconfirmed: false,
    attachments: [],
  },
  {
    direction: "out",
    from: "office@delynith.com",
    to: "marta@pastelesmarta.example",
    subject: "Re: Pedido de 40 tartas para el sábado",
    at: NOW - 4 * HOUR,
    text: "Hola Marta, sí, las entregamos a las 10:00. ¿Nos confirmas la dirección?",
    truncated: false,
    senderUnconfirmed: false,
    attachments: [],
  },
  {
    direction: "in",
    from: "Marta Ruiz <marta@pastelesmarta.example>",
    to: "office@delynith.com",
    subject: "Re: Pedido de 40 tartas para el sábado",
    at: NOW - 3 * HOUR,
    text: "Perfecto, gracias. Confirmamos la entrega a las 10:00 en la dirección de siempre.",
    truncated: false,
    senderUnconfirmed: false,
    attachments: [],
  },
];

const byId = new Map<string, AgentMailReadMessage[]>([
  ["mt_invoice", invoice],
  ["mt_forged", forged],
  ["mt_demo", demo],
  ["mt_old", []],
]);

export function openThread(id: string): AgentMailReadOpen {
  const thread = THREADS.find((item) => item.id === id) ?? THREADS.at(0);
  return { mailbox: mailbox(0), thread: thread ?? LIST.threads[0] ?? EMPTY_THREAD, messageList: byId.get(id) ?? [] };
}

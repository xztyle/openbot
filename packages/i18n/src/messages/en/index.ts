import type { MessageCatalog } from "../../message";
import { messages as account } from "./account";
import { messages as agent } from "./agent";
import { messages as agentMail } from "./agentMail";
import { messages as agentSettings } from "./agentSettings";
import { messages as agentTemplate } from "./agentTemplate";
import { messages as app } from "./app";
import { messages as attachment } from "./attachment";
import { messages as backups } from "./backups";
import { messages as billing } from "./billing";
import { messages as browser } from "./browser";
import { messages as channel } from "./channel";
import { messages as chart } from "./chart";
import { messages as chat } from "./chat";
import { messages as composer } from "./composer";
import { messages as computerUse } from "./computerUse";
import { messages as connector } from "./connector";
import { messages as conversation } from "./conversation";
import { messages as customProvider } from "./customProvider";
import { messages as dashboard } from "./dashboard";
import { messages as diagram } from "./diagram";
import { messages as dialog } from "./dialog";
import { messages as efficiency } from "./efficiency";
import { messages as email } from "./email";
import { messages as extension } from "./extension";
import { messages as files } from "./files";
import { messages as handsFree } from "./handsFree";
import { messages as importAgent } from "./import";
import { messages as insight } from "./insight";
import { messages as island } from "./island";
import { messages as marketplace } from "./marketplace";
import { messages as mcp } from "./mcp";
import { messages as memory } from "./memory";
import { messages as menu } from "./menu";
import { messages as messaging } from "./messaging";
import { messages as notification } from "./notification";
import { messages as onboarding } from "./onboarding";
import { messages as plugin } from "./plugin";
import { messages as portfolio } from "./portfolio";
import { messages as preview } from "./preview";
import { messages as prompt } from "./prompt";
import { messages as provider } from "./provider";
import { messages as queue } from "./queue";
import { messages as remoteDesktop } from "./remoteDesktop";
import { messages as routine } from "./routine";
import { messages as secrets } from "./secrets";
import { messages as server } from "./server";
import { messages as settings } from "./settings";
import { shared } from "./shared";
import { messages as sharedTable } from "./sharedTable";
import { messages as sidebar } from "./sidebar";
import { messages as sitePage } from "./sitePage";
import { messages as skill } from "./skill";
import { source } from "./source";
import { messages as startup } from "./startup";
import { messages as storageHygiene } from "./storageHygiene";
import { messages as team } from "./team";
import { messages as trust } from "./trust";
import { messages as uiBlock } from "./uiBlock";
import { messages as update } from "./update";
import { messages as usage } from "./usage";
import { messages as vault } from "./vault";
import { messages as wallets } from "./wallets";
import { messages as webClient } from "./webClient";
import { messages as window } from "./window";
import { messages as workflow } from "./workflow";
import { messages as workspace } from "./workspace";

/**
 * The English source catalog. It is the key list every translation must satisfy and the text a
 * translation falls back to, so a string is written here first and translated second.
 *
 * Keys are `area.thing`, and the area is the surface a reader would go looking in. Each area is one
 * module; `defineMessages` makes every key in it start with the module's prefix. Nothing here is a
 * protocol value: provider identifiers, analytics event names, log lines and agent prompts stay in
 * English in the code that owns them. See docs/i18n.md.
 *
 * This is the desktop catalog: shared keys, source text, and every desktop area.
 */
export const en = {
  ...shared,
  ...source,
  ...menu,
  ...notification,
  ...dialog,
  ...startup,
  ...window,
  ...settings,
  ...backups,
  ...billing,
  ...provider,
  ...app,
  ...composer,
  ...attachment,
  ...chat,
  ...queue,
  ...prompt,
  ...conversation,
  ...agentSettings,
  ...routine,
  ...memory,
  ...skill,
  ...sharedTable,
  ...preview,
  ...browser,
  ...marketplace,
  ...plugin,
  ...customProvider,
  ...dashboard,
  ...email,
  ...update,
  ...server,
  ...team,
  ...remoteDesktop,
  ...mcp,
  ...messaging,
  ...webClient,
  ...extension,
  ...account,
  ...onboarding,
  ...usage,
  ...sidebar,
  ...channel,
  ...chart,
  ...diagram,
  ...workflow,
  ...agent,
  ...agentTemplate,
  ...importAgent,
  ...insight,
  ...files,
  ...island,
  ...computerUse,
  ...connector,
  ...secrets,
  ...vault,
  ...handsFree,
  ...uiBlock,
  ...sitePage,
  ...workspace,
  ...efficiency,
  ...portfolio,
  ...storageHygiene,
  ...trust,
  ...wallets,
  ...agentMail,
} as const satisfies MessageCatalog;

export type AppMessages = typeof en;

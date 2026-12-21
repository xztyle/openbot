import type { MessageCatalog } from "../../message";
import { messages as agentMail } from "./agentMail";
import { messages as agentSettings } from "./agentSettings";
import { messages as backups } from "./backups";
import { messages as billing } from "./billing";
import { messages as connector } from "./connector";
import { messages as efficiency } from "./efficiency";
import { messages as files } from "./files";
import { messages as handsFree } from "./handsFree";
import { messages as insight } from "./insight";
import { messages as mcp } from "./mcp";
import { messages as mobileAgent } from "./mobile/agent";
import { messages as mobileApp } from "./mobile/app";
import { messages as mobileAppLock } from "./mobile/appLock";
import { messages as mobileAuth } from "./mobile/auth";
import { messages as mobileBrowser } from "./mobile/browser";
import { messages as mobileChannel } from "./mobile/channel";
import { messages as mobileChat } from "./mobile/chat";
import { messages as mobileLink } from "./mobile/link";
import { messages as mobileLiveActivity } from "./mobile/liveActivity";
import { messages as mobileMarketplace } from "./mobile/marketplace";
import { messages as mobileOnboarding } from "./mobile/onboarding";
import { messages as mobileSearch } from "./mobile/search";
import { messages as mobileServer } from "./mobile/server";
import { messages as mobileSettings } from "./mobile/settings";
import { messages as mobileShare } from "./mobile/share";
import { messages as mobileShared } from "./mobile/shared";
import { messages as mobileWorkspace } from "./mobile/workspace";
import { messages as portfolio } from "./portfolio";
import { messages as provider } from "./provider";
import { messages as secrets } from "./secrets";
import { shared } from "./shared";
import { source } from "./source";
import { messages as storageHygiene } from "./storageHygiene";
import { messages as trust } from "./trust";
import { messages as uiBlock } from "./uiBlock";
import { messages as vault } from "./vault";
import { messages as wallets } from "./wallets";
import { messages as workflow } from "./workflow";
import { messages as workspace } from "./workspace";

/** The mobile catalog: shared keys, source text, and the mobile areas only. */
export const enMobile = {
  ...shared,
  ...source,
  ...agentSettings,
  ...backups,
  ...billing,
  ...connector,
  ...efficiency,
  ...files,
  ...insight,
  ...mcp,
  ...portfolio,
  ...provider,
  ...secrets,
  ...storageHygiene,
  ...trust,
  ...wallets,
  ...agentMail,
  ...uiBlock,
  ...vault,
  ...handsFree,
  ...workflow,
  ...workspace,
  ...mobileApp,
  ...mobileAppLock,
  ...mobileChat,
  ...mobileBrowser,
  ...mobileSearch,
  ...mobileAgent,
  ...mobileChannel,
  ...mobileAuth,
  ...mobileServer,
  ...mobileSettings,
  ...mobileLink,
  ...mobileLiveActivity,
  ...mobileMarketplace,
  ...mobileOnboarding,
  ...mobileWorkspace,
  ...mobileShare,
  ...mobileShared,
} as const satisfies MessageCatalog;

export type AppMobileMessages = typeof enMobile;

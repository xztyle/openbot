// Unified, framework-free provider administration client for a joined host.
//
// Supports `providers-v1` through `providers-v8`, `provider-accounts-v1`, `provider-account-pool-v1`,
// `provider-account-relay-v1`, `provider-usage-reset-v1`, `claude-api-key-v1`, `sign-in-relay-v1`,
// `provider-host-sign-in-v1`, and `acp-registry-v1`.

import {
  type AccountUsage,
  type AcpRegistryEntry,
  type AcpRegistryInstallation,
  type AcpRegistryInstallInput,
  type AcpRegistryOperation,
  type AgentProviderId,
  type AgentStatus,
  agentProviderDescriptor,
  type ConnectProviderAccountInput,
  type CustomAgentResult,
  type CustomProviderResult,
  type CustomProviderSummary,
  type DeleteCustomProviderInput,
  decodeRegistryEntries,
  decodeRegistryInstallations,
  decodeRegistryInstallResult,
  decodeRegistryOperations,
  type HostProviderAccounts,
  isAgentStatus,
  type ManagedProviderId,
  type ProviderApiKeyState,
  type ProviderCodeLoginStart,
  type ProviderHostSignInStatus,
  type ProviderRuntimeSnapshot,
  type ProviderUsageResetOutcome,
  type ProviderUsageResets,
  type RemoveProviderAccountInput,
  type RenameProviderAccountInput,
  type ResetProviderUsageInput,
  type SaveCustomProviderInput,
  type SetAgentProviderAccountInput,
  type SetProviderAccountPoolInput,
  type SetProviderApiKeyInput,
  type SignInRelayStatus,
  type SubmitProviderCodeLoginInput,
} from "@openbot/contracts/ipc";
import { isOneOf } from "@openbot/contracts/runtime-values";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { ACP_REGISTRY_CAPABILITY, ACP_REGISTRY_ROUTES } from "@openbot/contracts/team-protocol/acp-registry-v1";
import { CLAUDE_API_KEY_CAPABILITY } from "@openbot/contracts/team-protocol/claude-api-key-v1";
import { PROVIDER_ACCOUNT_POOL_CAPABILITY } from "@openbot/contracts/team-protocol/provider-account-pool-v1";
import {
  PROVIDER_ACCOUNT_RELAY_CAPABILITY,
  PROVIDER_ACCOUNT_RELAY_PROVIDERS,
} from "@openbot/contracts/team-protocol/provider-account-relay-v1";
import { PROVIDER_ACCOUNTS_CAPABILITY } from "@openbot/contracts/team-protocol/provider-accounts-v1";
import { PROVIDER_SIGN_IN_RELAY_V2_CAPABILITY } from "@openbot/contracts/team-protocol/provider-sign-in-relay-v2";
import { providerSignInRelay } from "@openbot/contracts/team-protocol/provider-sign-in-relays";
import { PROVIDER_USAGE_RESET_CAPABILITY } from "@openbot/contracts/team-protocol/provider-usage-reset-v1";
import {
  PROVIDERS_ADMIN_CODE_SIGN_IN_PROVIDERS,
  PROVIDERS_ADMIN_ROUTES,
} from "@openbot/contracts/team-protocol/providers-v1";
import {
  PROVIDERS_RUNTIMES_V2_CAPABILITY,
  PROVIDERS_RUNTIMES_V2_ROUTES,
} from "@openbot/contracts/team-protocol/providers-v2";
import {
  PROVIDERS_SIGN_IN_V3_CAPABILITY,
  PROVIDERS_SIGN_IN_V3_PROVIDERS,
  PROVIDERS_SIGN_IN_V3_ROUTES,
} from "@openbot/contracts/team-protocol/providers-v3";
import {
  PROVIDERS_V4_CAPABILITY,
  PROVIDERS_V4_ROUTES,
  PROVIDERS_V4_RUNTIME_PROVIDERS,
  PROVIDERS_V4_SIGN_IN_PROVIDERS,
} from "@openbot/contracts/team-protocol/providers-v4";
import {
  PROVIDERS_V5_CAPABILITY,
  PROVIDERS_V5_ROUTES,
  PROVIDERS_V5_RUNTIME_PROVIDERS,
} from "@openbot/contracts/team-protocol/providers-v5";
import { PROVIDERS_V8_CAPABILITY, PROVIDERS_V8_ROUTES } from "@openbot/contracts/team-protocol/providers-v8";
import { SIGN_IN_RELAY_CAPABILITY } from "@openbot/contracts/team-protocol/sign-in-relay-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { runTeamEffect } from "./effect-boundary";
import {
  cancelProviderAccountSignIn,
  cancelProviderCodeLogin,
  cancelProviderHostSignIn,
  cancelProviderRuntime,
  cancelProviderSignInRelay,
  checkProviderRuntimeUpdates,
  clearProviderApiKey,
  completeSignInRelay,
  deleteCustomProvider,
  downloadProviderRuntime,
  getProviderApiKeyState,
  getProviderRuntimes,
  listCustomProviders,
  listProviderAccountsWithPools,
  type ProviderCodeLoginRoutes,
  type ProviderKeyRoutes,
  type ProviderRuntimeRoutes,
  providerAccountSignInStatus,
  providerAccountUsage,
  providerHostSignInStatus,
  providerUsageResets,
  removeProviderAccount,
  renameProviderAccount,
  resetProviderUsage,
  saveCustomProvider,
  setAgentProviderAccount,
  setProviderAccountPool,
  setProviderApiKey,
  signInRelayStatus,
  startProviderAccountSignIn,
  startProviderAccountSignInRelay,
  startProviderCodeLogin,
  startProviderHostSignIn,
  startProviderSignInRelay,
  submitProviderCodeLogin,
  type TeamAdminRequestError,
} from "./team-admin-requests";
import type { TeamApiRequest } from "./team-api-requests";

const V1_RUNTIME_PROVIDERS = ["codex", "claude", "grok", "opencode"] as const;
const V2_RUNTIME_PROVIDERS = [...V1_RUNTIME_PROVIDERS, "antigravity"] as const;

const acceptEmpty = (): void => {};

function decodeAgentStatus(value: unknown): AgentStatus {
  if (!isAgentStatus(value)) throw new Error(sourceText("error.remote.invalidData"));
  return value;
}

function runAdmin<A>(operation: Effect.Effect<A, TeamAdminRequestError>): Promise<A> {
  return runTeamEffect(operation.pipe(Effect.mapError((error) => error.cause)));
}

/** Selects the newest provider runtime route set the host advertises (`providers-v1`..`providers-v8`). */
export function providerRuntimeRoutes(hasCapability: (capability: string) => boolean): ProviderRuntimeRoutes {
  if (hasCapability(PROVIDERS_V8_CAPABILITY)) return PROVIDERS_V8_ROUTES;
  if (hasCapability(PROVIDERS_V5_CAPABILITY)) return PROVIDERS_V5_ROUTES;
  if (hasCapability(PROVIDERS_V4_CAPABILITY)) return PROVIDERS_V4_ROUTES;
  if (hasCapability(PROVIDERS_RUNTIMES_V2_CAPABILITY)) return PROVIDERS_RUNTIMES_V2_ROUTES;
  return PROVIDERS_ADMIN_ROUTES;
}

/** Selects the newest provider code sign-in route set the host advertises (`providers-v1`..`providers-v8`). */
export function providerCodeLoginRoutes(hasCapability: (capability: string) => boolean): ProviderCodeLoginRoutes {
  if (hasCapability(PROVIDERS_V8_CAPABILITY)) return PROVIDERS_V8_ROUTES;
  if (hasCapability(PROVIDERS_V4_CAPABILITY)) return PROVIDERS_V4_ROUTES;
  if (hasCapability(PROVIDERS_SIGN_IN_V3_CAPABILITY)) return PROVIDERS_SIGN_IN_V3_ROUTES;
  return PROVIDERS_ADMIN_ROUTES;
}

/** Selects the newest provider API key route set the host advertises (`providers-v1`, `providers-v5`, `providers-v8`). */
export function providerKeyRoutes(hasCapability: (capability: string) => boolean): ProviderKeyRoutes {
  if (hasCapability(PROVIDERS_V8_CAPABILITY)) return PROVIDERS_V8_ROUTES;
  if (hasCapability(PROVIDERS_V5_CAPABILITY)) return PROVIDERS_V5_ROUTES;
  return PROVIDERS_ADMIN_ROUTES;
}

/** The providers whose managed runtimes are supported on hosts before `providers-v8` open provider ids. */
export function providerRuntimeIds(hasCapability: (capability: string) => boolean): readonly ManagedProviderId[] {
  if (hasCapability(PROVIDERS_V5_CAPABILITY)) return PROVIDERS_V5_RUNTIME_PROVIDERS;
  if (hasCapability(PROVIDERS_V4_CAPABILITY)) return PROVIDERS_V4_RUNTIME_PROVIDERS;
  if (hasCapability(PROVIDERS_RUNTIMES_V2_CAPABILITY)) return V2_RUNTIME_PROVIDERS;
  return V1_RUNTIME_PROVIDERS;
}

/** The providers supported by the host's code sign-in routes (`providers-v1`, `providers-v3`, `providers-v4`). */
export function providerCodeSignInProviders(
  hasCapability: (capability: string) => boolean,
): readonly AgentProviderId[] {
  if (hasCapability(PROVIDERS_V4_CAPABILITY)) {
    const paste = hasCapability(PROVIDERS_SIGN_IN_V3_CAPABILITY);
    return PROVIDERS_V4_SIGN_IN_PROVIDERS.filter(
      (provider) => paste || agentProviderDescriptor(provider).localCodeSignIn !== "paste",
    );
  }
  if (hasCapability(PROVIDERS_SIGN_IN_V3_CAPABILITY)) return PROVIDERS_SIGN_IN_V3_PROVIDERS;
  return PROVIDERS_ADMIN_CODE_SIGN_IN_PROVIDERS;
}

/** Whether the host can store and read an API key for `provider`. */
export function providerSupportsApiKey(
  provider: AgentProviderId,
  hasCapability: (capability: string) => boolean,
): boolean {
  if (provider === "opencode") return true;
  if (provider === "claude") return hasCapability(CLAUDE_API_KEY_CAPABILITY);
  return (
    (hasCapability(PROVIDERS_V8_CAPABILITY) || hasCapability(PROVIDERS_V5_CAPABILITY)) &&
    (provider === "muse" || provider === "antigravity")
  );
}

/** The `acp-registry-v1` calls of one host. */
export interface HostAcpRegistryCalls {
  search(query: string): Promise<AcpRegistryEntry[]>;
  installed(): Promise<AcpRegistryInstallation[]>;
  status(): Promise<AcpRegistryOperation[]>;
  install(input: AcpRegistryInstallInput): Promise<CustomAgentResult>;
  cancel(registryId: string): Promise<void>;
  remove(registryId: string): Promise<void>;
}

export function hostAcpRegistryCalls(request: () => TeamApiRequest): HostAcpRegistryCalls {
  return {
    search: (query) => request()("POST", ACP_REGISTRY_ROUTES.search, decodeRegistryEntries, { query }),
    installed: () => request()("POST", ACP_REGISTRY_ROUTES.installed, decodeRegistryInstallations, {}),
    status: () => request()("POST", ACP_REGISTRY_ROUTES.status, decodeRegistryOperations, {}),
    install: ({ registryId, customAgentId, name, distribution }) =>
      request()("POST", ACP_REGISTRY_ROUTES.install, decodeRegistryInstallResult, {
        registryId,
        customAgentId,
        ...(name === undefined ? {} : { name }),
        ...(distribution === undefined ? {} : { distribution }),
      }),
    cancel: (registryId) => request()("POST", ACP_REGISTRY_ROUTES.cancel, acceptEmpty, { registryId }),
    remove: (registryId) => request()("POST", ACP_REGISTRY_ROUTES.remove, acceptEmpty, { registryId }),
  };
}

export interface HostProviderAdminCapabilities {
  accounts(): boolean;
  accountPools(): boolean;
  accountRelay(): boolean;
  signInRelay(): boolean;
  usageReset(): boolean;
  claudeApiKey(): boolean;
  acpRegistry(): boolean;
}

/** Unified, framework-free provider administration calls for one host. */
export interface HostProviderAdmin {
  capabilities: HostProviderAdminCapabilities;
  readStatus(): Promise<AgentStatus>;
  startCodeLogin(provider: AgentProviderId): Promise<ProviderCodeLoginStart>;
  submitCodeLogin(input: SubmitProviderCodeLoginInput): Promise<AgentStatus>;
  cancelCodeLogin(provider: AgentProviderId): Promise<AgentStatus>;
  startHostSignIn(provider: AgentProviderId): Promise<void>;
  hostSignInStatus(provider: AgentProviderId): Promise<ProviderHostSignInStatus>;
  cancelHostSignIn(provider: AgentProviderId): Promise<AgentStatus>;
  startSignInRelay(provider: AgentProviderId): Promise<{ flowId: string }>;
  startAccountSignInRelay(input: ConnectProviderAccountInput): Promise<{ flowId: string }>;
  signInRelayStatus(flowId: string): Promise<SignInRelayStatus>;
  completeSignInRelay(flowId: string, query: string): Promise<SignInRelayStatus>;
  cancelSignInRelay(flowId: string): Promise<AgentStatus>;
  getApiKeyState(provider: AgentProviderId): Promise<ProviderApiKeyState>;
  setApiKey(input: SetProviderApiKeyInput): Promise<AgentStatus>;
  clearApiKey(provider: AgentProviderId): Promise<AgentStatus>;
  getRuntimes(): Promise<ProviderRuntimeSnapshot>;
  downloadRuntime(provider: ManagedProviderId): Promise<ProviderRuntimeSnapshot>;
  cancelRuntime(provider: ManagedProviderId): Promise<ProviderRuntimeSnapshot>;
  checkRuntimeUpdates(): Promise<ProviderRuntimeSnapshot>;
  listCustomProviders(): Promise<CustomProviderSummary[]>;
  saveCustomProvider(input: SaveCustomProviderInput): Promise<CustomProviderResult>;
  deleteCustomProvider(input: DeleteCustomProviderInput): Promise<CustomProviderResult>;
  accounts(): Promise<HostProviderAccounts>;
  accountUsage(): Promise<AccountUsage>;
  startAccountSignIn(input: ConnectProviderAccountInput): Promise<void>;
  accountSignInStatus(provider: AgentProviderId): Promise<ProviderHostSignInStatus>;
  cancelAccountSignIn(provider: AgentProviderId): Promise<void>;
  renameAccount(input: RenameProviderAccountInput): Promise<void>;
  removeAccount(input: RemoveProviderAccountInput): Promise<void>;
  setAccountPool(input: SetProviderAccountPoolInput): Promise<void>;
  setAgentProviderAccount(input: SetAgentProviderAccountInput): Promise<void>;
  usageResets(provider: AgentProviderId): Promise<ProviderUsageResets[]>;
  resetUsage(input: ResetProviderUsageInput): Promise<ProviderUsageResetOutcome>;
  acpRegistry: HostAcpRegistryCalls;
}

/**
 * Builds a unified provider administration client that picks the newest route set advertised by
 * `hasCapability` on every call and sends requests through `request()`.
 */
export function createHostProviderAdmin(
  request: () => TeamApiRequest,
  hasCapability: (capability: string) => boolean,
): HostProviderAdmin {
  const runtimeRoutes = () => providerRuntimeRoutes(hasCapability);
  const signInRoutes = () => providerCodeLoginRoutes(hasCapability);
  const keyRoutes = () => providerKeyRoutes(hasCapability);
  const acpRegistry = hostAcpRegistryCalls(request);

  return {
    capabilities: {
      accounts: () => hasCapability(PROVIDER_ACCOUNTS_CAPABILITY),
      accountPools: () => hasCapability(PROVIDER_ACCOUNT_POOL_CAPABILITY),
      accountRelay: () => hasCapability(PROVIDER_ACCOUNT_RELAY_CAPABILITY),
      signInRelay: () => hasCapability(SIGN_IN_RELAY_CAPABILITY) || hasCapability(PROVIDER_SIGN_IN_RELAY_V2_CAPABILITY),
      usageReset: () => hasCapability(PROVIDER_USAGE_RESET_CAPABILITY),
      claudeApiKey: () => hasCapability(CLAUDE_API_KEY_CAPABILITY),
      acpRegistry: () => hasCapability(ACP_REGISTRY_CAPABILITY),
    },
    readStatus: () => request()("GET", TEAM_API_ROUTES.agents.status, decodeAgentStatus),
    startCodeLogin: (provider) => runAdmin(startProviderCodeLogin(request(), provider, signInRoutes())),
    submitCodeLogin: (input) => {
      const routes = signInRoutes();
      return runAdmin(
        submitProviderCodeLogin(
          request(),
          input,
          routes === PROVIDERS_V8_ROUTES || routes === PROVIDERS_V4_ROUTES ? routes : PROVIDERS_SIGN_IN_V3_ROUTES,
        ),
      );
    },
    cancelCodeLogin: (provider) => runAdmin(cancelProviderCodeLogin(request(), provider, signInRoutes())),
    startHostSignIn: (provider) => runAdmin(startProviderHostSignIn(request(), provider)),
    hostSignInStatus: (provider) => runAdmin(providerHostSignInStatus(request(), provider)),
    cancelHostSignIn: (provider) => runAdmin(cancelProviderHostSignIn(request(), provider)),
    startSignInRelay: async (provider) => {
      const match = providerSignInRelay(provider, hasCapability);
      if (!match) throw new Error(sourceText("error.team.providersUnsupported"));
      return runAdmin(startProviderSignInRelay(request(), match.relay, match.provider));
    },
    startAccountSignInRelay: async ({ provider, accountId }) => {
      if (!isOneOf(PROVIDER_ACCOUNT_RELAY_PROVIDERS, provider))
        throw new Error(sourceText("error.team.providersUnsupported"));
      return runAdmin(startProviderAccountSignInRelay(request(), { provider, accountId }));
    },
    signInRelayStatus: (flowId) => runAdmin(signInRelayStatus(request(), flowId)),
    completeSignInRelay: (flowId, query) => runAdmin(completeSignInRelay(request(), flowId, query)),
    cancelSignInRelay: (flowId) => runAdmin(cancelProviderSignInRelay(request(), flowId)),
    getApiKeyState: (provider) => runAdmin(getProviderApiKeyState(request(), provider, keyRoutes())),
    setApiKey: (input) => runAdmin(setProviderApiKey(request(), input, keyRoutes())),
    clearApiKey: (provider) => runAdmin(clearProviderApiKey(request(), provider, keyRoutes())),
    getRuntimes: () => runAdmin(getProviderRuntimes(request(), runtimeRoutes())),
    downloadRuntime: (provider) => runAdmin(downloadProviderRuntime(request(), provider, runtimeRoutes())),
    cancelRuntime: (provider) => runAdmin(cancelProviderRuntime(request(), provider, runtimeRoutes())),
    checkRuntimeUpdates: () => runAdmin(checkProviderRuntimeUpdates(request(), runtimeRoutes())),
    listCustomProviders: () => runAdmin(listCustomProviders(request())),
    saveCustomProvider: (input) => runAdmin(saveCustomProvider(request(), input)),
    deleteCustomProvider: (input) => runAdmin(deleteCustomProvider(request(), input)),
    accounts: () => runAdmin(listProviderAccountsWithPools(request(), hasCapability(PROVIDER_ACCOUNT_POOL_CAPABILITY))),
    accountUsage: () => runAdmin(providerAccountUsage(request())),
    startAccountSignIn: (input) => runAdmin(startProviderAccountSignIn(request(), input)),
    accountSignInStatus: (provider) => runAdmin(providerAccountSignInStatus(request(), provider)),
    cancelAccountSignIn: (provider) => runAdmin(cancelProviderAccountSignIn(request(), provider)),
    renameAccount: (input) => runAdmin(renameProviderAccount(request(), input)),
    removeAccount: (input) => runAdmin(removeProviderAccount(request(), input)),
    setAccountPool: (input) => runAdmin(setProviderAccountPool(request(), input)),
    setAgentProviderAccount: (input) => runAdmin(setAgentProviderAccount(request(), input)),
    usageResets: (provider) => runAdmin(providerUsageResets(request(), provider)),
    resetUsage: (input) => runAdmin(resetProviderUsage(request(), input)),
    acpRegistry,
  };
}

import * as Application from "expo-application";
import * as Device from "expo-device";
import { File, Paths } from "expo-file-system";
import { AppState } from "react-native";
import {
  formatSupportLogEntry,
  parseSupportLog,
  type SupportLogEntry,
  type SupportLogLevel,
  serializeSupportLog,
  supportLog,
  supportLogValue,
  withRequestLog,
} from "./support-log";

const CACHE_FILE = "support-log-v1.json";
// Periodic and background writes run asynchronously off the JS thread. Only fatal crashes write synchronously.
const PERSIST_DELAY_MS = 60_000;
let installed = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
// The file holds the earlier launch until its entries are in the log, so no write may replace it first.
let restored = false;
let restorePromise: Promise<void> | null = null;
let writeDirty = false;
let writeLoopActive = false;
let lastPersistedSnapshot: readonly SupportLogEntry[] | null = null;

/** Reads the earlier launch synchronously. Reserved for fatal crash persistence. */
function restoreNowSync(): void {
  if (restored) return;
  restored = true;
  try {
    const file = new File(Paths.cache, CACHE_FILE);
    if (file.exists) supportLog.restore(parseSupportLog(file.textSync()));
  } catch {
    // A cache file that cannot be read starts a new log.
  }
}

/** Reads the earlier launch asynchronously once, without blocking the JS thread. */
function restoreAsync(): Promise<void> {
  if (restored) return Promise.resolve();
  restorePromise ??= (async () => {
    try {
      const file = new File(Paths.cache, CACHE_FILE);
      if (!file.exists) {
        restored = true;
        return;
      }
      const value = await file.text();
      if (restored) return;
      restored = true;
      if (value) supportLog.restore(parseSupportLog(value));
    } catch {
      restored = true;
    }
  })();
  return restorePromise;
}

/** Reads the earlier launch after the first screen so parsing does not delay startup. */
function restoreWhenIdle(): void {
  const start = () => {
    void restoreAsync();
  };
  if (typeof requestIdleCallback === "function") requestIdleCallback(start);
  else setTimeout(start, 0);
}

async function runPersistLoop(): Promise<void> {
  try {
    await restoreAsync();
    while (writeDirty) {
      writeDirty = false;
      const entries = supportLog.entries();
      if (entries === lastPersistedSnapshot) continue;
      const payload = serializeSupportLog(entries);
      const tmp = new File(Paths.cache, `${CACHE_FILE}.tmp`);
      const target = new File(Paths.cache, CACHE_FILE);
      await tmp.write(payload);
      await tmp.move(target, { overwrite: true });
      lastPersistedSnapshot = entries;
      if (persistTimer !== null && supportLog.entries() === lastPersistedSnapshot) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
    }
  } catch {
    // The log on the screen and the saved file still work without the cache copy.
  } finally {
    writeLoopActive = false;
    if (writeDirty) void persistAsync();
  }
}

function persistAsync(): Promise<void> {
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = null;
  writeDirty = true;
  if (writeLoopActive) return Promise.resolve();
  writeLoopActive = true;
  return runPersistLoop();
}

/** Synchronous flush reserved exclusively for fatal crash handling. */
function persistSync(): void {
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = null;
  writeDirty = false;
  restoreNowSync();
  try {
    const entries = supportLog.entries();
    new File(Paths.cache, CACHE_FILE).writeSync(serializeSupportLog(entries));
    lastPersistedSnapshot = entries;
  } catch {
    // The log on the screen and the saved file still work without the cache copy.
  }
}

function schedulePersist(): void {
  if (supportLog.entries() === lastPersistedSnapshot) return;
  persistTimer ??= setTimeout(() => {
    persistTimer = null;
    void persistAsync();
  }, PERSIST_DELAY_MS);
}

function appVersion(): string {
  const version = Application.nativeApplicationVersion ?? "development";
  return Application.nativeBuildVersion ? `${version} (${Application.nativeBuildVersion})` : version;
}

/** Such as `iOS 27.0, iPhone 16 Plus (iPhone17,4)`. The identifier names the exact hardware. */
function systemName(): string {
  const { modelName, modelId } = Device;
  const model =
    modelName && modelId && modelName !== modelId ? `${modelName} (${modelId})` : (modelName ?? modelId ?? "unknown");
  return `${Device.osName ?? "unknown"} ${Device.osVersion ?? ""}, ${model}`;
}

/** The text of the file the user saves: a short header, then one line for each entry. */
export function supportLogFileText(): string {
  const entries = supportLog.entries();
  return [
    "Atelier support log",
    `Saved: ${new Date().toISOString()}`,
    `App: ${appVersion()}`,
    `System: ${systemName()}`,
    `Entries: ${entries.length}`,
    "",
    ...entries.map(formatSupportLogEntry),
    "",
  ].join("\n");
}

export function clearSupportLog(): void {
  // The cleared entries of the earlier launch must not come back with a later read.
  restored = true;
  supportLog.clear();
  void persistAsync();
}

function captureConsole(): void {
  let capturing = false;
  for (const level of ["warn", "error"] as const satisfies readonly SupportLogLevel[]) {
    const original = console[level];
    console[level] = (...values: unknown[]) => {
      if (!capturing) {
        capturing = true;
        try {
          supportLog.add(level, "console", values.map(supportLogValue).join(" "));
        } finally {
          capturing = false;
        }
      }
      original(...values);
    };
  }
}

function captureErrors(): void {
  const previous = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    supportLog.add("error", "app", `${isFatal ? "Fatal error" : "Uncaught error"}: ${supportLogValue(error)}`);
    // A fatal error ends the app before the delayed async write can complete.
    if (isFatal) persistSync();
    previous(error, isFatal);
  });
}

/** Libraries and other code call the global `fetch`. */
function captureFetch(): void {
  const original = globalThis.fetch;
  const fetchWithLog = withRequestLog((input: RequestInfo | URL, init?: RequestInit) => original(input, init));
  // The type declares `fetch` as a function, so it cannot be assigned. React Native defines the
  // global as a configurable property.
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    enumerable: true,
    writable: true,
    value: fetchWithLog,
  });
}

/**
 * Starts the log once, before the app renders, so start-up errors are in it too. The entries of the
 * earlier launch come after the first screen, before the entries of this launch.
 */
export function installSupportLog(): void {
  if (installed) return;
  installed = true;
  restoreWhenIdle();
  supportLog.subscribePersist(schedulePersist);
  supportLog.add("info", "app", `Started Atelier ${appVersion()} on ${systemName()}`);
  captureConsole();
  captureErrors();
  captureFetch();
  AppState.addEventListener("change", (state) => {
    supportLog.add("info", "app", `App state: ${state}`);
    // Flush on background; skip transient inactive transitions (control center, biometrics, pre-background).
    if (state === "background") void persistAsync();
  });
}

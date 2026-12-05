import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { DIRECT_TRANSPORT_PROTOCOL } from "@openbot/contracts/team-protocol/direct-transport-v1";
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { NativeModules } from "react-native";
import { supportLog, supportLogValue } from "@/features/support/model/support-log";

export type NativeWebRtcStatus = { available: true } | { available: false; reason: string };

let cachedStatus: NativeWebRtcStatus | null = null;

/**
 * Validates that `bytes` is well-formed UTF-8 per RFC 3629 (rejecting overlong encodings,
 * surrogate code points, truncated sequences, and code points above U+10FFFF).
 */
function assertValidUtf8(bytes: Uint8Array): void {
  let index = 0;
  while (index < bytes.length) {
    const b0 = bytes[index] ?? 0;
    if (b0 <= 0x7f) {
      index += 1;
      continue;
    }
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      const b1 = bytes[index + 1];
      if (b1 === undefined || (b1 & 0xc0) !== 0x80) throw new TypeError("Invalid UTF-8 byte sequence.");
      index += 2;
      continue;
    }
    if (b0 >= 0xe0 && b0 <= 0xef) {
      const b1 = bytes[index + 1];
      const b2 = bytes[index + 2];
      if (b1 === undefined || b2 === undefined || (b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) {
        throw new TypeError("Invalid UTF-8 byte sequence.");
      }
      if (b0 === 0xe0 && b1 < 0xa0) throw new TypeError("Invalid UTF-8 byte sequence.");
      if (b0 === 0xed && b1 >= 0xa0) throw new TypeError("Invalid UTF-8 byte sequence.");
      index += 3;
      continue;
    }
    if (b0 >= 0xf0 && b0 <= 0xf4) {
      const b1 = bytes[index + 1];
      const b2 = bytes[index + 2];
      const b3 = bytes[index + 3];
      if (
        b1 === undefined ||
        b2 === undefined ||
        b3 === undefined ||
        (b1 & 0xc0) !== 0x80 ||
        (b2 & 0xc0) !== 0x80 ||
        (b3 & 0xc0) !== 0x80
      ) {
        throw new TypeError("Invalid UTF-8 byte sequence.");
      }
      if (b0 === 0xf0 && b1 < 0x90) throw new TypeError("Invalid UTF-8 byte sequence.");
      if (b0 === 0xf4 && b1 >= 0x90) throw new TypeError("Invalid UTF-8 byte sequence.");
      index += 4;
      continue;
    }
    throw new TypeError("Invalid UTF-8 byte sequence.");
  }
}

function toUint8Array(input?: ArrayBufferView | ArrayBuffer): Uint8Array {
  if (!input) return new Uint8Array(0);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return new Uint8Array(input);
}

/**
 * `@openbot/team-client/webrtc-framing` decodes framed UTF-8 text with
 * `new TextDecoder("utf-8", { fatal: true })`. Some Hermes/RN builds reject the `fatal` option.
 * When that happens, wrap `TextDecoder` so `{ fatal: true }` validates UTF-8 strictly before decoding.
 */
function ensureFatalUtf8TextDecoder(): void {
  const OriginalTextDecoder = globalThis.TextDecoder;
  if (typeof OriginalTextDecoder !== "function") {
    throw new Error("TextDecoder is not available.");
  }
  try {
    new OriginalTextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(0));
    return;
  } catch {
    // Fall through to install the fatal-capable wrapper.
  }

  class FatalSafeTextDecoder {
    readonly encoding: string;
    readonly fatal: boolean;
    readonly ignoreBOM: boolean;
    readonly #inner: TextDecoder;

    constructor(label = "utf-8", options?: TextDecoderOptions) {
      const normalized = label.toLowerCase();
      if (normalized !== "utf-8" && normalized !== "utf8") {
        throw new RangeError(`Unsupported TextDecoder encoding: ${label}`);
      }
      this.encoding = "utf-8";
      this.fatal = Boolean(options?.fatal);
      this.ignoreBOM = Boolean(options?.ignoreBOM);
      this.#inner = new OriginalTextDecoder("utf-8", { ignoreBOM: this.ignoreBOM });
    }

    decode(input?: ArrayBufferView | ArrayBuffer, options?: TextDecodeOptions): string {
      if (this.fatal) {
        assertValidUtf8(toUint8Array(input));
      }
      return this.#inner.decode(input, options);
    }
  }

  Reflect.set(globalThis, "TextDecoder", FatalSafeTextDecoder);
}

function ensureCryptoGetRandomValues(): void {
  if (typeof globalThis.crypto?.getRandomValues === "function") return;
  const existing = typeof globalThis.crypto === "object" && globalThis.crypto !== null ? globalThis.crypto : {};
  Reflect.set(globalThis, "crypto", {
    ...existing,
    getRandomValues: Crypto.getRandomValues.bind(Crypto),
  });
}

let directWebSocketOrigin: string | null = null;
let directWebSocketPatched = false;

/** Sets the account origin sent as the `Origin` header on direct WebSockets (iOS SocketRocket). */
export function setNativeDirectWebSocketOrigin(origin: string | null): void {
  directWebSocketOrigin = origin;
}

function hasOriginHeader(options: unknown): boolean {
  if (!isDynamicRecord(options) || !isDynamicRecord(options.headers)) return false;
  return Object.keys(options.headers).some((key) => key.toLowerCase() === "origin");
}

function ensureDirectWebSocketOrigin(): void {
  if (directWebSocketPatched) return;
  const BaseWebSocket = globalThis.WebSocket;
  if (typeof BaseWebSocket !== "function") return;

  const PatchedWebSocket = new Proxy(BaseWebSocket, {
    construct(target, args, newTarget) {
      const origin = directWebSocketOrigin;
      const protocols = args[1];
      const options = args[2];
      const isDirect =
        protocols === DIRECT_TRANSPORT_PROTOCOL ||
        (Array.isArray(protocols) && protocols.includes(DIRECT_TRANSPORT_PROTOCOL));
      if (origin && isDirect && !hasOriginHeader(options)) {
        const nextOptions = isDynamicRecord(options)
          ? { ...options, headers: { ...(isDynamicRecord(options.headers) ? options.headers : {}), Origin: origin } }
          : { headers: { Origin: origin } };
        return Reflect.construct(target, [args[0], protocols, nextOptions], newTarget);
      }
      return Reflect.construct(target, args, newTarget);
    },
  });

  Reflect.set(globalThis, "WebSocket", PatchedWebSocket);
  directWebSocketPatched = true;
}

type RtcConfigLike = {
  iceServers?: Array<{
    credential?: string;
    url?: string;
    urls?: string | string[];
    username?: string;
  }>;
  bundlePolicy?: "balanced" | "max-compat" | "max-bundle";
  iceCandidatePoolSize?: number;
  iceTransportPolicy?: "all" | "relay";
  rtcpMuxPolicy?: "negotiate" | "require";
};

/**
 * `react-native-webrtc`'s `RTCPeerConnection` constructor mutates `configuration.iceServers` items
 * in place and `setConfiguration()` does not normalize `urls` to lowercase `string[]`.
 * Clone and normalize `iceServers` in both paths so caller state stays intact and TURN refreshes work.
 */
function cloneRtcConfiguration(configuration?: RtcConfigLike): RtcConfigLike | undefined {
  if (!configuration) return undefined;
  if (!configuration.iceServers) return { ...configuration };
  const iceServers = configuration.iceServers.flatMap((server) => {
    const raw = server.urls ?? server.url;
    if (!raw) return [];
    const urls = (Array.isArray(raw) ? raw : [raw]).map((url) => url.toLowerCase());
    if (urls.length === 0) return [];
    return [
      {
        urls,
        ...(server.username === undefined ? {} : { username: server.username }),
        ...(server.credential === undefined ? {} : { credential: server.credential }),
      },
    ];
  });
  return { ...configuration, iceServers };
}

/**
 * Ensures native WebRTC (`react-native-webrtc`) and the small standard globals required by
 * `@openbot/team-client/remote-peer` are registered on `globalThis`.
 *
 * Returns `{ available: false, reason }` when disabled via `EXPO_PUBLIC_WEBRTC_TRANSPORT=webview`,
 * when the native module is absent (e.g. Expo Go), or when initialization fails, so the caller can
 * fall back automatically to the hidden WebView bridge.
 */
export function ensureNativeWebRtc(): NativeWebRtcStatus {
  if (cachedStatus) return cachedStatus;
  if (process.env.EXPO_PUBLIC_WEBRTC_TRANSPORT === "webview") {
    cachedStatus = { available: false, reason: "disabled-by-flag" };
    return cachedStatus;
  }
  if (!NativeModules.WebRTCModule) {
    cachedStatus = { available: false, reason: "native-module-missing" };
    return cachedStatus;
  }
  try {
    ensureCryptoGetRandomValues();
    ensureFatalUtf8TextDecoder();
    ensureDirectWebSocketOrigin();
    const webrtc: typeof import("react-native-webrtc") = require("react-native-webrtc");
    const BaseRTCPeerConnection = webrtc.RTCPeerConnection;

    class SafeRTCPeerConnection extends BaseRTCPeerConnection {
      constructor(configuration?: ConstructorParameters<typeof BaseRTCPeerConnection>[0]) {
        super(cloneRtcConfiguration(configuration));
      }

      override setConfiguration(configuration: Parameters<typeof BaseRTCPeerConnection.prototype.setConfiguration>[0]) {
        super.setConfiguration(cloneRtcConfiguration(configuration));
      }
    }

    Reflect.set(globalThis, "RTCPeerConnection", SafeRTCPeerConnection);
    Reflect.set(globalThis, "RTCSessionDescription", webrtc.RTCSessionDescription);
    Reflect.set(globalThis, "RTCIceCandidate", webrtc.RTCIceCandidate);
    cachedStatus = { available: true };
  } catch (error) {
    cachedStatus = { available: false, reason: supportLogValue(error) };
  }
  return cachedStatus;
}

const SIGNAL_URL_FOLDER = "openbot-signal-url";
const signalUrlMemory = new Map<string, string>();
let signalUrlWrites: Promise<void> = Promise.resolve();
let signalUrlGeneration = 0;

function signalUrlDirectory(): Directory {
  return new Directory(Paths.cache, SIGNAL_URL_FOLDER);
}

function signalUrlFile(accountScope: string): File {
  return new File(signalUrlDirectory(), encodeURIComponent(accountScope));
}

/**
 * Persistent per-account Signal URL cache backed by app storage (`Paths.cache`), used by both
 * native WebRTC and the WebView fallback so cold starts open the Signal socket while the ticket is
 * being created.
 */
export function createNativeSignalUrlStore(accountScope: string) {
  return {
    read(): string | null {
      const cached = signalUrlMemory.get(accountScope);
      if (cached !== undefined) return cached;
      try {
        const file = signalUrlFile(accountScope);
        if (!file.exists) return null;
        const url = file.textSync().trim();
        if (!url) return null;
        signalUrlMemory.set(accountScope, url);
        return url;
      } catch {
        return null;
      }
    },
    write(url: string): void {
      const trimmed = url.trim();
      if (!trimmed || signalUrlMemory.get(accountScope) === trimmed) return;
      signalUrlMemory.set(accountScope, trimmed);
      const generation = signalUrlGeneration;
      signalUrlWrites = signalUrlWrites.then(async () => {
        if (generation !== signalUrlGeneration) return;
        try {
          const directory = signalUrlDirectory();
          if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
          const target = signalUrlFile(accountScope);
          const temporary = new File(directory, `${encodeURIComponent(accountScope)}.tmp`);
          await temporary.write(trimmed);
          if (generation !== signalUrlGeneration) return;
          await temporary.move(target, { overwrite: true });
        } catch (error) {
          supportLog.add("warn", "connection", `Signal URL cache write failed: ${supportLogValue(error)}`);
        }
      });
    },
  };
}

/** Removes all cached Signal URLs on sign-out. */
export function clearCachedSignalUrls(): void {
  const clearGeneration = ++signalUrlGeneration;
  signalUrlMemory.clear();
  try {
    const directory = signalUrlDirectory();
    if (directory.exists) directory.delete();
  } catch {
    // Non-fatal: cache folder is optional.
  }
  signalUrlWrites = signalUrlWrites.then(() => {
    if (clearGeneration !== signalUrlGeneration) return;
    try {
      const directory = signalUrlDirectory();
      if (directory.exists) directory.delete();
    } catch {
      // Non-fatal: cache folder is optional.
    }
  });
}

const DIRECT_URL_FOLDER = "openbot-direct-url";
const directUrlMemory = new Map<string, Record<string, string>>();
let directUrlWrites: Promise<void> = Promise.resolve();
let directUrlGeneration = 0;

function directUrlDirectory(): Directory {
  return new Directory(Paths.cache, DIRECT_URL_FOLDER);
}

function directUrlFile(accountScope: string): File {
  return new File(directUrlDirectory(), encodeURIComponent(accountScope));
}

function readDirectUrlMap(accountScope: string): Record<string, string> {
  const cached = directUrlMemory.get(accountScope);
  if (cached) return cached;
  const loaded: Record<string, string> = {};
  try {
    const file = directUrlFile(accountScope);
    if (file.exists) {
      const parsed = JSON.parse(file.textSync());
      if (isDynamicRecord(parsed)) {
        for (const [hostId, value] of Object.entries(parsed)) {
          if (isString(value) && value.trim()) loaded[hostId] = value.trim();
        }
      }
    }
  } catch {
    // Ignore corrupt or missing cache; the next ticket answer refreshes it.
  }
  directUrlMemory.set(accountScope, loaded);
  return loaded;
}

/** Reads the cached per-host direct addresses synchronously for the WebView fallback. */
export function readCachedDirectUrls(accountScope: string): Record<string, string> {
  return { ...readDirectUrlMap(accountScope) };
}

/**
 * Persistent per-account, per-host direct WebSocket URL cache backed by app storage (`Paths.cache`),
 * so cold starts open the host's direct socket while the ticket is being created.
 */
export function createNativeDirectUrlStore(accountScope: string) {
  return {
    read(hostId: string): string | null {
      return readDirectUrlMap(accountScope)[hostId] ?? null;
    },
    write(hostId: string, url: string | null): void {
      const map = readDirectUrlMap(accountScope);
      const next = url ? url.trim() : null;
      const current = map[hostId] ?? null;
      if (current === next) return;
      if (next) map[hostId] = next;
      else delete map[hostId];
      const snapshot = JSON.stringify(map);
      const generation = directUrlGeneration;
      directUrlWrites = directUrlWrites.then(async () => {
        if (generation !== directUrlGeneration) return;
        try {
          const directory = directUrlDirectory();
          if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
          const target = directUrlFile(accountScope);
          const temporary = new File(directory, `${encodeURIComponent(accountScope)}.tmp`);
          await temporary.write(snapshot);
          if (generation !== directUrlGeneration) return;
          await temporary.move(target, { overwrite: true });
        } catch (error) {
          supportLog.add("warn", "connection", `Direct URL cache write failed: ${supportLogValue(error)}`);
        }
      });
    },
  };
}

/** Removes all cached direct URLs on sign-out. */
export function clearCachedDirectUrls(): void {
  const clearGeneration = ++directUrlGeneration;
  directUrlMemory.clear();
  try {
    const directory = directUrlDirectory();
    if (directory.exists) directory.delete();
  } catch {
    // Non-fatal: cache folder is optional.
  }
  directUrlWrites = directUrlWrites.then(() => {
    if (clearGeneration !== directUrlGeneration) return;
    try {
      const directory = directUrlDirectory();
      if (directory.exists) directory.delete();
    } catch {
      // Non-fatal: cache folder is optional.
    }
  });
}

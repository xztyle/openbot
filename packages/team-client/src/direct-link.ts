import { isString } from "@openbot/contracts/runtime-values";
import {
  DIRECT_CLOSE,
  DIRECT_TRANSPORT_PROTOCOL,
  type DirectChannel,
  type DirectRefusalCode,
  decodeDirectHandshake,
  decodeDirectPlaintext,
  directFingerprint,
  encodeDirectPlaintext,
} from "@openbot/contracts/team-protocol/direct-transport-v1";
import { createDirectKeyPair, deriveDirectKeys, openDirect, sealDirect } from "./direct-crypto";

/**
 * The client end of the direct transport (`@openbot/contracts/team-protocol/direct-transport-v1`):
 * one WebSocket with the four Team channels in it, encrypted end to end with keys that only the
 * client and the host have. Pure JavaScript cryptography, so the same code runs in a browser, in
 * Electron and in the phone's web view, with or without WebCrypto.
 */

/** Why a direct socket ended. `refused` is an answer of the host; the others are a lost or absent path. */
export interface DirectClose {
  code: number;
  refusal: DirectRefusalCode | null;
}

export interface DirectLink {
  readonly clientFingerprint: string;
  readonly hostFingerprint: string;
  /** Bytes given to the socket that it has not sent yet. */
  readonly bufferedAmount: number;
  /** Encrypted bytes that left this end, and that arrived from the host. For the path check of a probe. */
  readonly bytesSent: number;
  readonly bytesReceived: number;
  readonly open: boolean;
  send(channel: Exclude<DirectChannel, "control">, data: string | ArrayBuffer): void;
  sendControl(message: { type: "reauth"; ticket: string; signature: string }): void;
  close(): void;
}

export interface DirectLinkHandlers {
  onData(channel: DirectChannel, data: string | ArrayBuffer): void;
  onClose(close: DirectClose): void;
}

export class DirectLinkError extends Error {
  constructor(
    message: string,
    readonly close: DirectClose,
  ) {
    super(message);
  }
}

/**
 * A direct socket opened before its ticket exists. The host sends its key on open; `hello` sends the
 * ticket and the client key and returns the link. A socket that no `hello` takes is closed by its owner.
 */
export interface PendingDirectSocket {
  readonly url: string;
  hello(ticket: string, handlers: DirectLinkHandlers): Promise<DirectLink>;
  close(): void;
}

export function openDirectSocket(url: string, randomBytes: (size: number) => Uint8Array): PendingDirectSocket {
  const socket = new WebSocket(url, DIRECT_TRANSPORT_PROTOCOL);
  socket.binaryType = "arraybuffer";
  let hostKey: string | null = null;
  let ended: DirectClose | null = null;
  let refusal: DirectRefusalCode | null = null;
  let waiter: { resolve: (key: string) => void; reject: (close: DirectClose) => void } | null = null;
  let link: { handlers: DirectLinkHandlers; receive: (data: ArrayBuffer) => void } | null = null;

  const end = (code: number) => {
    if (ended) return;
    ended = { code, refusal };
    waiter?.reject(ended);
    waiter = null;
    link?.handlers.onClose(ended);
  };
  socket.onmessage = (event) => {
    const data = event.data;
    if (isString(data)) {
      const message = decodeDirectHandshake(data);
      if (message?.type === "key" && hostKey === null) {
        hostKey = message.key;
        waiter?.resolve(message.key);
        waiter = null;
        return;
      }
      if (message?.type === "refused") {
        refusal = message.code;
        return;
      }
      // Text after the handshake is not this protocol.
      socket.close(DIRECT_CLOSE.protocol);
      end(DIRECT_CLOSE.protocol);
      return;
    }
    if (data instanceof ArrayBuffer && link) {
      link.receive(data);
      return;
    }
    socket.close(DIRECT_CLOSE.protocol);
    end(DIRECT_CLOSE.protocol);
  };
  socket.onerror = () => socket.close();
  socket.onclose = (event) => end(event.code);

  const waitForKey = () =>
    new Promise<{ key: string } | { closed: DirectClose }>((resolve) => {
      if (hostKey !== null) return resolve({ key: hostKey });
      if (ended) return resolve({ closed: ended });
      waiter = { resolve: (key) => resolve({ key }), reject: (closed) => resolve({ closed }) };
    });

  return {
    url,
    close() {
      link = null;
      try {
        socket.close(1000);
      } catch {
        // A socket that cannot close is already gone.
      }
    },
    async hello(ticket, handlers) {
      const answer = await waitForKey();
      if ("closed" in answer)
        throw new DirectLinkError("The direct connection closed before the host answered.", answer.closed);
      const host = answer.key;
      const own = createDirectKeyPair(randomBytes);
      const clientKey = own.publicKey;
      let keys: { send: Uint8Array; receive: Uint8Array };
      try {
        keys = deriveDirectKeys("client", own, clientKey, host);
      } catch {
        socket.close(DIRECT_CLOSE.protocol);
        throw new DirectLinkError("The host sent an invalid key.", { code: DIRECT_CLOSE.protocol, refusal: null });
      }
      let sendCounter = 0;
      let receiveCounter = 0;
      let bytesSent = 0;
      let bytesReceived = 0;
      const encrypt = (plaintext: Uint8Array) => sealDirect(keys.send, sendCounter++, plaintext);
      const result: DirectLink = {
        clientFingerprint: directFingerprint(clientKey),
        hostFingerprint: directFingerprint(host),
        get bufferedAmount() {
          return Number.isFinite(socket.bufferedAmount) ? socket.bufferedAmount : 0;
        },
        get bytesSent() {
          const buffered = Number.isFinite(socket.bufferedAmount) ? socket.bufferedAmount : 0;
          return Math.max(0, bytesSent - buffered);
        },
        get bytesReceived() {
          return bytesReceived;
        },
        get open() {
          return ended === null && socket.readyState === WebSocket.OPEN;
        },
        send(channel, data) {
          if (ended || socket.readyState !== WebSocket.OPEN) throw new Error("The direct connection is closed.");
          const sealed = encrypt(encodeDirectPlaintext(channel, data));
          bytesSent += sealed.byteLength;
          socket.send(sealed);
        },
        sendControl(message) {
          if (ended || socket.readyState !== WebSocket.OPEN) throw new Error("The direct connection is closed.");
          const sealed = encrypt(encodeDirectPlaintext("control", JSON.stringify(message)));
          bytesSent += sealed.byteLength;
          socket.send(sealed);
        },
        close() {
          link = null;
          try {
            socket.close(1000);
          } catch {
            // Already gone.
          }
        },
      };
      link = {
        handlers,
        receive(data) {
          bytesReceived += data.byteLength;
          let plaintext: Uint8Array;
          try {
            plaintext = openDirect(keys.receive, receiveCounter++, new Uint8Array(data));
          } catch {
            socket.close(DIRECT_CLOSE.protocol);
            end(DIRECT_CLOSE.protocol);
            return;
          }
          const decoded = decodeDirectPlaintext(plaintext);
          if (!decoded) {
            socket.close(DIRECT_CLOSE.protocol);
            end(DIRECT_CLOSE.protocol);
            return;
          }
          handlers.onData(decoded.channel, decoded.data);
        },
      };
      if (ended) throw new DirectLinkError("The direct connection closed.", ended);
      socket.send(JSON.stringify({ v: 1, type: "hello", key: clientKey, ticket }));
      return result;
    },
  };
}

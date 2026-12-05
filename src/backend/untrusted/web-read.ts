import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import type { Readable, Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

/**
 * The `web.read` capability of an untrusted agent (`capability-registry.ts`): the host searches the
 * web and reads public pages for the agent. The agent's own process has no network but the model
 * service; this file is the only way it reads the web, and every guard is here:
 *
 * - Network: only GET on http or https, ports 80 and 443, to a public address. A name is resolved
 *   once, every address it has must be public, and the connection goes to that address (no second
 *   lookup, so DNS rebinding cannot swap it). Each redirect is checked again. Private, loopback,
 *   link-local, metadata, multicast, reserved, NAT64 and 6to4 ranges are refused, and so are
 *   single-label and local names.
 * - Exfiltration: a URL that carries data the agent was given is refused: an e-mail, a phone number
 *   or four words in a row of its sheet, instructions or recent messages, or a long encoded blob, in
 *   its path or query. A link that the host itself returned (a search result, a link of a page it
 *   read) is exempt from the content check, since the agent did not write it.
 * - No cookies, a fixed user agent, a size cap before and after decompression, a time limit, and a
 *   rate limit per agent.
 */

export const WEB_READ_USER_AGENT = "Mozilla/5.0 (compatible; AtelierReader/1.0)";
/** The most bytes read from a page, before and after decompression. */
const MAX_BYTES = 2_000_000;
/** The most characters of page text the agent gets. */
export const MAX_TEXT = 20_000;
const MAX_LINKS = 40;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15_000;
const MAX_URL = 2_000;
const MAX_QUERY_STRING = 512;
const MAX_SEARCH_QUERY = 300;
const SEARCH_RESULTS = 10;
const HOUR_MS = 3_600_000;

/** A refusal or failure that the agent reads, in plain words. */
export class WebReadRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebReadRefused";
  }
}

export interface WebReadPolicy {
  allowDomains?: readonly string[] | undefined;
  denyDomains?: readonly string[] | undefined;
  perHour: number;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface PageResult {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
  links: { text: string; url: string }[];
}

export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  truncated: boolean;
}

export interface WebReaderOptions {
  /** All the addresses of a host name. Default: the system resolver. */
  resolve?: (host: string) => Promise<{ address: string; family: number }[]>;
  /** One GET of `url` that connects to `address` only. Default: Node's http and https. */
  get?: (url: URL, address: string, family: number, signal: AbortSignal) => Promise<RawResponse>;
  /** A Brave Search key, read on each search; without one the host uses DuckDuckGo's HTML page. */
  braveKey?: () => Promise<string | null>;
  /** Tests: the search page instead of DuckDuckGo's (`?q=` is appended). */
  searchUrl?: string | undefined;
  now?: () => number;
}

// ---------------------------------------------------------------------------------------------------
// Addresses

// Two lists: Node's BlockList matches an IPv4 address against an IPv4-mapped IPv6 rule.
const BLOCKED_V4 = new BlockList();
const BLOCKED_V6 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  BLOCKED_V4.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  // Unspecified, loopback and the IPv4-compatible range.
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  BLOCKED_V6.addSubnet(network, prefix, "ipv6");

/** The IPv4 address inside an IPv4-mapped IPv6 address, or null. */
function mappedV4(address: string): string | null {
  const lower = address.toLowerCase();
  const dotted = /^(?:0{0,4}:){0,4}:?(?:0{0,4}:)?ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(lower);
  if (dotted?.[1]) return dotted[1];
  const hex = /^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(lower);
  if (!hex?.[1] || !hex[2]) return null;
  const high = Number.parseInt(hex[1], 16);
  const low = Number.parseInt(hex[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/** Whether an address is one the host may connect to for an agent: a public unicast address. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !BLOCKED_V4.check(address, "ipv4");
  if (family !== 6) return false;
  // An IPv4-mapped address is refused whatever it maps to: a public site does not need one.
  if (mappedV4(address)) return false;
  return !BLOCKED_V6.check(address, "ipv6");
}

const LOCAL_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
  ".lan",
  ".intranet",
  ".corp",
  ".localdomain",
] as const;

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

// ---------------------------------------------------------------------------------------------------
// The URL check

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/giu;
const PHONE = /\+?\d[\d\s().-]{5,}\d/gu;

function fold(text: string): string {
  return text.normalize("NFKD").replace(/[̀-ͯ]/gu, "").toLowerCase();
}

function words(text: string): string[] {
  return fold(text)
    .replace(/[^a-z0-9]+/gu, " ")
    .trim()
    .split(" ")
    .filter((word) => word.length > 0);
}

/** The pieces of owner data that no URL or search may carry, from what the agent was given. */
export class ProtectedIndex {
  readonly emails = new Set<string>();
  readonly numbers = new Set<string>();
  readonly shingles = new Set<string>();

  constructor(texts: readonly string[]) {
    for (const text of texts) {
      for (const email of text.match(EMAIL) ?? []) this.emails.add(email.toLowerCase());
      for (const phone of text.match(PHONE) ?? []) {
        const digits = phone.replace(/\D/gu, "");
        if (digits.length >= 7) this.numbers.add(digits);
      }
      const list = words(text);
      for (let index = 0; index + 4 <= list.length; index += 1)
        this.shingles.add(list.slice(index, index + 4).join(" "));
    }
  }

  /** Why `text` carries owner data, or null. `withWords` also checks four words in a row. */
  carried(text: string, withWords: boolean) {
    const lower = fold(text);
    for (const email of this.emails) if (lower.includes(email)) return "an e-mail address you were given";
    for (const run of lower.match(PHONE) ?? []) {
      const digits = run.replace(/\D/gu, "");
      for (const number of this.numbers) if (digits.includes(number)) return "a phone number you were given";
    }
    if (withWords) {
      const list = words(text);
      for (let index = 0; index + 4 <= list.length; index += 1)
        if (this.shingles.has(list.slice(index, index + 4).join(" "))) return "text from your sheet or your messages";
    }
    return null;
  }
}

const BASE64_RUN = /[A-Za-z0-9+/=_]{40,}/gu;
const HEX_RUN = /[0-9a-fA-F]{32,}/gu;

/** Whether `text` holds a long encoded blob: a base64 or hex run with letters and digits. */
export function hasEncodedBlob(text: string): boolean {
  for (const run of [...(text.match(BASE64_RUN) ?? []), ...(text.match(HEX_RUN) ?? [])])
    if (/\d/u.test(run) && /[a-z]/iu.test(run)) return true;
  return false;
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/gu, " "));
  } catch {
    return text;
  }
}

/**
 * The URL the host may read for an agent, or a refusal: the scheme, port, user name, host name and
 * domain lists, and the exfiltration check of its path and query. The fragment is dropped.
 */
export function checkUrl(
  raw: string,
  policy: WebReadPolicy,
  guard: { index: ProtectedIndex; hostLinks: ReadonlySet<string> } | null,
): URL {
  if (raw.length > MAX_URL) throw new WebReadRefused("That address is too long.");
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new WebReadRefused("That is not a web address. Give a full http or https address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new WebReadRefused("Only http and https pages.");
  if (url.username || url.password) throw new WebReadRefused("An address with a user name or password is refused.");
  if (url.port && url.port !== "80" && url.port !== "443") throw new WebReadRefused("Only the usual web ports.");
  url.hash = "";
  const host = url.hostname
    .toLowerCase()
    .replace(/\.$/u, "")
    .replace(/^\[|\]$/gu, "");
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw new WebReadRefused("That address is private or local. Only public pages.");
  } else {
    if (!host.includes(".") || host === "localhost" || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix)))
      throw new WebReadRefused("That address is private or local. Only public pages.");
  }
  if (policy.denyDomains?.some((domain) => hostMatches(host, domain)))
    throw new WebReadRefused("The owner does not allow that site.");
  if (policy.allowDomains?.length && !policy.allowDomains.some((domain) => hostMatches(host, domain)))
    throw new WebReadRefused(`You may read only these sites: ${policy.allowDomains.join(", ")}.`);
  if (guard && !guard.hostLinks.has(url.href)) {
    if (url.search.length > MAX_QUERY_STRING) throw new WebReadRefused("That address carries too much data.");
    const hostLabels = host.split(".");
    const subdomainJoined = hostLabels.length > 2 ? hostLabels.slice(0, -2).join("") : "";
    const carriers = [...url.pathname.split("/").map(decoded), ...[...url.searchParams.entries()].flat()];
    const joined = carriers.join(" ");
    if (
      hasEncodedBlob(host) ||
      hostLabels.some(hasEncodedBlob) ||
      (subdomainJoined.length > 0 && hasEncodedBlob(subdomainJoined)) ||
      hasEncodedBlob(url.pathname + url.search) ||
      carriers.some(hasEncodedBlob)
    )
      throw new WebReadRefused("That address carries a long encoded value. Refused, to protect the owner's data.");
    const why = guard.index.carried(host, true) ?? guard.index.carried(joined, true);
    if (why)
      throw new WebReadRefused(
        `That address carries ${why}. Refused, to protect the owner's data. Use web_search with general words, then read a result's link.`,
      );
  }
  return url;
}

// ---------------------------------------------------------------------------------------------------
// Fetching

function decoderFor(encoding: string): Transform | null {
  if (encoding === "gzip" || encoding === "x-gzip") return createGunzip();
  if (encoding === "deflate") return createInflate();
  if (encoding === "br") return createBrotliDecompress();
  return null;
}

/** One GET that connects to `address` only, with no cookie and a capped body. */
export function pinnedGet(url: URL, address: string, family: number, signal: AbortSignal): Promise<RawResponse> {
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value: RawResponse | Error) => {
      if (settled) return;
      settled = true;
      if (value instanceof Error) reject(value);
      else resolve(value);
    };
    const request = send(
      url,
      {
        method: "GET",
        agent: false,
        signal,
        headers: {
          "User-Agent": WEB_READ_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5",
          "Accept-Language": "es,en;q=0.8",
          "Accept-Encoding": "gzip, deflate, br",
        },
        lookup: (_host, options, callback) => {
          if (typeof options === "object" && options.all) callback(null, [{ address, family }]);
          else callback(null, address, family);
        },
      },
      (response: IncomingMessage) => {
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(response.headers))
          if (value !== undefined) headers[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
        const encoding = (headers["content-encoding"] ?? "").trim().toLowerCase();
        const decoder =
          response.statusCode && response.statusCode >= 300 && response.statusCode < 400 ? null : decoderFor(encoding);
        const stream: Readable = decoder ? response.pipe(decoder) : response;
        const chunks: Buffer[] = [];
        let size = 0;
        let raw = 0;
        response.on("data", (chunk: Buffer) => {
          raw += chunk.length;
          if (raw > MAX_BYTES) {
            response.destroy();
            finish({ status: response.statusCode ?? 0, headers, body: Buffer.concat(chunks), truncated: true });
          }
        });
        stream.on("data", (chunk: Buffer) => {
          if (settled) return;
          const room = MAX_BYTES - size;
          chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
          size += Math.min(chunk.length, room);
          if (size >= MAX_BYTES) {
            response.destroy();
            finish({ status: response.statusCode ?? 0, headers, body: Buffer.concat(chunks), truncated: true });
          }
        });
        stream.on("end", () =>
          finish({ status: response.statusCode ?? 0, headers, body: Buffer.concat(chunks), truncated: false }),
        );
        stream.on("error", (error) => finish(error instanceof Error ? error : new Error("read failed")));
        response.on("error", (error) => finish(error instanceof Error ? error : new Error("read failed")));
      },
    );
    request.on("error", (error) => finish(error instanceof Error ? error : new Error("request failed")));
    request.end();
  });
}

async function systemResolve(host: string): Promise<{ address: string; family: number }[]> {
  return lookup(host, { all: true, verbatim: true });
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  laquo: "«",
  raquo: "»",
  euro: "€",
  copy: "©",
  reg: "®",
  aacute: "á",
  eacute: "é",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  ntilde: "ñ",
  Aacute: "Á",
  Eacute: "É",
  Iacute: "Í",
  Oacute: "Ó",
  Uacute: "Ú",
  Ntilde: "Ñ",
  uuml: "ü",
  iexcl: "¡",
  iquest: "¿",
  middot: "·",
  bull: "•",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (whole, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X")) {
      const code = Number.parseInt(name.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    if (name.startsWith("#")) {
      const code = Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[name] ?? whole;
  });
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/gu, " "))
    .replace(/\s+/gu, " ")
    .trim();
}

const DROPPED_BLOCKS = ["script", "style", "noscript", "template", "svg", "iframe", "object", "canvas", "head"];
const CHROME_BLOCKS = ["nav", "header", "footer", "aside", "form", "button", "select", "dialog"];

function dropBlocks(html: string, tags: readonly string[]): string {
  let out = html;
  for (const tag of tags) out = out.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}\\s*>`, "giu"), " ");
  return out;
}

/**
 * The readable text of an HTML page, in the manner of Readability: the title, the main content (the
 * `<article>` or `<main>` when it holds enough text, else the body) without scripts, styles,
 * navigation, headers, footers and forms, with block breaks kept, and its links.
 */
export function readableText(
  html: string,
  base: URL,
): { title: string; text: string; links: { text: string; url: string }[] } {
  const title = stripTags(/<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1] ?? "").slice(0, 300);
  let body = html.replace(/<!--[\s\S]*?-->/gu, " ");
  body = dropBlocks(body, DROPPED_BLOCKS);
  const main = [
    /<article\b[^>]*>([\s\S]*)<\/article>/iu,
    /<main\b[^>]*>([\s\S]*)<\/main>/iu,
    /<body\b[^>]*>([\s\S]*)<\/body>/iu,
  ]
    .map((pattern) => pattern.exec(body)?.[1])
    .find((part) => part !== undefined && stripTags(part).length > 400);
  body = dropBlocks(main ?? body, CHROME_BLOCKS);
  const links: { text: string; url: string }[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/giu,
  )) {
    if (links.length >= MAX_LINKS) break;
    const href = decodeEntities(match[1] ?? match[2] ?? match[3] ?? "");
    let target: URL;
    try {
      target = new URL(href, base);
    } catch {
      continue;
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") continue;
    target.hash = "";
    const text = stripTags(match[4] ?? "").slice(0, 120);
    if (!text || seen.has(target.href)) continue;
    seen.add(target.href);
    links.push({ text, url: target.href });
  }
  const text = decodeEntities(
    body
      .replace(/<(br|hr)\b[^>]*>/giu, "\n")
      .replace(/<li\b[^>]*>/giu, "\n- ")
      .replace(/<h([1-6])\b[^>]*>/giu, "\n\n")
      .replace(/<\/(p|div|section|article|li|h[1-6]|tr|table|ul|ol|blockquote|pre|dd|dt)\s*>/giu, "\n")
      .replace(/<(td|th)\b[^>]*>/giu, " | ")
      .replace(/<[^>]*>/gu, " "),
  )
    .replace(/[ \t\f\v ]+/gu, " ")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  return { title, text, links };
}

function charsetOf(contentType: string): string {
  const charset = /charset=["']?([\w-]+)/iu.exec(contentType)?.[1]?.toLowerCase() ?? "utf-8";
  try {
    new TextDecoder(charset);
    return charset;
  } catch {
    return "utf-8";
  }
}

// ---------------------------------------------------------------------------------------------------
// Search

/** The results of DuckDuckGo's HTML page. */
export function parseDuckDuckGo(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const anchors = [...html.matchAll(/<a\b[^>]*\bclass="[^"]*\bresult__a\b[^"]*"[^>]*>([\s\S]*?)<\/a>/giu)];
  for (const [index, anchor] of anchors.entries()) {
    if (results.length >= SEARCH_RESULTS) break;
    const tag = /^<a\b[^>]*>/iu.exec(anchor[0])?.[0] ?? "";
    const href = decodeEntities(/\bhref="([^"]*)"/iu.exec(tag)?.[1] ?? "");
    let url: string;
    try {
      const parsed = new URL(href, "https://duckduckgo.com/");
      const target = parsed.hostname.endsWith("duckduckgo.com") ? parsed.searchParams.get("uddg") : parsed.href;
      if (!target || parsed.pathname === "/y.js") continue;
      const resolved = new URL(target);
      if (resolved.protocol !== "https:" && resolved.protocol !== "http:") continue;
      url = resolved.href;
    } catch {
      continue;
    }
    const start = (anchor.index ?? 0) + anchor[0].length;
    const end = anchors[index + 1]?.index ?? html.length;
    const snippet = /<a\b[^>]*\bclass="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/a>/iu.exec(
      html.slice(start, end),
    )?.[1];
    results.push({
      title: stripTags(anchor[1] ?? "").slice(0, 200),
      url,
      snippet: stripTags(snippet ?? "").slice(0, 400),
    });
  }
  return results;
}

function parseBrave(value: unknown): SearchResult[] {
  const web = isDynamicRecord(value) && isDynamicRecord(value.web) ? value.web : null;
  const list = web && Array.isArray(web.results) ? web.results : [];
  const results: SearchResult[] = [];
  for (const entry of list) {
    if (!isDynamicRecord(entry) || !isString(entry.url) || !/^https?:\/\//u.test(entry.url)) continue;
    results.push({
      title: stripTags(isString(entry.title) ? entry.title : "").slice(0, 200),
      url: entry.url,
      snippet: stripTags(isString(entry.description) ? entry.description : "").slice(0, 400),
    });
    if (results.length >= SEARCH_RESULTS) break;
  }
  return results;
}

/**
 * Reads the web for untrusted agents. One instance serves the host; the rate limit is per agent.
 */
export class WebReader {
  readonly #resolve: NonNullable<WebReaderOptions["resolve"]>;
  readonly #get: NonNullable<WebReaderOptions["get"]>;
  readonly #braveKey: WebReaderOptions["braveKey"];
  readonly #searchUrl: string | undefined;
  readonly #now: () => number;
  readonly #used = new Map<string, number[]>();

  constructor(options: WebReaderOptions = {}) {
    this.#resolve = options.resolve ?? systemResolve;
    this.#get = options.get ?? pinnedGet;
    this.#braveKey = options.braveKey;
    this.#searchUrl = options.searchUrl;
    this.#now = options.now ?? Date.now;
  }

  /** Counts one use of `agentId`, or refuses when it used its hour. */
  #spend(agentId: string, perHour: number): void {
    const now = this.#now();
    const recent = (this.#used.get(agentId) ?? []).filter((at) => now - at < HOUR_MS);
    if (recent.length >= perHour)
      throw new WebReadRefused(`You used your ${perHour} web reads for this hour. Try again later.`);
    recent.push(now);
    this.#used.set(agentId, recent);
  }

  /** The search results for `query`, which must carry no owner data. */
  async search(agentId: string, query: string, policy: WebReadPolicy, index: ProtectedIndex): Promise<SearchResult[]> {
    const text = query.trim();
    if (!text) throw new WebReadRefused("Give a query.");
    if (text.length > MAX_SEARCH_QUERY)
      throw new WebReadRefused(`The query is too long: at most ${MAX_SEARCH_QUERY} characters.`);
    if (hasEncodedBlob(text))
      throw new WebReadRefused("The query carries a long encoded value. Refused, to protect the owner's data.");
    const why = index.carried(text, false);
    if (why) throw new WebReadRefused(`The query carries ${why}. Search with general words only.`);
    this.#spend(agentId, policy.perHour);
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const key = (await this.#braveKey?.().catch(() => null)) ?? null;
    let results: SearchResult[];
    try {
      if (key && !this.#searchUrl) {
        const response = await fetch(
          `https://api.search.brave.com/res/v1/web/search?count=${SEARCH_RESULTS}&q=${encodeURIComponent(text)}`,
          { headers: { Accept: "application/json", "X-Subscription-Token": key }, signal, redirect: "error" },
        );
        if (!response.ok) throw new Error(`search ${response.status}`);
        results = parseBrave(await response.json());
      } else {
        const response = await fetch(
          `${this.#searchUrl ?? "https://html.duckduckgo.com/html/"}?q=${encodeURIComponent(text)}`,
          {
            headers: { "User-Agent": WEB_READ_USER_AGENT, Accept: "text/html", "Accept-Language": "es,en;q=0.8" },
            signal,
            redirect: "error",
          },
        );
        if (!response.ok) throw new Error(`search ${response.status}`);
        results = parseDuckDuckGo((await response.text()).slice(0, MAX_BYTES));
      }
    } catch {
      throw new WebReadRefused("The search did not answer. Try again later.");
    }
    // The owner's site lists apply to results too: a result the agent could not read is no use.
    return results.filter((result) => {
      try {
        checkUrl(result.url, policy, null);
        return true;
      } catch {
        return false;
      }
    });
  }

  /**
   * The readable text of the page at `raw`, after every guard. `hostLinks` are the links the host
   * returned to this agent, exempt from the content check.
   */
  async fetch(
    agentId: string,
    raw: string,
    policy: WebReadPolicy,
    hostLinks: ReadonlySet<string>,
    index: ProtectedIndex,
  ): Promise<PageResult> {
    let url = checkUrl(raw, policy, { index, hostLinks });
    this.#spend(agentId, policy.perHour);
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    for (let hop = 0; ; hop += 1) {
      const host = url.hostname.replace(/^\[|\]$/gu, "");
      let addresses: { address: string; family: number }[];
      if (isIP(host)) addresses = [{ address: host, family: isIP(host) }];
      else {
        try {
          addresses = await this.#resolve(host);
        } catch {
          throw new WebReadRefused("That site's name does not resolve.");
        }
      }
      // Every address must be public: a name that also points inside is refused, whichever one a
      // connection would pick. The connection then goes to the first one, with no second lookup.
      const first = addresses[0];
      if (!first || addresses.some((entry) => !isPublicAddress(entry.address)))
        throw new WebReadRefused("That site points to a private or local address. Only public pages.");
      let response: RawResponse;
      try {
        response = await this.#get(url, first.address, first.family, signal);
      } catch {
        throw new WebReadRefused("The page did not answer in time, or the connection failed.");
      }
      if (response.status >= 300 && response.status < 400 && response.headers.location) {
        if (hop >= MAX_REDIRECTS) throw new WebReadRefused("Too many redirects.");
        let next: URL;
        try {
          next = new URL(response.headers.location, url);
        } catch {
          throw new WebReadRefused("The page redirects to an address that is not valid.");
        }
        // The server chose the next address, not the agent: the network and site checks apply again.
        url = checkUrl(next.href, policy, null);
        continue;
      }
      if (response.status >= 400) throw new WebReadRefused(`The page answered with an error (${response.status}).`);
      const type = (response.headers["content-type"] ?? "text/html").toLowerCase();
      const textual = /^(text\/|application\/(xhtml\+xml|xml|json|ld\+json|rss\+xml|atom\+xml))/u.test(type);
      if (!textual) throw new WebReadRefused("That is not a text page (it is a file or media). Only pages.");
      const body = new TextDecoder(charsetOf(type), { fatal: false }).decode(response.body);
      const page =
        type.includes("html") || type.includes("xml")
          ? readableText(body, url)
          : { title: "", text: body.replace(/\r\n/gu, "\n"), links: [] };
      const truncated = response.truncated || page.text.length > MAX_TEXT;
      return {
        url: url.href,
        title: page.title,
        text: page.text.slice(0, MAX_TEXT),
        truncated,
        links: page.links,
      };
    }
  }
}

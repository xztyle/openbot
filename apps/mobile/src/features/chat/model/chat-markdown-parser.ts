import { blockChatMath, chatMathBlockStart, chatMathStart, inlineChatMath } from "@openbot/contracts/chat-math";
import { replaceEqualDeep } from "@tanstack/react-query";
import { Marked, type Token, type TokensList } from "marked";

const CHAT_TAG_PREFIX = /^([@#])\[([^\]\r\n]+)\]\((agent|skill|mcp|quote|member|channel)(\+uri)?:([^)\r\n]+)\)/u;

function nextChatTagStart(source: string): number {
  const at = source.indexOf("@[");
  const hash = source.indexOf("#[");
  if (at < 0) return hash;
  if (hash < 0) return at;
  return Math.min(at, hash);
}

function decodeChatTagName(value: string, encoded: boolean): string {
  if (!encoded) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const markdown = new Marked({
  gfm: true,
  breaks: true,
  extensions: [
    {
      name: "blockMath",
      level: "block",
      start: chatMathBlockStart,
      tokenizer(source) {
        const math = blockChatMath(source);
        if (math) return { type: "blockMath", raw: math.raw, text: math.tex, display: true };
      },
    },
    {
      name: "inlineMath",
      level: "inline",
      start: chatMathStart,
      tokenizer(source) {
        const math = inlineChatMath(source);
        if (math) return { type: "inlineMath", raw: math.raw, text: math.tex, display: math.display };
      },
    },
    {
      name: "chatTag",
      level: "inline",
      start: nextChatTagStart,
      tokenizer(source) {
        const match = CHAT_TAG_PREFIX.exec(source);
        if (!match) return;
        const [raw, sigil, encodedName, kind, uriFlag] = match;
        if ((sigil === "#") !== (kind === "channel")) return;
        if (kind === "agent") return { type: "agentMention", raw };
        // The phone cannot open the quoted passage, so a quote reads as its text in quotation marks.
        if (kind === "quote") {
          return { type: "text", raw, text: `“${decodeChatTagName(encodedName ?? "", uriFlag !== undefined)}”` };
        }
        // A skill or an app that a message names, such as a Try from the Marketplace, draws as a chip.
        if (kind === "skill" || kind === "mcp") return { type: "skillMention", raw };
        if (kind === "member") return { type: "memberMention", raw };
        if (kind === "channel") return { type: "channelMention", raw };
      },
    },
  ],
});

function parseChatMarkdown(body: string): TokensList {
  return markdown.lexer(body);
}

const MAX_STREAMING_BODIES = 8;
const REPARSED_BLOCKS = 2;
const ENDED_BY_BLANK_LINE = new Set(["paragraph", "heading", "hr", "table", "blockquote", "html", "code", "blockMath"]);
const INLINE_STATE_TAG = /<\/?(?:a|pre|code|kbd|script)[\s>]/i;
const streamingBodies: { body: string; tokens: TokensList }[] = [];

function rawLength(tokens: readonly Token[]): number {
  return tokens.reduce((length, token) => length + token.raw.length, 0);
}

/**
 * The tokens that text added at the end cannot change: those before a blank line that ends its
 * block, with at least the last two blocks after it. A list or indented code goes on after a blank line.
 */
function settledLength(tokens: readonly Token[]): number {
  let blocks = 0;
  for (let index = tokens.length - 1; index > 0; index -= 1) {
    if (tokens[index]?.type !== "space") {
      blocks += 1;
      continue;
    }
    const before = tokens[index - 1];
    if (
      blocks >= REPARSED_BLOCKS &&
      before &&
      ENDED_BY_BLANK_LINE.has(before.type) &&
      !(before.type === "code" && before.codeBlockStyle === "indented")
    )
      return index + 1;
  }
  return 0;
}

/**
 * The tokens of a reply that still streams. A chunk adds text at the end, so the settled blocks
 * keep their tokens and only the rest is parsed again. The lexer reads link definitions
 * and the start of a math block in the whole body, and an inline link or raw HTML tag sets state
 * that the next blocks read, so a body with one of them is parsed in full.
 */
export function parseStreamingChatMarkdown(body: string): TokensList {
  let index = -1;
  for (const [candidate, entry] of streamingBodies.entries()) {
    if (body.startsWith(entry.body) && (index < 0 || entry.body.length > (streamingBodies[index]?.body.length ?? 0)))
      index = candidate;
  }
  const previous = index >= 0 ? streamingBodies.splice(index, 1)[0] : undefined;
  const tokens = previous ? shareUnchanged(previous.tokens, continueParse(body, previous)) : parseChatMarkdown(body);
  if (streamingBodies.length >= MAX_STREAMING_BODIES) streamingBodies.shift();
  streamingBodies.push({ body, tokens });
  return tokens;
}

function shareUnchanged(previous: TokensList, tokens: TokensList): TokensList {
  if (tokens === previous) return tokens;
  return Object.assign(
    tokens.map((token, index) => replaceEqualDeep(previous[index], token)),
    { links: tokens.links },
  );
}

function hasUnclosedMathStart(token: Token): boolean {
  if (token.type === "blockMath" || token.type === "code" || token.type === "space" || token.type === "hr") {
    return false;
  }
  return chatMathBlockStart(token.raw) !== undefined;
}

function continueParse(body: string, previous: { body: string; tokens: TokensList }): TokensList {
  if (body === previous.body) return previous.tokens;
  if (
    body.includes("\r") ||
    Object.keys(previous.tokens.links).length > 0 ||
    rawLength(previous.tokens) !== previous.body.length
  )
    return parseChatMarkdown(body);
  const settled = settledLength(previous.tokens);
  if (settled === 0) return parseChatMarkdown(body);
  const stable = previous.tokens.slice(0, settled);
  if (
    stable.some((token) => hasUnclosedMathStart(token) || (token.type !== "code" && INLINE_STATE_TAG.test(token.raw)))
  )
    return parseChatMarkdown(body);
  const rest = parseChatMarkdown(body.slice(rawLength(stable)));
  if (Object.keys(rest.links).length > 0) return parseChatMarkdown(body);
  return Object.assign([...stable, ...rest], { links: rest.links });
}

const MAX_CACHED_BODIES = 300;
const parsedBodies = new Map<string, ReturnType<typeof parseChatMarkdown>>();

/**
 * The tokens of a finished message, parsed once for the app run rather than each time its chat
 * opens. The renderers only read the tokens. A streaming reply changes on each chunk, so it uses
 * `parseStreamingChatMarkdown` and does not fill the cache.
 */
export function parseFinishedChatMarkdown(body: string) {
  const cached = parsedBodies.get(body);
  if (cached) {
    parsedBodies.delete(body);
    parsedBodies.set(body, cached);
    return cached;
  }
  const tokens = parseChatMarkdown(body);
  const oldest = parsedBodies.keys().next().value;
  if (parsedBodies.size >= MAX_CACHED_BODIES && oldest !== undefined) parsedBodies.delete(oldest);
  parsedBodies.set(body, tokens);
  return tokens;
}

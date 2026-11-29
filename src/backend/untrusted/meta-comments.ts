import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";

/**
 * The Meta Graph calls that the host makes for an untrusted agent's capabilities: read the comments of
 * an ad's post, and post a reply under one comment. The agent never gets the token or the address:
 * the host reads `META_ACCESS_TOKEN` from the shared keys, swaps it for the page's own token (page
 * comments need a page token) and answers the agent with the comment id, its text and the author's
 * name only.
 *
 * `baseUrl` is `META_GRAPH_BASE_URL` when set (an https address, or http on the loopback, as the
 * meta-ads CLI accepts), so a test can point it at a fake Graph server.
 */

export const META_GRAPH_VERSION = "v27.0";
export const META_GRAPH_URL = "https://graph.facebook.com";

/** The permissions the token needs for page comments, as Meta names them. */
export const META_COMMENT_PERMISSIONS = ["pages_show_list", "pages_read_engagement", "pages_read_user_content"];
export const META_REPLY_PERMISSIONS = ["pages_manage_engagement"];

export interface MetaComment {
  commentId: string;
  text: string;
  authorName?: string;
  createdTime: string;
  postId: string;
}

/** Meta refused the call. `permission` is true when the token lacks page access or a permission. */
export class MetaGraphError extends Error {
  readonly permission: boolean;
  constructor(message: string, permission: boolean) {
    super(message);
    this.name = "MetaGraphError";
    this.permission = permission;
  }
}

export interface MetaGraphOptions {
  token: () => Promise<string | null>;
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

/** The base address from `META_GRAPH_BASE_URL`, or Meta's. A value that is not safe is ignored. */
export function metaGraphBaseUrl(value: string | undefined): string {
  const raw = value?.trim();
  if (!raw) return META_GRAPH_URL;
  try {
    const url = new URL(raw);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (url.protocol === "https:" || (url.protocol === "http:" && loopback)) return raw.replace(/\/+$/u, "");
  } catch {
    // Not an address.
  }
  return META_GRAPH_URL;
}

const PAGE_TOKEN_MS = 30 * 60_000;

export class MetaGraph {
  readonly #options: MetaGraphOptions;
  readonly #base: string;
  readonly #pageTokens = new Map<string, { token: string; until: number }>();
  readonly #stories = new Map<string, string>();

  constructor(options: MetaGraphOptions) {
    this.#options = options;
    this.#base = metaGraphBaseUrl(options.baseUrl);
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  async #call(
    method: "GET" | "POST",
    path: string,
    token: string,
    parameters: Record<string, string>,
  ): Promise<DynamicRecord> {
    const url = new URL(`${this.#base}/${META_GRAPH_VERSION}/${path}`);
    const body = new URLSearchParams({ ...parameters, access_token: token });
    const fetcher = this.#options.fetch ?? fetch;
    let response: Response;
    try {
      response =
        method === "GET"
          ? await fetcher(`${url.toString()}?${body.toString()}`, { signal: AbortSignal.timeout(30_000) })
          : await fetcher(url.toString(), {
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: body.toString(),
              signal: AbortSignal.timeout(30_000),
            });
    } catch {
      throw new MetaGraphError("Meta did not answer.", false);
    }
    const record = await response.json().then(
      (value: unknown): DynamicRecord => (isDynamicRecord(value) ? value : {}),
      (): DynamicRecord => ({}),
    );
    const error = record.error;
    if (!response.ok || isDynamicRecord(error)) {
      const detail: DynamicRecord = isDynamicRecord(error) ? error : {};
      const code = Number(detail.code);
      const message = typeof detail.message === "string" ? detail.message.slice(0, 300) : `HTTP ${response.status}`;
      // 10, 100 with a permission text, 190 (a user token where a page token is needed), 200-299.
      const permission =
        code === 10 ||
        code === 190 ||
        (code >= 200 && code < 300) ||
        (code === 100 && /permission|page access token|pages_/iu.test(message));
      throw new MetaGraphError(message, permission);
    }
    return record;
  }

  async #token(): Promise<string> {
    const token = await this.#options.token();
    if (!token) throw new MetaGraphError("No Meta key is saved.", true);
    return token;
  }

  /** The post id (`<page>_<post>`) of a target: a post id as it is, or the post of an ad. */
  async story(target: string): Promise<string> {
    if (target.includes("_")) return target;
    const known = this.#stories.get(target);
    if (known) return known;
    const ad = await this.#call("GET", target, await this.#token(), {
      fields: "creative{effective_object_story_id}",
    });
    const story = isDynamicRecord(ad.creative) ? ad.creative.effective_object_story_id : undefined;
    if (typeof story !== "string" || !story.includes("_"))
      throw new MetaGraphError("The ad has no post to read comments from.", false);
    this.#stories.set(target, story);
    return story;
  }

  async #pageToken(pageId: string): Promise<string> {
    const cached = this.#pageTokens.get(pageId);
    if (cached && cached.until > this.#now()) return cached.token;
    const page = await this.#call("GET", pageId, await this.#token(), { fields: "access_token" });
    if (typeof page.access_token !== "string" || page.access_token === "")
      throw new MetaGraphError("The key has no access to the page.", true);
    this.#pageTokens.set(pageId, { token: page.access_token, until: this.#now() + PAGE_TOKEN_MS });
    return page.access_token;
  }

  /** The newest comments of a post, newest first, at most 100. */
  async comments(postId: string): Promise<MetaComment[]> {
    const pageId = postId.split("_")[0] ?? postId;
    const page = await this.#call("GET", `${postId}/comments`, await this.#pageToken(pageId), {
      fields: "id,message,from{name},created_time",
      filter: "stream",
      order: "reverse_chronological",
      limit: "100",
    });
    const data = Array.isArray(page.data) ? page.data : [];
    const comments: MetaComment[] = [];
    for (const entry of data) {
      if (!isDynamicRecord(entry)) continue;
      const row = entry;
      const from: DynamicRecord = isDynamicRecord(row.from) ? row.from : {};
      // The page's own replies are not customers' comments.
      if (from.id === pageId) continue;
      if (typeof row.id !== "string" || typeof row.message !== "string" || row.message.trim() === "") continue;
      comments.push({
        commentId: row.id,
        text: row.message.slice(0, 4_000),
        ...(typeof from.name === "string" ? { authorName: from.name.slice(0, 120) } : {}),
        createdTime: typeof row.created_time === "string" ? row.created_time : "",
        postId,
      });
    }
    return comments;
  }

  /** Posts `text` as the page's public reply under the comment. Answers the new comment's id. */
  async reply(postId: string, commentId: string, text: string): Promise<string> {
    const pageId = postId.split("_")[0] ?? postId;
    const created = await this.#call("POST", `${commentId}/comments`, await this.#pageToken(pageId), {
      message: text,
    });
    return typeof created.id === "string" ? created.id : "";
  }
}

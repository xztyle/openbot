/**
 * When a paid media generation runs without the owner's card (docs/approvals.md, "Media generation"):
 * MiniMax (`src/backend/minimax`) and Google Flow (`src/backend/google-flow`) follow the same rule.
 *
 * A generation costs money, so it is tier 2 (owner only) unless the owner asked for it. "The owner
 * asked" needs three things, and any doubt asks: the agent says so in the call (`ownerAsked`), the
 * turn was started by the owner's own message (not an agent, a routine, a Motion wake or a mail), and
 * that message names the kind of media with a word that asks to make something. A routine's
 * instruction does not count: Atelier does not record who wrote a routine.
 */

/** What a generation makes. An approval and a set cover one kind of one service. */
export type PaidMediaKind = "image" | "video" | "speech";

const MEDIA_WORDS: Record<PaidMediaKind, RegExp> = {
  image:
    /\b(?:imagen(?:es)?|images?|fotos?|fotografias?|photos?|photographs?|pictures?|ilustracion(?:es)?|illustrations?|dibujos?|drawings?|posters?|banners?|logos?|portadas?|thumbnails?|miniaturas?|wallpapers?|renders?)\b/u,
  video: /\b(?:videos?|clips?|animacion(?:es)?|animations?|reels?)\b/u,
  speech:
    /\b(?:voz|voces|voices?|audios?|speech|locucion(?:es)?|narracion(?:es)?|narrations?|voiceovers?|voice-overs?|tts|text to speech|texto a voz|en voz alta|read aloud|podcasts?)\b/u,
};

/** Words that ask to make something, in Spanish and English. */
const MAKE_WORDS =
  /\b(?:genera|generar|generame|generes|genere|generen|generate|crea|crear|creame|create|haz|hazme|hacer|haga|hagas|hagan|make|produce|producir|dibuja|dibujar|draw|disena|disenar|design|graba|grabar|record|narra|narrar|narrate|lee|leer|leelo|read|quiero|necesito|want|need|dame|give me|prepara|preparar|prepare|render|renderiza)\b/u;

function plain(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/gu, "").toLowerCase();
}

/** Whether one of the owner's messages asks to make this kind of media. */
export function ownerTextAsksFor(kind: PaidMediaKind, texts: readonly string[]): boolean {
  return texts.some((text) => {
    const words = plain(text);
    return MEDIA_WORDS[kind].test(words) && MAKE_WORDS.test(words);
  });
}

/** What started a turn, as the mailbox keeps it. */
export interface TurnStarter {
  sender: "user" | "agent" | "routine";
  /** A Motion wake, an inbound mail or a restart note: not the owner's words. */
  notice: boolean;
  text: string;
}

/**
 * Whether the owner asked for this generation: the agent says so, every message that started the turn
 * is the owner's own, and one of them asks for this kind of media.
 */
export function ownerAskedForMedia(kind: PaidMediaKind, agentSaysAsked: boolean, starters: readonly TurnStarter[]) {
  if (!agentSaysAsked || starters.length === 0) return false;
  if (!starters.every((starter) => starter.sender === "user" && !starter.notice)) return false;
  return ownerTextAsksFor(
    kind,
    starters.map((starter) => starter.text),
  );
}

/** How long a yes for a set keeps covering the rest of the set. */
const GRANT_MS = 3 * 3_600_000;

/**
 * The rest of a set that the owner approved: "3 images for the ad" asks once, and the next calls of
 * the same agent, service and kind take from it. `set` names the service and the kind, such as
 * `minimax:image` or `flow:video`: a yes for MiniMax pictures never pays for Flow videos. Kept in
 * memory: a restart asks again.
 */
export class MediaGrants {
  readonly #grants = new Map<string, { remaining: number; until: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  grant(agentId: string, set: string, remaining: number): void {
    const key = `${agentId}\n${set}`;
    if (remaining <= 0) {
      this.#grants.delete(key);
      return;
    }
    this.#grants.set(key, { remaining, until: this.#now() + GRANT_MS });
  }

  /** True when an approved set still covers `count` more; it then takes them. */
  consume(agentId: string, set: string, count: number): boolean {
    const key = `${agentId}\n${set}`;
    const grant = this.#grants.get(key);
    if (!grant || grant.until < this.#now() || grant.remaining < count) return false;
    grant.remaining -= count;
    if (grant.remaining <= 0) this.#grants.delete(key);
    return true;
  }
}

// ---------------------------------------------------------------------------------------------------
// The owner's request chain: work that the owner asked for, passed on from agent to agent.

/** What one paid call uses of a scope: one unit of a kind, and its price. */
export type MediaUnit = "video" | "image" | "speech" | "extra";

/** What a call costs, for the budgets: Flow credits, and a share of the MiniMax weekly plan in percent. */
export interface MediaSpend {
  flowCredits: number;
  minimaxPercent: number;
}

/** How much one owner request covers. Every number counts down as agents make media under it. */
export interface ChainScope {
  /** When it ends: a time after the owner's message. */
  until: number;
  video: number;
  image: number;
  speech: number;
  /** Longer clips and upscales of the videos that were asked for. */
  extra: number;
  flowCredits: number;
  minimaxPercent: number;
}

/** How long an owner's request keeps covering the work that follows from it. */
export const CHAIN_WINDOW_MS = 12 * 3_600_000;
const CHAIN_VIDEO_MAX = 12;
const CHAIN_IMAGES_PER_VIDEO = 3;
const CHAIN_EXTRAS_PER_VIDEO = 4;
const CHAIN_FLOW_CREDITS_PER_VIDEO = 300;
const CHAIN_MINIMAX_PERCENT_PER_ITEM = 15;

const NUMBER_WORDS: Record<string, number> = {
  un: 1,
  uno: 1,
  una: 1,
  one: 1,
  dos: 2,
  two: 2,
  tres: 3,
  three: 3,
  cuatro: 4,
  four: 4,
  cinco: 5,
  five: 5,
  seis: 6,
  six: 6,
  siete: 7,
  seven: 7,
  ocho: 8,
  eight: 8,
  nueve: 9,
  nine: 9,
  diez: 10,
  ten: 10,
};

/**
 * The number the owner states for a kind: "4 videos", "los otros dos videos". The last message wins,
 * so a correction ("perdon, los otros 4 videos") replaces what came before. Null when none is stated.
 */
export function statedCount(kind: PaidMediaKind, texts: readonly string[]): number | null {
  const media = MEDIA_WORDS[kind].source;
  const pattern = new RegExp(
    `\\b(\\d{1,3}|${Object.keys(NUMBER_WORDS).join("|")})\\s+(?:(?:otros|otras|nuevos|nuevas|more|other|new|extra)\\s+)?${media}`,
    "gu",
  );
  for (const text of [...texts].reverse()) {
    const matches = [...plain(text).matchAll(pattern)];
    const last = matches.at(-1)?.[1];
    if (last === undefined) continue;
    const value = /^\d+$/u.test(last) ? Number(last) : NUMBER_WORDS[last];
    if (value !== undefined && value >= 1) return value;
  }
  return null;
}

/**
 * The scope of an owner's request, or null when it asks for no media. A stated number sizes it ("4
 * videos" covers 4 video calls); with none stated, the set that the agent described (`hint`) does.
 * Videos bring their pictures (start frames, characters) and longer clips with them, inside a credit cap.
 */
export function chainScopeOf(texts: readonly string[], hint: number, sentAtMs: number): ChainScope | null {
  const asks = (kind: PaidMediaKind) => ownerTextAsksFor(kind, texts);
  const clamp = (value: number, max: number) => Math.min(max, Math.max(1, Math.round(value)));
  const wantsVideo = asks("video");
  const wantsImage = asks("image");
  const wantsSpeech = asks("speech");
  if (!wantsVideo && !wantsImage && !wantsSpeech) return null;
  const video = wantsVideo ? clamp(statedCount("video", texts) ?? hint, CHAIN_VIDEO_MAX) : 0;
  const imageAsked = wantsImage ? clamp(statedCount("image", texts) ?? hint, 20) : 0;
  const speech = wantsSpeech ? clamp(statedCount("speech", texts) ?? hint, 20) : 0;
  const image = Math.max(imageAsked, video * CHAIN_IMAGES_PER_VIDEO);
  return {
    until: sentAtMs + CHAIN_WINDOW_MS,
    video,
    image,
    speech,
    extra: video * CHAIN_EXTRAS_PER_VIDEO,
    flowCredits: video * CHAIN_FLOW_CREDITS_PER_VIDEO,
    minimaxPercent: Math.min(100, CHAIN_MINIMAX_PERCENT_PER_ITEM * (video + speech) + Math.ceil(image / 4) * 5),
  };
}

/** Takes `count` units and `spend` out of a scope when it all fits; returns whether it did. */
export function takeFromScope(scope: ChainScope, unit: MediaUnit, count: number, spend: MediaSpend, now: number) {
  if (scope.until < now || scope[unit] < count) return false;
  if (scope.flowCredits < spend.flowCredits || scope.minimaxPercent < spend.minimaxPercent) return false;
  scope[unit] -= count;
  scope.flowCredits -= spend.flowCredits;
  scope.minimaxPercent -= spend.minimaxPercent;
  return true;
}

/** Gives back what `takeFromScope` took, for a generation that failed. */
export function giveBackToScope(scope: ChainScope, unit: MediaUnit, count: number, spend: MediaSpend): void {
  scope[unit] += count;
  scope.flowCredits += spend.flowCredits;
  scope.minimaxPercent += spend.minimaxPercent;
}

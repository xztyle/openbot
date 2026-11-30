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

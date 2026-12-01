import type { Translate } from "./message";
import type { shared } from "./messages/en/shared";

/**
 * A translator of the keys that every surface carries. Shared logic (`@openbot/team-client`) takes it,
 * so the desktop and web catalog (`AppTranslate`) and the phone's (`MobileTranslate`) both fit.
 */
export type SharedTranslate = Translate<typeof shared>;

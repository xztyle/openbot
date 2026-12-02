import { MESSAGE_REACTIONS, MORE_MESSAGE_REACTIONS } from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import Clock3 from "lucide-react-native/icons/clock-3";
import Search from "lucide-react-native/icons/search";
import X from "lucide-react-native/icons/x";
import { useCallback, useMemo, useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { haptics } from "@/shared/lib/haptics";
import { useText } from "@/shared/lib/text";

type EmojiCategoryId = "people" | "nature" | "food" | "activity" | "travel" | "objects" | "symbols" | "flags";
type PickerTabId = "recent" | EmojiCategoryId;

interface PickerEmoji {
  readonly emoji: string;
  readonly name: string;
  readonly keywords: string;
}

interface EmojiCategory {
  readonly id: EmojiCategoryId;
  readonly icon: string;
  readonly items: readonly PickerEmoji[];
}

const CATEGORY_LABELS = {
  recent: "workspace.emoji.category.recent",
  people: "workspace.emoji.category.people",
  nature: "workspace.emoji.category.nature",
  food: "workspace.emoji.category.food",
  activity: "workspace.emoji.category.activity",
  travel: "workspace.emoji.category.travel",
  objects: "workspace.emoji.category.objects",
  symbols: "workspace.emoji.category.symbols",
  flags: "workspace.emoji.category.flags",
} as const satisfies Record<PickerTabId, MobileTextKey>;

const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
  {
    id: "people",
    icon: "😀",
    items: [
      { emoji: "😀", name: "grinning face", keywords: "smile happy grin :grinning:" },
      { emoji: "😃", name: "grinning face with big eyes", keywords: "smile happy joy :smiley:" },
      { emoji: "😄", name: "grinning face with smiling eyes", keywords: "smile happy laugh :smile:" },
      { emoji: "😁", name: "beaming face", keywords: "grin smile happy :grin:" },
      { emoji: "😆", name: "laughing face", keywords: "laugh haha satisfied :laughing:" },
      { emoji: "😅", name: "grinning face with sweat", keywords: "relief whew nervous :sweat_smile:" },
      { emoji: "🤣", name: "rolling on the floor laughing", keywords: "rofl lol haha :rofl:" },
      { emoji: "😂", name: "face with tears of joy", keywords: "lol laugh cry haha :joy:" },
      { emoji: "🙂", name: "slightly smiling face", keywords: "smile okay fine :slightly_smiling_face:" },
      { emoji: "🙃", name: "upside down face", keywords: "silly sarcasm ironic :upside_down:" },
      { emoji: "🫠", name: "melting face", keywords: "melt hot awkward disappear" },
      { emoji: "😉", name: "winking face", keywords: "wink flirt joke :wink:" },
      { emoji: "😊", name: "smiling face with smiling eyes", keywords: "blush warm happy :blush:" },
      { emoji: "😇", name: "smiling face with halo", keywords: "angel innocent good :innocent:" },
      { emoji: "🥰", name: "smiling face with hearts", keywords: "love adore crush warm" },
      { emoji: "😍", name: "heart eyes", keywords: "love crush amazing :heart_eyes:" },
      { emoji: "🤩", name: "star struck", keywords: "wow excited amazed star :star_struck:" },
      { emoji: "😘", name: "face blowing a kiss", keywords: "kiss love :kissing_heart:" },
      { emoji: "😋", name: "face savoring food", keywords: "yum delicious tasty :yum:" },
      { emoji: "😜", name: "winking face with tongue", keywords: "playful silly joke :stuck_out_tongue_winking_eye:" },
      { emoji: "🤪", name: "zany face", keywords: "crazy goofy wild silly" },
      { emoji: "🤗", name: "hugging face", keywords: "hug warm support :hugs:" },
      { emoji: "🤭", name: "hand over mouth", keywords: "oops giggle whoops" },
      { emoji: "🫢", name: "eyes open hand over mouth", keywords: "gasp shock omg" },
      { emoji: "🫣", name: "peeking eye", keywords: "peek shy nervous look" },
      { emoji: "🤫", name: "shushing face", keywords: "quiet secret shh :shushing_face:" },
      { emoji: "🤔", name: "thinking face", keywords: "hmm wonder think consider :thinking:" },
      { emoji: "🫡", name: "saluting face", keywords: "salute yes sir respect :salute:" },
      { emoji: "🤨", name: "raised eyebrow", keywords: "skeptic doubt hmm" },
      { emoji: "😐", name: "neutral face", keywords: "meh deadpan blank" },
      { emoji: "😶", name: "face without mouth", keywords: "silent speechless quiet" },
      { emoji: "😏", name: "smirking face", keywords: "smirk smug sly :smirk:" },
      { emoji: "🙄", name: "rolling eyes", keywords: "eyeroll annoyed whatever :roll_eyes:" },
      { emoji: "😬", name: "grimacing face", keywords: "awkward yikes cringe :grimacing:" },
      { emoji: "😮‍💨", name: "face exhaling", keywords: "sigh relief exhale phew" },
      { emoji: "😌", name: "relieved face", keywords: "calm peaceful relieved :relieved:" },
      { emoji: "😴", name: "sleeping face", keywords: "sleep tired zzz nap :sleeping:" },
      { emoji: "🤯", name: "exploding head", keywords: "mind blown shocked wow :mind_blown:" },
      { emoji: "🥳", name: "partying face", keywords: "party celebrate birthday hooray :party:" },
      { emoji: "😎", name: "sunglasses face", keywords: "cool awesome chill :sunglasses:" },
      { emoji: "🤓", name: "nerd face", keywords: "geek smart glasses :nerd:" },
      { emoji: "🧐", name: "monocle face", keywords: "inspect examine classy" },
      { emoji: "😕", name: "confused face", keywords: "confused unsure puzzled" },
      { emoji: "😮", name: "open mouth", keywords: "wow surprised oh :open_mouth:" },
      { emoji: "😲", name: "astonished face", keywords: "shocked amazed wow" },
      { emoji: "😳", name: "flushed face", keywords: "embarrassed blush surprised :flushed:" },
      { emoji: "🥺", name: "pleading face", keywords: "please puppy eyes cute :pleading:" },
      { emoji: "🥹", name: "holding back tears", keywords: "touched proud grateful emotional" },
      { emoji: "😢", name: "crying face", keywords: "sad cry tear :cry:" },
      { emoji: "😭", name: "loudly crying face", keywords: "sob sad cry tears :sob:" },
      { emoji: "😱", name: "screaming in fear", keywords: "scared omg shock :scream:" },
      { emoji: "😤", name: "steam from nose", keywords: "frustrated determined hmph" },
      { emoji: "😡", name: "enraged face", keywords: "angry mad rage :rage:" },
      { emoji: "👍", name: "thumbs up", keywords: "yes ok approve like good +1 :+1: :thumbsup: lgtm" },
      { emoji: "👎", name: "thumbs down", keywords: "no dislike bad -1 :-1: :thumbsdown:" },
      { emoji: "👏", name: "clapping hands", keywords: "clap applause bravo congrats :clap:" },
      { emoji: "🙌", name: "raising hands", keywords: "hooray celebrate yay praise :raised_hands:" },
      { emoji: "🤝", name: "handshake", keywords: "deal agree partner thanks :handshake:" },
      { emoji: "🙏", name: "folded hands", keywords: "please thanks pray grateful :pray:" },
      { emoji: "💪", name: "flexed biceps", keywords: "strong power gym effort :muscle:" },
      { emoji: "🫶", name: "heart hands", keywords: "love care appreciate thanks" },
      { emoji: "👌", name: "ok hand", keywords: "ok perfect nice :ok_hand:" },
      { emoji: "✌️", name: "victory hand", keywords: "peace win two :v:" },
      { emoji: "🤞", name: "crossed fingers", keywords: "luck hope wish :crossed_fingers:" },
      { emoji: "👋", name: "waving hand", keywords: "hello hi bye wave :wave:" },
      { emoji: "👀", name: "eyes", keywords: "look watch review looking see :eyes:" },
      { emoji: "🧠", name: "brain", keywords: "smart idea think intelligence :brain:" },
      { emoji: "🤦", name: "person facepalming", keywords: "facepalm oops sigh doh" },
      { emoji: "🤷", name: "person shrugging", keywords: "shrug dunno idk whatever" },
    ],
  },
  {
    id: "nature",
    icon: "🌿",
    items: [
      { emoji: "🐶", name: "dog face", keywords: "dog puppy pet cute" },
      { emoji: "🐱", name: "cat face", keywords: "cat kitty pet meow" },
      { emoji: "🦊", name: "fox", keywords: "fox clever animal" },
      { emoji: "🐻", name: "bear", keywords: "bear animal nature" },
      { emoji: "🐼", name: "panda", keywords: "panda bear cute" },
      { emoji: "🦁", name: "lion", keywords: "lion king brave" },
      { emoji: "🐸", name: "frog", keywords: "frog toad meme" },
      { emoji: "🦄", name: "unicorn", keywords: "unicorn magic startup rare" },
      { emoji: "🐝", name: "honeybee", keywords: "bee busy buzz" },
      { emoji: "🦋", name: "butterfly", keywords: "butterfly pretty nature" },
      { emoji: "🐞", name: "lady beetle", keywords: "bug ladybug insect debug" },
      { emoji: "🐛", name: "bug", keywords: "bug issue insect software :bug:" },
      { emoji: "🐙", name: "octopus", keywords: "octopus sea ocean" },
      { emoji: "🦈", name: "shark", keywords: "shark ocean fish" },
      { emoji: "🐳", name: "whale", keywords: "whale docker ocean" },
      { emoji: "🌱", name: "seedling", keywords: "grow plant sprout new start" },
      { emoji: "🌿", name: "herb", keywords: "leaf plant green nature" },
      { emoji: "🍀", name: "four leaf clover", keywords: "luck lucky green" },
      { emoji: "🌸", name: "cherry blossom", keywords: "flower spring pink" },
      { emoji: "🌻", name: "sunflower", keywords: "flower bright yellow" },
      { emoji: "🔥", name: "fire", keywords: "hot lit flame awesome :fire:" },
      { emoji: "⚡", name: "high voltage", keywords: "lightning fast zap energy :zap:" },
      { emoji: "🌈", name: "rainbow", keywords: "color colorful pride sky" },
      { emoji: "☀️", name: "sun", keywords: "sunny bright morning weather" },
      { emoji: "🌙", name: "crescent moon", keywords: "night sleep moon dark" },
      { emoji: "⭐", name: "star", keywords: "favorite gold awesome :star:" },
      { emoji: "🌟", name: "glowing star", keywords: "shine sparkle awesome" },
      { emoji: "✨", name: "sparkles", keywords: "magic shine clean new :sparkles:" },
      { emoji: "❄️", name: "snowflake", keywords: "cold snow winter freeze" },
      { emoji: "🌊", name: "water wave", keywords: "ocean sea surf wave" },
    ],
  },
  {
    id: "food",
    icon: "🍕",
    items: [
      { emoji: "☕", name: "hot beverage", keywords: "coffee tea cafe morning :coffee:" },
      { emoji: "🍵", name: "teacup", keywords: "tea matcha green drink" },
      { emoji: "🍺", name: "beer mug", keywords: "beer drink cheers pub" },
      { emoji: "🍻", name: "clinking beer mugs", keywords: "cheers drinks celebrate" },
      { emoji: "🥂", name: "clinking glasses", keywords: "cheers toast champagne celebrate" },
      { emoji: "🍷", name: "wine glass", keywords: "wine drink dinner" },
      { emoji: "🍕", name: "pizza", keywords: "pizza food slice lunch :pizza:" },
      { emoji: "🍔", name: "hamburger", keywords: "burger food lunch" },
      { emoji: "🌮", name: "taco", keywords: "taco food mexican :taco:" },
      { emoji: "🍣", name: "sushi", keywords: "sushi food japanese" },
      { emoji: "🍜", name: "steaming bowl", keywords: "ramen noodles soup" },
      { emoji: "🥗", name: "green salad", keywords: "salad healthy food" },
      { emoji: "🍿", name: "popcorn", keywords: "popcorn movie watch drama :popcorn:" },
      { emoji: "🍩", name: "doughnut", keywords: "donut sweet dessert" },
      { emoji: "🍪", name: "cookie", keywords: "cookie sweet snack" },
      { emoji: "🎂", name: "birthday cake", keywords: "cake birthday celebrate" },
      { emoji: "🍰", name: "shortcake", keywords: "cake dessert sweet" },
      { emoji: "🍫", name: "chocolate bar", keywords: "chocolate sweet candy" },
      { emoji: "🍦", name: "soft ice cream", keywords: "ice cream dessert summer" },
      { emoji: "🍎", name: "red apple", keywords: "apple fruit healthy" },
      { emoji: "🍋", name: "lemon", keywords: "lemon citrus sour yellow" },
      { emoji: "🥑", name: "avocado", keywords: "avocado fruit toast" },
      { emoji: "🌶️", name: "hot pepper", keywords: "spicy hot chili" },
      { emoji: "🥐", name: "croissant", keywords: "bread breakfast french" },
    ],
  },
  {
    id: "activity",
    icon: "🎉",
    items: [
      { emoji: "🎉", name: "party popper", keywords: "tada celebrate congrats party launch :tada:" },
      { emoji: "🎊", name: "confetti ball", keywords: "celebrate party confetti" },
      { emoji: "🎈", name: "balloon", keywords: "party birthday celebrate" },
      { emoji: "🎁", name: "wrapped gift", keywords: "gift present surprise" },
      { emoji: "🏆", name: "trophy", keywords: "win winner award prize champion :trophy:" },
      { emoji: "🥇", name: "first place medal", keywords: "gold first winner medal" },
      { emoji: "🥈", name: "second place medal", keywords: "silver second medal" },
      { emoji: "🥉", name: "third place medal", keywords: "bronze third medal" },
      { emoji: "🎯", name: "bullseye", keywords: "target goal exact hit :dart:" },
      { emoji: "🎮", name: "video game", keywords: "game gaming play controller" },
      { emoji: "🎲", name: "game die", keywords: "dice random luck game" },
      { emoji: "🧩", name: "puzzle piece", keywords: "puzzle fit plugin solve" },
      { emoji: "🎨", name: "artist palette", keywords: "art design paint creative" },
      { emoji: "🎵", name: "musical note", keywords: "music song audio" },
      { emoji: "🎸", name: "guitar", keywords: "rock music band" },
      { emoji: "🎬", name: "clapper board", keywords: "movie film video action" },
      { emoji: "⚽", name: "soccer ball", keywords: "soccer football sport" },
      { emoji: "🏀", name: "basketball", keywords: "basketball sport" },
      { emoji: "🎾", name: "tennis", keywords: "tennis sport" },
      { emoji: "🏃", name: "person running", keywords: "run sprint fast exercise" },
      { emoji: "🧘", name: "person in lotus position", keywords: "zen calm meditate yoga" },
      { emoji: "🎭", name: "performing arts", keywords: "drama theater masks" },
    ],
  },
  {
    id: "travel",
    icon: "🚀",
    items: [
      { emoji: "🚀", name: "rocket", keywords: "launch ship deploy fast space :rocket: shipit" },
      { emoji: "✈️", name: "airplane", keywords: "flight travel trip fly" },
      { emoji: "🚗", name: "automobile", keywords: "car drive road" },
      { emoji: "🚲", name: "bicycle", keywords: "bike cycle ride" },
      { emoji: "🚢", name: "ship", keywords: "boat shipit launch deploy" },
      { emoji: "⛵", name: "sailboat", keywords: "sail boat ocean" },
      { emoji: "🏠", name: "house", keywords: "home remote wfh" },
      { emoji: "🏢", name: "office building", keywords: "office work company" },
      { emoji: "🌍", name: "globe", keywords: "world earth global international" },
      { emoji: "🗺️", name: "world map", keywords: "map plan roadmap navigate" },
      { emoji: "🧭", name: "compass", keywords: "direction navigate explore" },
      { emoji: "🏔️", name: "snow capped mountain", keywords: "mountain peak summit goal" },
      { emoji: "🏝️", name: "desert island", keywords: "vacation beach holiday" },
      { emoji: "🚦", name: "traffic light", keywords: "status go stop signal" },
      { emoji: "🚧", name: "construction", keywords: "wip work in progress building" },
      { emoji: "⚓", name: "anchor", keywords: "stable dock anchor" },
      { emoji: "🛸", name: "flying saucer", keywords: "ufo alien space" },
      { emoji: "⏱️", name: "stopwatch", keywords: "timer fast benchmark speed" },
      { emoji: "⏰", name: "alarm clock", keywords: "reminder time wake alert" },
      { emoji: "⏳", name: "hourglass", keywords: "waiting loading time pending" },
    ],
  },
  {
    id: "objects",
    icon: "💡",
    items: [
      { emoji: "💡", name: "light bulb", keywords: "idea tip bright insight :bulb:" },
      { emoji: "💻", name: "laptop", keywords: "computer code dev work" },
      { emoji: "📱", name: "mobile phone", keywords: "phone mobile ios android" },
      { emoji: "🖥️", name: "desktop computer", keywords: "screen monitor desktop" },
      { emoji: "⌨️", name: "keyboard", keywords: "type code input" },
      { emoji: "🔧", name: "wrench", keywords: "fix tool config settings" },
      { emoji: "🔨", name: "hammer", keywords: "build fix tool" },
      { emoji: "⚙️", name: "gear", keywords: "settings config system" },
      { emoji: "🛠️", name: "hammer and wrench", keywords: "tools build maintain fix" },
      { emoji: "🧪", name: "test tube", keywords: "test experiment lab qa" },
      { emoji: "🔬", name: "microscope", keywords: "investigate research inspect" },
      { emoji: "🔍", name: "magnifying glass", keywords: "search find look inspect" },
      { emoji: "📌", name: "pushpin", keywords: "pin important save note :pushpin:" },
      { emoji: "📎", name: "paperclip", keywords: "attach file clip" },
      { emoji: "📝", name: "memo", keywords: "note write doc edit :memo:" },
      { emoji: "📄", name: "page facing up", keywords: "document file spec" },
      { emoji: "📚", name: "books", keywords: "docs read learn library" },
      { emoji: "📊", name: "bar chart", keywords: "metrics data analytics stats" },
      { emoji: "📈", name: "chart increasing", keywords: "growth up stonks profit" },
      { emoji: "📉", name: "chart decreasing", keywords: "down drop decline" },
      { emoji: "📅", name: "calendar", keywords: "date schedule meeting plan" },
      { emoji: "📬", name: "mailbox", keywords: "mail email inbox message" },
      { emoji: "📦", name: "package", keywords: "release bundle box ship" },
      { emoji: "🔒", name: "locked", keywords: "security private lock auth" },
      { emoji: "🔑", name: "key", keywords: "password secret token access" },
      { emoji: "🛡️", name: "shield", keywords: "security protect safe guard" },
      { emoji: "💰", name: "money bag", keywords: "money cash budget revenue" },
      { emoji: "💳", name: "credit card", keywords: "payment billing card" },
      { emoji: "🔔", name: "bell", keywords: "notification alert ping" },
      { emoji: "📣", name: "megaphone", keywords: "announce broadcast news" },
      { emoji: "💎", name: "gem stone", keywords: "gem valuable quality polish" },
      { emoji: "🗑️", name: "wastebasket", keywords: "delete trash remove clean" },
    ],
  },
  {
    id: "symbols",
    icon: "❤️",
    items: [
      { emoji: "❤️", name: "red heart", keywords: "love heart like :heart:" },
      { emoji: "🧡", name: "orange heart", keywords: "love heart orange" },
      { emoji: "💛", name: "yellow heart", keywords: "love heart yellow" },
      { emoji: "💚", name: "green heart", keywords: "love heart green" },
      { emoji: "💙", name: "blue heart", keywords: "love heart blue" },
      { emoji: "💜", name: "purple heart", keywords: "love heart purple" },
      { emoji: "🖤", name: "black heart", keywords: "love heart black" },
      { emoji: "🤍", name: "white heart", keywords: "love heart white" },
      { emoji: "💖", name: "sparkling heart", keywords: "love sparkle heart" },
      { emoji: "💔", name: "broken heart", keywords: "sad heartbreak broken" },
      { emoji: "💯", name: "hundred points", keywords: "100 agree perfect score :100:" },
      { emoji: "✅", name: "check mark button", keywords: "done yes check complete ok :white_check_mark:" },
      { emoji: "☑️", name: "check box", keywords: "check done task" },
      { emoji: "❌", name: "cross mark", keywords: "no wrong cancel fail error :x:" },
      { emoji: "⚠️", name: "warning", keywords: "warn alert caution :warning:" },
      { emoji: "🚨", name: "rotating light", keywords: "alert urgent siren incident" },
      { emoji: "❗", name: "exclamation mark", keywords: "important alert attention" },
      { emoji: "❓", name: "question mark", keywords: "question ask help what" },
      { emoji: "➕", name: "plus", keywords: "add more positive" },
      { emoji: "➖", name: "minus", keywords: "remove subtract" },
      { emoji: "⬆️", name: "up arrow", keywords: "up bump agree" },
      { emoji: "⬇️", name: "down arrow", keywords: "down" },
      { emoji: "➡️", name: "right arrow", keywords: "next forward" },
      { emoji: "🔄", name: "counterclockwise arrows", keywords: "refresh sync retry reload" },
      { emoji: "🔴", name: "red circle", keywords: "red dot live stop error" },
      { emoji: "🟠", name: "orange circle", keywords: "orange dot warning" },
      { emoji: "🟡", name: "yellow circle", keywords: "yellow dot pending" },
      { emoji: "🟢", name: "green circle", keywords: "green dot online ok go" },
      { emoji: "🔵", name: "blue circle", keywords: "blue dot info" },
      { emoji: "🟣", name: "purple circle", keywords: "purple dot" },
      { emoji: "💬", name: "speech balloon", keywords: "chat comment message talk" },
      { emoji: "💭", name: "thought balloon", keywords: "think idea" },
    ],
  },
  {
    id: "flags",
    icon: "🏁",
    items: [
      { emoji: "🏁", name: "chequered flag", keywords: "finish done race complete" },
      { emoji: "🚩", name: "triangular flag", keywords: "red flag alert report issue" },
      { emoji: "🏳️", name: "white flag", keywords: "surrender truce" },
      { emoji: "🏳️‍🌈", name: "rainbow flag", keywords: "pride rainbow" },
      { emoji: "🇺🇸", name: "flag united states", keywords: "us usa america" },
      { emoji: "🇬🇧", name: "flag united kingdom", keywords: "uk britain england" },
      { emoji: "🇪🇺", name: "flag european union", keywords: "eu europe" },
      { emoji: "🇵🇱", name: "flag poland", keywords: "pl poland" },
      { emoji: "🇩🇪", name: "flag germany", keywords: "de germany" },
      { emoji: "🇫🇷", name: "flag france", keywords: "fr france" },
      { emoji: "🇪🇸", name: "flag spain", keywords: "es spain" },
      { emoji: "🇮🇹", name: "flag italy", keywords: "it italy" },
      { emoji: "🇨🇦", name: "flag canada", keywords: "ca canada" },
      { emoji: "🇯🇵", name: "flag japan", keywords: "jp japan" },
      { emoji: "🇰🇷", name: "flag south korea", keywords: "kr korea" },
      { emoji: "🇧🇷", name: "flag brazil", keywords: "br brazil" },
    ],
  },
];

const ALL_EMOJIS: readonly PickerEmoji[] = EMOJI_CATEGORIES.flatMap((category) => category.items);
const EMOJI_BY_GLYPH = new Map<string, PickerEmoji>(ALL_EMOJIS.map((item) => [item.emoji, item]));

const MAX_RECENT_EMOJIS = 24;
const recentPickedEmojis: string[] = [];

function recordRecentEmoji(emoji: string) {
  const existing = recentPickedEmojis.indexOf(emoji);
  if (existing >= 0) recentPickedEmojis.splice(existing, 1);
  recentPickedEmojis.unshift(emoji);
  if (recentPickedEmojis.length > MAX_RECENT_EMOJIS) recentPickedEmojis.length = MAX_RECENT_EMOJIS;
}

function buildQuickAndRecent(): PickerEmoji[] {
  const seen = new Set<string>();
  const list: PickerEmoji[] = [];
  for (const glyph of [...recentPickedEmojis, ...MESSAGE_REACTIONS, ...MORE_MESSAGE_REACTIONS]) {
    if (seen.has(glyph)) continue;
    seen.add(glyph);
    list.push(EMOJI_BY_GLYPH.get(glyph) ?? { emoji: glyph, name: glyph, keywords: "" });
  }
  return list;
}

function searchEmojis(rawQuery: string): PickerEmoji[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const tokens = query.split(/\s+/u).filter(Boolean);
  const startsWith: PickerEmoji[] = [];
  const contains: PickerEmoji[] = [];
  for (const entry of ALL_EMOJIS) {
    if (entry.emoji === query) {
      startsWith.push(entry);
      continue;
    }
    const haystack = `${entry.name} ${entry.keywords}`.toLowerCase();
    if (!tokens.every((token) => haystack.includes(token))) continue;
    if (entry.name.startsWith(query) || entry.keywords.toLowerCase().includes(`:${query}`)) {
      startsWith.push(entry);
    } else {
      contains.push(entry);
    }
  }
  return [...startsWith, ...contains];
}

const MIN_CELL_WIDTH = 48;
const GRID_HORIZONTAL_PADDING = 12;

export interface EmojiPickerModalProps {
  visible: boolean;
  /** Currently active/reacted emojis by the reader, highlighted in the grid. */
  selectedEmojis?: ReadonlySet<string>;
  onSelect: (emoji: string) => void;
  onClose: () => void;
}

/**
 * Searchable, categorized full emoji picker modal for message and channel reactions.
 */
export function EmojiPickerModal({ visible, selectedEmojis, onSelect, onClose }: EmojiPickerModalProps) {
  const { t } = useText();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [background, foreground, muted, border, controlBackground, accent, accentForeground] = useThemeColor([
    "background",
    "foreground",
    "muted",
    "border",
    "default",
    "accent",
    "accent-foreground",
  ]);
  const [query, setQuery] = useState("");
  const [activeTab, setActiveTab] = useState<PickerTabId>("recent");
  const [recentVersion, setRecentVersion] = useState(0);

  const columns = Math.max(6, Math.min(9, Math.floor((width - GRID_HORIZONTAL_PADDING * 2) / MIN_CELL_WIDTH)));
  const searching = query.trim().length > 0;

  const recentItems = useMemo(() => {
    void recentVersion;
    return buildQuickAndRecent();
  }, [recentVersion]);

  const displayedItems = useMemo(() => {
    if (searching) return searchEmojis(query);
    if (activeTab === "recent") return recentItems;
    return EMOJI_CATEGORIES.find((category) => category.id === activeTab)?.items ?? recentItems;
  }, [searching, query, activeTab, recentItems]);

  const handleClose = useCallback(() => {
    setQuery("");
    onClose();
  }, [onClose]);

  const handlePick = useCallback(
    (emoji: string) => {
      recordRecentEmoji(emoji);
      setRecentVersion((version) => version + 1);
      setQuery("");
      void haptics.selection();
      onSelect(emoji);
    },
    [onSelect],
  );

  const accentStr = String(accent);
  const accentFgStr = String(accentForeground);
  const mutedStr = String(muted);
  const foregroundStr = String(foreground);

  const renderEmojiCell = useCallback(
    ({ item }: { item: PickerEmoji }) => {
      const selected = selectedEmojis?.has(item.emoji) ?? false;
      return (
        <View style={{ flex: 1 / columns, alignItems: "center", paddingVertical: 4 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("workspace.reaction.add", { emoji: item.emoji })}
            accessibilityState={{ selected }}
            onPress={() => handlePick(item.emoji)}
            className="size-11 items-center justify-center rounded-xl border"
            style={({ pressed }) => ({
              borderColor: selected ? accentStr : "transparent",
              backgroundColor: selected ? `${accentStr}22` : pressed ? `${mutedStr}22` : "transparent",
              borderCurve: "continuous",
              transform: pressed ? [{ scale: 0.92 }] : undefined,
            })}
          >
            <Typography className="text-2xl">{item.emoji}</Typography>
          </Pressable>
        </View>
      );
    },
    [accentStr, columns, handlePick, mutedStr, selectedEmojis, t],
  );

  const sectionTitle = searching
    ? `${t("workspace.emoji.results")} · ${t("workspace.emoji.resultCount", { count: displayedItems.length })}`
    : t(CATEGORY_LABELS[activeTab]);

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={handleClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} className="flex-1">
        <View
          className="flex-1"
          style={{
            backgroundColor: background,
            paddingTop: Platform.OS === "android" ? insets.top : 0,
            paddingBottom: Math.max(insets.bottom, 12),
          }}
        >
          {/* Header */}
          <View
            className="flex-row items-center justify-between gap-3 border-b px-4 py-3"
            style={{ borderBottomColor: border }}
          >
            <Typography.Heading type="h5" numberOfLines={1} className="min-w-0 flex-1">
              {t("workspace.emoji.label")}
            </Typography.Heading>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              hitSlop={8}
              onPress={() => {
                void haptics.selection();
                handleClose();
              }}
              className="size-9 items-center justify-center rounded-full"
              style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
            >
              <X size={20} color={foregroundStr} strokeWidth={2} />
            </Pressable>
          </View>

          {/* Search input */}
          <View className="px-4 pb-2 pt-3">
            <View
              className="flex-row items-center gap-2 rounded-2xl px-3 py-2"
              style={{ backgroundColor: controlBackground, borderCurve: "continuous" }}
            >
              <Search size={17} color={mutedStr} strokeWidth={2} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={t("workspace.emoji.searchPlaceholder")}
                placeholderTextColor={mutedStr}
                accessibilityLabel={t("workspace.emoji.search")}
                returnKeyType="search"
                autoCapitalize="none"
                autoCorrect={false}
                clearButtonMode="never"
                style={{ flex: 1, color: foregroundStr, fontSize: 15, paddingVertical: 2 }}
              />
              {query.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("common.close")}
                  hitSlop={8}
                  onPress={() => setQuery("")}
                  style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
                >
                  <X size={16} color={mutedStr} strokeWidth={2} />
                </Pressable>
              ) : null}
            </View>
          </View>

          {/* Category tabs */}
          {searching ? null : (
            <View className="border-b pb-2 pt-1" style={{ borderBottomColor: border }}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                accessibilityRole="tablist"
                accessibilityLabel={t("workspace.emoji.categories")}
                contentContainerStyle={{ paddingHorizontal: 12, gap: 4 }}
              >
                <Pressable
                  accessibilityRole="tab"
                  accessibilityLabel={t(CATEGORY_LABELS.recent)}
                  accessibilityState={{ selected: activeTab === "recent" }}
                  onPress={() => {
                    void haptics.selection();
                    setActiveTab("recent");
                  }}
                  className="size-10 items-center justify-center rounded-xl"
                  style={{
                    backgroundColor: activeTab === "recent" ? accentStr : "transparent",
                    borderCurve: "continuous",
                  }}
                >
                  <Clock3 size={18} color={activeTab === "recent" ? accentFgStr : mutedStr} strokeWidth={2} />
                </Pressable>
                {EMOJI_CATEGORIES.map((category) => {
                  const active = activeTab === category.id;
                  return (
                    <Pressable
                      key={category.id}
                      accessibilityRole="tab"
                      accessibilityLabel={t(CATEGORY_LABELS[category.id])}
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        void haptics.selection();
                        setActiveTab(category.id);
                      }}
                      className="size-10 items-center justify-center rounded-xl"
                      style={{
                        backgroundColor: active ? accentStr : "transparent",
                        borderCurve: "continuous",
                      }}
                    >
                      <Typography className="text-lg">{category.icon}</Typography>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          )}

          {/* Section heading */}
          <View className="px-4 pb-1 pt-2.5">
            <Typography.Paragraph type="body-xs" className="font-medium text-muted">
              {sectionTitle}
            </Typography.Paragraph>
          </View>

          {/* Emoji grid */}
          <FlatList
            key={`emoji-grid-${columns}`}
            data={displayedItems}
            keyExtractor={(item) => item.emoji}
            numColumns={columns}
            renderItem={renderEmojiCell}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={{
              paddingHorizontal: GRID_HORIZONTAL_PADDING,
              paddingBottom: 16,
              flexGrow: displayedItems.length === 0 ? 1 : undefined,
            }}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={
              searching ? (
                <View className="flex-1 items-center justify-center px-6 py-10">
                  <Typography.Paragraph align="center" type="body-sm" className="text-muted">
                    {t("workspace.emoji.noResults", { query: query.trim() })}
                  </Typography.Paragraph>
                </View>
              ) : undefined
            }
          />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

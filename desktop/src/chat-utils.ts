export type Conversation = {
  id: string;
  title: string;
  updatedAt: number;
  messages: Message[];
};

export type Message = {
  role: "user" | "bot";
  content: string;
  stats?: {
    ttft: number;
    tokens: number;
    totalTime: number;
  };
  steps?: {text: string; time: number}[];
  /**
   * Image path in the answer -> id of the copy saved when the answer finished.
   * History shows the copy, not whatever file is at that path today.
   */
  images?: Record<string, string>;
};

/** `<sha256>.<ext>`, as the image snapshot store names its files. */
const SNAPSHOT_ID_RE = /^[0-9a-f]{64}\.(?:png|jpg|gif|webp)$/;

export function isSnapshotId(id: unknown): id is string {
  return typeof id === "string" && SNAPSHOT_ID_RE.test(id);
}

/** Every image copy the conversations use, once each. */
export function snapshotIds(conversations: Conversation[]): string[] {
  const ids = new Set<string>();
  for (const c of conversations) {
    for (const m of c.messages) {
      for (const id of Object.values(m.images ?? {})) ids.add(id);
    }
  }
  return [...ids];
}

/**
 * Record the image copies on the answer they belong to: the last message of
 * the conversation, if it is still that answer.
 */
export function attachImages(
  conversations: Conversation[],
  conversationId: string,
  content: string,
  images: Record<string, string>,
): Conversation[] {
  return conversations.map((c) => {
    if (c.id !== conversationId) return c;
    const last = c.messages[c.messages.length - 1];
    if (!last || last.role !== "bot" || last.content !== content) return c;
    return { ...c, messages: [...c.messages.slice(0, -1), { ...last, images: { ...last.images, ...images } }] };
  });
}

export const DEFAULT_CHAT_TITLE = "New Chat";

export function normalizeTitle(raw: string | undefined | null): string {
  let t = String(raw ?? "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  t = t.replace(/^["'“”`]+|["'“”`]+$/g, "");
  t = t.replace(/\s*(\.{3,}|…)\s*$/, "").trim();
  if (!t) return DEFAULT_CHAT_TITLE;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function deriveFallbackTitle(message: string): string {
  const clean = message.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return DEFAULT_CHAT_TITLE;
  if (clean.length <= 56) return normalizeTitle(clean);
  const cut = clean.slice(0, 56);
  const lastSpace = cut.lastIndexOf(" ");
  const base = (lastSpace > 24 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:!?]+$/, "");
  return normalizeTitle(base);
}

export function parseConversationTitle(raw: string): { primary: string; secondary?: string } {
  const title = normalizeTitle(raw);
  const match = title.match(/^(.+?)\s+[-–—|]\s+(.+)$/);
  if (match) {
    const primary = match[1].trim();
    const secondary = match[2].trim();
    if (primary && secondary && primary.length <= 48) return { primary, secondary };
  }
  return { primary: title };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function sanitizeMessage(raw: unknown): Message | null {
  if (!isRecord(raw)) return null;
  if (raw.role !== "user" && raw.role !== "bot") return null;
  if (typeof raw.content !== "string") return null;

  const message: Message = { role: raw.role, content: raw.content };
  if (isRecord(raw.stats)) {
    const { ttft, tokens, totalTime } = raw.stats;
    if (isFiniteNumber(ttft) && isFiniteNumber(tokens) && isFiniteNumber(totalTime)) {
      message.stats = { ttft, tokens, totalTime };
    }
  }
  if (Array.isArray(raw.steps)) {
    const steps = raw.steps
      .filter(isRecord)
      .filter((step) => typeof step.text === "string" && isFiniteNumber(step.time))
      .map((step) => ({ text: step.text as string, time: step.time as number }));
    if (steps.length > 0) message.steps = steps;
  }
  if (isRecord(raw.images)) {
    const images = Object.fromEntries(
      Object.entries(raw.images).filter(([path, id]) => path.length > 0 && isSnapshotId(id)),
    ) as Record<string, string>;
    if (Object.keys(images).length > 0) message.images = images;
  }
  return message;
}

function sanitizeConversation(raw: unknown): Conversation | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || raw.id.length === 0) return null;
  if (!Array.isArray(raw.messages)) return null;

  const messages = raw.messages
    .map(sanitizeMessage)
    .filter((message): message is Message => message !== null);
  if (messages.length === 0) return null;

  const updatedAt = isFiniteNumber(raw.updatedAt) ? raw.updatedAt : Date.now();
  const firstContent = messages.find((m) => m.role === "user")?.content ?? messages[0].content;
  const rawTitle = typeof raw.title === "string" && raw.title
    ? raw.title
    : firstContent || DEFAULT_CHAT_TITLE;
  const wasLegacyFallback = /(\.{3,}|…)\s*$/.test(rawTitle.trim());
  const title = wasLegacyFallback && firstContent
    ? deriveFallbackTitle(firstContent)
    : normalizeTitle(rawTitle);

  return { id: raw.id, title, updatedAt, messages };
}

const IMAGE_EXTENSION_RE = /\.(?:png|jpe?g|gif|webp)$/i;

function isLocalImageReference(ref: string): boolean {
  if (!ref || !IMAGE_EXTENSION_RE.test(ref)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(ref) || /^data:/i.test(ref)) return false;
  return true;
}

export function normalizeImageReference(raw: string): string {
  let ref = raw.trim();
  ref = ref.replace(/^[`'"<]+/, "").replace(/[`'">]+$/, "").trim();
  while (ref.startsWith("./")) ref = ref.slice(2);
  return ref;
}

export function extractMarkdownImageReferences(content: string): string[] {
  const refs: string[] = [];
  const seen = new Set<string>();
  const markdownImage = /!\[[^\]]*\]\(\s*<?([^)\n]+?)>?\s*\)/g;
  for (const match of content.matchAll(markdownImage)) {
    const raw = match[1].trim().replace(/\s+(?:"[^"]*"|'[^']*')$/, "");
    const ref = normalizeImageReference(raw);
    if (!isLocalImageReference(ref) || seen.has(ref)) continue;
    seen.add(ref);
    refs.push(ref);
  }
  return refs;
}

export function extractImageReferences(content: string): string[] {
  const matches: { ref: string; index: number }[] = [];
  const add = (raw: string, index: number) => {
    const ref = normalizeImageReference(raw);
    if (isLocalImageReference(ref)) matches.push({ ref, index });
  };

  const markdownImage = /!\[[^\]]*\]\(\s*<?([^)\n]+?)>?\s*\)/g;
  for (const match of content.matchAll(markdownImage)) {
    const raw = match[1].trim().replace(/\s+(?:"[^"]*"|'[^']*')$/, "");
    add(raw, match.index ?? 0);
  }

  const quotedPath = /[`'"]([^`'"\n]+?\.(?:png|jpe?g|gif|webp))[`'"]/gi;
  for (const match of content.matchAll(quotedPath)) {
    add(match[1], match.index ?? 0);
  }

  const barePath = /(?:^|[\s(\[<*_])([A-Za-z0-9_~./\\-]+\.(?:png|jpe?g|gif|webp))(?=$|[\s)\]>.,;:!?*_])/gi;
  for (const match of content.matchAll(barePath)) {
    add(match[1], match.index ?? 0);
  }

  matches.sort((a, b) => a.index - b.index);
  const refs: string[] = [];
  const seen = new Set<string>();
  for (const { ref } of matches) {
    if (seen.has(ref)) continue;
    seen.add(ref);
    refs.push(ref);
  }
  return refs;
}

export type TitleRevisions = Map<string, number>;

export function titleRevision(revisions: TitleRevisions, id: string): number {
  return revisions.get(id) ?? 0;
}

export function bumpTitleRevision(revisions: TitleRevisions, id: string): number {
  const next = titleRevision(revisions, id) + 1;
  revisions.set(id, next);
  return next;
}

export function applyGeneratedTitle(
  conversations: Conversation[],
  id: string,
  cleanTitle: string,
  expectedRevision: number,
  revisions: TitleRevisions,
): Conversation[] {
  if (titleRevision(revisions, id) !== expectedRevision) return conversations;
  return conversations.map((c) => (c.id === id ? { ...c, title: cleanTitle } : c));
}

export function loadStoredConversations(
  storage: Pick<Storage, "getItem"> = localStorage,
): Conversation[] {
  try {
    const stored = storage.getItem("omp-conversations");
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];

    const seenIds = new Set<string>();
    const conversations: Conversation[] = [];
    for (const raw of parsed) {
      const conversation = sanitizeConversation(raw);
      if (!conversation || seenIds.has(conversation.id)) continue;
      seenIds.add(conversation.id);
      conversations.push(conversation);
    }
    return conversations;
  } catch {
    return [];
  }
}

/** localStorage key for "delete transcripts older than N days"; absent means off. */
export const TRANSCRIPT_DAYS_KEY = "omp-transcript-max-days";
const U32_MAX = 4294967295;

/** A whole number of days, 1 or more, that fits the Rust command's u32. Else null. */
export function parseTranscriptDays(raw: string | null | undefined): number | null {
  if (typeof raw !== "string" || !/^\s*\d+\s*$/.test(raw)) return null;
  const n = Number(raw.trim());
  return n >= 1 && n <= U32_MAX ? n : null;
}

/** File size for people: 0 B, 812 B, 4.7 MB. */
export function formatBytes(bytes: number): string {
  if (!(bytes > 0)) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}

export type ConversationGroups = { today: Conversation[]; week: Conversation[]; older: Conversation[] };

/** Conversations sorted newest first into today, the 7 days before, and older. */
export function groupConversations(conversations: Conversation[], now = new Date()): ConversationGroups {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const weekAgoStart = todayStart - 7 * 24 * 60 * 60 * 1000;
  const groups: ConversationGroups = { today: [], week: [], older: [] };
  for (const c of conversations) {
    if (c.updatedAt >= todayStart) groups.today.push(c);
    else if (c.updatedAt >= weekAgoStart) groups.week.push(c);
    else groups.older.push(c);
  }
  const newestFirst = (a: Conversation, b: Conversation) => b.updatedAt - a.updatedAt;
  groups.today.sort(newestFirst);
  groups.week.sort(newestFirst);
  groups.older.sort(newestFirst);
  return groups;
}

/** A conversation's time for the sidebar: "Jun 3, 4:05 PM", or "2 hours ago" when relative. */
export function formatConversationDate(dateMs: number, relative: boolean, nowMs = Date.now()): string {
  if (!relative) {
    return new Date(dateMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const diff = dateMs - nowMs;
  const diffDays = Math.round(diff / (1000 * 60 * 60 * 24));
  if (diffDays === 0) {
    const diffHours = Math.round(diff / (1000 * 60 * 60));
    if (diffHours === 0) {
      return rtf.format(Math.round(diff / (1000 * 60)), 'minute');
    }
    return rtf.format(diffHours, 'hour');
  }
  return rtf.format(diffDays, 'day');
}

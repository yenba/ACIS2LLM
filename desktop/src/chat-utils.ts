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
};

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

export function loadStoredConversations(
  storage: Pick<Storage, "getItem"> = localStorage,
): Conversation[] {
  try {
    const stored = storage.getItem("omp-conversations");
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((c) => c && typeof c === "object" && Array.isArray(c.messages))
      .map((c) => {
        const rawTitle = String(c.title || c.messages[0]?.content || DEFAULT_CHAT_TITLE);
        const wasLegacyFallback = /(\.{3,}|…)\s*$/.test(rawTitle.trim());
        const title = wasLegacyFallback && c.messages[0]?.content
          ? deriveFallbackTitle(c.messages[0].content)
          : normalizeTitle(rawTitle);
        return { ...c, title };
      });
  } catch {
    return [];
  }
}

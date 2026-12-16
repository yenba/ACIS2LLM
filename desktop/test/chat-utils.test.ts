import { describe, expect, test } from "bun:test";
import {
  applyGeneratedTitle,
  bumpTitleRevision,
  deriveFallbackTitle,
  formatBytes,
  parseTranscriptDays,
  extractImageReferences,
  extractMarkdownImageReferences,
  loadStoredConversations,
  normalizeImageReference,
  normalizeTitle,
  parseConversationTitle,
  titleRevision,
  type Conversation,
  type TitleRevisions,
} from "../src/chat-utils";

function storageWith(value: string | null) {
  return {
    getItem(key: string) {
      return key === "omp-conversations" ? value : null;
    },
  };
}

function load(raw: unknown) {
  return loadStoredConversations(storageWith(JSON.stringify(raw)));
}

describe("title helpers", () => {
  test("normalizes whitespace, wrapping quotes, and trailing ellipsis", () => {
    expect(normalizeTitle("  \"denver, CO - snow...\" \n")).toBe("Denver, CO - snow");
    expect(normalizeTitle("")).toBe("New Chat");
  });

  test("derives a fallback title from a long first message", () => {
    const msg =
      "What was the snowiest winter on record in Denver, Colorado over the last hundred years?";
    const title = deriveFallbackTitle(msg);
    expect(title.length).toBeLessThanOrEqual(56);
    expect(title.endsWith(" ")).toBe(false);
  });

  test("parses structured titles with hyphen/en-dash/pipe separators", () => {
    expect(parseConversationTitle("Denver, CO – Winter Snowfall")).toEqual({
      primary: "Denver, CO",
      secondary: "Winter Snowfall",
    });
    expect(parseConversationTitle("Simple title")).toEqual({ primary: "Simple title" });
  });
});

describe("loadStoredConversations", () => {
  test("keeps valid conversations and re-derives legacy truncated titles", () => {
    const result = load([
      {
        id: "a",
        title: "What was the weather in Denver...",
        updatedAt: 10,
        messages: [
          { role: "user", content: "What was the weather in Denver last July?" },
        ],
      },
      {
        id: "b",
        title: "\"Denver, CO - Snow\"\n",
        updatedAt: 20,
        messages: [
          { role: "user", content: "hi" },
          { role: "bot", content: "hello" },
        ],
      },
    ]);
    expect(result.map((c) => c.id)).toEqual(["a", "b"]);
    expect(result[0].title).toBe("What was the weather in Denver last July?");
    expect(result[1].title).toBe("Denver, CO - Snow");
  });

  test("drops malformed messages and preserves valid stats/steps", () => {
    const result = load([
      {
        id: "c1",
        title: "Denver, CO - Snow",
        updatedAt: 5,
        messages: [
          { role: "user", content: { bad: true } },
          { role: "user", content: "valid question" },
          {
            role: "bot",
            content: "valid answer",
            stats: { ttft: 120, tokens: 4, totalTime: 500 },
            steps: [
              { text: "Running Python script…", time: 2 },
              { text: 42, time: 3 },
            ],
          },
          {
            role: "bot",
            content: "bad metadata",
            stats: { ttft: "bad", tokens: 1, totalTime: 2 },
            steps: "bad",
          },
        ],
      },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].messages).toEqual([
      { role: "user", content: "valid question" },
      {
        role: "bot",
        content: "valid answer",
        stats: { ttft: 120, tokens: 4, totalTime: 500 },
        steps: [{ text: "Running Python script…", time: 2 }],
      },
      { role: "bot", content: "bad metadata" },
    ]);
  });

  test("keeps valid conversations when another entry is corrupt", () => {
    const result = load([
      {
        id: "good",
        title: "Denver, CO - Snow",
        updatedAt: 10,
        messages: [{ role: "user", content: "ok" }],
      },
      {
        id: "bad",
        title: "Legacy...",
        updatedAt: 20,
        messages: [{ role: "user", content: { not: "a string" } }],
      },
    ]);
    expect(result.map((c) => c.id)).toEqual(["good"]);
  });

  test("drops conversations without usable id/messages and removes duplicate ids", () => {
    const result = load([
      {
        id: "dup",
        title: "First",
        updatedAt: 1,
        messages: [{ role: "user", content: "one" }],
      },
      {
        id: "dup",
        title: "Second",
        updatedAt: 2,
        messages: [{ role: "user", content: "two" }],
      },
      {
        title: "no id",
        updatedAt: 3,
        messages: [{ role: "user", content: "three" }],
      },
      { id: "no-messages", title: "x", updatedAt: 4, messages: "nope" },
      { id: "empty", title: "x", updatedAt: 5, messages: [] },
    ]);
    expect(result.map((c) => c.id)).toEqual(["dup"]);
    expect(result[0].title).toBe("First");
  });

  test("returns empty on invalid JSON or non-array storage", () => {
    expect(loadStoredConversations(storageWith("not json"))).toEqual([]);
    expect(load({ not: "array" })).toEqual([]);
    expect(loadStoredConversations(storageWith(null))).toEqual([]);
  });
});

describe("workspace image reference extraction", () => {
  test("normalizes quoted, dotted, and backticked paths", () => {
    expect(normalizeImageReference(' "./charts/foo.png" ')).toBe("charts/foo.png");
    expect(normalizeImageReference("`klex.png`")).toBe("klex.png");
  });

  test("extracts markdown image paths but skips URLs", () => {
    expect(
      extractMarkdownImageReferences(
        '![Chart](charts/chart.png "Title") ![Remote](https://example.com/remote.png)',
      ),
    ).toEqual(["charts/chart.png"]);
  });

  test("extracts plain, quoted, and list image references once", () => {
    expect(
      extractImageReferences(
        '- `klex_extremes.png` — three panels\n- klex_both_years.png — detail\n- klex_extremes.png\n- "my chart.png"\n- notes.txt\n- https://example.com/remote.png',
      ),
    ).toEqual(["klex_extremes.png", "klex_both_years.png", "my chart.png"]);
  });

  test("extracts markdown images and local links while ignoring URLs", () => {
    expect(
      extractImageReferences(
        "See ![chart](charts/foo.png) and [link](./bar.jpg); ignore https://x.com/baz.png and notes.txt",
      ),
    ).toEqual(["charts/foo.png", "bar.jpg"]);
  });
});

describe("generated title revisions", () => {
  const base: Conversation[] = [
    {
      id: "c1",
      title: "Fallback title",
      updatedAt: 1,
      messages: [{ role: "user", content: "hi" }],
    },
  ];

  test("applies a generated title when no manual rename happened", () => {
    const revisions: TitleRevisions = new Map();
    const revision = titleRevision(revisions, "c1");
    const result = applyGeneratedTitle(base, "c1", "Denver, CO - Snow", revision, revisions);
    expect(result[0].title).toBe("Denver, CO - Snow");
  });

  test("keeps a manual rename that lands while title generation is in flight", () => {
    const revisions: TitleRevisions = new Map();
    const revision = titleRevision(revisions, "c1");
    const renamed = base.map((c) => ({ ...c, title: "My Custom Name" }));
    bumpTitleRevision(revisions, "c1");

    const result = applyGeneratedTitle(renamed, "c1", "Generated Title", revision, revisions);
    expect(result[0].title).toBe("My Custom Name");
  });
});

describe("transcript settings", () => {
  test("parseTranscriptDays accepts whole days from 1 up", () => {
    expect(parseTranscriptDays("30")).toBe(30);
    expect(parseTranscriptDays(" 7 ")).toBe(7);
    expect(parseTranscriptDays("1")).toBe(1);
    expect(parseTranscriptDays("4294967295")).toBe(4294967295);
  });

  test("parseTranscriptDays rejects everything else", () => {
    for (const bad of [null, undefined, "", "0", "-1", "1.5", "abc", "30d", "4294967296"]) {
      expect(parseTranscriptDays(bad)).toBeNull();
    }
  });

  test("formatBytes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(812)).toBe("812 B");
    expect(formatBytes(4.7 * 1024 * 1024)).toBe("4.7 MB");
    expect(formatBytes(NaN)).toBe("0 B");
  });
});

import { describe, expect, test } from "bun:test";
import { formatCityName } from "../src/cities";
import { formatConversationDate, groupConversations, type Conversation } from "../src/chat-utils";
import { modelSelector, providerLabel } from "../src/models";
import { DEFAULT_CITIES, DEFAULT_SYSTEM_PROMPT, resolveSystemPrompt, suggestPrompts } from "../src/prompts";

describe("resolveSystemPrompt", () => {
  test("nothing stored gives the default", () => {
    expect(resolveSystemPrompt(null)).toEqual({ prompt: DEFAULT_SYSTEM_PROMPT, migrated: false });
    expect(resolveSystemPrompt("")).toEqual({ prompt: DEFAULT_SYSTEM_PROMPT, migrated: false });
  });

  test("a user's own prompt is kept", () => {
    expect(resolveSystemPrompt("Be brief.")).toEqual({ prompt: "Be brief.", migrated: false });
  });

  test("an unchanged earlier default is replaced", () => {
    const older = DEFAULT_SYSTEM_PROMPT.replace("with the bash tool.", "with the write or bash tool.");
    expect(resolveSystemPrompt(older)).toEqual({ prompt: DEFAULT_SYSTEM_PROMPT, migrated: true });
  });
});

describe("suggestPrompts", () => {
  test("the same seed gives the same four questions", () => {
    const a = suggestPrompts([], "42");
    expect(a).toHaveLength(4);
    expect(suggestPrompts([], "42")).toEqual(a);
    expect(new Set(a).size).toBe(4);
  });

  test("uses favorite cities when there are any", () => {
    for (const p of suggestPrompts(["Lexington, KY"], "7", 10)) {
      expect(p).toContain("Lexington, KY");
    }
  });

  test("falls back to the default cities", () => {
    for (const p of suggestPrompts([], "7", 10)) {
      expect(DEFAULT_CITIES.some(c => p.includes(c))).toBe(true);
    }
  });
});

describe("formatCityName", () => {
  test.each([
    ["denver colorado", "Denver, CO"],
    ["new york new york", "New York, NY"],
    ["lexington, kentucky", "Lexington, KY"],
    ["austin tx", "Austin, TX"],
    ["Paris, Île-de-France", "Paris, Île-de-France"],
    ["boston", "Boston"],
  ])("%s -> %s", (raw, expected) => {
    expect(formatCityName(raw)).toBe(expected);
  });

  test("a formatted name stays the same", () => {
    expect(formatCityName("Denver, CO")).toBe("Denver, CO");
  });
});

describe("groupConversations", () => {
  const now = new Date(2026, 11, 16, 15, 0);
  const at = (days: number, hours = 0) => now.getTime() - days * 86_400_000 - hours * 3_600_000;
  const conv = (id: string, updatedAt: number): Conversation => ({ id, title: id, updatedAt, messages: [] });

  test("sorts into today, the week before and older, newest first", () => {
    const g = groupConversations([conv("old", at(30)), conv("t1", at(0, 3)), conv("w", at(3)), conv("t2", at(0, 1))], now);
    expect(g.today.map(c => c.id)).toEqual(["t2", "t1"]);
    expect(g.week.map(c => c.id)).toEqual(["w"]);
    expect(g.older.map(c => c.id)).toEqual(["old"]);
  });

  test("yesterday evening is not today", () => {
    const g = groupConversations([conv("y", new Date(2026, 11, 15, 23, 59).getTime())], now);
    expect(g.week.map(c => c.id)).toEqual(["y"]);
  });
});

describe("formatConversationDate", () => {
  const now = new Date(2026, 11, 16, 15, 0).getTime();
  test("relative", () => {
    expect(formatConversationDate(now - 2 * 3_600_000, true, now)).toBe("2 hours ago");
    expect(formatConversationDate(now - 5 * 60_000, true, now)).toBe("5 minutes ago");
    expect(formatConversationDate(now - 3 * 86_400_000, true, now)).toBe("3 days ago");
  });
});

describe("models", () => {
  test("modelSelector prefers the full selector", () => {
    const models = [{ id: "xiaomi/mimo", selector: "openrouter/xiaomi/mimo" }, { id: "local/x" }];
    expect(modelSelector(models, "xiaomi/mimo")).toBe("openrouter/xiaomi/mimo");
    expect(modelSelector(models, "local/x")).toBe("local/x");
    expect(modelSelector(models, "missing")).toBe("missing");
  });

  test("providerLabel", () => {
    expect(providerLabel("openrouter")).toBe("OpenRouter");
    expect(providerLabel("mystery")).toBe("mystery");
  });
});

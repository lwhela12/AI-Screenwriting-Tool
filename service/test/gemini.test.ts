import { afterEach, describe, expect, it, vi } from "vitest";
import { GeminiProvider, creditsForUsage, reservationCredits } from "../src/gemini.js";

const request = { instructions: "Be concise", turns: [{ role: "user" as const, text: "Hello" }], json: false };

afterEach(() => vi.unstubAllGlobals());

describe("Gemini adapter", () => {
  it("keeps the API key out of the URL and requires a terminal STOP with usage", async () => {
    const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      expect(String(input)).not.toContain("secret-key");
      expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("secret-key");
      const payload = JSON.parse(String(init?.body));
      expect(payload.generationConfig.temperature).toBe(0.8);
      expect(payload.safetySettings).toEqual([
        { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
      ]);
      return new Response('data: {"candidates":[{"content":{"parts":[{"text":"Hi"}]}}]}\n\ndata: {"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":2}}');
    });
    vi.stubGlobal("fetch", fetchMock);
    const deltas: string[] = [];
    const usage = await new GeminiProvider("secret-key", "model", 100, 100, 5_000)
      .stream(request, new AbortController().signal, (text) => deltas.push(text));
    expect(deltas).toEqual(["Hi"]);
    expect(usage.candidatesTokenCount).toBe(2);
  });

  it("uses lower temperature and JSON mime type for structured requests", async () => {
    const fetchMock = vi.fn(async (_input: URL | RequestInfo, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body));
      expect(payload.generationConfig).toMatchObject({ temperature: 0.3, responseMimeType: "application/json" });
      return new Response('data: {"candidates":[{"content":{"parts":[{"text":"{}"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":2}}\n\n');
    });
    vi.stubGlobal("fetch", fetchMock);
    await new GeminiProvider("secret-key", "model", 100, 100, 5_000)
      .stream({ ...request, json: true }, new AbortController().signal, () => undefined);
  });

  it("attaches zero actualCredits on pre-stream failures and actual usage on non-STOP finishes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    await expect(new GeminiProvider("secret-key", "model", 100, 100, 5_000)
      .stream(request, new AbortController().signal, () => undefined))
      .rejects.toMatchObject({ code: "ai_unavailable", actualCredits: 0 });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("unavailable", { status: 503 })));
    await expect(new GeminiProvider("secret-key", "model", 100, 100, 5_000)
      .stream(request, new AbortController().signal, () => undefined))
      .rejects.toMatchObject({ code: "ai_unavailable", actualCredits: 0 });

    const aborted = new AbortController();
    aborted.abort();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("aborted"); }));
    await expect(new GeminiProvider("secret-key", "model", 100, 100, 5_000)
      .stream(request, aborted.signal, () => undefined))
      .rejects.toMatchObject({ code: "ai_unavailable", actualCredits: undefined });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      'data: {"candidates":[{"finishReason":"MAX_TOKENS"}],"usageMetadata":{"promptTokenCount":400,"candidatesTokenCount":150}}\n\n',
    )));
    await expect(new GeminiProvider("secret-key", "model", 100, 100, 5_000)
      .stream(request, new AbortController().signal, () => undefined))
      .rejects.toMatchObject({ code: "ai_incomplete", actualCredits: 3 });
  });

  it.each([
    ['data: {"candidates":[{"finishReason":"MAX_TOKENS"}],"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":2}}\n\n', "ai_incomplete"],
    ['data: {"candidates":[{"finishReason":"STOP"}]}\n\n', "ai_invalid_usage"],
    ["data: {broken}\n\n", "ai_invalid_response"],
  ])("rejects incomplete or malformed streams", async (body, code) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
    await expect(new GeminiProvider("secret-key", "model", 100, 100, 5_000)
      .stream(request, new AbortController().signal, () => undefined)).rejects.toMatchObject({ code });
  });

  it("accounts for cached, thought, and output tokens without double-counting cache", () => {
    expect(creditsForUsage({ promptTokenCount: 1_000, cachedContentTokenCount: 800, candidatesTokenCount: 100, thoughtsTokenCount: 100 })).toBe(3);
    expect(reservationCredits(request, 100, 100)).toBe(3);
  });
});

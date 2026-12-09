import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AnthropicProvider,
  anthropicCostMicrodollars,
  anthropicCreditsForUsage,
  anthropicReservationCredits,
  buildAnthropicMessages,
  DEFAULT_ANTHROPIC_MODEL,
} from "../src/anthropic.js";

function sseResponse(events: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(event));
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { "content-type": "text/event-stream" } });
}

describe("Anthropic pricing and credit accounting", () => {
  it("prices Claude Opus 5.5 at $0.001 per credit across input, cache write, cache read, and output", () => {
    // 35k cache write ($0.175 = 175k µ$) + 3k output ($0.060 = 60k µ$) = $0.235 -> 235 credits
    const coldTurn = {
      promptTokenCount: 35_000,
      cacheCreationTokenCount: 35_000,
      cachedContentTokenCount: 0,
      candidatesTokenCount: 3_000,
    };
    expect(anthropicCostMicrodollars(coldTurn, DEFAULT_ANTHROPIC_MODEL)).toBe(235_000);
    expect(anthropicCreditsForUsage(coldTurn, DEFAULT_ANTHROPIC_MODEL)).toBe(235);

    // 35k cache read ($0.007 = 7k µ$) + 2k cache write ($0.010 = 10k µ$) + 3k output ($0.060 = 60k µ$) = $0.077 -> 77 credits
    const warmTurn = {
      promptTokenCount: 37_000,
      cacheCreationTokenCount: 2_000,
      cachedContentTokenCount: 35_000,
      candidatesTokenCount: 3_000,
    };
    expect(anthropicCostMicrodollars(warmTurn, DEFAULT_ANTHROPIC_MODEL)).toBe(77_000);
    expect(anthropicCreditsForUsage(warmTurn, DEFAULT_ANTHROPIC_MODEL)).toBe(77);
  });

  it("reserves conservatively above worst-case output+thinking", () => {
    const reserved = anthropicReservationCredits(
      { instructions: "System prompt", turns: [{ text: "Break act two" }] },
      DEFAULT_ANTHROPIC_MODEL,
      8192,
      8192,
    );
    // 16384 * $20/MTok = $0.32768 -> >= 328 credits
    expect(reserved).toBeGreaterThanOrEqual(328);
  });
});

describe("buildAnthropicMessages", () => {
  it("maps model to assistant, merges consecutive same-role turns, and caches the penultimate turn", () => {
    const messages = buildAnthropicMessages([
      { role: "user", text: "First" },
      { role: "user", text: "More" },
      { role: "model", text: "Reply" },
      { role: "user", text: "Follow up" },
    ]);
    expect(messages).toEqual([
      { role: "user", content: "First\n\nMore" },
      { role: "assistant", content: [{ type: "text", text: "Reply", cache_control: { type: "ephemeral" } }] },
      { role: "user", content: "Follow up" },
    ]);
  });
});

describe("AnthropicProvider streaming", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("streams text deltas, ignores thinking deltas, sends cache headers, and reports usage", async () => {
    let capturedBody: Record<string, unknown> | undefined;
    let capturedHeaders: Record<string, string> | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      capturedHeaders = init?.headers as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        `event: message_start\ndata: ${JSON.stringify({
          type: "message_start",
          message: {
            usage: {
              input_tokens: 100,
              cache_creation_input_tokens: 2000,
              cache_read_input_tokens: 5000,
              output_tokens: 1,
            },
          },
        })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          delta: { type: "thinking_delta", thinking: "secret reasoning" },
        })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Beat " },
        })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          delta: { type: "text_delta", text: "one." },
        })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 500 },
        })}\n\n`,
      ]);
    }));

    const provider = new AnthropicProvider("sk-ant-test-key", "claude-opus-5-5", 4096, 2048, 30_000);
    const chunks: string[] = [];
    const usage = await provider.stream(
      {
        instructions: "You are a story editor.",
        turns: [{ role: "user", text: "Help with Act 2." }],
        json: false,
      },
      new AbortController().signal,
      (delta) => chunks.push(delta),
    );

    expect(chunks.join("")).toBe("Beat one.");
    expect(capturedHeaders?.["x-api-key"]).toBe("sk-ant-test-key");
    expect(capturedHeaders?.["anthropic-version"]).toBe("2026-10-21");
    expect(capturedBody?.model).toBe("claude-opus-5-5");
    expect(capturedBody?.max_tokens).toBe(6144);
    expect(capturedBody?.thinking).toBeUndefined();
    expect(capturedBody?.output_config).toEqual({ effort: "medium" });
    expect(capturedBody?.temperature).toBeUndefined();
    expect(capturedBody?.system).toEqual([
      { type: "text", text: "You are a story editor.", cache_control: { type: "ephemeral" } },
    ]);
    expect(usage).toEqual({
      promptTokenCount: 7100,
      cacheCreationTokenCount: 2000,
      cachedContentTokenCount: 5000,
      candidatesTokenCount: 500,
    });
  });

  it("disables thinking and reinforces JSON-only output when json is true", async () => {
    let capturedBody: Record<string, unknown> | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        `event: message_start\ndata: ${JSON.stringify({
          type: "message_start",
          message: { usage: { input_tokens: 50, output_tokens: 1 } },
        })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          delta: { type: "text_delta", text: "{\"ok\":true}" },
        })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 10 },
        })}\n\n`,
      ]);
    }));

    const provider = new AnthropicProvider("sk-ant-test-key", "claude-opus-5-5", 4096, 2048, 30_000);
    const chunks: string[] = [];
    await provider.stream(
      { instructions: "Return JSON.", turns: [{ role: "user", text: "Check" }], json: true },
      new AbortController().signal,
      (delta) => chunks.push(delta),
    );

    expect(chunks.join("")).toBe('{"ok":true}');
    expect(capturedBody?.thinking).toBeUndefined();
    expect(capturedBody?.output_config).toEqual({ effort: "low" });
    expect(capturedBody?.temperature).toBeUndefined();
    expect(capturedBody?.max_tokens).toBe(6144);
    expect(JSON.stringify(capturedBody?.system)).toContain("Respond with valid JSON only");
  });

  it("exchanges a GCP metadata OIDC token via Workload Identity Federation and caches it", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body?: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, headers, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.includes("metadata.google.internal")) {
        return new Response("gcp-oidc-jwt-token", { status: 200 });
      }
      if (url.includes("/v1/oauth/token")) {
        return new Response(JSON.stringify({ access_token: "anth-wif-token-123", expires_in: 3600 }), { status: 200 });
      }
      return sseResponse([
        `event: message_start\ndata: ${JSON.stringify({
          type: "message_start",
          message: { usage: { input_tokens: 10, output_tokens: 1 } },
        })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Hi!" },
        })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 5 },
        })}\n\n`,
      ]);
    }));

    const provider = new AnthropicProvider(
      {
        type: "gcp-wif",
        federationRuleId: "fdrl_test",
        organizationId: "org_test",
        serviceAccountId: "svac_test",
        workspaceId: "wrkspc_test",
      },
      "claude-opus-5-5",
      4096,
      0,
      30_000,
    );

    const out1: string[] = [];
    await provider.stream({ instructions: "Hi", turns: [{ role: "user", text: "One" }], json: false }, new AbortController().signal, (t) => out1.push(t));
    expect(out1.join("")).toBe("Hi!");

    // Second call should reuse the cached WIF token without hitting metadata or /v1/oauth/token again.
    const out2: string[] = [];
    await provider.stream({ instructions: "Hi", turns: [{ role: "user", text: "Two" }], json: false }, new AbortController().signal, (t) => out2.push(t));
    expect(out2.join("")).toBe("Hi!");

    expect(calls).toHaveLength(4); // metadata + oauth/token + messages #1 + messages #2
    expect(calls[0]?.headers["Metadata-Flavor"]).toBe("Google");
    expect(calls[1]?.body).toEqual({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: "gcp-oidc-jwt-token",
      federation_rule_id: "fdrl_test",
      organization_id: "org_test",
      service_account_id: "svac_test",
      workspace_id: "wrkspc_test",
    });
    expect(calls[2]?.headers.authorization).toBe("Bearer anth-wif-token-123");
    expect(calls[3]?.headers.authorization).toBe("Bearer anth-wif-token-123");
  });

  it("refunds reservation (actualCredits=0) when Anthropic rejects before streaming", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("rate limited", { status: 429 })));
    const provider = new AnthropicProvider("sk-ant-test-key", "claude-opus-5-5", 4096, 0, 30_000);
    await expect(
      provider.stream(
        { instructions: "Hi", turns: [{ role: "user", text: "Hi" }], json: false },
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toMatchObject({ status: 502, code: "ai_unavailable", actualCredits: 0 });
  });
});

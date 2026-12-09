import type { AIProvider, UsageMetadata } from "./types.js";
import { AppError } from "./errors.js";

/** USD per 1,000,000 tokens (= credits per 1,000 tokens at $0.001/credit). */
export interface AnthropicRates {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_TOKEN_URL = "https://api.anthropic.com/v1/oauth/token";
const GCP_METADATA_IDENTITY_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=https%3A%2F%2Fapi.anthropic.com&format=full";
const ANTHROPIC_VERSION = "2026-10-21";
const MIN_THINKING_BUDGET = 1024;
const TOKEN_REFRESH_MARGIN_MS = 60_000;
const DEFAULT_TOKEN_TTL_SECONDS = 600;

export type AnthropicAuth =
  | { type: "api-key"; apiKey: string }
  | {
    type: "gcp-wif";
    federationRuleId: string;
    organizationId: string;
    serviceAccountId: string;
    workspaceId: string;
  };

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

interface AnthropicEvent {
  type?: string;
  message?: { usage?: AnthropicUsage };
  delta?: { type?: string; text?: string; stop_reason?: string };
  usage?: AnthropicUsage;
  error?: { type?: string; message?: string };
}

/** Per-MTok USD pricing for Anthropic Claude models (standard synchronous tier). */
export function anthropicRatesForModel(model: string): AnthropicRates {
  const id = model.toLowerCase();
  if (id.startsWith("claude-opus-5-5") || id.startsWith("claude-opus-5.5")) {
    return { input: 4.0, cacheWrite: 5.0, cacheRead: 0.2, output: 20.0 };
  }
  if (id.startsWith("claude-opus-")) {
    return { input: 5.0, cacheWrite: 6.25, cacheRead: 0.5, output: 25.0 };
  }
  if (id.startsWith("claude-sonnet-")) {
    return { input: 3.0, cacheWrite: 3.75, cacheRead: 0.3, output: 15.0 };
  }
  if (id.startsWith("claude-haiku-")) {
    return { input: 1.0, cacheWrite: 1.25, cacheRead: 0.1, output: 5.0 };
  }
  // Conservative fallback: default to Opus 5.5 rates.
  return { input: 4.0, cacheWrite: 5.0, cacheRead: 0.2, output: 20.0 };
}

/** Exact estimated provider cost in microdollars ($0.000001). */
export function anthropicCostMicrodollars(usage: UsageMetadata, model: string): number {
  const rates = anthropicRatesForModel(model);
  const cacheWrite = usage.cacheCreationTokenCount ?? 0;
  const cacheRead = usage.cachedContentTokenCount ?? 0;
  const uncachedInput = Math.max(0, (usage.promptTokenCount ?? 0) - cacheWrite - cacheRead);
  const output = (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0);
  const microdollars =
    uncachedInput * rates.input +
    cacheWrite * rates.cacheWrite +
    cacheRead * rates.cacheRead +
    output * rates.output;
  return Math.max(0, Math.round(microdollars));
}

/** One credit equals $0.001 (1,000 microdollars) of provider API cost. */
export function anthropicCreditsForUsage(usage: UsageMetadata, model: string): number {
  const microdollars = anthropicCostMicrodollars(usage, model);
  return Math.max(1, Math.ceil(microdollars / 1000));
}

/** Conservative pre-flight reservation for Anthropic requests at $0.001/credit. */
export function anthropicReservationCredits(
  request: { instructions: string; turns: Array<{ text: string }> },
  model: string,
  maxOutputTokens: number,
  maxThinkingTokens: number,
): number {
  const rates = anthropicRatesForModel(model);
  const inputBytes = Buffer.byteLength(request.instructions, "utf8")
    + request.turns.reduce((sum, turn) => sum + Buffer.byteLength(turn.text, "utf8"), 0);
  // 0.5 tokens/byte is conservative for English/screenplay UTF-8 (typically ~0.25-0.3 tokens/byte)
  // while avoiding over-blocking writers near the end of their allowance.
  const estimatedInputTokens = Math.ceil(inputBytes * 0.5) + 32 + request.turns.length * 8;
  const maxOutputWithThinking = maxOutputTokens + (maxThinkingTokens >= MIN_THINKING_BUDGET ? maxThinkingTokens : 0);
  const worstMicrodollars = estimatedInputTokens * rates.cacheWrite + maxOutputWithThinking * rates.output;
  return Math.max(1, Math.ceil(worstMicrodollars / 1000));
}

interface AnthropicTextBlock {
  type: "text";
  text: string;
  cache_control?: { type: "ephemeral" };
}

interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | AnthropicTextBlock[];
}

/**
 * Convert Pica's turns into Anthropic Messages format:
 * - maps `model` -> `assistant`
 * - merges consecutive same-role turns (Anthropic requires alternating roles)
 * - places an ephemeral cache breakpoint on the penultimate turn so multi-turn
 *   Writers' Room conversations reuse the cached prefix at 95% off
 */
export function buildAnthropicMessages(turns: Array<{ role: "user" | "model"; text: string }>): AnthropicMessage[] {
  const merged: Array<{ role: "user" | "assistant"; text: string }> = [];
  for (const turn of turns) {
    const role = turn.role === "model" ? "assistant" : "user";
    const last = merged[merged.length - 1];
    if (last && last.role === role) {
      last.text = `${last.text}\n\n${turn.text}`;
    } else {
      merged.push({ role, text: turn.text });
    }
  }
  const cacheIndex = merged.length >= 2 ? merged.length - 2 : -1;
  return merged.map((turn, index) => {
    if (index === cacheIndex) {
      return {
        role: turn.role,
        content: [{ type: "text", text: turn.text, cache_control: { type: "ephemeral" } }],
      };
    }
    return { role: turn.role, content: turn.text };
  });
}

export class AnthropicProvider implements AIProvider {
  readonly providerName = "anthropic";
  private readonly auth: AnthropicAuth;
  private cachedToken: { value: string; expiresAtMs: number } | undefined;
  private inflightToken: Promise<string> | undefined;

  constructor(
    auth: string | AnthropicAuth,
    private readonly model: string,
    private readonly maxOutputTokens: number,
    private readonly maxThinkingTokens: number,
    private readonly timeoutMs: number,
  ) {
    this.auth = typeof auth === "string" ? { type: "api-key", apiKey: auth } : auth;
  }

  private async authHeader(signal: AbortSignal): Promise<Record<string, string>> {
    if (this.auth.type === "api-key") {
      return { "x-api-key": this.auth.apiKey };
    }
    const token = await this.getFederatedToken(this.auth, signal);
    return { authorization: `Bearer ${token}` };
  }

  private async getFederatedToken(
    wif: Extract<AnthropicAuth, { type: "gcp-wif" }>,
    signal: AbortSignal,
  ): Promise<string> {
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAtMs - TOKEN_REFRESH_MARGIN_MS) {
      return this.cachedToken.value;
    }
    if (!this.inflightToken) {
      this.inflightToken = this.exchangeGcpToken(wif, signal).finally(() => {
        this.inflightToken = undefined;
      });
    }
    return this.inflightToken;
  }

  private async exchangeGcpToken(
    wif: Extract<AnthropicAuth, { type: "gcp-wif" }>,
    signal: AbortSignal,
  ): Promise<string> {
    const metadataResponse = await fetch(GCP_METADATA_IDENTITY_URL, {
      method: "GET",
      signal,
      headers: { "Metadata-Flavor": "Google" },
    });
    if (!metadataResponse.ok) {
      console.error(`[anthropic] stage=gcp_metadata status=${metadataResponse.status}`);
      throw new AppError(502, "ai_unavailable", "Pica is temporarily unavailable.", 0);
    }
    const jwt = (await metadataResponse.text()).trim();
    if (!jwt) {
      console.error("[anthropic] stage=gcp_metadata error=empty_jwt");
      throw new AppError(502, "ai_unavailable", "Pica is temporarily unavailable.", 0);
    }

    const tokenResponse = await fetch(ANTHROPIC_TOKEN_URL, {
      method: "POST",
      signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt,
        federation_rule_id: wif.federationRuleId,
        organization_id: wif.organizationId,
        service_account_id: wif.serviceAccountId,
        workspace_id: wif.workspaceId,
      }),
    });
    if (!tokenResponse.ok) {
      const detail = await safeAnthropicErrorDetail(tokenResponse);
      console.error(`[anthropic] stage=wif_exchange status=${tokenResponse.status} detail=${detail}`);
      throw new AppError(502, "ai_unavailable", "Pica is temporarily unavailable.", 0);
    }
    const data = (await tokenResponse.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof data.access_token !== "string" || !data.access_token) {
      throw new AppError(502, "ai_unavailable", "Pica is temporarily unavailable.", 0);
    }
    const ttlSeconds = typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 0
      ? data.expires_in
      : DEFAULT_TOKEN_TTL_SECONDS;
    this.cachedToken = {
      value: data.access_token,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    };
    return data.access_token;
  }

  creditsForUsage(usage: UsageMetadata): number {
    return anthropicCreditsForUsage(usage, this.model);
  }

  reservationCredits(request: { instructions: string; turns: Array<{ text: string }> }): number {
    return anthropicReservationCredits(request, this.model, this.maxOutputTokens, this.maxThinkingTokens);
  }

  costMicrodollars(usage: UsageMetadata): number {
    return anthropicCostMicrodollars(usage, this.model);
  }

  async stream(
    request: { instructions: string; turns: Array<{ role: "user" | "model"; text: string }>; json: boolean },
    clientSignal: AbortSignal,
    onDelta: (text: string) => void,
  ): Promise<UsageMetadata> {
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const signal = AbortSignal.any([clientSignal, deadline]);
    const systemText = request.json
      ? `${request.instructions}\n\nRespond with valid JSON only. Do not wrap the JSON in markdown code fences or include any text outside the JSON.`
      : request.instructions;

    const payload: Record<string, unknown> = {
      model: this.model,
      stream: true,
      max_tokens: this.maxOutputTokens + (this.maxThinkingTokens >= MIN_THINKING_BUDGET ? this.maxThinkingTokens : 0),
      system: [{ type: "text", text: systemText, cache_control: { type: "ephemeral" } }],
      messages: buildAnthropicMessages(request.turns),
      output_config: { effort: request.json ? "low" : "medium" },
    };

    let response: Response;
    try {
      const authHeaders = await this.authHeader(signal);
      response = await fetch(ANTHROPIC_API_URL, {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          "anthropic-version": ANTHROPIC_VERSION,
          ...authHeaders,
        },
        body: JSON.stringify(payload),
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable(deadline.aborted, "ai_unavailable", clientSignal.aborted ? undefined : 0);
    }
    if (!response.ok || !response.body) {
      const detail = await safeAnthropicErrorDetail(response);
      console.error(`[anthropic] stage=messages status=${response.status} model=${this.model} detail=${detail}`);
      throw new AppError(502, "ai_unavailable", "Pica is temporarily unavailable.", 0);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    let inputTokens: number | undefined;
    let cacheCreationTokens = 0;
    let cacheReadTokens = 0;
    let outputTokens: number | undefined;
    let stopReason: string | undefined;

    const mergeUsage = (u: AnthropicUsage | undefined) => {
      if (!u) return;
      if (u.input_tokens !== undefined) inputTokens = u.input_tokens;
      if (u.cache_creation_input_tokens !== undefined) cacheCreationTokens = u.cache_creation_input_tokens;
      if (u.cache_read_input_tokens !== undefined) cacheReadTokens = u.cache_read_input_tokens;
      if (u.output_tokens !== undefined) outputTokens = u.output_tokens;
    };

    const currentUsage = (): UsageMetadata | undefined => {
      if (!validCount(inputTokens) || !validCount(outputTokens)) return undefined;
      if (!validCount(cacheCreationTokens) || !validCount(cacheReadTokens)) return undefined;
      return {
        promptTokenCount: inputTokens + cacheCreationTokens + cacheReadTokens,
        cacheCreationTokenCount: cacheCreationTokens,
        cachedContentTokenCount: cacheReadTokens,
        candidatesTokenCount: outputTokens,
      };
    };

    const consume = (event: string) => {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (!data) return;
      let parsed: AnthropicEvent;
      try {
        parsed = JSON.parse(data) as AnthropicEvent;
      } catch {
        throw new AppError(502, "ai_invalid_response", "Pica returned an incomplete response.");
      }
      if (parsed.type === "error" || parsed.error) {
        const usage = currentUsage();
        throw new AppError(
          502,
          "ai_unavailable",
          "Pica is temporarily unavailable.",
          usage ? this.creditsForUsage(usage) : undefined,
        );
      }
      if (parsed.type === "message_start") {
        mergeUsage(parsed.message?.usage);
      } else if (parsed.type === "content_block_delta") {
        if (parsed.delta?.type === "text_delta" && parsed.delta.text) {
          onDelta(parsed.delta.text);
        }
      } else if (parsed.type === "message_delta") {
        if (parsed.delta?.stop_reason) stopReason = parsed.delta.stop_reason;
        mergeUsage(parsed.usage);
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        buffered += decoder.decode(value, { stream: !done });
        buffered = buffered.replace(/\r\n/g, "\n");
        let boundary = buffered.indexOf("\n\n");
        while (boundary >= 0) {
          consume(buffered.slice(0, boundary));
          buffered = buffered.slice(boundary + 2);
          boundary = buffered.indexOf("\n\n");
        }
        if (done) break;
      }
      if (buffered.trim()) consume(buffered);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable(deadline.aborted, "ai_incomplete");
    } finally {
      await reader.cancel().catch(() => undefined);
    }

    const usage = currentUsage();
    if (stopReason !== "end_turn") {
      throw new AppError(
        502,
        "ai_incomplete",
        "Pica could not complete this response.",
        usage ? this.creditsForUsage(usage) : undefined,
      );
    }
    if (!usage) {
      throw new AppError(502, "ai_invalid_usage", "Pica returned incomplete usage information.");
    }
    return usage;
  }
}

function validCount(value: number | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function unavailable(timedOut: boolean, code = "ai_unavailable", actualCredits?: number): AppError {
  return new AppError(
    502,
    timedOut ? "ai_timeout" : code,
    timedOut ? "Pica took too long to respond." : "Pica is temporarily unavailable.",
    actualCredits,
  );
}

/** Extract only error type/code/message from an Anthropic JSON error body (never secrets or prompts). */
async function safeAnthropicErrorDetail(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as {
      error?: string | { type?: string; message?: string };
      error_description?: string;
    };
    if (typeof body.error === "string") {
      return `${body.error}${body.error_description ? `: ${body.error_description.slice(0, 200)}` : ""}`;
    }
    if (body.error && typeof body.error === "object") {
      return `${body.error.type ?? "unknown"}: ${(body.error.message ?? "").slice(0, 200)}`;
    }
  } catch { /* non-JSON error body */ }
  return "non_json";
}

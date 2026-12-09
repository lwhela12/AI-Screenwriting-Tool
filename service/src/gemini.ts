import type { AIProvider, UsageMetadata } from "./types.js";
import { AppError } from "./errors.js";

interface GeminiChunk {
  candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
  usageMetadata?: UsageMetadata;
  error?: unknown;
}

const SAFETY_SETTINGS = [
  "HARM_CATEGORY_HARASSMENT",
  "HARM_CATEGORY_HATE_SPEECH",
  "HARM_CATEGORY_SEXUALLY_EXPLICIT",
  "HARM_CATEGORY_DANGEROUS_CONTENT",
].map((category) => ({ category, threshold: "BLOCK_NONE" }));

export class GeminiProvider implements AIProvider {
  readonly providerName = "gemini";

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly maxOutputTokens: number,
    private readonly maxThinkingTokens: number,
    private readonly timeoutMs: number,
  ) {}

  async stream(
    request: { instructions: string; turns: Array<{ role: "user" | "model"; text: string }>; json: boolean },
    clientSignal: AbortSignal,
    onDelta: (text: string) => void,
  ): Promise<UsageMetadata> {
    const url = new URL(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:streamGenerateContent`);
    url.searchParams.set("alt", "sse");
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const signal = AbortSignal.any([clientSignal, deadline]);
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST", signal,
        headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.instructions }] },
          contents: request.turns.map((turn) => ({ role: turn.role, parts: [{ text: turn.text }] })),
          safetySettings: SAFETY_SETTINGS,
          generationConfig: {
            temperature: request.json ? 0.3 : 0.8,
            maxOutputTokens: this.maxOutputTokens,
            thinkingConfig: { thinkingBudget: this.maxThinkingTokens },
            ...(request.json ? { responseMimeType: "application/json" } : {}),
          },
        }),
      });
    } catch {
      throw unavailable(deadline.aborted, "ai_unavailable", clientSignal.aborted ? undefined : 0);
    }
    if (!response.ok || !response.body) throw new AppError(502, "ai_unavailable", "Pica is temporarily unavailable.", 0);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    let usage: UsageMetadata | undefined;
    let finishReason: string | undefined;
    const consume = (event: string) => {
      const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart()).join("\n");
      if (!data || data === "[DONE]") return;
      let chunk: GeminiChunk;
      try { chunk = JSON.parse(data) as GeminiChunk; }
      catch { throw new AppError(502, "ai_invalid_response", "Pica returned an incomplete response."); }
      if (chunk.error) throw new AppError(502, "ai_unavailable", "Pica is temporarily unavailable.");
      for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
        if (!part.thought && part.text) onDelta(part.text);
      }
      if (chunk.candidates?.[0]?.finishReason) finishReason = chunk.candidates[0].finishReason;
      if (chunk.usageMetadata) usage = chunk.usageMetadata;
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
    if (finishReason !== "STOP") {
      throw new AppError(
        502,
        "ai_incomplete",
        "Pica could not complete this response.",
        validUsage(usage) ? creditsForUsage(usage) : undefined,
      );
    }
    if (!validUsage(usage)) throw new AppError(502, "ai_invalid_usage", "Pica returned incomplete usage information.");
    return usage;
  }
}

/** One credit equals 100 weighted tokens. Uncached input=0.25, cached input=0.05, output/thoughts=1. */
export function creditsForUsage(usage: UsageMetadata): number {
  const cached = usage.cachedContentTokenCount ?? 0;
  const uncached = Math.max(0, (usage.promptTokenCount ?? 0) - cached);
  const weighted = uncached * 0.25 + cached * 0.05
    + (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0);
  return Math.max(1, Math.ceil(weighted / 100));
}

/** UTF-8 bytes are a conservative upper bound on input tokens for quota reservation. */
export function reservationCredits(
  request: { instructions: string; turns: Array<{ text: string }> },
  maxOutputTokens: number,
  maxThinkingTokens: number,
): number {
  const inputBytes = Buffer.byteLength(request.instructions, "utf8")
    + request.turns.reduce((sum, turn) => sum + Buffer.byteLength(turn.text, "utf8"), 0);
  const wrapperTokenCeiling = 32 + request.turns.length * 8;
  return Math.max(1, Math.ceil((inputBytes * 0.25 + wrapperTokenCeiling * 0.25 + maxOutputTokens + maxThinkingTokens) / 100));
}

function validUsage(usage: UsageMetadata | undefined): usage is UsageMetadata {
  return !!usage && validCount(usage.promptTokenCount) && validCount(usage.candidatesTokenCount)
    && optionalCount(usage.thoughtsTokenCount) && optionalCount(usage.cachedContentTokenCount);
}

function validCount(value: number | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function optionalCount(value: number | undefined): boolean {
  return value === undefined || validCount(value);
}

function unavailable(timedOut: boolean, code = "ai_unavailable", actualCredits?: number): AppError {
  return new AppError(
    502,
    timedOut ? "ai_timeout" : code,
    timedOut ? "Pica took too long to respond." : "Pica is temporarily unavailable.",
    actualCredits,
  );
}

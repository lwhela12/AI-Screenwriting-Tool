import { z } from "zod";
import type { AuthProvider, AuthSession, Identity } from "./types.js";
import { AppError } from "./errors.js";

export interface SupabaseAuthProviderOptions {
  url: string;
  publishableKey: string;
}

const tokenSchema = z.string().min(1).max(8192).regex(/^[A-Za-z0-9._~-]+$/);
const userSchema = z.object({
  id: z.uuid(),
  email: z.email().max(254),
  email_confirmed_at: z.iso.datetime({ offset: true }),
  is_anonymous: z.literal(false).optional(),
});
const sessionSchema = z.object({
  access_token: tokenSchema.regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
  refresh_token: tokenSchema,
  token_type: z.literal("bearer"),
  expires_in: z.number().int().positive().max(604800),
  expires_at: z.number().int().positive().safe().optional(),
  user: userSchema,
});
const responseLimit = 64 * 1024;

/** Stateless REST adapter: Supabase owns OTP delivery, sessions, and refresh rotation. */
export class SupabaseAuthProvider implements AuthProvider {
  private readonly baseURL: string;
  private readonly publishableKey: string;

  constructor(options: SupabaseAuthProviderOptions) {
    const url = new URL(options.url);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) ||
      url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) {
      throw new Error("Supabase URL must be an HTTPS project origin (HTTP loopback is allowed for local development).");
    }
    if (!/^sb_publishable_[A-Za-z0-9_-]{1,512}$/.test(options.publishableKey)) throw new Error("Use a Supabase publishable key, not a privileged secret key.");
    this.baseURL = `${url.origin}/auth/v1`;
    this.publishableKey = options.publishableKey;
  }

  /** Supabase's email template must contain {{ .Token }} for the native code flow. */
  async sendCode(email: string): Promise<void> {
    const result = await this.request("/otp", "POST", { email: normalizeEmail(email), create_user: true });
    if (!z.object({}).safeParse(result).success) throw unavailable();
  }

  async verifyCode(email: string, code: string): Promise<AuthSession> {
    const normalized = normalizeEmail(email);
    if (!/^\d{6,10}$/.test(code)) throw invalidRequest();
    const startedAt = Math.floor(Date.now() / 1000);
    const result = await this.request("/verify", "POST", { email: normalized, token: code, type: "email" });
    const session = parseSession(result, startedAt);
    if (session.email.toLowerCase() !== normalized) throw unavailable();
    return session;
  }

  /** Validate with Auth on every request; never authorize from locally decoded JWTs. */
  async authenticate(header: string | undefined): Promise<Identity> {
    const accessToken = bearer(header);
    const result = userSchema.safeParse(await this.request("/user", "GET", undefined, accessToken, true));
    if (!result.success) throw unavailable();
    return { subject: result.data.id, email: result.data.email, verifiedAt: result.data.email_confirmed_at, accessToken };
  }

  async refresh(refreshToken: string): Promise<AuthSession> {
    validateToken(refreshToken);
    const startedAt = Math.floor(Date.now() / 1000);
    return parseSession(await this.request("/token?grant_type=refresh_token", "POST", { refresh_token: refreshToken }, undefined, true), startedAt);
  }

  /** Revoke this device's session. JWTs remain valid to signature-only consumers until expiry. */
  async logout(accessToken: string): Promise<void> {
    validateToken(accessToken);
    await this.request("/logout?scope=local", "POST", undefined, accessToken, true, 204);
  }

  private async request(path: string, method: "GET" | "POST", body?: object, accessToken?: string, credentialRequest = false, expectedStatus = 200): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const headers: Record<string, string> = { apikey: this.publishableKey, accept: "application/json" };
      if (accessToken) headers.authorization = `Bearer ${accessToken}`;
      if (body) headers["content-type"] = "application/json";
      const response = await fetch(`${this.baseURL}${path}`, {
        method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal, redirect: "error", cache: "no-store",
      });
      if (response.status !== expectedStatus) {
        await response.body?.cancel();
        if (response.status === 429) throw new AppError(429, "authentication_rate_limited", "Too many sign-in requests. Please try again later.");
        if ([400, 401, 403, 422].includes(response.status)) throw credentialRequest ? unauthorized() : invalidRequest();
        throw unavailable();
      }
      if (expectedStatus === 204) return undefined;
      if (!response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
        await response.body?.cancel();
        throw unavailable();
      }
      return await readBoundedJSON(response);
    } catch (error) {
      // Provider error bodies and transport details can contain credentials or account data.
      if (error instanceof AppError) throw error;
      throw unavailable();
    } finally { clearTimeout(timer); }
  }
}

export function bearer(header: string | undefined): string {
  if (!header?.startsWith("Bearer ")) throw unauthorized();
  const token = header.slice(7);
  validateToken(token);
  return token;
}

function validateToken(token: string): void {
  if (!tokenSchema.safeParse(token).success) throw unauthorized();
}

function normalizeEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!z.email().max(254).safeParse(normalized).success) throw invalidRequest();
  return normalized;
}

function parseSession(value: unknown, startedAt: number): AuthSession {
  const result = sessionSchema.safeParse(value);
  if (!result.success) throw unavailable();
  const session = result.data;
  const expiresAt = session.expires_at ?? startedAt + session.expires_in;
  if (expiresAt <= Math.floor(Date.now() / 1000) || expiresAt > startedAt + 604800) throw unavailable();
  return { accessToken: session.access_token, refreshToken: session.refresh_token, expiresAt, email: session.user.email };
}

/** Bound decoded response bytes as well as fetch time, including chunked responses. */
async function readBoundedJSON(response: Response): Promise<unknown> {
  if (!response.body || Number(response.headers.get("content-length")) > responseLimit) {
    await response.body?.cancel();
    throw unavailable();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > responseLimit) {
        await reader.cancel();
        throw unavailable();
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function unauthorized(): AppError { return new AppError(401, "unauthorized", "Sign in is required."); }
function invalidRequest(): AppError { return new AppError(400, "authentication_failed", "The sign-in request could not be verified. Request a new code and try again."); }
function unavailable(): AppError { return new AppError(503, "authentication_unavailable", "Sign in is temporarily unavailable. Please try again."); }

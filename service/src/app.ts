import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import type { AIProvider, AuthProvider, BillingProvider, Identity, UsageStore, UsageTelemetry } from "./types.js";
import { publicOffers, type Catalog } from "./plans.js";
import { AppError, safeMessage } from "./errors.js";
import { bearer } from "./auth.js";
import { creditsForUsage, reservationCredits } from "./gemini.js";

const emailBody = z.object({ email: z.string().trim().toLowerCase().email().max(320) }).strict();
const verifyBody = emailBody.extend({ code: z.string().trim().min(4).max(12) }).strict();
// Refresh tokens are opaque provider credentials, not JWTs. Supabase can issue
// tokens shorter than 20 characters; the provider verifies their authenticity.
const refreshBody = z.object({ refreshToken: z.string().min(1).max(8192) }).strict();
const emptyBody = z.object({}).strict();
const aiBody = z.object({
  requestId: z.string().uuid(),
  instructions: z.string().min(1).max(450_000),
  turns: z.array(z.object({ role: z.enum(["user", "model"]), text: z.string().min(1).max(600_000) }).strict()).min(1).max(50),
  json: z.boolean(),
}).strict().superRefine((value, context) => {
  const characters = value.instructions.length + value.turns.reduce((sum, turn) => sum + turn.text.length, 0);
  if (characters > 600_000) context.addIssue({ code: "custom", message: "AI context is too large." });
});

export interface AppDependencies {
  auth: AuthProvider;
  billing: BillingProvider;
  ai: AIProvider;
  store: UsageStore;
  billingEnabled: boolean;
  catalog?: Catalog;
  model: string;
  maxOutputTokens: number;
  maxThinkingTokens: number;
  trustProxyHops?: number;
  testAccountEmails?: readonly string[];
}

export function buildApp(deps: AppDependencies) {
  const allowedEmails = deps.testAccountEmails === undefined ? undefined
    : new Set(deps.testAccountEmails.map((email) => email.trim().toLowerCase()));
  const requireAllowedEmail = (email: string): void => {
    if (allowedEmails && !allowedEmails.has(email.trim().toLowerCase())) {
      throw new AppError(403, "account_unavailable", "This account cannot access the service.");
    }
  };
  // Check provider-verified identity on every protected route, including direct Supabase sessions.
  const requireAllowedIdentity = async (request: FastifyRequest): Promise<Identity> => {
    const identity = await deps.auth.authenticate(request.headers.authorization);
    requireAllowedEmail(identity.email);
    return identity;
  };
  const trustedHops = deps.trustProxyHops ?? 0;
  const app = Fastify({
    logger: false,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: trustedHops > 0 ? (_address: string, hop: number) => hop < trustedHops : false,
  });
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
  app.addHook("onSend", async (request, reply, payload) => {
    if (request.url.startsWith("/v1/auth/") || request.url === "/v1/account") reply.header("cache-control", "no-store");
    return payload;
  });

  app.setErrorHandler((error, _request, reply) => {
    const safe = error instanceof ZodError
      ? { status: 400, code: "invalid_request", message: error.issues[0]?.message ?? "Invalid request." }
      : safeMessage(error);
    void reply.status(safe.status).send({ error: { code: safe.code, message: safe.message } });
  });

  app.get("/", async (_request, reply) => reply.type("text/html").send(
    "<!doctype html><meta charset=utf-8><title>Pica</title><main><h1>Pica</h1><p>Return to Pica and choose Refresh to update your subscription.</p></main>",
  ));
  app.get("/healthz", async () => ({ ok: true }));
  app.get("/v1/config", async () => ({ auth: { method: "email-code" }, billingEnabled: deps.billingEnabled, ...(deps.catalog ? { offers: publicOffers(deps.catalog) } : {}) }));
  app.get("/billing/complete", async (_request, reply) => reply.type("text/html").send(
    "<!doctype html><meta charset=utf-8><title>Pica billing</title><p>Payment submitted. Return to Pica; access appears after payment is verified.</p>",
  ));
  app.get("/billing/cancelled", async (_request, reply) => reply.type("text/html").send(
    "<!doctype html><meta charset=utf-8><title>Pica billing</title><p>Checkout was cancelled. You can return to Pica.</p>",
  ));

  app.post("/v1/auth/code", async (request) => {
    const { email } = parseBody(request, emailBody);
    requireAllowedEmail(email);
    await enforceRateLimit(deps.store, "auth-code-email", email, 5, 900);
    await enforceRateLimit(deps.store, "auth-code-ip", request.ip, 20, 900);
    await deps.auth.sendCode(email);
    return { sent: true };
  });

  app.post("/v1/auth/verify", async (request) => {
    const { email, code } = parseBody(request, verifyBody);
    requireAllowedEmail(email);
    await enforceRateLimit(deps.store, "auth-verify-email", email, 10, 900);
    await enforceRateLimit(deps.store, "auth-verify-ip", request.ip, 40, 900);
    const session = await deps.auth.verifyCode(email, code);
    requireAllowedEmail(session.email);
    const identity = await deps.auth.authenticate(`Bearer ${session.accessToken}`);
    requireAllowedEmail(identity.email);
    await deps.store.account(identity);
    return session;
  });

  app.post("/v1/auth/refresh", async (request) => {
    const { refreshToken } = parseBody(request, refreshBody);
    await enforceRateLimit(deps.store, "auth-refresh-ip", request.ip, 60, 900);
    const session = await deps.auth.refresh(refreshToken);
    requireAllowedEmail(session.email);
    return session;
  });

  app.post("/v1/auth/logout", async (request, reply) => {
    try {
      await deps.auth.logout(bearer(request.headers.authorization));
    } catch {
      // Logout is best effort; the client must always be able to clear its local session.
    }
    return reply.status(204).send();
  });

  app.get("/v1/account", async (request) => {
    const identity = await requireAllowedIdentity(request);
    const account = await deps.store.account(identity);
    return { ...account, model: deps.model };
  });

  app.post("/v1/billing/checkout", async (request) => {
    const { plan } = parseBody(request, z.object({ plan: z.enum(["plus", "pro"]).optional() }).strict());
    const identity = await requireAllowedIdentity(request);
    if (!deps.billingEnabled) throw new AppError(400, "plan_unavailable", "This plan is not available yet.");
    const account = await deps.store.account(identity);
    if (account.subscription.isPaid ?? (account.subscription.status === "active" && account.subscription.canUseAI)) throw new AppError(409, "subscription_active", "This account already has an active subscription.");
    const customer = await deps.store.ensureStripeCustomer(identity, () => deps.billing.createCustomer(identity));
    const checkout = await deps.store.withBillingLock(identity, () => deps.billing.createCheckout(customer, identity, plan));
    return { url: requireHttps(checkout.url) };
  });

  app.post("/v1/billing/credits/checkout", async request => {
    const { pack }=parseBody(request,z.object({pack:z.literal('credits-1500')}).strict());
    const identity=await requireAllowedIdentity(request);
    if(!deps.billingEnabled || !deps.billing.createCreditCheckout || (deps.catalog && !deps.catalog.creditPacks.some(p=>p.id===pack))) throw new AppError(400,'pack_unavailable','Credit packs are not available yet.');
    await deps.store.account(identity);
    const customer=await deps.store.ensureStripeCustomer(identity,()=>deps.billing.createCustomer(identity));
    const checkout=await deps.store.withBillingLock(identity,()=>deps.billing.createCreditCheckout!(customer,identity,pack));
    return {url:requireHttps(checkout.url)};
  });

  app.post("/v1/billing/portal", async (request) => {
    parseBody(request, emptyBody);
    const identity = await requireAllowedIdentity(request);
    const customer = await deps.store.stripeCustomer(identity);
    if (!customer) throw new AppError(404, "billing_account_missing", "No billing account was found.");
    return { url: requireHttps(await deps.billing.createPortal(customer)) };
  });

  app.post("/v1/billing/webhook", async (request) => {
    const raw = rawBody(request);
    const event = await deps.billing.verifyWebhook(raw, headerValue(request.headers["stripe-signature"]));
    if (event.subscriptionId) {
      await deps.store.processStripeEvent(
        event.id,
        event.created,
        event.subscriptionId,
        () => deps.billing.canonicalSubscription(event),
      );
    }
    if(event.paymentIntentId && deps.store.processCreditPurchase && deps.billing.canonicalCreditPurchase) {
      await deps.store.processCreditPurchase(event,()=>deps.billing.canonicalCreditPurchase!(event));
    }
    return { received: true };
  });

  app.post("/v1/ai/respond", async (request, reply) => {
    const body = parseBody(request, aiBody);
    const identity = await requireAllowedIdentity(request);
    await enforceRateLimit(deps.store, "ai-account", identity.subject, 10, 60);
    const reserved = deps.ai.reservationCredits
      ? deps.ai.reservationCredits(body)
      : reservationCredits(body, deps.maxOutputTokens, deps.maxThinkingTokens);
    await deps.store.reserve(identity, body.requestId, reserved);

    reply.hijack();
    reply.raw.statusCode = 200;
    reply.raw.setHeader("content-type", "text/event-stream; charset=utf-8");
    reply.raw.setHeader("cache-control", "no-cache, no-transform");
    reply.raw.setHeader("x-accel-buffering", "no");
    const abort = new AbortController();
    reply.raw.once("close", () => abort.abort());
    const send = (value: unknown) => {
      if (!reply.raw.destroyed) reply.raw.write(`data: ${JSON.stringify(value)}\n\n`);
    };
    const providerName = deps.ai.providerName ?? "gemini";
    try {
      const usage = await deps.ai.stream(body, abort.signal, (text) => send({ type: "delta", text }));
      const credits = deps.ai.creditsForUsage ? deps.ai.creditsForUsage(usage) : creditsForUsage(usage);
      const cacheWrite = usage.cacheCreationTokenCount ?? 0;
      const cacheRead = usage.cachedContentTokenCount ?? 0;
      const uncachedInput = Math.max(0, (usage.promptTokenCount ?? 0) - cacheWrite - cacheRead);
      const telemetry: UsageTelemetry = {
        provider: providerName,
        model: deps.model,
        inputTokens: uncachedInput,
        cacheWriteTokens: cacheWrite,
        cacheReadTokens: cacheRead,
        outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
        ...(deps.ai.costMicrodollars ? { estimatedCostMicrodollars: deps.ai.costMicrodollars(usage) } : {}),
      };
      await deps.store.reconcile(identity, body.requestId, credits, telemetry);
      send({ type: "done", model: deps.model, usage: { credits, unit: "credits" } });
    } catch (error) {
      const errorCode = error instanceof AppError ? error.code : "internal_error";
      if (error instanceof AppError && error.actualCredits === 0 && !abort.signal.aborted) {
        try {
          await deps.store.cancelReservation?.(identity, body.requestId, {
            provider: providerName,
            model: deps.model,
            errorCode,
          });
        } catch { /* retain reservation if store fails */ }
      } else if (error instanceof AppError && typeof error.actualCredits === "number" && error.actualCredits > 0) {
        try {
          await deps.store.reconcile(identity, body.requestId, error.actualCredits, {
            provider: providerName,
            model: deps.model,
            errorCode,
          });
        } catch { /* retain reservation if store fails */ }
      }
      if (!abort.signal.aborted) {
        const safe = safeMessage(error);
        send({ type: "error", message: safe.message, code: safe.code });
      }
    } finally {
      // Lease expiry also releases crashed instances; never refund unknown provider usage.
      try { await deps.store.release?.(identity, body.requestId); } catch { /* lease expires */ }
      if (!reply.raw.destroyed) reply.raw.end();
    }
  });

  return app;
}

function rawBody(request: FastifyRequest): Buffer {
  if (!Buffer.isBuffer(request.body)) throw new AppError(400, "invalid_request", "A JSON request body is required.");
  return request.body;
}

function parseBody<T>(request: FastifyRequest, schema: z.ZodType<T>): T {
  const raw = rawBody(request);
  let value: unknown;
  try { value = JSON.parse(raw.toString("utf8")); }
  catch { throw new AppError(400, "invalid_request", "The request body must be valid JSON."); }
  return schema.parse(value);
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

async function enforceRateLimit(store: UsageStore, bucket: string, key: string, limit: number, seconds: number): Promise<void> {
  if (!await store.rateLimit(bucket, key, limit, seconds)) throw new AppError(429, "rate_limited", "Please wait before trying again.");
}

function requireHttps(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:") throw new AppError(502, "billing_unavailable", "Subscription options are temporarily unavailable.");
  return value;
}

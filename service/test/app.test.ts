import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { AppError } from "../src/errors.js";
import type {
  AccountSnapshot, AIProvider, AuthProvider, AuthSession, BillingProvider, CanonicalSubscription,
  Identity, UsageStore, VerifiedBillingEvent,
} from "../src/types.js";

const identity: Identity = { subject: "11111111-1111-4111-8111-111111111111", email: "writer@example.com", accessToken: "valid" };

class FakeAuth implements AuthProvider {
  async authenticate(header: string | undefined) {
    if (header !== "Bearer valid" && header !== `Bearer ${session().accessToken}`) throw new AppError(401, "unauthorized", "Sign in is required.");
    return identity;
  }
  async sendCode() {}
  async verifyCode(): Promise<AuthSession> { return session(); }
  async refresh(): Promise<AuthSession> { return session(); }
  async logout() {}
}

class FakeStore implements UsageStore {
  entitlement = false;
  webhookCalls = 0;
  reconcileThrows = false;
  order: string[] = [];
  async account(): Promise<AccountSnapshot> {
    return {
      email: identity.email,
      subscription: { status: this.entitlement ? "active" : "none", canUseAI: this.entitlement, periodEnd: null },
      usage: { used: 0, limit: 100, remaining: 100, unit: "credits", resetsAt: "2026-10-01T00:00:00.000Z" },
    };
  }
  async reserve() {
    if (!this.entitlement) throw new AppError(403, "subscription_required", "An active Pica AI subscription is required.");
    this.order.push("reserve");
  }
  async reconcile() {
    this.order.push("reconcile");
    if (this.reconcileThrows) throw new Error("database unavailable");
  }
  async cancelReservation() {
    this.order.push("cancel");
  }
  async release() {}
  async stripeCustomer() { return "cus_test"; }
  async ensureStripeCustomer(_identity: Identity, create: () => Promise<string>) { return create(); }
  async withBillingLock<T>(_identity: Identity, operation: () => Promise<T>) { return operation(); }
  async setStripeCustomer() {}
  async processStripeEvent(_id: string, _created: number, _subscriptionId: string, load: () => Promise<CanonicalSubscription | null>) {
    this.webhookCalls += 1;
    await load();
    return this.webhookCalls > 1 ? "replayed" as const : "processed" as const;
  }
  async rateLimit(_bucket?: string) { return true; }
}

class FakeBilling implements BillingProvider {
  invalid = false;
  async createCustomer() { return "cus_test"; }
  async createCheckout() { return { url: "https://checkout.stripe.test/session", customerId: "cus_test" }; }
  async createPortal() { return "https://billing.stripe.test/session"; }
  async verifyWebhook(): Promise<VerifiedBillingEvent> {
    if (this.invalid) throw new AppError(400, "invalid_webhook", "Invalid webhook.");
    return { id: "evt_1", created: 1, subscriptionId: "sub_1", embeddedSubscription: null };
  }
  async canonicalSubscription(): Promise<CanonicalSubscription> {
    return { id: "sub_1", customerId: "cus_test", status: "active", periodEnd: "2026-10-01T00:00:00.000Z", priceId: "price_test" };
  }
}

function fixture(ai: AIProvider = { async stream() { return { promptTokenCount: 100, candidatesTokenCount: 100 }; } }, testAccountEmails?: readonly string[]) {
  const store = new FakeStore();
  const billing = new FakeBilling();
  const auth = new FakeAuth();
  const trackedAI: AIProvider = {
    async stream(request, signal, onDelta) {
      store.order.push("ai");
      return ai.stream(request, signal, onDelta);
    },
  };
  const app = buildApp({
    auth, billing, ai: trackedAI, store,
    billingEnabled: true,
    model: "gemini-test", maxOutputTokens: 100, maxThinkingTokens: 100,
    ...(testAccountEmails === undefined ? {} : { testAccountEmails }),
  });
  return { app, store, billing, auth };
}

const aiPayload = {
  requestId: "22222222-2222-4222-8222-222222222222", instructions: "Help",
  turns: [{ role: "user", text: "Hello" }], json: false,
};
const protectedRequests = [
  { method: "GET", url: "/v1/account" },
  { method: "POST", url: "/v1/billing/checkout", payload: {} },
  { method: "POST", url: "/v1/billing/portal", payload: {} },
  { method: "POST", url: "/v1/ai/respond", payload: aiPayload },
] as const;

describe("test account restriction", () => {
  it.each(["/v1/auth/code", "/v1/auth/verify"])("blocks unapproved email before provider or storage access: %s", async (url) => {
    const { app, auth, store } = fixture(undefined, ["approved@example.com"]);
    const send = vi.spyOn(auth, "sendCode");
    const verify = vi.spyOn(auth, "verifyCode");
    const rateLimit = vi.spyOn(store, "rateLimit");
    const response = await app.inject({ method: "POST", url, payload: { email: identity.email, ...(url.endsWith("verify") ? { code: "12345678" } : {}) } });
    expect(response.statusCode).toBe(403);
    expect(response.body).not.toContain(identity.email);
    expect(response.body).not.toContain("approved@example.com");
    expect(send).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(rateLimit).not.toHaveBeenCalled();
    await app.close();
  });

  it.each(protectedRequests)("rejects directly issued valid sessions before store, billing, or AI access: $url", async (request) => {
    const { app, store, billing, auth } = fixture(undefined, ["approved@example.com"]);
    store.entitlement = true;
    const authenticate = vi.spyOn(auth, "authenticate");
    const protectedCalls = [
      vi.spyOn(store, "account"), vi.spyOn(store, "reserve"), vi.spyOn(store, "stripeCustomer"),
      vi.spyOn(store, "ensureStripeCustomer"), vi.spyOn(store, "withBillingLock"),
      vi.spyOn(billing, "createCustomer"), vi.spyOn(billing, "createCheckout"), vi.spyOn(billing, "createPortal"),
    ];
    const response = await app.inject({ ...request, headers: { authorization: "Bearer valid" } });
    expect(authenticate).toHaveBeenCalledOnce();
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: { code: "account_unavailable", message: "This account cannot access the service." } });
    for (const call of protectedCalls) expect(call).not.toHaveBeenCalled();
    expect(store.order).toEqual([]);
    await app.close();
  });

  it("does not release a refreshed session for an unapproved identity", async () => {
    const { app, auth, store } = fixture(undefined, ["approved@example.com"]);
    const refresh = vi.spyOn(auth, "refresh");
    const response = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: "r".repeat(32) } });
    expect(refresh).toHaveBeenCalledOnce();
    expect(response.statusCode).toBe(403);
    expect(response.body).not.toContain("accessToken");
    expect(response.body).not.toContain(identity.email);
    expect(store.order).toEqual([]);
    await app.close();
  });

  it("permits approved OTP, verification and refresh using normalized email", async () => {
    const { app, auth } = fixture(undefined, [identity.email]);
    const send = vi.spyOn(auth, "sendCode");
    const code = await app.inject({ method: "POST", url: "/v1/auth/code", payload: { email: " Writer@Example.com " } });
    expect(code.statusCode).toBe(200);
    expect(send).toHaveBeenCalledWith(identity.email);
    const verified = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: { email: "Writer@Example.com", code: "12345678" } });
    expect(verified.statusCode).toBe(200);
    const refreshed = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: "r".repeat(32) } });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json()).toEqual(session());
    await app.close();
  });

  it.each(protectedRequests)("permits approved provider identities on $url", async (request) => {
    const { app, store, auth } = fixture(undefined, [identity.email]);
    vi.spyOn(auth, "authenticate").mockResolvedValue({ ...identity, email: "Writer@Example.com" });
    store.entitlement = request.url === "/v1/ai/respond";
    const response = await app.inject({ ...request, headers: { authorization: "Bearer valid" } });
    expect(response.statusCode).toBe(200);
    if (request.url === "/v1/ai/respond") expect(store.order).toEqual(["reserve", "ai", "reconcile"]);
    await app.close();
  });
});

describe("managed AI HTTP API", () => {
  it("refreshes a short opaque token returned by sign-in without rewriting it", async () => {
    const { app, auth } = fixture(undefined, [identity.email]);
    const issued = { ...session(), refreshToken: "short-issued" };
    vi.spyOn(auth, "verifyCode").mockResolvedValue(issued);
    const refresh = vi.spyOn(auth, "refresh");
    const verified = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: { email: identity.email, code: "12345678" } });
    expect(verified.statusCode).toBe(200);
    const response = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: verified.json().refreshToken } });
    expect(response.statusCode).toBe(200);
    expect(refresh).toHaveBeenCalledExactlyOnceWith(issued.refreshToken);
    expect(response.headers["cache-control"]).toBe("no-store");
    await app.close();
  });

  it("still requires provider verification for a short refresh token", async () => {
    const { app, auth } = fixture();
    vi.spyOn(auth, "refresh").mockRejectedValue(new AppError(401, "unauthorized", "Sign in is required."));
    const response = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken: "invalid-short" } });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: { code: "unauthorized", message: "Sign in is required." } });
    await app.close();
  });

  it.each(["", "r".repeat(8193), 123, null, undefined])("rejects empty, oversized or non-string refresh credentials", async (refreshToken) => {
    const { app, auth } = fixture();
    const refresh = vi.spyOn(auth, "refresh");
    const response = await app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken } });
    expect(response.statusCode).toBe(400);
    expect(refresh).not.toHaveBeenCalled();
    await app.close();
  });

  it("serves a neutral landing page for billing portal returns", async () => {
    const { app } = fixture();
    const response = await app.inject({ method: "GET", url: "/" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("Return to Pica");
    expect(response.body).toContain("choose Refresh");
    expect(response.body).not.toMatch(/payment (?:succeeded|failed)|subscription (?:active|inactive)/i);
    await app.close();
  });

  it("advertises email codes without provider credentials or a second public auth route", async () => {
    const { app } = fixture();
    const config = await app.inject({ method: "GET", url: "/v1/config" });
    expect(config.json()).toEqual({ auth: { method: "email-code" }, billingEnabled: true });
    const bypass = await app.inject({ method: "POST", url: "/api/auth/sign-in/email-otp", payload: { email: "writer@example.test", otp: "123456" } });
    expect(bypass.statusCode).toBe(404);
    await app.close();
  });

  it("rejects an unauthenticated account request", async () => {
    const { app } = fixture();
    const response = await app.inject({ method: "GET", url: "/v1/account" });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: { code: "unauthorized", message: "Sign in is required." } });
    await app.close();
  });

  it("rejects AI before streaming when entitlement is absent", async () => {
    const { app } = fixture();
    const response = await app.inject({
      method: "POST", url: "/v1/ai/respond", headers: { authorization: "Bearer valid" },
      payload: { requestId: "22222222-2222-4222-8222-222222222222", instructions: "Help", turns: [{ role: "user", text: "Hello" }], json: false },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("subscription_required");
    await app.close();
  });

  it("rejects an oversized AI context", async () => {
    const { app } = fixture();
    const response = await app.inject({
      method: "POST", url: "/v1/ai/respond", headers: { authorization: "Bearer valid" },
      payload: { requestId: "22222222-2222-4222-8222-222222222222", instructions: "x".repeat(450_001), turns: [{ role: "user", text: "Hello" }], json: false },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("invalid_request");

    const combined = await app.inject({
      method: "POST", url: "/v1/ai/respond", headers: { authorization: "Bearer valid" },
      payload: { requestId: "22222222-2222-4222-8222-222222222222", instructions: "x".repeat(400_000), turns: [{ role: "user", text: "y".repeat(200_001) }], json: false },
    });
    expect(combined.statusCode).toBe(400);
    expect(combined.json()).toEqual({ error: { code: "invalid_request", message: "AI context is too large." } });
    await app.close();
  });

  it("accepts a full feature screenplay context exceeding 512 KB", async () => {
    const { app, store } = fixture();
    store.entitlement = true;
    const response = await app.inject({
      method: "POST", url: "/v1/ai/respond", headers: { authorization: "Bearer valid" },
      payload: {
        requestId: "22222222-2222-4222-8222-222222222222",
        instructions: "x".repeat(350_000),
        turns: [{ role: "user", text: "y".repeat(240_000) }],
        json: false,
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('"type":"done"');
    await app.close();
  });

  it("rejects an invalid webhook without touching durable state", async () => {
    const { app, billing, store } = fixture();
    billing.invalid = true;
    const response = await app.inject({ method: "POST", url: "/v1/billing/webhook", headers: { "stripe-signature": "bad" }, payload: {} });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("invalid_webhook");
    expect(store.webhookCalls).toBe(0);
    await app.close();
  });

  it("emits done only after successful usage reconciliation", async () => {
    const { app, store } = fixture({
      async stream(_request, _signal, onDelta) {
        onDelta("Hello");
        return { promptTokenCount: 100, candidatesTokenCount: 100 };
      },
    });
    store.entitlement = true;
    const response = await app.inject({
      method: "POST", url: "/v1/ai/respond", headers: { authorization: "Bearer valid" },
      payload: { requestId: "33333333-3333-4333-8333-333333333333", instructions: "Help", turns: [{ role: "user", text: "Hello" }], json: false },
    });
    expect(response.body).toContain('"type":"delta"');
    expect(response.body).toContain('"type":"done"');
    expect(store.order).toEqual(["reserve", "ai", "reconcile"]);
    await app.close();
  });

  it("retains the reservation and omits done when the provider fails", async () => {
    const { app, store } = fixture({ async stream() { throw new AppError(502, "ai_unavailable", "Pica AI is temporarily unavailable."); } });
    store.entitlement = true;
    const response = await app.inject({
      method: "POST", url: "/v1/ai/respond", headers: { authorization: "Bearer valid" },
      payload: { requestId: "44444444-4444-4444-8444-444444444444", instructions: "Help", turns: [{ role: "user", text: "Hello" }], json: false },
    });
    expect(response.body).toContain('"type":"error"');
    expect(response.body).not.toContain('"type":"done"');
    expect(store.order).toEqual(["reserve", "ai"]);
    await app.close();
  });

  it("omits done when reconciliation fails", async () => {
    const { app, store } = fixture();
    store.entitlement = true;
    store.reconcileThrows = true;
    const response = await app.inject({
      method: "POST", url: "/v1/ai/respond", headers: { authorization: "Bearer valid" },
      payload: { requestId: "55555555-5555-4555-8555-555555555555", instructions: "Help", turns: [{ role: "user", text: "Hello" }], json: false },
    });
    expect(response.body).toContain('"type":"error"');
    expect(response.body).not.toContain('"type":"done"');
    expect(store.order).toEqual(["reserve", "ai", "reconcile"]);
    await app.close();
  });

  it("accepts a verified webhook through the serialized store path", async () => {
    const { app, store } = fixture();
    const response = await app.inject({ method: "POST", url: "/v1/billing/webhook", headers: { "stripe-signature": "valid" }, payload: {} });
    expect(response.statusCode).toBe(200);
    expect(store.webhookCalls).toBe(1);
    await app.close();
  });
});

function session(): AuthSession {
  return { accessToken: "access", refreshToken: "refresh".repeat(4), expiresAt: 1, email: identity.email };
}


describe("trial and credit API",()=>{
  it("permits a paid checkout during the card-free trial and forwards the selected plan",async()=>{
    const {app,store,billing}=fixture();
    vi.spyOn(store,"account").mockResolvedValue({email:identity.email,
      subscription:{status:"trialing",plan:"trial",isPaid:false,canUseAI:true,periodEnd:null},
      usage:{used:0,limit:1000,remaining:1000,unit:"credits",resetsAt:"2026-11-01T00:00:00Z"}});
    const checkout=vi.spyOn(billing,"createCheckout");
    const response=await app.inject({method:"POST",url:"/v1/billing/checkout",headers:{authorization:"Bearer valid"},payload:{plan:"pro"}});
    expect(response.statusCode).toBe(200);expect(checkout).toHaveBeenCalledWith("cus_test",identity,"pro");await app.close();
  });
  it("enforces an account burst limit before provider work",async()=>{
    const {app,store}=fixture();store.entitlement=true;
    vi.spyOn(store,"rateLimit").mockImplementation(async(bucket?:string)=>bucket!=="ai-account");
    const response=await app.inject({method:"POST",url:"/v1/ai/respond",headers:{authorization:"Bearer valid"},payload:aiPayload});
    expect(response.statusCode).toBe(429);expect(store.order).toEqual([]);await app.close();
  });
  it("releases concurrency after provider failure while keeping its reservation",async()=>{
    const {app,store}=fixture({async stream(){throw new Error("provider failed");}});store.entitlement=true;
    const release=vi.spyOn(store,"release");
    await app.inject({method:"POST",url:"/v1/ai/respond",headers:{authorization:"Bearer valid"},payload:aiPayload});
    expect(release).toHaveBeenCalledWith(identity,aiPayload.requestId);expect(store.order).toEqual(["reserve","ai"]);await app.close();
  });
  it("rejects unavailable packs without creating a customer",async()=>{
    const {app,billing}=fixture();const customer=vi.spyOn(billing,"createCustomer");
    const response=await app.inject({method:"POST",url:"/v1/billing/credits/checkout",headers:{authorization:"Bearer valid"},payload:{pack:"credits-1500"}});
    expect(response.statusCode).toBe(400);expect(customer).not.toHaveBeenCalled();await app.close();
  });
  it("cancels reservation on pre-stream provider failure and reconciles actual usage on non-STOP errors",async()=>{
    const preStream=fixture({async stream(){throw new AppError(502,"ai_unavailable","Pica is temporarily unavailable.",0);}});
    preStream.store.entitlement=true;
    const r1=await preStream.app.inject({method:"POST",url:"/v1/ai/respond",headers:{authorization:"Bearer valid"},payload:aiPayload});
    expect(r1.body).toContain('"type":"error"');
    expect(r1.body).not.toContain('"type":"done"');
    expect(preStream.store.order).toEqual(["reserve","ai","cancel"]);
    await preStream.app.close();

    const incomplete=fixture({async stream(){throw new AppError(502,"ai_incomplete","Pica could not complete this response.",4);}});
    incomplete.store.entitlement=true;
    const reconcileSpy=vi.spyOn(incomplete.store,"reconcile");
    const r2=await incomplete.app.inject({method:"POST",url:"/v1/ai/respond",headers:{authorization:"Bearer valid"},payload:aiPayload});
    expect(r2.body).toContain('"type":"error"');
    expect(r2.body).not.toContain('"type":"done"');
    expect(reconcileSpy).toHaveBeenCalledWith(identity,aiPayload.requestId,4,{provider:"gemini",model:"gemini-test",errorCode:"ai_incomplete"});
    expect(incomplete.store.order).toEqual(["reserve","ai","reconcile"]);
    await incomplete.app.close();
  });
  it("disables paid checkout and publishes 10,000 Beta Pro credits when billingEnabled is false",async()=>{
    const store=new FakeStore();
    const billing=new FakeBilling();
    const customer=vi.spyOn(billing,"createCustomer");
    const app=buildApp({
      auth:new FakeAuth(),
      billing,
      ai:{async stream(){return {promptTokenCount:10,candidatesTokenCount:10};}},
      store,
      billingEnabled:false,
      catalog:{plans:[],creditPacks:[],trialCredits:10000,betaPro:true},
      model:"gemini-test",
      maxOutputTokens:100,
      maxThinkingTokens:100,
    });
    const config=await app.inject({method:"GET",url:"/v1/config"});
    expect(config.json()).toEqual({
      auth:{method:"email-code"},
      billingEnabled:false,
      offers:{trial:{days:30,credits:10000},plans:[],creditPacks:[]},
    });
    const checkout=await app.inject({method:"POST",url:"/v1/billing/checkout",headers:{authorization:"Bearer valid"},payload:{plan:"pro"}});
    expect(checkout.statusCode).toBe(400);
    expect(checkout.json().error.code).toBe("plan_unavailable");
    expect(customer).not.toHaveBeenCalled();
    await app.close();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bearer, SupabaseAuthProvider } from "../src/auth.js";

const options = { url: "https://project.supabase.co", publishableKey: "sb_publishable_synthetic" };
const user = { id: "d5c7da50-c20a-40c8-8f41-51f0c3cf8104", email: "writer@example.test", email_confirmed_at: "2026-01-01T00:00:00Z", is_anonymous: false };
function session(overrides: Record<string, unknown> = {}) {
  return { access_token: "synthetic.access.signature", refresh_token: "refresh-new", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user, ...overrides };
}
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }); }
const fetchMock = vi.fn<typeof fetch>();
let auth: SupabaseAuthProvider;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  auth = new SupabaseAuthProvider(options);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function lastRequest() {
  const [url, request] = fetchMock.mock.calls.at(-1)!;
  return { url, request, headers: new Headers(request?.headers), body: request?.body ? JSON.parse(request.body as string) : undefined };
}

describe("Supabase Auth native adapter protocol", () => {
  it("requests normalized email OTP and signup using only a publishable API key", async () => {
    fetchMock.mockResolvedValue(json({}));
    await auth.sendCode(" WRITER@EXAMPLE.TEST ");
    const { url, request, headers, body } = lastRequest();
    expect(url).toBe(`${options.url}/auth/v1/otp`);
    expect(request).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    expect(headers.get("apikey")).toBe(options.publishableKey);
    expect(headers.has("authorization")).toBe(false);
    expect(body).toEqual({ email: user.email, create_user: true });
  });

  it("verifies email OTP and maps a distinct rotating token pair to the native wire format", async () => {
    const response = session();
    fetchMock.mockResolvedValue(json(response));
    await expect(auth.verifyCode("WRITER@EXAMPLE.TEST", "123456")).resolves.toEqual({
      accessToken: response.access_token, refreshToken: response.refresh_token, expiresAt: response.expires_at, email: user.email,
    });
    expect(lastRequest().url).toBe(`${options.url}/auth/v1/verify`);
    expect(lastRequest().body).toEqual({ email: user.email, token: "123456", type: "email" });
  });

  it("accepts the hosted project's eight-digit email code", async () => {
    fetchMock.mockResolvedValue(json(session()));
    await expect(auth.verifyCode(user.email, "12345678")).resolves.toMatchObject({ email: user.email });
    expect(lastRequest().body).toEqual({ email: user.email, token: "12345678", type: "email" });
  });

  it("refreshes once without retries and returns the new refresh credential", async () => {
    fetchMock.mockResolvedValue(json(session()));
    await expect(auth.refresh("refresh-old")).resolves.toMatchObject({ refreshToken: "refresh-new" });
    expect(lastRequest().url).toBe(`${options.url}/auth/v1/token?grant_type=refresh_token`);
    expect(lastRequest().body).toEqual({ refresh_token: "refresh-old" });
    expect(lastRequest().headers.has("authorization")).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("conservatively derives expiry when the provider supplies only expires_in", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-30T00:00:00Z"));
    const response = session();
    delete (response as Partial<typeof response>).expires_at;
    fetchMock.mockImplementation(async () => { vi.setSystemTime(new Date("2026-09-30T00:00:02Z")); return json(response); });
    await expect(auth.refresh("refresh-old")).resolves.toMatchObject({ expiresAt: Date.parse("2026-09-30T01:00:00Z") / 1000 });
  });

  it("uses the remote verified identity, revalidates each request, and never trusts client token claims", async () => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: "attacker", email: "attacker@example.test" })).toString("base64url")}.signature`;
    fetchMock.mockResolvedValueOnce(json(user)).mockResolvedValueOnce(json({ message: "session_not_found" }, 403));
    await expect(auth.authenticate(`Bearer ${token}`)).resolves.toEqual({ subject: user.id, email: user.email, verifiedAt: user.email_confirmed_at, accessToken: token });
    expect(lastRequest().url).toBe(`${options.url}/auth/v1/user`);
    expect(lastRequest().headers.get("authorization")).toBe(`Bearer ${token}`);
    await expect(auth.authenticate(`Bearer ${token}`)).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps simultaneous users' authorization headers independent", async () => {
    fetchMock.mockImplementation(async (_url, request) => {
      const token = new Headers(request?.headers).get("authorization");
      await Promise.resolve();
      return json({ ...user, email: token === "Bearer first" ? "first@example.test" : "second@example.test" });
    });
    const identities = await Promise.all([auth.authenticate("Bearer first"), auth.authenticate("Bearer second")]);
    expect(identities.map((identity) => identity.email)).toEqual(["first@example.test", "second@example.test"]);
  });

  it("revokes only the current session and propagates subsequent remote revocation checks", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ code: "session_not_found" }, 403))
      .mockResolvedValueOnce(json({ code: "refresh_token_not_found" }, 400));
    await auth.logout("synthetic.access.signature");
    expect(lastRequest().url).toBe(`${options.url}/auth/v1/logout?scope=local`);
    expect(lastRequest().headers.get("authorization")).toBe("Bearer synthetic.access.signature");
    await expect(auth.authenticate("Bearer synthetic.access.signature")).rejects.toMatchObject({ status: 401 });
    await expect(auth.refresh("refresh-new")).rejects.toMatchObject({ status: 401 });
  });
});

describe("provider failure and response validation", () => {
  it.each([400, 401, 403, 422])("sanitizes OTP rejection status %s", async (status) => {
    fetchMock.mockResolvedValue(json({ error: "synthetic private provider account data" }, status));
    await expect(auth.verifyCode(user.email, "123456")).rejects.toMatchObject({ status: 400, code: "authentication_failed" });
  });

  it.each(["authenticate", "refresh", "logout"] as const)("rejects invalid or expired credentials for %s", async (method) => {
    fetchMock.mockResolvedValue(json({ message: "expired synthetic secret" }, 401));
    const operation = method === "authenticate" ? auth.authenticate("Bearer expired") : auth[method]("expired");
    await expect(operation).rejects.toMatchObject({ status: 401, message: "Sign in is required." });
  });

  it.each([429, 500, 502, 404, 302])("sanitizes failure %s without retrying an OTP", async (status) => {
    fetchMock.mockResolvedValue(new Response("private upstream information", { status }));
    await expect(auth.sendCode(user.email)).rejects.toMatchObject({ status: status === 429 ? 429 : 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sanitizes transport errors", async () => {
    fetchMock.mockRejectedValue(new Error("synthetic secret in transport details"));
    await expect(auth.refresh("refresh-old")).rejects.toMatchObject({ status: 503, message: "Sign in is temporarily unavailable. Please try again." });
  });

  it("aborts stalled provider requests after ten seconds", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_url, request) => new Promise((_resolve, reject) => {
      request!.signal!.addEventListener("abort", () => reject(new Error("timeout private detail")));
    }));
    const assertion = expect(auth.sendCode(user.email)).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(lastRequest().request?.signal?.aborted).toBe(true);
  });

  it.each([
    { access_token: "not-a-jwt" }, { access_token: "" }, { refresh_token: "" }, { refresh_token: "space token" },
    { token_type: "custom" }, { expires_in: -1 }, { expires_in: 1.5 }, { expires_in: 604801 },
    { expires_at: 1 }, { expires_at: "12345" }, { expires_at: Number.MAX_SAFE_INTEGER },
    { user: { ...user, id: "not-a-uuid" } }, { user: { ...user, email: "broken" } },
    { user: { ...user, email_confirmed_at: null } }, { user: { ...user, is_anonymous: true } },
  ])("rejects malformed or expired session response %#", async (overrides) => {
    fetchMock.mockResolvedValue(json(session(overrides)));
    await expect(auth.refresh("refresh-old")).rejects.toMatchObject({ status: 503 });
  });

  it("rejects verification for an unexpected account", async () => {
    fetchMock.mockResolvedValue(json(session({ user: { ...user, email: "other@example.test" } })));
    await expect(auth.verifyCode(user.email, "123456")).rejects.toMatchObject({ status: 503 });
  });

  it.each([null, [], {}, { ...user, id: "invalid" }, { ...user, email_confirmed_at: null }, { ...user, is_anonymous: true }])("rejects malformed/unverified identity %#", async (value) => {
    fetchMock.mockResolvedValue(json(value));
    await expect(auth.authenticate("Bearer token")).rejects.toMatchObject({ status: 503 });
  });

  it.each([
    () => new Response("{", { headers: { "content-type": "application/json" } }),
    () => new Response("<html>private gateway error</html>", { headers: { "content-type": "text/html" } }),
    () => json(null),
    () => json([]),
    () => new Response("{}", { headers: { "content-type": "application/json", "content-length": "100000" } }),
    () => json({ text: "x".repeat(65536) }),
  ])("rejects malformed, non-JSON, or oversized responses %#", async (response) => {
    fetchMock.mockResolvedValue(response());
    await expect(auth.sendCode(user.email)).rejects.toMatchObject({ status: 503 });
  });

  it("does not falsely report logout success on an unexpected response", async () => {
    fetchMock.mockResolvedValue(json({}));
    await expect(auth.logout("token")).rejects.toMatchObject({ status: 503 });
  });
});

describe("local validation", () => {
  it.each([undefined, "", "Basic token", "Bearer ", "Bearer token token", "Bearer token\n", `Bearer ${"x".repeat(8193)}`])("rejects malformed bearer %# before network access", async (header) => {
    expect(() => bearer(header)).toThrow("Sign in is required.");
    await expect(auth.authenticate(header)).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects invalid emails, OTPs, refresh tokens, and logout tokens before network access", async () => {
    await expect(auth.sendCode("not an email")).rejects.toMatchObject({ status: 400 });
    await expect(auth.verifyCode(user.email, "12\n345")).rejects.toMatchObject({ status: 400 });
    await expect(auth.refresh("token\n")).rejects.toMatchObject({ status: 401 });
    await expect(auth.logout("")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["sb_secret_private", "legacy.jwt.signature", "sb_publishable_", "sb_publishable_key\n"])("rejects non-publishable or malformed project key %#", (publishableKey) => {
    expect(() => new SupabaseAuthProvider({ ...options, publishableKey })).toThrow();
  });

  it.each(["http://project.supabase.co", "https://user:pass@project.supabase.co", "https://project.supabase.co/path", "https://project.supabase.co?key=x", "https://project.supabase.co#fragment"])("rejects unsafe configuration %s", (url) => {
    expect(() => new SupabaseAuthProvider({ ...options, url })).toThrow();
  });
});

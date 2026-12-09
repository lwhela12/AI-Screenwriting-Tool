import type { PlanId, publicOffers } from "./plans.js";
export interface Identity {
  subject: string;
  email: string;
  accessToken: string;
  verifiedAt?: string;
}

export interface AccountSnapshot {
  email: string;
  subscription: { status: string; canUseAI: boolean; periodEnd: string | null; plan?: PlanId | "trial" | "none"; isPaid?: boolean };
  usage: { used: number; limit: number; remaining: number; unit: "credits"; resetsAt: string; purchasedRemaining?: number; totalRemaining?: number; periodStart?: string | null };
  trial?: { startedAt: string | null; endsAt: string | null; active: boolean };
  offers?: ReturnType<typeof publicOffers>;
}

export interface UsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
  cacheCreationTokenCount?: number;
}

export interface UsageTelemetry {
  provider: string;
  model: string;
  inputTokens?: number;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
  outputTokens?: number;
  estimatedCostMicrodollars?: number;
  errorCode?: string;
}

export interface UsageStore {
  account(identity: Identity): Promise<AccountSnapshot>;
  reserve(identity: Identity, requestId: string, credits: number): Promise<void>;
  reconcile(identity: Identity, requestId: string, actualCredits: number, telemetry?: UsageTelemetry): Promise<void>;
  cancelReservation?(identity: Identity, requestId: string, telemetry?: UsageTelemetry): Promise<void>;
  release?(identity: Identity, requestId: string): Promise<void>;
  processCreditPurchase?(event: VerifiedBillingEvent, load: () => Promise<CreditPurchase | null>): Promise<void>;
  stripeCustomer(identity: Identity): Promise<string | null>;
  ensureStripeCustomer(identity: Identity, create: () => Promise<string>): Promise<string>;
  withBillingLock<T>(identity: Identity, operation: () => Promise<T>): Promise<T>;
  setStripeCustomer(identity: Identity, customerId: string): Promise<void>;
  processStripeEvent(
    eventId: string,
    eventCreated: number,
    subscriptionId: string,
    loadCanonical: () => Promise<CanonicalSubscription | null>,
  ): Promise<"processed" | "replayed">;
  rateLimit(bucket: string, key: string, limit: number, windowSeconds: number): Promise<boolean>;
}

export interface AuthProvider {
  authenticate(header: string | undefined): Promise<Identity>;
  sendCode(email: string): Promise<void>;
  verifyCode(email: string, code: string): Promise<AuthSession>;
  refresh(refreshToken: string): Promise<AuthSession>;
  logout(accessToken: string): Promise<void>;
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  email: string;
}

export interface BillingProvider {
  createCustomer(identity: Identity): Promise<string>;
  createCheckout(customerId: string, identity: Identity, plan?: PlanId): Promise<{ url: string; customerId: string }>;
  createCreditCheckout?(customerId: string, identity: Identity, pack: string): Promise<{ url: string; customerId: string }>;
  canonicalCreditPurchase?(event: VerifiedBillingEvent): Promise<CreditPurchase | null>;
  createPortal(customerId: string): Promise<string>;
  verifyWebhook(rawBody: Buffer, signature: string | undefined): Promise<VerifiedBillingEvent>;
  canonicalSubscription(event: VerifiedBillingEvent): Promise<CanonicalSubscription | null>;
}

export interface VerifiedBillingEvent {
  id: string;
  created: number;
  subscriptionId: string | null;
  embeddedSubscription: CanonicalSubscription | null;
  paymentIntentId?: string | null;
}

export interface CanonicalSubscription {
  id: string;
  customerId: string;
  status: string;
  periodEnd: string | null;
  priceId: string | null;
  periodStart?: string | null;
  paid?: boolean;
}

export interface AIProvider {
  readonly providerName?: string;
  stream(
    request: { instructions: string; turns: Array<{ role: "user" | "model"; text: string }>; json: boolean },
    signal: AbortSignal,
    onDelta: (text: string) => void,
  ): Promise<UsageMetadata>;
  creditsForUsage?(usage: UsageMetadata): number;
  reservationCredits?(request: { instructions: string; turns: Array<{ text: string }> }): number;
  costMicrodollars?(usage: UsageMetadata): number;
}

export interface CreditPurchase { paymentIntentId: string; customerId: string; priceId: string; credits: number; refundedCredits: number }

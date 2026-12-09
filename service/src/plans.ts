import type { Config } from "./config.js";

export type PlanId = "plus" | "pro";
export interface Plan { id: PlanId; name: string; priceUSD: number; credits: number; periodDays: 30; priceId: string }
export interface CreditPack { id: "credits-1500"; priceUSD: number; credits: number; priceId: string }
export interface Catalog {
  plans: Plan[];
  creditPacks: CreditPack[];
  legacyPriceId?: string;
  legacyLimit?: number;
  trialCredits?: number;
  betaPro?: boolean;
}

/** Price IDs are server configuration, never accepted from a client. */
export function catalogFromConfig(config: Config): Catalog {
  if (config.BETA_PRO_MODE) {
    return {
      plans: [],
      creditPacks: [],
      trialCredits: config.TRIAL_CREDITS ?? 10_000,
      betaPro: true,
      ...(config.STRIPE_PRICE_ID ? { legacyPriceId: config.STRIPE_PRICE_ID, legacyLimit: config.MONTHLY_CREDIT_LIMIT } : {}),
    };
  }
  const plus = config.STRIPE_PLUS_PRICE_ID;
  return {
    plans: [
      ...(plus ? [{ id: "plus" as const, name: "Plus", priceUSD: 10, credits: 4000, periodDays: 30 as const, priceId: plus }] : []),
      ...(config.STRIPE_PRO_PRICE_ID ? [{ id: "pro" as const, name: "Pro", priceUSD: 20, credits: 10000, periodDays: 30 as const, priceId: config.STRIPE_PRO_PRICE_ID }] : []),
    ],
    creditPacks: config.STRIPE_CREDIT_PACK_PRICE_ID ? [{ id: "credits-1500", priceUSD: 5, credits: 1500, priceId: config.STRIPE_CREDIT_PACK_PRICE_ID }] : [],
    ...(config.TRIAL_CREDITS !== undefined ? { trialCredits: config.TRIAL_CREDITS } : {}),
    ...(config.STRIPE_PRICE_ID ? { legacyPriceId: config.STRIPE_PRICE_ID, legacyLimit: config.MONTHLY_CREDIT_LIMIT } : {}),
  };
}

export function publicOffers(catalog: Catalog) {
  return {
    trial: { days: 30, credits: catalog.trialCredits ?? 1000 },
    plans: catalog.plans.map(({ priceId: _price, ...plan }) => plan),
    creditPacks: catalog.creditPacks.map(({ priceId: _price, ...pack }) => pack),
  };
}

export function legacyCatalog(priceId: string, limit = 10000): Catalog {
  return { plans: [{ id: "plus", name: "Plus", priceUSD: 10, credits: 4000, periodDays: 30, priceId }], creditPacks: [], legacyPriceId: priceId, legacyLimit: limit };
}

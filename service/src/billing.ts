import Stripe from "stripe";
import type { BillingProvider, CanonicalSubscription, CreditPurchase, Identity, VerifiedBillingEvent } from "./types.js";
import { legacyCatalog, type Catalog, type PlanId } from "./plans.js";
import { AppError } from "./errors.js";

export class StripeBillingProvider implements BillingProvider {
  private readonly stripe: Stripe;
  private readonly catalog: Catalog;

  constructor(
    secretKey: string,
    private readonly webhookSecret: string,
    catalog: string | Catalog,
    private readonly publicBaseUrl: string,
    stripeClient?: Stripe,
  ) {
    this.catalog = typeof catalog === "string" ? legacyCatalog(catalog) : catalog;
    this.stripe = stripeClient ?? new Stripe(secretKey);
  }

  async createCustomer(identity: Identity): Promise<string> {
    const customer = await this.stripe.customers.create(
      { email: identity.email, metadata: { pica_user_id: identity.subject } },
      { idempotencyKey: `pica-customer-${identity.subject}` },
    );
    return customer.id;
  }

  async createCheckout(customer: string, identity: Identity, planId: PlanId = "plus"): Promise<{ url: string; customerId: string }> {
    const plan = this.catalog.plans.find(p => p.id === planId);
    if (!plan) throw new AppError(400, "plan_unavailable", "This plan is not available yet.");
    const priceId = plan.priceId;
    const subscriptions = await this.stripe.subscriptions.list({ customer, status: "all", limit: 100 });
    const live = subscriptions.data.find((subscription) => !["canceled", "incomplete_expired"].includes(subscription.status));
    if (live) throw new AppError(409, "subscription_exists", "A subscription already exists for this billing account. Manage it in the billing portal.");
    await this.validatePrice(priceId, plan.priceUSD, true);
    const open = await this.stripe.checkout.sessions.list({
      customer, status: "open", limit: 10, expand: ["data.line_items"],
    });
    const reusable = open.data.find((session) => session.mode === "subscription" && session.url
      && session.metadata?.pica_user_id === identity.subject
      && session.line_items?.data.some((item) => item.price?.id === priceId));
    if (reusable?.url) return { url: reusable.url, customerId: customer };
    const checkout = await this.stripe.checkout.sessions.create({
      mode: "subscription",
      customer,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${this.publicBaseUrl}/billing/complete?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${this.publicBaseUrl}/billing/cancelled`,

      client_reference_id: identity.subject,
      metadata: { pica_user_id: identity.subject },
      subscription_data: { metadata: { pica_user_id: identity.subject } },
    });
    if (!checkout.url) throw new AppError(502, "billing_unavailable", "Subscription options are temporarily unavailable.");
    return { url: checkout.url, customerId: customer };
  }

  private async validatePrice(priceId:string, dollars:number, recurring:boolean):Promise<void> {
    const price=await this.stripe.prices.retrieve(priceId);
    if (!price.active || price.currency!=='usd' || price.unit_amount!==dollars*100
      || (recurring ? price.recurring?.interval!=='day' || price.recurring.interval_count!==30 : price.type!=='one_time')) {
      throw new AppError(503,'billing_unavailable','This billing option is not configured correctly.');
    }
  }

  async createCreditCheckout(customer:string,identity:Identity,packId:string):Promise<{url:string;customerId:string}> {
    const pack=this.catalog.creditPacks.find(p=>p.id===packId);
    if(!pack) throw new AppError(400,'pack_unavailable','This credit pack is not available yet.');
    await this.validatePrice(pack.priceId,pack.priceUSD,false);
    const checkout=await this.stripe.checkout.sessions.create({mode:'payment',customer,
      line_items:[{price:pack.priceId,quantity:1}],client_reference_id:identity.subject,
      metadata:{pica_user_id:identity.subject,pica_pack:pack.id},
      payment_intent_data:{metadata:{pica_user_id:identity.subject,pica_pack:pack.id}},
      success_url:`${this.publicBaseUrl}/billing/complete?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url:`${this.publicBaseUrl}/billing/cancelled`});
    if(!checkout.url) throw new AppError(502,'billing_unavailable','Billing is temporarily unavailable.');
    return {url:checkout.url,customerId:customer};
  }

  async createPortal(customerId: string): Promise<string> {
    const portal = await this.stripe.billingPortal.sessions.create({ customer: customerId, return_url: this.publicBaseUrl });
    return portal.url;
  }

  async verifyWebhook(rawBody: Buffer, signature: string | undefined): Promise<VerifiedBillingEvent> {
    if (!signature) throw new AppError(400, "invalid_webhook", "Invalid webhook.");
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    } catch {
      throw new AppError(400, "invalid_webhook", "Invalid webhook.");
    }
    const object = event.data.object;
    const subscription = isSubscription(object) ? mapSubscription(object) : null;
    const subscriptionId = subscription?.id ?? subscriptionRef(object);
    let paymentIntentId: string|null=null;
    if (event.type.startsWith('checkout.session.') && 'payment_intent' in object) paymentIntentId=idFromExpandable(object.payment_intent);
    if (event.type.startsWith('charge.') && 'payment_intent' in object) paymentIntentId=idFromExpandable(object.payment_intent);
    if (event.type.startsWith('refund.') && 'payment_intent' in object) paymentIntentId=idFromExpandable(object.payment_intent);
    if (event.type==='payment_intent.succeeded') paymentIntentId=idFromExpandable(object);
    return { id: event.id, created: event.created, subscriptionId, embeddedSubscription: subscription, paymentIntentId };
  }

  async canonicalSubscription(event: VerifiedBillingEvent): Promise<CanonicalSubscription | null> {
    if (!event.subscriptionId) return null;
    try {
      const subscription=await this.stripe.subscriptions.retrieve(event.subscriptionId,{expand:['latest_invoice']});
      const mapped=mapSubscription(subscription);
      const invoice=subscription.latest_invoice;
      const plan=this.catalog.plans.find(p=>p.priceId===mapped.priceId);
      const price=subscription.items.data[0]?.price;
      const periodStartMs = Date.parse(mapped.periodStart ?? "");
      const periodEndMs = Date.parse(mapped.periodEnd ?? "");
      const hasInvoiceDiscount = typeof invoice === "object" && invoice !== null
        && ((invoice.discounts?.length ?? 0) > 0 || (invoice.total_discount_amounts?.some((d) => d.amount > 0) ?? false));
      const validInterval = price?.recurring?.interval === "day"
        ? price.recurring.interval_count === 30
        : price?.recurring?.interval === "month" && price.recurring.interval_count === 1;
      // Status alone is not payment. Require a paid invoice line covering this exact price and period.
      mapped.paid=subscription.items.data.length===1 && subscription.items.data[0]?.quantity===1
        && Number.isFinite(periodStartMs) && Number.isFinite(periodEndMs) && periodEndMs > periodStartMs
        && !!plan && price?.currency==='usd' && price.unit_amount===plan.priceUSD*100
        && validInterval
        && typeof invoice==='object' && invoice!==null && invoice.status==='paid'
        && invoice.lines.data.some(line=>{
          const linePrice = line.pricing?.price_details?.price;
          const lineDiscount = line.discount_amounts?.reduce((sum, d) => sum + d.amount, 0) ?? 0;
          const proration = Boolean(line.parent?.subscription_item_details?.proration);
          return !proration
            && (line.amount + lineDiscount >= plan.priceUSD * 100 || (hasInvoiceDiscount && line.amount >= 0))
            && linePrice === mapped.priceId
            && line.period.start * 1000 === periodStartMs
            && line.period.end * 1000 === periodEndMs;
        });
      return mapped;
    } catch (error) {
      if (event.embeddedSubscription?.status === "canceled") return event.embeddedSubscription;
      throw error;
    }
  }

  async canonicalCreditPurchase(event:VerifiedBillingEvent):Promise<CreditPurchase|null> {
    if(!event.paymentIntentId) return null;
    const intent=await this.stripe.paymentIntents.retrieve(event.paymentIntentId,{expand:['latest_charge']});
    if(intent.status!=='succeeded' || !intent.customer) return null;
    const sessions=await this.stripe.checkout.sessions.list({payment_intent:intent.id,limit:1,expand:['data.line_items']});
    const session=sessions.data[0];
    if(!session || session.mode!=='payment' || session.payment_status!=='paid' || session.line_items?.data.length!==1) return null;
    const item=session.line_items.data[0]!;
    const pack=this.catalog.creditPacks.find(p=>p.priceId===item.price?.id && p.id===session.metadata?.pica_pack);
    if(!pack || item.quantity!==1 || intent.currency!=='usd' || intent.amount_received!==pack.priceUSD*100) return null;
    const charge=intent.latest_charge;
    if(typeof charge!=='object' || !charge) return null;
    const refunded=charge.disputed ? pack.credits : Math.ceil(pack.credits*charge.amount_refunded/intent.amount_received);
    return {paymentIntentId:intent.id,customerId:typeof intent.customer==='string'?intent.customer:intent.customer.id,
      priceId:pack.priceId,credits:pack.credits,refundedCredits:refunded};
  }
}

function isSubscription(object: Stripe.Event.Data.Object): object is Stripe.Subscription {
  return "object" in object && object.object === "subscription";
}

function subscriptionRef(object: Stripe.Event.Data.Object): string | null {
  if (typeof object !== "object" || object === null) return null;
  if ("subscription" in object) {
    const direct = idFromExpandable(object.subscription);
    if (direct) return direct;
  }
  if ("parent" in object && typeof object.parent === "object" && object.parent !== null
    && "subscription_details" in object.parent
    && typeof object.parent.subscription_details === "object" && object.parent.subscription_details !== null
    && "subscription" in object.parent.subscription_details) {
    return idFromExpandable(object.parent.subscription_details.subscription);
  }
  return null;
}

function idFromExpandable(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && "id" in value && typeof value.id === "string") return value.id;
  return null;
}

function mapSubscription(value: Stripe.Subscription): CanonicalSubscription {
  const item = value.items.data[0];
  const periodEnd = item?.current_period_end;
  return {
    id: value.id,
    customerId: typeof value.customer === "string" ? value.customer : value.customer.id,
    status: value.status,
    periodStart: item?.current_period_start ? new Date(item.current_period_start*1000).toISOString() : null,
    paid: false,
    periodEnd: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    priceId: item?.price.id ?? null,
  };
}

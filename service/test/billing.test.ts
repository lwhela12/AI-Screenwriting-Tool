import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import { StripeBillingProvider } from "../src/billing.js";

describe("Stripe webhook verification", () => {
  it("accepts a correctly signed raw event and rejects altered bytes", async () => {
    const secret = "whsec_test_secret";
    const body = JSON.stringify({
      id: "evt_test", object: "event", api_version: "2025-08-27.basil", created: 1,
      type: "customer.subscription.updated", livemode: false, pending_webhooks: 1, request: null,
      data: { object: { id: "sub_test", object: "subscription", customer: "cus_test", status: "active", items: { data: [] } } },
    });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload: body, secret });
    const provider = new StripeBillingProvider("sk_test_placeholder", secret, "price_test", "https://service.example");
    await expect(provider.verifyWebhook(Buffer.from(body), signature)).resolves.toMatchObject({ id: "evt_test", subscriptionId: "sub_test" });
    await expect(provider.verifyWebhook(Buffer.from(`${body} `), signature)).rejects.toMatchObject({ code: "invalid_webhook" });
  });

  it("extracts the current Stripe invoice subscription pointer", async () => {
    const secret = "whsec_test_secret";
    const body = JSON.stringify({
      id: "evt_invoice", object: "event", api_version: "2025-08-27.basil", created: 2,
      type: "invoice.payment_failed", livemode: false, pending_webhooks: 1, request: null,
      data: { object: { id: "in_test", object: "invoice", parent: { type: "subscription_details", subscription_details: { subscription: "sub_invoice" } } } },
    });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload: body, secret });
    const provider = new StripeBillingProvider("sk_test_placeholder", secret, "price_test", "https://service.example");
    await expect(provider.verifyWebhook(Buffer.from(body), signature)).resolves.toMatchObject({ subscriptionId: "sub_invoice" });
  });

  it("rejects checkout when Stripe already has a nonterminal subscription", async () => {
    const stripe = {
      subscriptions: { list: vi.fn(async () => ({ data: [{ status: "past_due" }] })) },
      checkout: { sessions: { list: vi.fn(), create: vi.fn() } },
    } as unknown as Stripe;
    const provider = new StripeBillingProvider("sk_test_placeholder", "whsec_test", "price_test", "https://service.example", stripe);
    await expect(provider.createCheckout("cus_test", { subject: "user", email: "writer@example.com", accessToken: "token" }))
      .rejects.toMatchObject({ code: "subscription_exists" });
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("reuses only an open session matching the Pica identity and price", async () => {
    const stripe = {
      prices: { retrieve: vi.fn(async()=>({active:true,currency:"usd",unit_amount:1000,recurring:{interval:"day",interval_count:30}})) },
      subscriptions: { list: vi.fn(async () => ({ data: [] })) },
      checkout: { sessions: {
        list: vi.fn(async () => ({ data: [
          { mode: "subscription", url: "https://wrong.example", metadata: { pica_user_id: "other" }, line_items: { data: [{ price: { id: "price_test" } }] } },
          { mode: "subscription", url: "https://checkout.example/right", metadata: { pica_user_id: "user" }, line_items: { data: [{ price: { id: "price_test" } }] } },
        ] })),
        create: vi.fn(),
      } },
    } as unknown as Stripe;
    const provider = new StripeBillingProvider("sk_test_placeholder", "whsec_test", "price_test", "https://service.example", stripe);
    await expect(provider.createCheckout("cus_test", { subject: "user", email: "writer@example.com", accessToken: "token" }))
      .resolves.toEqual({ url: "https://checkout.example/right", customerId: "cus_test" });
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });
});

describe('paid plans and prepaid packs',()=>{
  const identity={subject:'user',email:'writer@example.com',accessToken:'token'};
  const catalog={plans:[{id:'plus' as const,name:'Plus',priceUSD:10,credits:4000,periodDays:30 as const,priceId:'price_plus'}],
    creditPacks:[{id:'credits-1500' as const,priceUSD:5,credits:1500,priceId:'price_pack'}]};
  const event={id:'evt_test',created:1,subscriptionId:'sub_test',embeddedSubscription:null};
  const secret='whsec_test_secret';
  function provider(client:unknown){return new StripeBillingProvider('sk_test_placeholder',secret,catalog,'https://service.example',client as Stripe);}
  it.each([
    {active:true,currency:'usd',unit_amount:1000,recurring:{interval:'month',interval_count:1}},
    {active:true,currency:'usd',unit_amount:2000,recurring:{interval:'day',interval_count:30}},
    {active:true,currency:'eur',unit_amount:1000,recurring:{interval:'day',interval_count:30}},
  ])('refuses a misconfigured Stripe recurring price',async price=>{
    const create=vi.fn();const api=provider({prices:{retrieve:async()=>price},subscriptions:{list:async()=>({data:[]})},checkout:{sessions:{create}}});
    await expect(api.createCheckout('cus_test',identity)).rejects.toMatchObject({code:'billing_unavailable'});
    expect(create).not.toHaveBeenCalled();
  });
  it('accepts only configured plan and pack keys',async()=>{
    const api=provider({});
    await expect(api.createCheckout('cus_test',identity,'pro')).rejects.toMatchObject({code:'plan_unavailable'});
    await expect(api.createCreditCheckout('cus_test',identity,'arbitrary')).rejects.toMatchObject({code:'pack_unavailable'});
  });
  it.each(['active-unpaid','wrong-period','prorated','paid'])('confirms a complete matching thirty-day invoice: %s',async mode=>{
    const start=1700000000,end=start+30*86400;
    const subscription={id:'sub_test',customer:'cus_test',status:'active',items:{data:[{quantity:1,current_period_start:start,current_period_end:end,
      price:{id:'price_plus',currency:'usd',unit_amount:1000,recurring:{interval:'day',interval_count:30}}}]},
      latest_invoice:{status:mode==='active-unpaid'?'open':'paid',lines:{data:[{amount:mode==='prorated'?33:1000,
        pricing:{price_details:{price:'price_plus'}},period:{start:mode==='wrong-period'?start+1:start,end}}]}}};
    const api=provider({subscriptions:{retrieve:async()=>subscription}});
    expect((await api.canonicalSubscription(event))?.paid).toBe(mode==='paid');
  });
  it('accepts coupon-discounted invoices and 28-31 day or DST period variance',async()=>{
    const start=1700000000,end=start+28*86400+3600;
    const discounted={id:'sub_test',customer:'cus_test',status:'active',items:{data:[{quantity:1,current_period_start:start,current_period_end:end,
      price:{id:'price_plus',currency:'usd',unit_amount:1000,recurring:{interval:'month',interval_count:1}}}]},
      latest_invoice:{status:'paid',discounts:['di_coupon'],total_discount_amounts:[{amount:1000,discount:'di_coupon'}],
        lines:{data:[{amount:0,pricing:{price_details:{price:'price_plus'}},period:{start,end}}]}}};
    const api=provider({subscriptions:{retrieve:async()=>discounted}});
    expect((await api.canonicalSubscription(event))?.paid).toBe(true);
  });
  it('creates a separate payment checkout with the configured pack',async()=>{
    const create=vi.fn(async(_params:unknown)=>({url:'https://checkout.example/pack'}));
    const api=provider({prices:{retrieve:async()=>({active:true,currency:'usd',unit_amount:500,type:'one_time'})},checkout:{sessions:{create}}});
    await expect(api.createCreditCheckout('cus_test',identity,'credits-1500')).resolves.toMatchObject({url:'https://checkout.example/pack'});
    expect(create.mock.calls[0]?.[0]).toMatchObject({mode:'payment',line_items:[{price:'price_pack',quantity:1}]});
  });
  it.each(['checkout.session.completed','payment_intent.succeeded','charge.refunded','refund.updated','charge.dispute.created'])('extracts signed payment identifiers for %s',async type=>{
    const object=type==='payment_intent.succeeded'?{id:'pi_test',object:'payment_intent'}:{id:'obj_test',object:type.startsWith('checkout')?'checkout.session':'charge',payment_intent:'pi_test'};
    const body=JSON.stringify({id:'evt_pack',created:1,type,data:{object}});
    const signature=Stripe.webhooks.generateTestHeaderString({payload:body,secret});
    expect(await provider({webhooks:Stripe.webhooks}).verifyWebhook(Buffer.from(body),signature)).toMatchObject({paymentIntentId:'pi_test'});
  });
  it.each(['unpaid','paid','partial-refund','disputed','wrong-price'])('loads canonical paid pack and refund state: %s',async mode=>{
    const api=provider({paymentIntents:{retrieve:async()=>({id:'pi_test',status:mode==='unpaid'?'processing':'succeeded',customer:'cus_test',currency:'usd',amount_received:500,
      latest_charge:{amount_refunded:mode==='partial-refund'?100:0,disputed:mode==='disputed'}})},checkout:{sessions:{list:async()=>({data:[{mode:'payment',payment_status:'paid',metadata:{pica_pack:'credits-1500'},
      line_items:{data:[{quantity:1,price:{id:mode==='wrong-price'?'price_other':'price_pack'}}]}}]})}}});
    const result=await api.canonicalCreditPurchase({...event,paymentIntentId:'pi_test'});
    if(mode==='unpaid'||mode==='wrong-price') expect(result).toBe(null);
    else expect(result).toMatchObject({credits:1500,refundedCredits:mode==='partial-refund'?300:mode==='disputed'?1500:0});
  });
});

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { PostgresUsageStore } from '../src/store.js';
import type { CanonicalSubscription, CreditPurchase, Identity, VerifiedBillingEvent } from '../src/types.js';
import type { Catalog } from '../src/plans.js';

const databaseUrl=process.env.TEST_DATABASE_URL;
const integration=describe.skipIf(!databaseUrl);
const catalog:Catalog={plans:[
  {id:'plus',name:'Plus',priceUSD:10,credits:4000,periodDays:30,priceId:'price_plus'},
  {id:'pro',name:'Pro',priceUSD:20,credits:10000,periodDays:30,priceId:'price_pro'},
],creditPacks:[{id:'credits-1500',priceUSD:5,credits:1500,priceId:'price_pack'}],legacyPriceId:'price_old',legacyLimit:10000};

integration('durable credit accounting',()=>{
  let store:PostgresUsageStore;
  const users:string[]=[];
  beforeAll(async()=>{
    store=new PostgresUsageStore(databaseUrl!,catalog,10000,false);
    for(const file of ['001_initial.sql','002_credit_entitlements.sql','003_beta_launch.sql']) await store.pool.query(await readFile(new URL(`../migrations/${file}`,import.meta.url),'utf8'));
  });
  afterAll(async()=>{
    if(users.length) await store.pool.query('DELETE FROM app_users WHERE id=ANY($1::uuid[])',[users]);
    await store.close();
  });
  async function user(verifiedAt?:string){
    const subject=randomUUID();users.push(subject);
    const identity:Identity={subject,email:`${subject}@example.test`,accessToken:'test',...(verifiedAt?{verifiedAt}:{})};
    await store.account(identity); await store.setStripeCustomer(identity,`cus_${subject}`);return identity;
  }
  async function paid(identity:Identity,overrides:Partial<CanonicalSubscription>={},created=20){
    const value:CanonicalSubscription={id:`sub_${identity.subject}`,customerId:`cus_${identity.subject}`,status:'active',priceId:'price_plus',
      periodStart:new Date(Date.now()-1000).toISOString(),periodEnd:new Date(Date.now()+30*86400000-1000).toISOString(),paid:true,...overrides};
    await store.processStripeEvent(`evt_${randomUUID()}`,created,value.id,async()=>value);return value;
  }
  async function pack(identity:Identity,refundedCredits=0,eventId=`evt_${randomUUID()}`,paymentIntentId=`pi_${identity.subject}`){
    const event:VerifiedBillingEvent={id:eventId,created:1,subscriptionId:null,embeddedSubscription:null,paymentIntentId};
    const value:CreditPurchase={paymentIntentId,customerId:`cus_${identity.subject}`,priceId:'price_pack',credits:1500,refundedCredits};
    await store.processCreditPurchase(event,async()=>value);return event;
  }
  it('anchors one 30-day trial to verification and never renews it',async()=>{
    const verified=new Date(Date.now()-86400000).toISOString(); const identity=await user(verified);
    const first=await store.account(identity);
    expect(first.trial?.startedAt).toBe(verified);expect(first.usage.limit).toBe(1000);
    expect(Date.parse(first.trial!.endsAt!)-Date.parse(verified)).toBe(30*86400000);
    await store.reserve(identity,randomUUID(),100);
    expect((await store.account({...identity,verifiedAt:new Date().toISOString()})).usage.used).toBe(100);
    const expired=await user(new Date(Date.now()-31*86400000).toISOString());
    expect((await store.account(expired)).subscription.canUseAI).toBe(false);
    await expect(store.reserve(expired,randomUUID(),1)).rejects.toMatchObject({code:'subscription_required'});
  });
  it('atomically limits combined reservations and rejects reused IDs',async()=>{
    const identity=await user(); const request=randomUUID();
    const results=await Promise.allSettled([store.reserve(identity,request,600),store.reserve(identity,randomUUID(),600)]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    const successful=await store.pool.query<{request_id:string}>('SELECT request_id FROM ai_requests WHERE user_id=$1',[identity.subject]);
    await expect(store.reserve(identity,successful.rows[0]!.request_id,1)).rejects.toMatchObject({code:'duplicate_request'});
  });
  it('spends included allowance first and reconciles refunds to their original buckets',async()=>{
    const identity=await user();await pack(identity);const request=randomUUID();
    await store.reserve(identity,request,1200);
    expect((await store.account(identity)).usage).toMatchObject({used:1000,purchasedRemaining:1300});
    await store.reconcile(identity,request,900);await store.reconcile(identity,request,900);
    expect((await store.account(identity)).usage).toMatchObject({used:900,purchasedRemaining:1500});
  });
  it('separates original period reconciliation from a new paid period',async()=>{
    const identity=await user();const request=randomUUID();await store.reserve(identity,request,800);
    const subscription=await paid(identity);
    expect((await store.account(identity)).usage).toMatchObject({limit:4000,used:0,periodStart:subscription.periodStart});
    await store.reconcile(identity,request,300);
    expect((await store.account(identity)).usage.used).toBe(0);
    const trial=await store.pool.query<{used_credits:number}>("SELECT used_credits FROM credit_periods WHERE id=$1",[`trial:${identity.subject}`]);
    expect(trial.rows[0]?.used_credits).toBe(300);
  });
  it('requires confirmed payment, deduplicates events, and grants renewal only once',async()=>{
    const identity=await user(new Date(Date.now()-40*86400000).toISOString());
    const subscription=await paid(identity,{paid:false});
    expect((await store.account(identity)).subscription.canUseAI).toBe(false);
    const id=`evt_${randomUUID()}`;subscription.paid=true;
    expect(await store.processStripeEvent(id,30,subscription.id,async()=>subscription)).toBe('processed');
    await store.reserve(identity,randomUUID(),100);
    expect(await store.processStripeEvent(id,30,subscription.id,async()=>subscription)).toBe('replayed');
    await store.processStripeEvent(`evt_${randomUUID()}`,31,subscription.id,async()=>subscription);
    expect((await store.account(identity)).usage.used).toBe(100);
    await store.processStripeEvent(`evt_${randomUUID()}`,40,subscription.id,async()=>({...subscription,status:'canceled'}));
    await store.processStripeEvent(`evt_${randomUUID()}`,32,subscription.id,async()=>subscription);
    expect((await store.account(identity)).subscription.canUseAI).toBe(false);
  });
  it('does not top up an immediate plan swap in the same billing period',async()=>{
    const identity=await user();const subscription=await paid(identity);await store.reserve(identity,randomUUID(),100);
    await paid(identity,{...subscription,priceId:'price_pro'},21);
    expect((await store.account(identity)).usage).toMatchObject({limit:4000,used:100});
  });
  it('renews consecutive thirty-day periods without carrying usage or activating future credits',async()=>{
    const clock=await store.pool.query<{now:Date}>('SELECT now() AS now');
    const day=86400000,now=clock.rows[0]!.now.getTime();
    const currentStart=new Date(now-day).toISOString();
    const currentEnd=new Date(now+29*day).toISOString();
    const identity=await user(new Date(now-90*day).toISOString());
    await pack(identity);
    const previous=await paid(identity,{
      periodStart:new Date(now-31*day).toISOString(),periodEnd:currentStart,
    });
    // Seed settled historical usage without changing the database clock or current-period dates.
    await store.pool.query('UPDATE credit_periods SET used_credits=3900 WHERE id=$1',
      [`paid:${previous.id}:${previous.periodStart}`]);
    expect((await store.account(identity)).usage).toMatchObject({limit:0,purchasedRemaining:1500});

    const renewal={...previous,periodStart:currentStart,periodEnd:currentEnd};
    const eventId=`evt_${randomUUID()}`;
    expect(await store.processStripeEvent(eventId,30,renewal.id,async()=>renewal)).toBe('processed');
    expect((await store.account(identity)).usage).toMatchObject({
      limit:4000,used:0,remaining:4000,purchasedRemaining:1500,totalRemaining:5500,
      periodStart:currentStart,resetsAt:currentEnd,
    });
    const request=randomUUID();
    await store.reserve(identity,request,200);
    await store.reconcile(identity,request,125);
    expect(await store.processStripeEvent(eventId,30,renewal.id,async()=>renewal)).toBe('replayed');
    await store.processStripeEvent(`evt_${randomUUID()}`,31,renewal.id,async()=>renewal);
    expect((await store.account(identity)).usage).toMatchObject({used:125,remaining:3875,purchasedRemaining:1500});

    // Stripe time travel may deliver a future period while PostgreSQL remains at real time.
    await paid(identity,{
      ...renewal,periodStart:currentEnd,periodEnd:new Date(now+59*day).toISOString(),
    },40);
    expect((await store.account(identity)).usage).toMatchObject({
      used:125,remaining:3875,purchasedRemaining:1500,totalRemaining:5375,
      periodStart:currentStart,resetsAt:currentEnd,
    });
    const periods=await store.pool.query<{starts_at:Date;ends_at:Date;used_credits:number}>(
      'SELECT starts_at,ends_at,used_credits FROM credit_periods WHERE subscription_id=$1 ORDER BY starts_at',
      [renewal.id]);
    expect(periods.rows).toHaveLength(3);
    expect(periods.rows.map(period=>period.used_credits)).toEqual([3900,125,0]);
    for(const [index,period] of periods.rows.entries()) {
      expect(period.ends_at.getTime()-period.starts_at.getTime()).toBe(30*day);
      if(index>0) expect(period.starts_at.getTime()).toBe(periods.rows[index-1]!.ends_at.getTime());
    }
  });
  it('keeps purchased credits after trial expiry and cancellation; refunds retain debt',async()=>{
    const identity=await user(new Date(Date.now()-40*86400000).toISOString());
    const event=await pack(identity);await pack(identity,0,event.id);await pack(identity);
    expect((await store.account(identity)).usage.purchasedRemaining).toBe(1500);
    const request=randomUUID();await store.reserve(identity,request,1000);await store.reconcile(identity,request,1000);
    await pack(identity,1500);await pack(identity,0);
    expect((await store.account(identity)).usage.purchasedRemaining).toBe(0);
    await pack(identity,0,`evt_${randomUUID()}`,`pi_second_${identity.subject}`);
    expect((await store.account(identity)).usage.purchasedRemaining).toBe(500);
    await paid(identity,{status:'canceled'});
    expect((await store.account(identity)).subscription.canUseAI).toBe(true);
  });
  it('caps concurrent work at two and safely releases errors and expired leases',async()=>{
    const identity=await user();const a=randomUUID(),b=randomUUID(),c=randomUUID();
    await Promise.all([store.reserve(identity,a,10),store.reserve(identity,b,10)]);
    await expect(store.reserve(identity,c,10)).rejects.toMatchObject({code:'ai_concurrency_limited'});
    await store.release(identity,a);await store.reserve(identity,c,10);
    await store.pool.query("UPDATE ai_requests SET lease_expires_at=now()-interval '1 second' WHERE user_id=$1",[identity.subject]);
    await store.reserve(identity,randomUUID(),10);
    expect((await store.account(identity)).usage.used).toBe(40);
  });
  it('enforces a shared conservative daily reservation cap',async()=>{
    const capped=new PostgresUsageStore(databaseUrl!,catalog,10000,false,undefined,1);
    const identity=await user();try {await expect(capped.reserve(identity,randomUUID(),2)).rejects.toMatchObject({code:'ai_capacity_limited'});} finally {await capped.close();}
  });
  it('migrates old calendar usage once with no trial and preserves in-flight completion',async()=>{
    const subject=randomUUID();users.push(subject);const identity={subject,email:`${subject}@example.test`,accessToken:'test'};
    await store.pool.query('INSERT INTO app_users(id,email,trial_eligible,stripe_customer_id) VALUES($1,$2,false,$3)',[subject,identity.email,`cus_${subject}`]);
    await store.pool.query(`INSERT INTO subscriptions(stripe_subscription_id,user_id,stripe_customer_id,status,price_id,current_period_end,last_event_created)
      VALUES($1,$2,$3,'active','price_old',now()+interval '30 days',1)`,[`sub_${subject}`,subject,`cus_${subject}`]);
    await store.pool.query("INSERT INTO usage_periods(user_id,period_start,used_credits) VALUES($1,date_trunc('month',now() AT TIME ZONE 'UTC')::date,600)",[subject]);
    const request=randomUUID();await store.pool.query(`INSERT INTO ai_requests(user_id,request_id,period_start,reserved_credits,state)
      VALUES($1,$2,date_trunc('month',now() AT TIME ZONE 'UTC')::date,600,'reserved')`,[subject,request]);
    expect((await store.account(identity)).usage).toMatchObject({used:600,limit:10000});
    expect((await store.account(identity)).trial?.startedAt).toBe(null);
    await store.reconcile(identity,request,200);
    expect((await store.account(identity)).usage.used).toBe(200);
    await store.pool.query(await readFile(new URL('../migrations/002_credit_entitlements.sql',import.meta.url),'utf8'));
    expect((await store.account(identity)).usage.used).toBe(200);
    const first=await paid(identity);expect((await store.account(identity)).usage.used).toBe(200);
    // A subsequent renewal never copies legacy usage again.
    await paid(identity,{periodStart:new Date(Date.parse(first.periodStart!)+100).toISOString()},21);
    expect((await store.account(identity)).usage.used).toBe(0);
  });
  it('preserves legacy usage when a paid webhook arrives before the first migrated account read',async()=>{
    const subject=randomUUID();users.push(subject);const identity={subject,email:`${subject}@example.test`,accessToken:'test'};
    await store.pool.query('INSERT INTO app_users(id,email,trial_eligible,stripe_customer_id) VALUES($1,$2,false,$3)',[subject,identity.email,`cus_${subject}`]);
    await store.pool.query(`INSERT INTO subscriptions(stripe_subscription_id,user_id,stripe_customer_id,status,price_id,current_period_end,last_event_created)
      VALUES($1,$2,$3,'active','price_old',now()+interval '720 hours',1)`,[`sub_${subject}`,subject,`cus_${subject}`]);
    await store.pool.query("INSERT INTO usage_periods(user_id,period_start,used_credits) VALUES($1,date_trunc('month',now() AT TIME ZONE 'UTC')::date,700)",[subject]);
    await paid(identity);
    expect((await store.account(identity)).usage).toMatchObject({limit:4000,used:700});
    expect((await store.account(identity)).trial?.startedAt).toBe(null);
  });

  it('does not refresh dormant legacy allowance when first access occurs in a later calendar month',async()=>{
    const subject=randomUUID();users.push(subject);const identity={subject,email:`${subject}@example.test`,accessToken:'test'};
    await store.pool.query(`INSERT INTO app_users(id,email,trial_eligible,stripe_customer_id,credits_migration_at)
      VALUES($1,$2,false,$3,(date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')-interval '1 day')`,[subject,identity.email,`cus_${subject}`]);
    await store.pool.query(`INSERT INTO subscriptions(stripe_subscription_id,user_id,stripe_customer_id,status,price_id,current_period_end,last_event_created)
      VALUES($1,$2,$3,'active','price_old',now()+interval '24 hours',1)`,[`sub_${subject}`,subject,`cus_${subject}`]);
    await store.pool.query(`INSERT INTO usage_periods(user_id,period_start,used_credits)
      SELECT id,date_trunc('month',credits_migration_at AT TIME ZONE 'UTC')::date,9900 FROM app_users WHERE id=$1`,[subject]);
    expect((await store.account(identity)).usage).toMatchObject({limit:10000,used:9900,remaining:100});
  });

  it('cancels pre-stream reservations and releases daily cap without charging credits',async()=>{
    await store.pool.query("DELETE FROM ai_requests WHERE created_at >= (date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')");
    const capped=new PostgresUsageStore(databaseUrl!,catalog,10000,false,undefined,1200);
    const identity=await user();
    await pack(identity);
    try {
      const req1=randomUUID();
      await capped.reserve(identity,req1,1200);
      expect((await capped.account(identity)).usage).toMatchObject({used:1000,purchasedRemaining:1300});
      await expect(capped.reserve(identity,randomUUID(),100)).rejects.toMatchObject({code:'ai_capacity_limited'});
      await capped.cancelReservation(identity,req1);
      await capped.cancelReservation(identity,req1);
      expect((await capped.account(identity)).usage).toMatchObject({used:0,remaining:1000,purchasedRemaining:1500,totalRemaining:2500});
      const req2=randomUUID();
      await capped.reserve(identity,req2,1200);
      await capped.reconcile(identity,req2,200);
      await capped.reserve(identity,randomUUID(),1000);
    } finally {
      await capped.close();
    }
  });

  it('grants rolling 30-day 10,000-credit Beta Pro allowances and upgrades existing active trials',async()=>{
    const betaStore=new PostgresUsageStore(databaseUrl!,{plans:[],creditPacks:[],trialCredits:10000,betaPro:true},10000,false);
    try {
      const existing=await user();
      await store.reserve(existing,randomUUID(),250);
      expect((await store.account(existing)).usage).toMatchObject({limit:1000,used:250,remaining:750});

      const upgraded=await betaStore.account(existing);
      expect(upgraded.subscription).toMatchObject({status:'trialing',plan:'trial',isPaid:false,canUseAI:true});
      expect(upgraded.usage).toMatchObject({limit:10000,used:250,remaining:9750,totalRemaining:9750});
      expect(upgraded.offers).toEqual({trial:{days:30,credits:10000},plans:[],creditPacks:[]});

      const expiredSubject=randomUUID();
      users.push(expiredSubject);
      const expiredIdentity:Identity={
        subject:expiredSubject,
        email:`${expiredSubject}@example.test`,
        accessToken:'test',
        verifiedAt:new Date(Date.now()-31*86400000).toISOString(),
      };
      expect((await store.account(expiredIdentity)).subscription.canUseAI).toBe(false);

      const rolled=await betaStore.account(expiredIdentity);
      expect(rolled.subscription).toMatchObject({status:'trialing',plan:'trial',isPaid:false,canUseAI:true});
      expect(rolled.trial?.active).toBe(true);
      expect(Date.parse(rolled.trial!.endsAt!)).toBeGreaterThan(Date.now()+29*86400000);
      expect(rolled.usage).toMatchObject({limit:10000,used:0,remaining:10000});

      await betaStore.reserve(expiredIdentity,randomUUID(),500);
      expect((await betaStore.account(expiredIdentity)).usage).toMatchObject({limit:10000,used:500,remaining:9500});
    } finally {
      await betaStore.close();
    }
  });

});

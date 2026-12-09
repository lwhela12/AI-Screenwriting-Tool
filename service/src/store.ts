import { createHash } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { legacyCatalog, publicOffers, type Catalog } from "./plans.js";
import type { AccountSnapshot, CanonicalSubscription, CreditPurchase, VerifiedBillingEvent, Identity, UsageStore, UsageTelemetry } from "./types.js";
import { AppError } from "./errors.js";
import { databasePoolOptions } from "./database.js";

export class PostgresUsageStore implements UsageStore {
  readonly pool: Pool;

  private readonly catalog: Catalog;
  constructor(databaseUrl: string, catalog: string | Catalog, monthlyLimit: number, ssl: boolean, ca?: string, private readonly dailyCreditCap = 100000) {
    this.catalog = typeof catalog === "string" ? legacyCatalog(catalog, monthlyLimit) : catalog;
    this.pool = new Pool(databasePoolOptions(databaseUrl, ssl, ca));
  }

  async close(): Promise<void> { await this.pool.end(); }

  /** Serialize all balance changes on the account row, including webhook grants and refunds. */
  private async prepare(client: PoolClient, identity: Identity): Promise<void> {
    await upsertUser(client, identity);
    const result = await client.query<{ trial_eligible: boolean; credits_migrated: boolean }>("SELECT trial_eligible, credits_migrated FROM app_users WHERE id=$1 FOR UPDATE", [identity.subject]);
    const user = result.rows[0]!;
    const trialCredits = this.catalog.trialCredits ?? (this.catalog.betaPro ? 10_000 : 1_000);
    if (user.trial_eligible) {
      await client.query(`UPDATE app_users SET trial_started_at=COALESCE(trial_started_at,$2::timestamptz,now()),
        trial_ends_at=COALESCE(trial_ends_at,COALESCE($2::timestamptz,now())+interval '720 hours') WHERE id=$1`, [identity.subject, identity.verifiedAt ?? null]);
      await client.query(`INSERT INTO credit_periods(id,user_id,kind,starts_at,ends_at,credit_limit)
        SELECT 'trial:'||id,id,'trial',trial_started_at,trial_ends_at,$2 FROM app_users WHERE id=$1
        ON CONFLICT(id) DO NOTHING`, [identity.subject, trialCredits]);
    }
    if (!user.credits_migrated) {
      // Preserve the remaining legacy calendar allowance once, never reset or grant a new month.
      await client.query(`INSERT INTO credit_periods(id,user_id,kind,starts_at,ends_at,credit_limit,used_credits,subscription_id)
        SELECT 'legacy:'||a.id,a.id,'legacy',(date_trunc('month',a.credits_migration_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),
          s.current_period_end,$3,COALESCE(u.used_credits,0),s.stripe_subscription_id
        FROM app_users a JOIN LATERAL (SELECT * FROM subscriptions WHERE user_id=a.id AND status='active'
          AND price_id=$2 AND current_period_end>now() ORDER BY current_period_end DESC LIMIT 1) s ON true
        LEFT JOIN usage_periods u ON u.user_id=a.id AND u.period_start=date_trunc('month',a.credits_migration_at AT TIME ZONE 'UTC')::date
        WHERE a.id=$1 AND NOT a.trial_eligible ON CONFLICT(id) DO NOTHING`,
      [identity.subject, this.catalog.legacyPriceId ?? null, this.catalog.legacyLimit ?? 0]);
      await client.query(`UPDATE ai_requests SET credit_period_id='legacy:'||user_id, included_reserved=reserved_credits
        WHERE user_id=$1 AND credit_period_id IS NULL AND period_start=(SELECT date_trunc('month',credits_migration_at AT TIME ZONE 'UTC')::date FROM app_users WHERE id=$1)
          AND EXISTS(SELECT 1 FROM credit_periods WHERE id='legacy:'||$1::text)`, [identity.subject]);
      await client.query("UPDATE app_users SET credits_migrated=true WHERE id=$1", [identity.subject]);
    }
    if (this.catalog.betaPro) {
      await client.query(
        `UPDATE credit_periods SET credit_limit=GREATEST(credit_limit,$2)
         WHERE user_id=$1 AND kind='trial' AND starts_at<=now() AND ends_at>now()`,
        [identity.subject, trialCredits],
      );
      if (!await this.currentPeriod(client, identity.subject)) {
        await client.query(
          `INSERT INTO credit_periods(id,user_id,kind,starts_at,ends_at,credit_limit)
           SELECT 'beta:'||id||':'||floor(extract(epoch from now())/(720*3600))::bigint::text,id,'trial',now(),now()+interval '720 hours',$2
           FROM app_users WHERE id=$1
           ON CONFLICT(id) DO NOTHING`,
          [identity.subject, trialCredits],
        );
      }
    }
  }

  private async currentPeriod(client: PoolClient, subject: string): Promise<Period | undefined> {
    const result = await client.query<Period>(`SELECT p.* FROM credit_periods p WHERE user_id=$1 AND starts_at<=now() AND ends_at>now()
      AND (kind='trial' OR EXISTS(SELECT 1 FROM subscriptions s WHERE s.stripe_subscription_id=p.subscription_id
        AND s.status='active' AND s.current_period_end>now()))
      ORDER BY (kind<>'trial') DESC, starts_at DESC LIMIT 1`, [subject]);
    return result.rows[0];
  }

  async account(identity: Identity): Promise<AccountSnapshot> {
    return this.transaction(async (client) => {
      await this.prepare(client, identity);
      const period = await this.currentPeriod(client, identity.subject);
      const result = await client.query<{ purchased_credits: number; trial_started_at: Date | null; trial_ends_at: Date | null }>(
        "SELECT purchased_credits,trial_started_at,trial_ends_at FROM app_users WHERE id=$1", [identity.subject]);
      const user = result.rows[0]!;
      const sub = await client.query<{status:string; current_period_end:Date|null}>(`SELECT status,current_period_end FROM subscriptions WHERE user_id=$1
        ORDER BY (status='active') DESC,current_period_end DESC NULLS LAST LIMIT 1`, [identity.subject]);
      const paid = period !== undefined && period.kind !== 'trial';
      const remaining = Math.max(0,(period?.credit_limit ?? 0)-(period?.used_credits ?? 0));
      const purchased = Math.max(0,user.purchased_credits);
      return {
        email: identity.email,
        subscription: { status: paid ? 'active' : period?.kind === 'trial' ? 'trialing' : sub.rows[0]?.status ?? 'none',
          canUseAI: remaining+purchased>0, isPaid: paid,
          plan: period?.kind === 'legacy' ? 'plus' : period?.kind ?? 'none',
          periodEnd: period?.ends_at.toISOString() ?? sub.rows[0]?.current_period_end?.toISOString() ?? null },
        trial: {
          startedAt: (period?.kind === "trial" ? period.starts_at : user.trial_started_at)?.toISOString() ?? null,
          endsAt: (period?.kind === "trial" ? period.ends_at : user.trial_ends_at)?.toISOString() ?? null,
          active: period?.kind === "trial",
        },
        usage: { used: period?.used_credits ?? 0, limit: period?.credit_limit ?? 0, remaining, unit:'credits',
          resetsAt: period?.ends_at.toISOString() ?? user.trial_ends_at?.toISOString() ?? new Date().toISOString(),
          purchasedRemaining: purchased, totalRemaining: remaining+purchased, periodStart: period?.starts_at.toISOString() ?? null },
        offers: publicOffers(this.catalog),
      };
    });
  }

  async reserve(identity: Identity, requestId: string, credits: number): Promise<void> {
    if (!Number.isSafeInteger(credits) || credits<1) throw new Error('Invalid reservation');
    await this.transaction(async (client) => {
      await this.prepare(client, identity);
      const duplicate = await client.query("SELECT 1 FROM ai_requests WHERE user_id=$1 AND request_id=$2",[identity.subject,requestId]);
      if (duplicate.rowCount) throw new AppError(409,'duplicate_request','This request has already been submitted.');
      const active = await client.query<{count:number}>(`SELECT count(*)::int AS count FROM ai_requests WHERE user_id=$1
        AND state='reserved' AND lease_expires_at>now()`,[identity.subject]);
      if ((active.rows[0]?.count ?? 0)>=2) throw new AppError(429,'ai_concurrency_limited','Two requests are already running. Please wait.');
      const period = await this.currentPeriod(client,identity.subject);
      const wallet = await client.query<{purchased_credits:number}>("SELECT purchased_credits FROM app_users WHERE id=$1",[identity.subject]);
      const available = Math.max(0,(period?.credit_limit ?? 0)-(period?.used_credits ?? 0));
      const purchased = Math.max(0,wallet.rows[0]!.purchased_credits);
      if (!period && purchased<=0) throw new AppError(403,'subscription_required','Your trial has ended. Choose a plan or add credits to continue.');
      if (available+purchased<credits) throw new AppError(429,'quota_exceeded','There are not enough credits for this request. Try a shorter request or add credits.');
      // All instances share this conservative UTC daily reservation budget.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('pica:daily-credits',0))");
      const daily=await client.query<{used:string}>(`SELECT COALESCE(sum(COALESCE(charged_credits,reserved_credits)),0)::text AS used FROM ai_requests
        WHERE state<>'cancelled' AND created_at >= (date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`);
      if(Number(daily.rows[0]?.used ?? 0)+credits>this.dailyCreditCap) throw new AppError(503,'ai_capacity_limited','Pica is temporarily at capacity. Please try again later.');
      const included = Math.min(available,credits);
      await client.query(`INSERT INTO ai_requests(user_id,request_id,period_start,reserved_credits,state,credit_period_id,included_reserved,purchased_reserved,lease_expires_at)
        VALUES($1,$2,COALESCE($3::timestamptz,now())::date,$4,'reserved',$5,$6,$7,now()+interval '5 minutes')`,
        [identity.subject,requestId,period?.starts_at ?? null,credits,period?.id ?? null,included,credits-included]);
      if (period) await client.query('UPDATE credit_periods SET used_credits=used_credits+$2 WHERE id=$1',[period.id,included]);
      await client.query('UPDATE app_users SET purchased_credits=purchased_credits-$2 WHERE id=$1',[identity.subject,credits-included]);
    });
  }

  async reconcile(identity: Identity, requestId: string, actualCredits: number, telemetry?: UsageTelemetry): Promise<void> {
    if (!Number.isSafeInteger(actualCredits) || actualCredits<1) throw new Error('Invalid charge');
    await this.transaction(async (client) => {
      await client.query('SELECT id FROM app_users WHERE id=$1 FOR UPDATE',[identity.subject]);
      const request = await client.query<{ reserved_credits:number; state:string; period_start:string; credit_period_id:string|null; included_reserved:number; purchased_reserved:number }>(
        'SELECT *,period_start::text FROM ai_requests WHERE user_id=$1 AND request_id=$2 FOR UPDATE',[identity.subject,requestId]);
      const row=request.rows[0];
      if (!row || row.state!=='reserved') return;
      // The reservation is a conservative upper bound. Overruns stay charged rather than creating free usage.
      if (row.credit_period_id || row.purchased_reserved>0) {
        const includedCharge=Math.min(actualCredits,row.included_reserved);
        const purchasedCharge=actualCredits-includedCharge;
        if(row.credit_period_id) await client.query('UPDATE credit_periods SET used_credits=used_credits-$2 WHERE id=$1',
          [row.credit_period_id,row.included_reserved-includedCharge]);
        await client.query('UPDATE app_users SET purchased_credits=purchased_credits+$2 WHERE id=$1',
          [identity.subject,row.purchased_reserved-purchasedCharge]);
      } else {
        // In-flight requests from before the migration retain their original calendar accounting.
        await client.query('UPDATE usage_periods SET used_credits=used_credits-$3 WHERE user_id=$1 AND period_start=$2::date',
          [identity.subject,row.period_start,row.reserved_credits-actualCredits]);
      }
      if (telemetry) {
        await client.query(
          `UPDATE ai_requests
           SET state='completed', charged_credits=$3, completed_at=now(), lease_expires_at=NULL,
               provider=$4, model=$5, input_tokens=$6, cache_write_tokens=$7, cache_read_tokens=$8,
               output_tokens=$9, estimated_cost_microdollars=$10, error_code=$11
           WHERE user_id=$1 AND request_id=$2`,
          [
            identity.subject, requestId, actualCredits,
            telemetry.provider, telemetry.model,
            telemetry.inputTokens ?? null, telemetry.cacheWriteTokens ?? null,
            telemetry.cacheReadTokens ?? null, telemetry.outputTokens ?? null,
            telemetry.estimatedCostMicrodollars ?? null, telemetry.errorCode ?? null,
          ],
        );
      } else {
        await client.query(`UPDATE ai_requests SET state='completed',charged_credits=$3,completed_at=now(),lease_expires_at=NULL
          WHERE user_id=$1 AND request_id=$2`,[identity.subject,requestId,actualCredits]);
      }
    });
  }

  /** Refund an unused reservation when the upstream provider rejected or failed before streaming. */
  async cancelReservation(identity: Identity, requestId: string, telemetry?: UsageTelemetry): Promise<void> {
    await this.transaction(async (client) => {
      await client.query("SELECT id FROM app_users WHERE id=$1 FOR UPDATE", [identity.subject]);
      const request = await client.query<{
        reserved_credits: number;
        state: string;
        period_start: string;
        credit_period_id: string | null;
        included_reserved: number;
        purchased_reserved: number;
      }>("SELECT *, period_start::text FROM ai_requests WHERE user_id=$1 AND request_id=$2 FOR UPDATE", [
        identity.subject,
        requestId,
      ]);
      const row = request.rows[0];
      if (!row || row.state !== "reserved") return;
      if (row.credit_period_id || row.purchased_reserved > 0) {
        if (row.credit_period_id && row.included_reserved > 0) {
          await client.query("UPDATE credit_periods SET used_credits=GREATEST(0, used_credits-$2) WHERE id=$1", [
            row.credit_period_id,
            row.included_reserved,
          ]);
        }
        if (row.purchased_reserved > 0) {
          await client.query("UPDATE app_users SET purchased_credits=purchased_credits+$2 WHERE id=$1", [
            identity.subject,
            row.purchased_reserved,
          ]);
        }
      } else {
        await client.query(
          "UPDATE usage_periods SET used_credits=GREATEST(0, used_credits-$3) WHERE user_id=$1 AND period_start=$2::date",
          [identity.subject, row.period_start, row.reserved_credits],
        );
      }
      if (telemetry) {
        await client.query(
          `UPDATE ai_requests
           SET state='cancelled', charged_credits=0, completed_at=now(), lease_expires_at=NULL,
               provider=$3, model=$4, error_code=$5
           WHERE user_id=$1 AND request_id=$2`,
          [identity.subject, requestId, telemetry.provider, telemetry.model, telemetry.errorCode ?? null],
        );
      } else {
        await client.query(
          `UPDATE ai_requests SET state='cancelled', charged_credits=0, completed_at=now(), lease_expires_at=NULL
           WHERE user_id=$1 AND request_id=$2`,
          [identity.subject, requestId],
        );
      }
    });
  }

  /** Provider errors may have incurred cost: retain the reservation, but release the concurrency slot. */
  async release(identity:Identity,requestId:string):Promise<void> {
    await this.pool.query(`UPDATE ai_requests SET lease_expires_at=NULL WHERE user_id=$1 AND request_id=$2`,[identity.subject,requestId]);
  }

  async stripeCustomer(identity: Identity): Promise<string | null> {
    return this.transaction(async (client) => {
      await upsertUser(client, identity);
      const result = await client.query<{ stripe_customer_id: string | null }>("SELECT stripe_customer_id FROM app_users WHERE id = $1", [identity.subject]);
      return result.rows[0]?.stripe_customer_id ?? null;
    });
  }

  async ensureStripeCustomer(identity: Identity, create: () => Promise<string>): Promise<string> {
    return this.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`billing:${identity.subject}`]);
      await upsertUser(client, identity);
      const current = await client.query<{ stripe_customer_id: string | null }>(
        "SELECT stripe_customer_id FROM app_users WHERE id = $1 FOR UPDATE", [identity.subject],
      );
      const existing = current.rows[0]?.stripe_customer_id;
      if (existing) return existing;
      const customerId = await create();
      await client.query("UPDATE app_users SET stripe_customer_id = $2, updated_at = now() WHERE id = $1", [identity.subject, customerId]);
      return customerId;
    });
  }

  async withBillingLock<T>(identity: Identity, operation: () => Promise<T>): Promise<T> {
    return this.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`billing:${identity.subject}`]);
      return operation();
    });
  }

  async setStripeCustomer(identity: Identity, customerId: string): Promise<void> {
    await this.transaction(async (client) => {
      await upsertUser(client, identity);
      await client.query(`UPDATE app_users SET stripe_customer_id = COALESCE(stripe_customer_id, $2), updated_at = now() WHERE id = $1`, [identity.subject, customerId]);
    });
  }

  async processStripeEvent(
    eventId: string,
    eventCreated: number,
    subscriptionId: string,
    loadCanonical: () => Promise<CanonicalSubscription | null>,
  ): Promise<"processed" | "replayed"> {
    return this.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [subscriptionId]);
      const seen = await client.query("SELECT 1 FROM stripe_events WHERE event_id = $1", [eventId]);
      if (seen.rowCount) return "replayed";
      const subscription = await loadCanonical();
      const event = await client.query(`
        INSERT INTO stripe_events (event_id, event_created) VALUES ($1, $2)
        ON CONFLICT (event_id) DO NOTHING RETURNING event_id
      `, [eventId, eventCreated]);
      if (event.rowCount === 0) return "replayed";
      if (!subscription) return "processed";
      const user = await client.query<{ id: string; email:string; trial_eligible:boolean }>("SELECT id,email,trial_eligible FROM app_users WHERE stripe_customer_id = $1 FOR UPDATE", [subscription.customerId]);
      const userId = user.rows[0]?.id;
      if (!userId) throw new Error("Unmapped subscription customer");
      // Capture legacy usage before this webhook replaces its price/status, even without a preceding /account read.
      if (!user.rows[0]!.trial_eligible) await this.prepare(client,{subject:userId,email:user.rows[0]!.email,accessToken:''});
      await client.query(`
        INSERT INTO subscriptions (
          stripe_subscription_id, user_id, stripe_customer_id, status, price_id, current_period_end, last_event_created,current_period_start,payment_confirmed
        ) VALUES ($1, $2, $3, $4, $5, $6, $7,$8,$9)
        ON CONFLICT (stripe_subscription_id) DO UPDATE SET
          current_period_start=EXCLUDED.current_period_start,
          payment_confirmed=EXCLUDED.payment_confirmed,
          status = EXCLUDED.status,
          price_id = EXCLUDED.price_id,
          current_period_end = EXCLUDED.current_period_end,
          stripe_customer_id = EXCLUDED.stripe_customer_id,
          last_event_created = EXCLUDED.last_event_created,
          updated_at = now()
        WHERE subscriptions.last_event_created <= EXCLUDED.last_event_created
      `, [subscription.id, userId, subscription.customerId, subscription.status, subscription.priceId, subscription.periodEnd, eventCreated, subscription.periodStart ?? null, subscription.paid === true]);
      await client.query("SELECT id FROM app_users WHERE id=$1 FOR UPDATE",[userId]);
      const plan=this.catalog.plans.find(p=>p.priceId===subscription.priceId);
      const start=subscription.periodStart;
      const end=subscription.periodEnd;
      if(plan && subscription.paid && subscription.status==="active" && start && end) {
        // A Stripe billing period is the identity of a grant: replays or plan changes cannot reset usage.
        await client.query(`INSERT INTO credit_periods(id,user_id,kind,starts_at,ends_at,credit_limit,subscription_id,used_credits)
          SELECT $1,$2::uuid,$3,$4,$5,$6,$7,COALESCE((SELECT used_credits FROM credit_periods WHERE id='legacy:'||$2::text AND ends_at>$4::timestamptz AND NOT EXISTS(SELECT 1 FROM credit_periods WHERE user_id=$2::uuid AND kind IN ('plus','pro'))),0)
          WHERE NOT EXISTS(SELECT 1 FROM subscriptions WHERE stripe_subscription_id=$7 AND last_event_created>$8)
          ON CONFLICT(id) DO NOTHING`,
          [`paid:${subscription.id}:${start}`,userId,plan.id,start,end,plan.credits,subscription.id,eventCreated]);
        await client.query(`UPDATE credit_periods SET ends_at=GREATEST(starts_at+interval '1 microsecond',LEAST(ends_at,now())) WHERE id='legacy:'||$1::text`,[userId]);
      }
      return "processed";
    });
  }

  async processCreditPurchase(event: VerifiedBillingEvent, load: () => Promise<CreditPurchase|null>):Promise<void> {
    if(!event.paymentIntentId) return;
    await this.transaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[event.paymentIntentId]);
      if((await client.query('SELECT 1 FROM stripe_events WHERE event_id=$1',[event.id])).rowCount) return;
      const purchase=await load();
      if(!purchase) return;
      const pack=this.catalog.creditPacks.find(p=>p.priceId===purchase.priceId && p.credits===purchase.credits);
      if(!pack) return;
      const user=await client.query<{id:string}>('SELECT id FROM app_users WHERE stripe_customer_id=$1 FOR UPDATE',[purchase.customerId]);
      if(!user.rows[0]) throw new Error('Unmapped payment customer');
      const userId=user.rows[0].id;
      const prior=await client.query<{granted_credits:number;refunded_credits:number}>('SELECT * FROM credit_purchases WHERE payment_intent_id=$1',[purchase.paymentIntentId]);
      const row=prior.rows[0];
      const refunded=Math.max(row?.refunded_credits ?? 0,Math.min(purchase.credits,purchase.refundedCredits));
      const delta=(row?0:purchase.credits)-(refunded-(row?.refunded_credits ?? 0));
      await client.query(`INSERT INTO credit_purchases(payment_intent_id,user_id,price_id,granted_credits,refunded_credits) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(payment_intent_id) DO UPDATE SET refunded_credits=EXCLUDED.refunded_credits,updated_at=now()`,
        [purchase.paymentIntentId,userId,purchase.priceId,purchase.credits,refunded]);
      // Refund debt is retained if credits were already spent; future purchases repay it first.
      await client.query('UPDATE app_users SET purchased_credits=purchased_credits+$2 WHERE id=$1',[userId,delta]);
      await client.query('INSERT INTO stripe_events(event_id,event_created) VALUES($1,$2) ON CONFLICT DO NOTHING',[event.id,event.created]);
    });
  }

  async rateLimit(bucket: string, key: string, limit: number, windowSeconds: number): Promise<boolean> {
    const hash = createHash("sha256").update(key.trim().toLowerCase()).digest("hex");
    const result = await this.pool.query<{ request_count: number }>(`
      INSERT INTO auth_rate_limits (bucket, key_hash, window_start, request_count)
      VALUES ($1, $2, now(), 1)
      ON CONFLICT (bucket, key_hash) DO UPDATE SET
        window_start = CASE WHEN auth_rate_limits.window_start <= now() - ($3 * interval '1 second') THEN now() ELSE auth_rate_limits.window_start END,
        request_count = CASE WHEN auth_rate_limits.window_start <= now() - ($3 * interval '1 second') THEN 1 ELSE auth_rate_limits.request_count + 1 END
      RETURNING request_count
    `, [bucket, hash, windowSeconds]);
    return (result.rows[0]?.request_count ?? limit + 1) <= limit;
  }

  private async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const value = await operation(client);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

interface Period { id:string; kind:"trial"|"plus"|"pro"|"legacy"; starts_at:Date; ends_at:Date; credit_limit:number; used_credits:number }

async function upsertUser(client: PoolClient, identity: Identity): Promise<void> {
  await client.query(`
    INSERT INTO app_users (id, email) VALUES ($1, $2)
    ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, updated_at = now()
  `, [identity.subject, identity.email]);
}

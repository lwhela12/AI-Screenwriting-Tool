import { describe, expect, it } from 'vitest';
import { catalogFromConfig, publicOffers } from '../src/plans.js';
import type { Config } from '../src/config.js';

describe('configured offers',()=>{
  it('does not advertise an old monthly price as a new thirty-day offer',()=>{
    const catalog=catalogFromConfig({STRIPE_PRICE_ID:'price_old',MONTHLY_CREDIT_LIMIT:10000} as Config);
    expect(catalog.plans).toEqual([]);
    expect(catalog.legacyPriceId).toBe('price_old');
    expect(publicOffers(catalog)).toEqual({trial:{days:30,credits:1000},plans:[],creditPacks:[]});
  });
  it('publishes only configured offers without provider price identifiers',()=>{
    const offers=publicOffers(catalogFromConfig({STRIPE_PLUS_PRICE_ID:'price_plus',STRIPE_CREDIT_PACK_PRICE_ID:'price_pack'} as Config));
    expect(offers.plans).toEqual([{id:'plus',name:'Plus',priceUSD:10,credits:4000,periodDays:30}]);
    expect(offers.creditPacks).toEqual([{id:'credits-1500',priceUSD:5,credits:1500}]);
    expect(JSON.stringify(offers)).not.toContain('price_');
  });
  it('suppresses paid offers and grants 10,000 trial credits in Beta Pro mode',()=>{
    const catalog=catalogFromConfig({
      BETA_PRO_MODE:true,
      STRIPE_PLUS_PRICE_ID:'price_plus',
      STRIPE_PRO_PRICE_ID:'price_pro',
      STRIPE_CREDIT_PACK_PRICE_ID:'price_pack',
    } as Config);
    expect(catalog).toMatchObject({plans:[],creditPacks:[],trialCredits:10000,betaPro:true});
    expect(publicOffers(catalog)).toEqual({trial:{days:30,credits:10000},plans:[],creditPacks:[]});
  });
});

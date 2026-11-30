/**
 * Admin ad placements (D-061): super admins and the ad_ops role (virtual assistants) place approved ads anywhere;
 * the playlist sends them, the tablet ranks them first, and the validator bills them where placed (overrides set
 * aside topic rules and creator blocks; approval, budgets and funds still apply).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTx } from '../src/db/pool.js';
import { postEntry } from '../src/modules/ledger/service.js';
import { ensureOpenPeriod, FakeTablet, org, platformOrg, setupApp, uid, userWithRole, type Ctx } from './helpers.js';

type User = Awaited<ReturnType<typeof userWithRole>>;
let ctx: Ctx;
let admin: User, va: User, vaNoMfa: User, advAdmin: User, otherAdv: User, fleetAdmin: User, moderator: User;
let advertiser: string, studio: string, channel: string, otherChannel: string, fleet: string;
let tablet: FakeTablet;
let clock = Date.now() - 9 * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const api = (method: 'GET' | 'POST' | 'PATCH', url: string, h: object, payload?: object) => ctx.app.inject({ method, url, headers: h as any, payload });

async function liveCampaign(markets: string[], t: { excludedTopics?: string[] } = {}) {
  const c = (await ctx.db.query(
    `INSERT INTO campaigns (advertiser_org_id, name, status, category, starts_at, ends_at, pricing_model, rate_minor, markets, excluded_topics)
     VALUES ($1,$2,'APPROVED','FOOD_DRINK', now() - interval '1 hour', now() + interval '1 day','CPQV',50,$3,$4) RETURNING id`,
    [advertiser, `c-${uid()}`, markets, t.excludedTopics ?? []])).rows[0].id as string;
  const cr = (await ctx.db.query(`INSERT INTO creatives (campaign_id, kind, status, duration_ms) VALUES ($1,'VIDEO','APPROVED',30000) RETURNING id`, [c])).rows[0].id as string;
  return { id: c, creative: cr };
}
const liveVideo = async (ch: string, topics: string[] = []) => (await ctx.db.query(
  `INSERT INTO videos (creator_id, title, status, duration_ms, media_key, topics) VALUES ($1,$2,'APPROVED',20000,'assets/x/720p.mp4',$3) RETURNING id`, [ch, `v-${uid()}`, topics])).rows[0].id as string;
async function playAfter(c: { id: string; creative: string }, videoId?: string) {
  const start = clock; clock += 21_000;
  const e = { type: 'AD_PLAYBACK', eventId: randomUUID(), campaignId: c.id, creativeId: c.creative, contentVideoId: videoId, startedAt: iso(start), endedAt: iso(start + 20_000), visibleMs: 20_000, mutedMs: 0, completed: true };
  expect((await tablet.call('POST', '/v1/devices/events', { batchId: randomUUID(), events: [e] })).json().accepted).toBe(1);
  await api('POST', '/v1/events/validate', admin.h, {});
  const r = (await ctx.db.query(`SELECT v.status, v.reasons FROM validated_events v JOIN raw_events r ON r.id = v.raw_event_id WHERE r.event_id = $1`, [e.eventId])).rows[0];
  return r.status === 'VALID' ? 'VALID' : r.reasons.join(',');
}
const playlistAd = async (id: string) => (await tablet.call('GET', '/v1/devices/playlist')).json().ads.find((a: any) => a.campaignId === id);
/** Places via the API, then moves the start back an hour in the database so this test's past-timestamped plays fall inside it. */
async function place(h: object, body: object) {
  const r = await api('POST', '/v1/placements', h, { note: 'Sponsorship deal (test)', ...body });
  if (r.statusCode === 201) await ctx.db.query(`UPDATE ad_placements SET starts_at = now() - interval '1 hour' WHERE id = $1`, [r.json().id]);
  return r;
}

beforeAll(async () => {
  ctx = await setupApp();
  await ensureOpenPeriod(ctx.db);
  const p = await platformOrg(ctx.db);
  admin = await userWithRole(ctx, p, 'super_admin', { mfa: true });
  va = await userWithRole(ctx, p, 'ad_ops', { mfa: true });
  vaNoMfa = await userWithRole(ctx, p, 'ad_ops');
  moderator = await userWithRole(ctx, p, 'moderator', { mfa: true });
  advertiser = await org(ctx.db, 'ADVERTISER');
  advAdmin = await userWithRole(ctx, advertiser, 'advertiser_admin');
  otherAdv = await userWithRole(ctx, await org(ctx.db, 'ADVERTISER'), 'advertiser_admin');
  await withTx(ctx.db, (tx) => postEntry(tx, { idempotencyKey: `fund-${uid()}`, entryDate: new Date().toISOString().slice(0, 10), description: 'prepayment', sourceType: 'PAYMENT',
    lines: [{ accountCode: '1010', currency: 'USD', debit: 100_000n, processor: 'stripe-test' }, { accountCode: '2000', currency: 'USD', credit: 100_000n, partyType: 'ADVERTISER', partyId: advertiser }] }));
  studio = await org(ctx.db, 'CREATOR_STUDIO');
  channel = (await ctx.db.query(`INSERT INTO creator_profiles (org_id, display_name) VALUES ($1,'City Walks') RETURNING id`, [studio])).rows[0].id;
  otherChannel = (await ctx.db.query(`INSERT INTO creator_profiles (org_id, display_name) VALUES ($1,'Night Bites') RETURNING id`, [studio])).rows[0].id;
  const fleetOrg = await org(ctx.db, 'FLEET_OPERATOR');
  fleetAdmin = await userWithRole(ctx, fleetOrg, 'fleet_admin');
  fleet = (await ctx.db.query(`INSERT INTO fleets (org_id, name, market, timezone) VALUES ($1,'Main','Springfield','UTC') RETURNING id`, [fleetOrg])).rows[0].id;
  const vehicle = (await ctx.db.query(`INSERT INTO vehicles (org_id, fleet_id, label) VALUES ($1,$2,'V1') RETURNING id`, [fleetOrg, fleet])).rows[0].id;
  const code = (await api('POST', `/v1/orgs/${fleetOrg}/devices/enrollment-codes`, fleetAdmin.h, {})).json().code;
  tablet = new FakeTablet(ctx.app);
  tablet.deviceId = (await api('POST', '/v1/devices/enroll', {}, { code, serial: tablet.serial, publicKey: tablet.publicKeyB64, appVersion: '1' })).json().deviceId;
  await ctx.db.query(`INSERT INTO device_status_history (device_id, status, changed_at) VALUES ($1,'ACTIVE', now() - interval '2 hours')`, [tablet.deviceId]);
  await ctx.db.query(`INSERT INTO device_assignments (org_id, device_id, vehicle_id, created_by, starts_at) VALUES ($1,$2,$3,$4, now() - interval '2 hours')`, [fleetOrg, tablet.deviceId, vehicle, fleetAdmin.userId]);
});
afterAll(async () => { await ctx.app.close(); await ctx.db.end(); });

describe('who may place ads', () => {
  it('super admins and ad ops (with two-step verification) may; advertisers, moderators and ad ops without MFA may not', async () => {
    const c = await liveCampaign(['Springfield']);
    expect((await place(advAdmin.h, { campaignId: c.id, targetType: 'EVERYWHERE' })).statusCode).toBe(403);
    expect((await place(moderator.h, { campaignId: c.id, targetType: 'EVERYWHERE' })).statusCode).toBe(403);
    expect((await place(vaNoMfa.h, { campaignId: c.id, targetType: 'EVERYWHERE' })).json().error.code).toBe('MFA_REQUIRED');
    const byVa = await place(va.h, { campaignId: c.id, targetType: 'EVERYWHERE', endsAt: iso(Date.now() + 3600_000) });
    expect(byVa.statusCode, byVa.body).toBe(201);
    expect((await place(admin.h, { campaignId: c.id, targetType: 'MARKET', targetMarket: 'Springfield' })).statusCode).toBe(201);
    const audit = await ctx.db.query(`SELECT actor_user_id FROM audit_log WHERE action = 'placement.created' ORDER BY id`);
    expect(audit.rows.map((r) => r.actor_user_id)).toEqual([va.userId, admin.userId]);
  });

  it('ad ops work inside advertiser and creator accounts but cannot approve ads or videos, see finance, or manage staff', async () => {
    const created = await api('POST', `/v1/orgs/${advertiser}/campaigns`, va.h, { name: 'Made by VA', pricingModel: 'CPQV', rateMinor: '50', startsAt: iso(Date.now()), endsAt: iso(Date.now() + 86_400_000) });
    expect(created.statusCode, created.body).toBe(201);
    expect((await api('GET', `/v1/orgs/${studio}/channels`, va.h)).statusCode).toBe(200);
    expect((await api('GET', '/v1/review/campaigns', va.h)).statusCode).toBe(403);
    expect((await api('GET', '/v1/moderation/queue', va.h)).statusCode).toBe(403);
    expect((await api('GET', '/v1/finance/revenue-rules', va.h)).statusCode).toBe(403);
    expect((await api('GET', '/v1/users', va.h)).statusCode).toBe(403);
  });

  it('only approved, unended campaigns; the target must exist and match the kind; a reason is required', async () => {
    const draft = (await ctx.db.query(`INSERT INTO campaigns (advertiser_org_id, name, status, starts_at, ends_at, pricing_model, rate_minor) VALUES ($1,'Draft','DRAFT', now(), now() + interval '1 day','CPQV',50) RETURNING id`, [advertiser])).rows[0].id;
    expect((await place(admin.h, { campaignId: draft, targetType: 'EVERYWHERE' })).statusCode).toBe(409);
    const c = await liveCampaign([]);
    expect((await place(admin.h, { campaignId: c.id, targetType: 'CHANNEL' })).statusCode).toBe(422);
    expect((await place(admin.h, { campaignId: c.id, targetType: 'VIDEO', targetId: randomUUID() })).statusCode).toBe(404);
    expect((await place(admin.h, { campaignId: c.id, targetType: 'EVERYWHERE', note: 'x' })).statusCode).toBe(400);
    expect((await place(admin.h, { campaignId: c.id, targetType: 'EVERYWHERE', startsAt: iso(Date.now() - 3600_000) })).statusCode).toBe(422); // never backdated
    const opts = (await api('GET', '/v1/placements/options', va.h)).json();
    expect(opts.markets).toContain('Springfield');
    expect(opts.channels.map((x: any) => x.display_name)).toEqual(expect.arrayContaining(['City Walks', 'Night Bites']));
  });
});

describe('placements on tablets and in billing', () => {
  it('a campaign for another market reaches this tablet only where placed, and is billable there', async () => {
    const c = await liveCampaign(['Shelbyville']);
    expect(await playlistAd(c.id)).toBeUndefined();
    expect(await playAfter(c)).toBe('MARKET_NOT_TARGETED');
    const p = (await place(admin.h, { campaignId: c.id, targetType: 'FLEET', targetId: fleet })).json();
    expect(await playlistAd(c.id)).toMatchObject({ inTargeting: false, placements: [{ scope: 'ALL', id: null, override: false }] });
    expect(await playAfter(c)).toBe('VALID');
    expect((await api('POST', `/v1/placements/${p.id}/end`, va.h, {})).statusCode).toBe(200);
    expect((await api('POST', `/v1/placements/${p.id}/end`, va.h, {})).statusCode).toBe(409);
    expect(await playlistAd(c.id)).toBeUndefined(); // tablets stop showing it; plays before the end stay billable
  });

  it('a channel placement applies after that channel’s videos only', async () => {
    const c = await liveCampaign(['Shelbyville']);
    await place(va.h, { campaignId: c.id, targetType: 'CHANNEL', targetId: channel });
    expect(await playlistAd(c.id)).toMatchObject({ inTargeting: false, placements: [{ scope: 'CHANNEL', id: channel }] });
    expect(await playAfter(c, await liveVideo(channel))).toBe('VALID');
    expect(await playAfter(c, await liveVideo(otherChannel))).toBe('MARKET_NOT_TARGETED');
  });

  it('brand-safety rules still apply to a placement unless it overrides them', async () => {
    const news = await liveVideo(channel, ['NEWS_EVENTS']);
    const plain = await liveCampaign([], { excludedTopics: ['NEWS_EVENTS'] });
    await place(admin.h, { campaignId: plain.id, targetType: 'VIDEO', targetId: news });
    expect(await playAfter(plain, news)).toBe('BRAND_SAFETY_BLOCKED');
    const forced = await liveCampaign([], { excludedTopics: ['NEWS_EVENTS'] });
    await place(admin.h, { campaignId: forced.id, targetType: 'VIDEO', targetId: news, overrideRules: true });
    expect(await playlistAd(forced.id)).toMatchObject({ placements: [{ scope: 'VIDEO', id: news, override: true }] });
    expect(await playAfter(forced, news)).toBe('VALID');
  });

  it('the advertiser sees that Azoth placed the campaign (kind and market only); staff list shows who placed it', async () => {
    const c = await liveCampaign([]);
    await place(va.h, { campaignId: c.id, targetType: 'MARKET', targetMarket: 'Springfield' });
    const seen = (await api('GET', `/v1/orgs/${advertiser}/campaigns/${c.id}`, advAdmin.h)).json();
    expect(seen.placements).toEqual([expect.objectContaining({ targetType: 'MARKET', market: 'Springfield', overrideRules: false })]);
    expect((await api('GET', `/v1/orgs/${advertiser}/campaigns/${c.id}`, otherAdv.h)).statusCode).toBe(403);
    const list = (await api('GET', '/v1/placements', admin.h)).json().items;
    expect(list.find((p: any) => p.campaign_id === c.id)).toMatchObject({ target_label: 'Market: Springfield', live: true });
  });
});

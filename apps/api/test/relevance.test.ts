/**
 * Relevance and brand safety (D-060): video topics (creator proposes, reviewer confirms), campaign topic targeting
 * and exclusions, creator ad-category blocks; the playlist carries them and the validator refuses to bill an ad
 * played where it was not allowed.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTx } from '../src/db/pool.js';
import { postEntry } from '../src/modules/ledger/service.js';
import { adFit } from '../src/modules/media/topics.js';
import { ensureOpenPeriod, FakeTablet, org, platformOrg, readyAsset, setupApp, uid, userWithRole, type Ctx } from './helpers.js';

type User = Awaited<ReturnType<typeof userWithRole>>;
let ctx: Ctx;
let staff: User, advAdmin: User, creator: User, fleetAdmin: User;
let advertiser: string, studio: string, channel: string;
let tablet: FakeTablet;
const billed: Record<string, string> = {}; // campaigns from the billing test, for the report test
let clock = Date.now() - 9 * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const api = (method: 'GET' | 'POST' | 'PATCH', url: string, h: object, payload?: object) => ctx.app.inject({ method, url, headers: h as any, payload });
const ATTEST = { statementVersion: 'RIGHTS_ATTESTATION_V1', ownsOrLicensedAllMedia: true, noThirdPartyPlatformContent: true, consentOfPeopleShown: true, familyFriendly: true };

async function liveCampaign(category: string, t: { targetTopics?: string[]; onlyMatching?: boolean; excludedTopics?: string[] } = {}) {
  const c = (await ctx.db.query(
    `INSERT INTO campaigns (advertiser_org_id, name, status, category, starts_at, ends_at, pricing_model, rate_minor, target_topics, only_matching, excluded_topics)
     VALUES ($1,$2,'APPROVED',$3, now() - interval '1 hour', now() + interval '1 day','CPQV',50,$4,$5,$6) RETURNING id`,
    [advertiser, `c-${uid()}`, category, t.targetTopics ?? [], t.onlyMatching ?? false, t.excludedTopics ?? []])).rows[0].id as string;
  const cr = (await ctx.db.query(`INSERT INTO creatives (campaign_id, kind, status, duration_ms) VALUES ($1,'VIDEO','APPROVED',30000) RETURNING id`, [c])).rows[0].id as string;
  return { id: c, creative: cr };
}
async function liveVideo(topics: string[]) {
  return (await ctx.db.query(`INSERT INTO videos (creator_id, title, status, duration_ms, media_key, topics) VALUES ($1,$2,'APPROVED',20000,'assets/x/720p.mp4',$3) RETURNING id`,
    [channel, `v-${uid()}`, topics])).rows[0].id as string;
}
/** One ad play right after a video; returns VALID or the reasons. */
async function playAfter(c: { id: string; creative: string }, videoId: string | undefined) {
  const start = clock; clock += 21_000;
  const e = { type: 'AD_PLAYBACK', eventId: randomUUID(), campaignId: c.id, creativeId: c.creative, contentVideoId: videoId, startedAt: iso(start), endedAt: iso(start + 20_000), visibleMs: 20_000, mutedMs: 0, completed: true };
  expect((await tablet.call('POST', '/v1/devices/events', { batchId: randomUUID(), events: [e] })).json().accepted).toBe(1);
  await api('POST', '/v1/events/validate', staff.h, {});
  const r = (await ctx.db.query(`SELECT v.status, v.reasons FROM validated_events v JOIN raw_events r ON r.id = v.raw_event_id WHERE r.event_id = $1`, [e.eventId])).rows[0];
  return r.status === 'VALID' ? 'VALID' : r.reasons.join(',');
}

beforeAll(async () => {
  ctx = await setupApp();
  await ensureOpenPeriod(ctx.db);
  const p = await platformOrg(ctx.db);
  staff = await userWithRole(ctx, p, 'super_admin', { mfa: true });
  advertiser = await org(ctx.db, 'ADVERTISER');
  advAdmin = await userWithRole(ctx, advertiser, 'advertiser_admin');
  await withTx(ctx.db, (tx) => postEntry(tx, { idempotencyKey: `fund-${uid()}`, entryDate: new Date().toISOString().slice(0, 10), description: 'prepayment', sourceType: 'PAYMENT',
    lines: [{ accountCode: '1010', currency: 'USD', debit: 100_000n, processor: 'stripe-test' }, { accountCode: '2000', currency: 'USD', credit: 100_000n, partyType: 'ADVERTISER', partyId: advertiser }] }));
  studio = await org(ctx.db, 'CREATOR_STUDIO');
  creator = await userWithRole(ctx, studio, 'creator_owner');
  channel = (await ctx.db.query(`INSERT INTO creator_profiles (org_id, display_name) VALUES ($1,'City Walks') RETURNING id`, [studio])).rows[0].id;
  const fleetOrg = await org(ctx.db, 'FLEET_OPERATOR');
  fleetAdmin = await userWithRole(ctx, fleetOrg, 'fleet_admin');
  const fleet = (await ctx.db.query(`INSERT INTO fleets (org_id, name, market, timezone) VALUES ($1,'Main','Springfield','UTC') RETURNING id`, [fleetOrg])).rows[0].id;
  const vehicle = (await ctx.db.query(`INSERT INTO vehicles (org_id, fleet_id, label) VALUES ($1,$2,'V1') RETURNING id`, [fleetOrg, fleet])).rows[0].id;
  const code = (await api('POST', `/v1/orgs/${fleetOrg}/devices/enrollment-codes`, fleetAdmin.h, {})).json().code;
  tablet = new FakeTablet(ctx.app);
  tablet.deviceId = (await api('POST', '/v1/devices/enroll', {}, { code, serial: tablet.serial, publicKey: tablet.publicKeyB64, appVersion: '1' })).json().deviceId;
  await ctx.db.query(`INSERT INTO device_status_history (device_id, status, changed_at) VALUES ($1,'ACTIVE', now() - interval '2 hours')`, [tablet.deviceId]);
  await ctx.db.query(`INSERT INTO device_assignments (org_id, device_id, vehicle_id, created_by, starts_at) VALUES ($1,$2,$3,$4, now() - interval '2 hours')`, [fleetOrg, tablet.deviceId, vehicle, fleetAdmin.userId]);
});
afterAll(async () => { await ctx.app.close(); await ctx.db.end(); });

describe('relevance rules (shared by tablet and validator)', () => {
  const ad = (o: Partial<Parameters<typeof adFit>[0]> = {}) => ({ category: 'FOOD_DRINK', targetTopics: [], onlyMatching: false, excludedTopics: [], ...o });
  it('a category implies related topics; explicit targets replace them', () => {
    expect(adFit(ad(), { topics: ['FOOD_DRINK'], blockedAdCategories: [] })).toEqual({ allowed: true, match: true });
    expect(adFit(ad(), { topics: ['GAMING'], blockedAdCategories: [] })).toEqual({ allowed: true, match: false });
    expect(adFit(ad({ targetTopics: ['GAMING'] }), { topics: ['GAMING'], blockedAdCategories: [] })).toEqual({ allowed: true, match: true });
    expect(adFit(ad({ category: 'GENERAL' }), { topics: ['FOOD_DRINK'], blockedAdCategories: [] })).toEqual({ allowed: true, match: false });
  });
  it('exclusions and creator blocks are hard stops; "only these topics" refuses everything else, including no video', () => {
    expect(adFit(ad({ excludedTopics: ['NEWS_EVENTS'] }), { topics: ['NEWS_EVENTS', 'FOOD_DRINK'], blockedAdCategories: [] })).toEqual({ allowed: false, reason: 'BRAND_SAFETY_BLOCKED' });
    expect(adFit(ad(), { topics: ['FOOD_DRINK'], blockedAdCategories: ['FOOD_DRINK'] })).toEqual({ allowed: false, reason: 'BRAND_SAFETY_BLOCKED' });
    expect(adFit(ad({ targetTopics: ['TRAVEL'], onlyMatching: true }), { topics: ['FOOD_DRINK'], blockedAdCategories: [] })).toEqual({ allowed: false, reason: 'TOPIC_NOT_TARGETED' });
    expect(adFit(ad({ targetTopics: ['TRAVEL'], onlyMatching: true }), null)).toEqual({ allowed: false, reason: 'TOPIC_NOT_TARGETED' });
    expect(adFit(ad({ excludedTopics: ['NEWS_EVENTS'] }), null)).toEqual({ allowed: true, match: false });
  });
});

describe('video topics', () => {
  it('creator proposes up to 3 topics; unknown or too many are refused; the reviewer confirms or corrects them', async () => {
    expect((await api('GET', '/v1/topics', {})).json().videoTopics).toContainEqual({ code: 'FOOD_DRINK', label: 'Food & drink' });
    const submit = async (topics: string[]) => api('POST', `/v1/orgs/${studio}/videos`, creator.h,
      { channelId: channel, uploadId: await readyAsset(ctx.db, studio, creator.userId), title: `t-${uid()}`, topics, attestation: ATTEST });
    expect((await submit(['FOOD_DRINK', 'TRAVEL', 'MUSIC', 'COMEDY'])).statusCode).toBe(400);
    expect((await submit(['NOT_A_TOPIC'])).statusCode).toBe(400);
    const ok = await submit(['FOOD_DRINK', 'COMEDY']);
    expect(ok.statusCode, ok.body).toBe(201);
    const video = ok.json().id;
    const listed = (await api('GET', `/v1/orgs/${studio}/videos`, creator.h)).json().items.find((v: any) => v.id === video);
    expect(listed).toMatchObject({ topics: ['FOOD_DRINK', 'COMEDY'], topics_confirmed_at: null });
    const caseId = (await ctx.db.query(`SELECT id FROM moderation_cases WHERE subject_id = $1`, [video])).rows[0].id;
    const d = await api('POST', `/v1/moderation/cases/${caseId}/decision`, staff.h, { decision: 'APPROVE', note: 'Looks good.', topics: ['FOOD_DRINK', 'LOCAL_CITY'] });
    expect(d.statusCode, d.body).toBe(200);
    const v = (await ctx.db.query(`SELECT topics, topics_confirmed_by FROM videos WHERE id = $1`, [video])).rows[0];
    expect(v).toEqual({ topics: ['FOOD_DRINK', 'LOCAL_CITY'], topics_confirmed_by: staff.userId });
    // Staff can correct a live video's topics later; creators cannot use that endpoint.
    expect((await api('PATCH', `/v1/videos/${video}/topics`, creator.h, { topics: ['TRAVEL'] })).statusCode).toBe(403);
    expect((await api('PATCH', `/v1/videos/${video}/topics`, staff.h, { topics: ['TRAVEL'] })).json()).toEqual({ id: video, topics: ['TRAVEL'] });
  });

  it('creators block ad categories on their channel (approved categories only); the playlist carries topics and blocks', async () => {
    expect((await api('PATCH', `/v1/orgs/${studio}/channels/${channel}`, creator.h, { blockedAdCategories: ['ALCOHOL'] })).statusCode).toBe(400);
    const r = await api('PATCH', `/v1/orgs/${studio}/channels/${channel}`, creator.h, { blockedAdCategories: ['AUTOMOTIVE', 'AUTOMOTIVE'] });
    expect(r.json().blocked_ad_categories).toEqual(['AUTOMOTIVE']);
    const outsider = await userWithRole(ctx, await org(ctx.db, 'CREATOR_STUDIO'), 'creator_owner');
    expect((await api('PATCH', `/v1/orgs/${studio}/channels/${channel}`, outsider.h, { blockedAdCategories: [] })).statusCode).toBe(403);
    const vid = await liveVideo(['MUSIC']);
    const c = await liveCampaign('ENTERTAINMENT', { excludedTopics: ['NEWS_EVENTS'] });
    const pl = (await tablet.call('GET', '/v1/devices/playlist')).json();
    expect(pl.content.find((x: any) => x.videoId === vid)).toMatchObject({ topics: ['MUSIC'], blockedAdCategories: ['AUTOMOTIVE'] });
    expect(pl.ads.find((a: any) => a.campaignId === c.id)).toMatchObject({ category: 'ENTERTAINMENT', topics: ['MUSIC', 'COMEDY', 'ARTS_CULTURE', 'GAMING'], onlyMatching: false, excludedTopics: ['NEWS_EVENTS'] });
    await ctx.db.query(`UPDATE creator_profiles SET blocked_ad_categories = '{}' WHERE id = $1`, [channel]);
  });
});

describe('campaign targeting', () => {
  it('advertisers set topics on a draft; "only these" needs topics; targeting is frozen once submitted', async () => {
    const base = { name: 'Latte', category: 'FOOD_DRINK', pricingModel: 'CPQV', rateMinor: '50', startsAt: iso(Date.now()), endsAt: iso(Date.now() + 86_400_000) };
    expect((await api('POST', `/v1/orgs/${advertiser}/campaigns`, advAdmin.h, { ...base, onlyMatching: true })).statusCode).toBe(400);
    const c = await api('POST', `/v1/orgs/${advertiser}/campaigns`, advAdmin.h, { ...base, targetTopics: ['FOOD_DRINK'], excludedTopics: ['NEWS_EVENTS'] });
    expect(c.statusCode, c.body).toBe(201);
    expect(c.json()).toMatchObject({ targetTopics: ['FOOD_DRINK'], onlyMatching: false, excludedTopics: ['NEWS_EVENTS'] });
    const id = c.json().id;
    expect((await api('PATCH', `/v1/orgs/${advertiser}/campaigns/${id}`, advAdmin.h, { targetTopics: [], onlyMatching: true })).statusCode).toBe(422);
    expect((await api('PATCH', `/v1/orgs/${advertiser}/campaigns/${id}`, advAdmin.h, { onlyMatching: true })).json().onlyMatching).toBe(true);
    await ctx.db.query(`UPDATE campaigns SET status = 'PENDING_REVIEW' WHERE id = $1`, [id]);
    expect((await api('PATCH', `/v1/orgs/${advertiser}/campaigns/${id}`, advAdmin.h, { excludedTopics: [] })).statusCode).toBe(409);
    expect((await api('PATCH', `/v1/orgs/${advertiser}/campaigns/${id}`, advAdmin.h, { name: 'Latte (renamed)' })).statusCode).toBe(200);
  });
});

describe('billing honours relevance rules', () => {
  it('an ad right after an excluded topic, a blocked category, or outside "only these topics" is not billable', async () => {
    const food = await liveVideo(['FOOD_DRINK']);
    const news = await liveVideo(['NEWS_EVENTS']);
    const coffee = await liveCampaign('FOOD_DRINK', { excludedTopics: ['NEWS_EVENTS'] });
    billed.coffee = coffee.id;
    expect(await playAfter(coffee, food)).toBe('VALID');
    expect(await playAfter(coffee, news)).toBe('BRAND_SAFETY_BLOCKED');
    expect(await playAfter(coffee, undefined)).toBe('VALID');
    const travel = await liveCampaign('TRAVEL', { targetTopics: ['TRAVEL'], onlyMatching: true });
    billed.travel = travel.id;
    expect(await playAfter(travel, food)).toBe('TOPIC_NOT_TARGETED');
    expect(await playAfter(travel, await liveVideo(['TRAVEL']))).toBe('VALID');
    await ctx.db.query(`UPDATE creator_profiles SET blocked_ad_categories = '{FOOD_DRINK}' WHERE id = $1`, [channel]);
    expect(await playAfter(coffee, food)).toBe('BRAND_SAFETY_BLOCKED');
    await ctx.db.query(`UPDATE creator_profiles SET blocked_ad_categories = '{}' WHERE id = $1`, [channel]);
  });
});

describe('relevance report', () => {
  it('counts matched, unmatched and no-video plays, refused plays, and live videos without topics; staff only', async () => {
    expect((await api('GET', '/v1/reports/relevance?days=30', advAdmin.h)).statusCode).toBe(403);
    await liveVideo([]); // an approved video nobody tagged
    const r = (await api('GET', '/v1/reports/relevance?days=30', staff.h)).json();
    // The test database is shared with other files, so check this file's campaigns and lower bounds only.
    // From the billing test above: coffee after food (match) + coffee with no video; travel after travel (match).
    expect(r.campaigns.find((c: any) => c.campaignId === billed.coffee)).toMatchObject({ plays: 2, matched: 1 });
    expect(r.campaigns.find((c: any) => c.campaignId === billed.travel)).toMatchObject({ plays: 1, matched: 1 });
    expect(r.totals.matched).toBeGreaterThanOrEqual(2);
    expect(r.totals.noVideo).toBeGreaterThanOrEqual(1);
    expect(r.totals.plays).toBe(r.totals.matched + r.totals.unmatched + r.totals.noVideo);
    expect(r.blocked.BRAND_SAFETY_BLOCKED).toBeGreaterThanOrEqual(2);
    expect(r.blocked.TOPIC_NOT_TARGETED).toBeGreaterThanOrEqual(1);
    expect(r.untaggedLiveVideos).toBeGreaterThanOrEqual(1);
  });
});


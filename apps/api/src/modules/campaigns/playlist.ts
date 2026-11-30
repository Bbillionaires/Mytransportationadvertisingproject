import type { FastifyInstance } from 'fastify';
import type { Config } from '../../config.js';
import type { Db } from '../../db/pool.js';
import { mediaUrl } from '../../lib/objectStore.js';
import { authenticateDevice } from '../devices/routes.js';
import { isScheduleActive } from './schedule.js';
import { advertiserAvailableMilli, campaignSpend, nextPlayBlock } from './budget.js';
import { relevantTopics } from '../media/topics.js';
import { forTablet, livePlacements } from '../placements/cover.js';

/**
 * What a tablet may show right now. Served only to signed, ACTIVE, vehicle-assigned tablets. An ad is
 * included only if its campaign is APPROVED, inside its dates and daypart, targets the tablet's market,
 * and its advertiser has a positive prepaid balance. Media links are signed and expire with the playlist.
 * The validator re-checks every rule server-side, so a stale or tampered playlist cannot create billable events.
 */
/** Per-process cache of each campaign's budget decision (see PLAYLIST_BUDGET_CACHE_MS). */
const budgetCache = new Map<string, { live: boolean; until: number }>();

export async function playlistRoutes(app: FastifyInstance, { db, config }: { db: Db; config: Config }) {
  app.get('/v1/devices/playlist', async (req) => {
    const dev = await authenticateDevice(db, config, req);
    const now = new Date();
    const validUntil = new Date(now.getTime() + config.PLAYLIST_TTL_MINUTES * 60_000);
    const base = { generatedAt: now.toISOString(), validUntil: validUntil.toISOString(), ads: [] as unknown[], content: [] as unknown[] };
    if (dev.status !== 'ACTIVE') return { ...base, deviceStatus: dev.status, playbackAllowed: false, reason: 'DEVICE_SUSPENDED' };
    const a = await db.query(
      `SELECT f.market, f.id AS fleet_id FROM device_assignments da JOIN vehicles v ON v.id = da.vehicle_id JOIN fleets f ON f.id = v.fleet_id
        WHERE da.device_id = $1 AND da.ends_at IS NULL AND f.status = 'ACTIVE'`, [dev.deviceId]);
    if (!a.rows[0]) return { ...base, deviceStatus: dev.status, playbackAllowed: false, reason: 'NOT_ASSIGNED_TO_VEHICLE' };
    const market: string = a.rows[0].market;
    // Staff placements (D-061) can put a campaign on this tablet even outside its own markets.
    const placements = await livePlacements(db, null, now, { market, fleetId: a.rows[0].fleet_id });
    const placedIds = [...new Set(placements.map((p) => p.campaign_id))];
    const campaigns = await db.query(
      `SELECT c.* FROM campaigns c JOIN organizations o ON o.id = c.advertiser_org_id AND o.status = 'ACTIVE'
        WHERE c.status = 'APPROVED' AND c.starts_at <= $1 AND c.ends_at > $1 AND (cardinality(c.markets) = 0 OR $2 = ANY(c.markets) OR c.id = ANY($3::uuid[]))
          AND (SELECT coalesce(sum(credit) - sum(debit), 0) FROM journal_lines jl
                WHERE jl.account_code = '2000' AND jl.party_id = c.advertiser_org_id AND jl.currency = c.currency) > 0`,
      [now, market, placedIds]);
    const scheduled = campaigns.rows.filter((c) => isScheduleActive({ timezone: c.timezone, daysOfWeek: c.days_of_week, startMinute: c.start_minute, endMinute: c.end_minute }, now));
    // Stop serving campaigns whose budget, daily budget or advertiser funds cannot cover one more billable play.
    // The decision is cached per campaign for PLAYLIST_BUDGET_CACHE_MS (load test, R-024): counting spend on every
    // playlist request grows with campaign history. Billing is unaffected — the validator re-checks exactly, so at
    // most one cache window of extra plays can be served after a limit is reached, and those are never billed.
    const ttl = config.PLAYLIST_BUDGET_CACHE_MS ?? 0;
    const liveNow = new Map<string, boolean>(); // this request's fresh decisions
    const stale = scheduled.filter((c) => !(ttl > 0 && (budgetCache.get(c.id)?.until ?? 0) > Date.now()));
    if (stale.length) {
      const spend = await campaignSpend(db, stale.map((c) => c.id), now);
      const available = new Map<string, bigint>();
      for (const c of stale) {
        const k = `${c.advertiser_org_id}:${c.currency}`;
        if (!available.has(k)) available.set(k, await advertiserAvailableMilli(db, c.advertiser_org_id, c.currency.trim(), now));
        const live = nextPlayBlock(c, spend.get(c.id)!, available.get(k)!) === null;
        if (ttl > 0) budgetCache.set(c.id, { live, until: Date.now() + ttl });
        else budgetCache.delete(c.id);
        liveNow.set(c.id, live);
      }
    }
    const live = scheduled.filter((c) => liveNow.get(c.id) ?? budgetCache.get(c.id)?.live ?? false);
    const creatives = await db.query(`SELECT * FROM creatives WHERE campaign_id = ANY($1::uuid[]) AND status = 'APPROVED' ORDER BY created_at`, [live.map((c) => c.id)]);
    const offers = await db.query(
      `SELECT DISTINCT ON (campaign_id) campaign_id, coupon_description FROM commission_offers
        WHERE campaign_id = ANY($1::uuid[]) AND status = 'ACTIVE' AND coupon_enabled AND valid_from <= now() AND valid_to > now() ORDER BY campaign_id, created_at DESC`, [live.map((c) => c.id)]);
    const couponBy = new Map(offers.rows.map((o) => [o.campaign_id, o.coupon_description ?? 'Get a coupon']));
    const ads = (await Promise.all(creatives.rows.map(async (cr) => {
      const c = live.find((x) => x.id === cr.campaign_id)!;
      const expiresAt = new Date(Math.min(validUntil.getTime(), new Date(c.ends_at).getTime()));
      return {
        campaignId: c.id, creativeId: cr.id, kind: cr.kind,
        // Relevance and brand safety (D-060): the tablet prefers ads whose topics match the video just played and never
        // shows one that is excluded there; the validator applies the same rules before anything is billed.
        category: c.category, topics: relevantTopics({ category: c.category, targetTopics: c.target_topics, onlyMatching: c.only_matching, excludedTopics: c.excluded_topics }),
        onlyMatching: c.only_matching, excludedTopics: c.excluded_topics,
        inTargeting: c.markets.length === 0 || c.markets.includes(market), placements: placements.filter((p) => p.campaign_id === c.id).map(forTablet), durationMs: cr.duration_ms, headline: cr.headline, bodyText: cr.body_text,
        destinationUrl: cr.destination_url ?? c.destination_url, clickIdParam: 'rmn_click', coupon: couponBy.has(c.id) ? { description: couponBy.get(c.id) } : null, priority: c.priority, frequencyCapPerHour: c.frequency_cap_per_hour, skipDelaySeconds: c.skip_delay_seconds,
        schedule: { timezone: c.timezone, daysOfWeek: c.days_of_week, startMinute: c.start_minute, endMinute: c.end_minute },
        expiresAt: expiresAt.toISOString(),
        // cacheKey identifies the media itself (stable across signed links) so tablets can keep a local copy (R-029).
        media: cr.media_key ? { url: await mediaUrl(config, cr.media_key, expiresAt), cacheKey: cr.media_key, expiresAt: expiresAt.toISOString() } : null,
      };
    }))).sort((x, y) => y.priority - x.priority);

    const videos = await db.query(
      `SELECT v.id, v.creator_id, v.title, v.duration_ms, v.media_key, v.topics, cp.display_name, cp.blocked_ad_categories FROM videos v JOIN creator_profiles cp ON cp.id = v.creator_id
        WHERE v.status = 'APPROVED' AND v.media_key IS NOT NULL AND cp.monetization_status NOT IN ('SUSPENDED','TERMINATED')
        ORDER BY v.created_at DESC LIMIT 200`);
    const content = await Promise.all(videos.rows.map(async (v) => ({
      videoId: v.id, creatorId: v.creator_id, channelName: v.display_name, title: v.title, durationMs: v.duration_ms,
      topics: v.topics, blockedAdCategories: v.blocked_ad_categories,
      media: { url: await mediaUrl(config, v.media_key, validUntil), cacheKey: v.media_key, expiresAt: validUntil.toISOString() },
    })));
    return { ...base, deviceStatus: dev.status, playbackAllowed: true, market, ads, content };
  });
}

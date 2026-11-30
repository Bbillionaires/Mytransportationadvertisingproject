/**
 * Admin ad placements (D-061): staff with ads.placement.manage (super admins and the ad_ops role for virtual
 * assistants) put an approved campaign's ads where they choose. Every change is audited; placements are ended,
 * never deleted.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../../db/pool.js';
import { withTx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { conflict, notFound, unprocessable } from '../../lib/errors.js';
import { parse, uuid } from '../../lib/validation.js';
import { actorOf, authorize } from '../../auth/context.js';
import { relevantTopics } from '../media/topics.js';

const TARGET_TABLE = { FLEET: 'fleets', CHANNEL: 'creator_profiles', VIDEO: 'videos' } as const;

/** Human label for a placement target ("Everywhere", "Market: Springfield", "Channel: City Walks", ...). */
const LABEL_SQL = `CASE p.target_type WHEN 'EVERYWHERE' THEN 'Everywhere'
    WHEN 'MARKET' THEN 'Market: ' || p.target_market
    WHEN 'FLEET' THEN 'Fleet: ' || coalesce((SELECT f.name || ' (' || f.market || ')' FROM fleets f WHERE f.id = p.target_id), 'removed')
    WHEN 'CHANNEL' THEN 'Channel: ' || coalesce((SELECT cp.display_name FROM creator_profiles cp WHERE cp.id = p.target_id), 'removed')
    ELSE 'Video: ' || coalesce((SELECT v.title FROM videos v WHERE v.id = p.target_id), 'removed') END`;

export async function placementRoutes(app: FastifyInstance, { db }: { db: Db }) {
  app.get('/v1/placements', async (req) => {
    await authorize(db, req, 'ads.placement.manage');
    const q = parse(z.object({ include: z.enum(['live', 'all']).default('live') }), req.query);
    const r = await db.query(
      `SELECT p.id, p.campaign_id, c.name AS campaign_name, c.status AS campaign_status, o.name AS advertiser_name, p.target_type, p.target_id, p.target_market,
              ${LABEL_SQL} AS target_label, p.override_rules, p.starts_at, p.ends_at, p.note, p.created_at, u.display_name AS created_by_name,
              (p.starts_at <= now() AND (p.ends_at IS NULL OR p.ends_at > now())) AS live
         FROM ad_placements p JOIN campaigns c ON c.id = p.campaign_id JOIN organizations o ON o.id = c.advertiser_org_id JOIN users u ON u.id = p.created_by
        WHERE $1 = 'all' OR p.ends_at IS NULL OR p.ends_at > now()
        ORDER BY p.created_at DESC LIMIT 500`, [q.include]);
    return { items: r.rows };
  });

  /** What can be placed, and where: campaigns that can run, markets, fleets, creator channels and live videos. */
  app.get('/v1/placements/options', async (req) => {
    await authorize(db, req, 'ads.placement.manage');
    const [campaigns, markets, fleets, channels, videos] = await Promise.all([
      db.query(`SELECT c.id, c.name, c.status, o.name AS advertiser_name FROM campaigns c JOIN organizations o ON o.id = c.advertiser_org_id
                 WHERE c.status IN ('APPROVED','PAUSED') AND c.ends_at > now() ORDER BY o.name, c.name`),
      db.query(`SELECT DISTINCT market FROM fleets WHERE status = 'ACTIVE' ORDER BY market`),
      db.query(`SELECT f.id, f.name, f.market, o.name AS org_name FROM fleets f JOIN organizations o ON o.id = f.org_id WHERE f.status = 'ACTIVE' ORDER BY o.name, f.name`),
      db.query(`SELECT id, display_name FROM creator_profiles WHERE monetization_status NOT IN ('SUSPENDED','TERMINATED') ORDER BY display_name`),
      db.query(`SELECT v.id, v.title, cp.display_name AS channel FROM videos v JOIN creator_profiles cp ON cp.id = v.creator_id WHERE v.status = 'APPROVED' ORDER BY cp.display_name, v.title LIMIT 1000`),
    ]);
    return { campaigns: campaigns.rows, markets: markets.rows.map((m) => m.market), fleets: fleets.rows, channels: channels.rows, videos: videos.rows };
  });

  app.post('/v1/placements', async (req, reply) => {
    const auth = await authorize(db, req, 'ads.placement.manage');
    const b = parse(z.object({
      campaignId: uuid, targetType: z.enum(['EVERYWHERE', 'MARKET', 'FLEET', 'CHANNEL', 'VIDEO']), targetId: uuid.optional(), targetMarket: z.string().min(1).max(100).optional(),
      overrideRules: z.boolean().default(false), startsAt: z.string().datetime().optional(), endsAt: z.string().datetime().optional(), note: z.string().trim().min(5).max(1000),
    }), req.body);
    const startsAt = b.startsAt ? new Date(b.startsAt) : new Date();
    // Never backdated: a placement must not make plays that already happened billable.
    if (startsAt.getTime() < Date.now() - 60_000) throw unprocessable('a placement cannot start in the past');
    if (b.endsAt && new Date(b.endsAt) <= startsAt) throw unprocessable('the end must be after the start');
    const needsId = b.targetType in TARGET_TABLE;
    if (needsId !== !!b.targetId || (b.targetType === 'MARKET') !== !!b.targetMarket) throw unprocessable(`choose where to place it (${b.targetType.toLowerCase()})`);
    return withTx(db, async (tx) => {
      const c = (await tx.query(`SELECT id, status, ends_at, advertiser_org_id FROM campaigns WHERE id = $1`, [b.campaignId])).rows[0];
      if (!c) throw notFound('campaign not found');
      if (!['APPROVED', 'PAUSED'].includes(c.status) || new Date(c.ends_at) <= new Date()) throw conflict('only approved campaigns that have not ended can be placed');
      if (needsId) {
        const t = TARGET_TABLE[b.targetType as keyof typeof TARGET_TABLE];
        if (!(await tx.query(`SELECT 1 FROM ${t} WHERE id = $1`, [b.targetId])).rows[0]) throw notFound(`${b.targetType.toLowerCase()} not found`);
      }
      const p = (await tx.query(
        `INSERT INTO ad_placements (campaign_id, target_type, target_id, target_market, override_rules, starts_at, ends_at, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [b.campaignId, b.targetType, b.targetId ?? null, b.targetMarket ?? null, b.overrideRules, startsAt, b.endsAt ?? null, b.note, auth.userId])).rows[0];
      await audit(tx, actorOf(req), 'placement.created', { type: 'ad_placement', id: p.id, orgId: c.advertiser_org_id },
        { campaignId: b.campaignId, targetType: b.targetType, targetId: b.targetId ?? null, targetMarket: b.targetMarket ?? null, overrideRules: b.overrideRules, note: b.note });
      reply.code(201);
      return p;
    });
  });

  app.post('/v1/placements/:id/end', async (req) => {
    const auth = await authorize(db, req, 'ads.placement.manage');
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withTx(db, async (tx) => {
      const p = (await tx.query(`SELECT p.*, c.advertiser_org_id FROM ad_placements p JOIN campaigns c ON c.id = p.campaign_id WHERE p.id = $1 FOR UPDATE OF p`, [id])).rows[0];
      if (!p) throw notFound('placement not found');
      if (p.ends_at && new Date(p.ends_at) <= new Date()) throw conflict('placement already ended');
      const now = new Date();
      // A placement that has not started yet ends at its start (the window constraint needs end > start).
      const end = new Date(p.starts_at) >= now ? new Date(new Date(p.starts_at).getTime() + 1) : now;
      await tx.query(`UPDATE ad_placements SET ends_at = $2, ended_by = $3 WHERE id = $1`, [id, end, auth.userId]);
      await audit(tx, actorOf(req), 'placement.ended', { type: 'ad_placement', id, orgId: p.advertiser_org_id }, {});
      return { id, endedAt: end };
    });
  });

  /**
   * Relevance report (D-060): of the billable ad plays in the period, how many followed a video whose topics match
   * the ad, how many plays the rules refused, and which campaigns and topics to look at.
   */
  app.get('/v1/reports/relevance', async (req) => {
    await authorize(db, req, 'ads.placement.manage');
    const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }), req.query);
    const [plays, blocked, untagged] = await Promise.all([
      db.query(
        `SELECT e.campaign_id, c.name AS campaign_name, o.name AS advertiser_name, c.category, c.target_topics, v.topics, (e.video_id IS NOT NULL) AS after_video,
                count(*)::int AS plays
           FROM validated_events e JOIN campaigns c ON c.id = e.campaign_id JOIN organizations o ON o.id = c.advertiser_org_id LEFT JOIN videos v ON v.id = e.video_id
          WHERE e.type = 'AD_PLAYBACK' AND e.status = 'VALID' AND e.occurred_at >= now() - make_interval(days => $1)
          GROUP BY 1,2,3,4,5,6,7`, [days]),
      db.query(
        `SELECT r AS reason, count(*)::int AS plays FROM validated_events e, unnest(e.reasons) r
          WHERE e.type = 'AD_PLAYBACK' AND e.status = 'INVALID' AND r IN ('BRAND_SAFETY_BLOCKED','TOPIC_NOT_TARGETED') AND e.occurred_at >= now() - make_interval(days => $1)
          GROUP BY r`, [days]),
      db.query(`SELECT v.id, v.title, cp.display_name AS channel FROM videos v JOIN creator_profiles cp ON cp.id = v.creator_id
                 WHERE v.status = 'APPROVED' AND cardinality(v.topics) = 0 ORDER BY v.created_at DESC LIMIT 200`),
    ]);
    const totals = { plays: 0, matched: 0, unmatched: 0, noVideo: 0 };
    const byCampaign = new Map<string, { campaignId: string; campaign: string; advertiser: string; plays: number; matched: number }>();
    const byTopic = new Map<string, { topic: string; plays: number; matched: number }>();
    for (const r of plays.rows) {
      const topics: string[] = r.topics ?? [];
      const match = r.after_video && relevantTopics({ category: r.category, targetTopics: r.target_topics, onlyMatching: false, excludedTopics: [] }).some((t) => topics.includes(t));
      totals.plays += r.plays;
      if (!r.after_video) totals.noVideo += r.plays; else if (match) totals.matched += r.plays; else totals.unmatched += r.plays;
      const c = byCampaign.get(r.campaign_id) ?? { campaignId: r.campaign_id, campaign: r.campaign_name, advertiser: r.advertiser_name, plays: 0, matched: 0 };
      c.plays += r.plays; if (match) c.matched += r.plays;
      byCampaign.set(r.campaign_id, c);
      for (const t of topics) {
        const x = byTopic.get(t) ?? { topic: t, plays: 0, matched: 0 };
        x.plays += r.plays; if (match) x.matched += r.plays;
        byTopic.set(t, x);
      }
    }
    return {
      days, totals,
      blocked: Object.fromEntries(blocked.rows.map((b) => [b.reason, b.plays])),
      untaggedLiveVideos: untagged.rows.length, untagged: untagged.rows,
      campaigns: [...byCampaign.values()].sort((a, b) => b.plays - a.plays),
      topics: [...byTopic.values()].sort((a, b) => b.plays - a.plays),
    };
  });
}

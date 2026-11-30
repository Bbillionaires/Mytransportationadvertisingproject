/**
 * Admin ad placements (D-061): which active placements put a campaign on this tablet / after this video.
 * Shared by the playlist (what to send and rank first) and the validator (what may be billed).
 */
import type { Queryable } from '../../db/pool.js';

export interface Where { market: string | null; fleetId: string | null; channelId?: string | null; videoId?: string | null }
export interface PlacementRow { id: string; campaign_id: string; target_type: 'EVERYWHERE' | 'MARKET' | 'FLEET' | 'CHANNEL' | 'VIDEO'; target_id: string | null; target_market: string | null; override_rules: boolean }

const LIVE = `starts_at <= $2 AND (ends_at IS NULL OR ends_at > $2)`;

/** Live placements of these campaigns that could apply on a tablet in this market/fleet (channel and video placements apply on any tablet). */
export async function livePlacements(q: Queryable, campaignIds: string[] | null, at: Date, where: Where): Promise<PlacementRow[]> {
  const r = await q.query(
    `SELECT id, campaign_id, target_type, target_id, target_market, override_rules FROM ad_placements
      WHERE ($1::uuid[] IS NULL OR campaign_id = ANY($1::uuid[])) AND ${LIVE}
        AND (target_type IN ('EVERYWHERE','CHANNEL','VIDEO') OR (target_type = 'MARKET' AND target_market = $3) OR (target_type = 'FLEET' AND target_id = $4))`,
    [campaignIds, at, where.market, where.fleetId]);
  return r.rows;
}

/** Does a placement cover this exact play? Returns the strongest one (override first), or null. */
export async function placementCover(q: Queryable, campaignId: string, at: Date, where: Where): Promise<{ override: boolean } | null> {
  const rows = (await livePlacements(q, [campaignId], at, where)).filter((p) =>
    p.target_type === 'EVERYWHERE' || p.target_type === 'MARKET' || p.target_type === 'FLEET'
    || (p.target_type === 'CHANNEL' && p.target_id === where.channelId) || (p.target_type === 'VIDEO' && p.target_id === where.videoId));
  if (!rows.length) return null;
  return { override: rows.some((p) => p.override_rules) };
}

/** Playlist form: ALL = every video on this tablet. */
export const forTablet = (p: PlacementRow) => ({
  scope: (p.target_type === 'CHANNEL' || p.target_type === 'VIDEO' ? p.target_type : 'ALL') as 'ALL' | 'CHANNEL' | 'VIDEO',
  id: p.target_type === 'CHANNEL' || p.target_type === 'VIDEO' ? p.target_id : null, override: p.override_rules,
});

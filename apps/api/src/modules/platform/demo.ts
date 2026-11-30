/**
 * Demo content for the STAGING copy (DEMO_MODE=true only; never production): a fleet with vehicles, an advertiser with
 * a funded, approved campaign, a creator with approved videos, approved revenue rules, and tablet enrollment codes,
 * so the whole system can be seen working, including videos playing on the tablet player. Sample videos are made with
 * ffmpeg and go through the REAL pipeline: original stored in the bucket, then transcoded by the normal media job.
 * Idempotent: runs once per database (marker organization). All data is flagged synthetic and named "(DEMO)".
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { INITIAL_RULE_SPLITS, REVENUE_CATEGORIES } from '@rmn/finance-core';
import type { Config } from '../../config.js';
import { withTx, type Db } from '../../db/pool.js';
import { hashPassword, randomToken, sha256hex } from '../../lib/crypto.js';
import { mediaStores } from '../../lib/objectStore.js';
import { postEntry } from '../ledger/service.js';
import { processPendingUploads } from '../media/process.js';
import { sniff } from '../media/sniff.js';

const run = promisify(execFile);
const MARKER = 'Main Street Coffee (DEMO)';
export const DEMO_MARKET = 'Springfield';

/** A sample clip: moving test pattern in a given hue, with a tone (no fonts needed). */
async function makeClip(dir: string, name: string, seconds: number, hue: number, freq: number) {
  const out = path.join(dir, `${name}.mp4`);
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=1280x720:rate=30:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}`,
    '-vf', `hue=h=${hue}`, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out], { timeout: 120_000 });
  return out;
}

export async function populateDemo(db: Db, config: Config, log: (o: Record<string, unknown>) => void = () => {}) {
  if (config.DEMO_MODE !== 'true') throw new Error('demo content is only for the staging copy (DEMO_MODE=true)');
  if ((await db.query('SELECT 1 FROM organizations WHERE name = $1', [MARKER])).rows[0]) return { created: false as const };
  // Second safety net: never mix demo data into a database that already has real businesses in it.
  const real = (await db.query(`SELECT count(*)::int AS n FROM organizations WHERE kind <> 'PLATFORM' AND NOT is_synthetic`)).rows[0].n;
  if (real > 0) throw new Error(`refusing to add demo content: this database has ${real} real organization(s); demo content is for the staging copy only`);

  const dir = await mkdtemp(path.join(tmpdir(), 'rmn-demo-'));
  const pw = randomToken(12); // one password for the demo business logins, printed once in the worker log
  const pwHash = await hashPassword(pw);
  try {
    const ids = await withTx(db, async (tx) => {
      const org = async (kind: string, name: string) => (await tx.query('INSERT INTO organizations (kind, name, is_synthetic) VALUES ($1,$2,true) RETURNING id', [kind, name])).rows[0].id as string;
      const user = async (email: string, name: string, orgId: string, role: string) => {
        const id = (await tx.query(`INSERT INTO users (email, password_hash, display_name, is_synthetic, email_verified_at) VALUES ($1,$2,$3,true, now())
                                    ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name RETURNING id`, [email, pwHash, name])).rows[0].id as string;
        await tx.query('INSERT INTO memberships (user_id, org_id, role_code) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [id, orgId, role]);
        return id;
      };
      let platform = (await tx.query(`SELECT id FROM organizations WHERE kind = 'PLATFORM' ORDER BY created_at LIMIT 1`)).rows[0]?.id as string | undefined;
      platform ??= await org('PLATFORM', 'Platform');

      // Accounting period for this year, and approved revenue rules from three different (demo) people.
      await tx.query(`INSERT INTO accounting_periods (period_start, period_end) SELECT date_trunc('year', now())::date, (date_trunc('year', now()) + interval '1 year - 1 day')::date
                      WHERE NOT EXISTS (SELECT 1 FROM accounting_periods WHERE period_start <= now()::date AND period_end >= now()::date)`);
      const drafter = await user('demo-finance@azothadz.test', 'Demo Finance (DEMO)', platform, 'finance_admin');
      const ap1 = await user('demo-approver-1@azothadz.test', 'Demo Approver One (DEMO)', platform, 'finance_approver');
      const ap2 = await user('demo-approver-2@azothadz.test', 'Demo Approver Two (DEMO)', platform, 'finance_approver');
      for (const cat of REVENUE_CATEGORIES) {
        const s = INITIAL_RULE_SPLITS[cat];
        await tx.query(`INSERT INTO revenue_rule_versions (category, version, effective_from, driver_bps, creator_bps, platform_bps, unallocated_driver_share, unallocated_creator_share,
                          eligible_revenue_definition, contract_ref, status, created_by, approved_by_1, approved_by_2, approved_at)
                        SELECT $1, 1, date_trunc('year', now()), $2, $3, $4, 'TO_PLATFORM', 'TO_PLATFORM', 'Validated, billable net revenue (DEMO)', 'DEMO-TERMS-v1', 'APPROVED', $5, $6, $7, now()
                        WHERE NOT EXISTS (SELECT 1 FROM revenue_rule_versions WHERE category = $1)`, [cat, s.driverBps, s.creatorBps, s.platformBps, drafter, ap1, ap2]);
      }

      // Fleet with vehicles and one-time tablet codes.
      const fleetOrg = await org('FLEET_OPERATOR', 'Demo Rides (DEMO)');
      const fleetAdmin = await user('demo-fleet@azothadz.test', 'Demo Fleet Admin (DEMO)', fleetOrg, 'fleet_admin');
      const fleet = (await tx.query('INSERT INTO fleets (org_id, name, market, timezone) VALUES ($1,$2,$3,$4) RETURNING id', [fleetOrg, 'Demo Rides Main', DEMO_MARKET, 'America/Chicago'])).rows[0].id;
      for (const label of ['DEMO-101', 'DEMO-102', 'DEMO-103']) await tx.query('INSERT INTO vehicles (org_id, fleet_id, label, make_model) VALUES ($1,$2,$3,$4)', [fleetOrg, fleet, label, 'Demo Sedan']);
      const codes: string[] = [];
      for (let i = 1; i <= 3; i++) {
        const code = randomToken(18);
        await tx.query(`INSERT INTO device_enrollment_codes (org_id, code_hash, label, created_by, expires_at) VALUES ($1,$2,$3,$4, now() + interval '30 days')`, [fleetOrg, sha256hex(code), `Demo tablet ${i}`, fleetAdmin]);
        codes.push(code);
      }

      // Advertiser with $1,000 prepaid, and a creator studio.
      const adv = await org('ADVERTISER', MARKER);
      const advAdmin = await user('demo-advertiser@azothadz.test', 'Demo Advertiser (DEMO)', adv, 'advertiser_admin');
      await postEntry(tx, { idempotencyKey: `demo-fund-${adv}`, entryDate: new Date().toISOString().slice(0, 10), description: 'Demo prepayment (DEMO, no real money)', sourceType: 'PAYMENT',
        lines: [{ accountCode: '1010', currency: 'USD', debit: 100_000n, processor: 'demo' }, { accountCode: '2000', currency: 'USD', credit: 100_000n, partyType: 'ADVERTISER', partyId: adv }] });
      const studio = await org('CREATOR_STUDIO', 'City Walks (DEMO)');
      const creatorUser = await user('demo-creator@azothadz.test', 'Demo Creator (DEMO)', studio, 'creator_owner');
      const creator = (await tx.query(`INSERT INTO creator_profiles (org_id, display_name, monetization_status) VALUES ($1,'City Walks (DEMO)','ELIGIBLE') RETURNING id`, [studio])).rows[0].id;
      return { platform, fleetOrg, fleetAdmin, adv, advAdmin, studio, creatorUser, creator, codes };
    });

    // Sample videos through the real pipeline: originals into the bucket, then the normal transcode job.
    const objects = mediaStores(config).primary;
    const clips = [
      { name: 'downtown-murals', title: 'Downtown murals (DEMO)', seconds: 24, hue: 0, freq: 330, org: ids.studio, by: ids.creatorUser, purpose: 'CREATOR_VIDEO' },
      { name: 'riverside-walk', title: 'Riverside walk (DEMO)', seconds: 24, hue: 120, freq: 392, org: ids.studio, by: ids.creatorUser, purpose: 'CREATOR_VIDEO' },
      { name: 'morning-latte-ad', title: 'Morning latte ad (DEMO)', seconds: 10, hue: 240, freq: 523, org: ids.adv, by: ids.advAdmin, purpose: 'AD_CREATIVE' },
    ] as const;
    const uploads: Record<string, string> = {};
    for (const c of clips) {
      const file = await makeClip(dir, c.name, c.seconds, c.hue, c.freq);
      const bytes = await readFile(file);
      const sha = createHash('sha256').update(bytes).digest('hex');
      const detected = sniff(bytes.subarray(0, 64)); // same content check as a real upload's completion step
      if (!detected) throw new Error(`demo video ${c.name} was not recognised as a video`);
      const size = (await stat(file)).size;
      const id = (await db.query(`INSERT INTO media_uploads (org_id, purpose, filename, declared_type, size_bytes, sha256, received_bytes, status, created_by)
                                  VALUES ($1,$2,$3,'video/mp4',$4,$5,$4,'UPLOADING',$6) RETURNING id`, [c.org, c.purpose, `${c.name}.mp4`, size, sha, c.by])).rows[0].id as string;
      await objects.putFile(`originals/${id}`, file, { contentType: 'video/mp4', sha256: sha, ifNotExists: true });
      await db.query(`UPDATE media_uploads SET status = 'UPLOADED', completed_at = now(), original_key = $2, detected_type = $3 WHERE id = $1`, [id, `originals/${id}`, detected]);
      uploads[c.name] = id;
    }
    for (let i = 0; i < 6; i++) {
      const pending = (await db.query(`SELECT count(*)::int AS n FROM media_uploads WHERE id = ANY($1) AND status IN ('UPLOADED','PROCESSING')`, [Object.values(uploads)])).rows[0].n;
      if (!pending) break;
      await processPendingUploads(db, config);
    }
    const assets = new Map((await db.query(`SELECT a.id, u.id AS upload_id, a.rendition_key, a.duration_ms, u.status, u.error FROM media_uploads u LEFT JOIN media_assets a ON a.upload_id = u.id WHERE u.id = ANY($1)`,
      [Object.values(uploads)])).rows.map((r) => [r.upload_id as string, r]));
    for (const [name, id] of Object.entries(uploads)) if (!assets.get(id)?.id) throw new Error(`demo video ${name} did not process (${assets.get(id)?.status ?? 'missing'}: ${assets.get(id)?.error ?? ''})`);
    const asset = (name: string) => assets.get(uploads[name]!)!;

    await withTx(db, async (tx) => {
      for (const c of clips.filter((x) => x.purpose === 'CREATOR_VIDEO')) {
        const a = asset(c.name);
        const topics = c.name === 'downtown-murals' ? ['ARTS_CULTURE', 'LOCAL_CITY'] : ['NATURE_OUTDOORS', 'TRAVEL'];
        await tx.query(`INSERT INTO videos (creator_id, title, status, duration_ms, media_key, asset_id, topics, topics_confirmed_at) VALUES ($1,$2,'APPROVED',$3,$4,$5,$6,now())`, [ids.creator, c.title, a.duration_ms, a.rendition_key, a.id, topics]);
      }
      const ad = asset('morning-latte-ad');
      const campaign = (await tx.query(`INSERT INTO campaigns (advertiser_org_id, name, status, starts_at, ends_at, pricing_model, rate_minor, markets, destination_url, skip_delay_seconds)
        VALUES ($1,'Morning latte (DEMO)','APPROVED', now() - interval '1 hour', now() + interval '90 days','CPQV',50,$2,'https://app.azothadz.com',5) RETURNING id`, [ids.adv, [DEMO_MARKET]])).rows[0].id;
      await tx.query(`INSERT INTO creatives (campaign_id, kind, status, duration_ms, media_key, asset_id, headline) VALUES ($1,'VIDEO','APPROVED',$2,$3,$4,'Fresh coffee on your route')`, [campaign, ad.duration_ms, ad.rendition_key, ad.id]);
      await tx.query(`INSERT INTO creatives (campaign_id, kind, status, headline) VALUES ($1,'BANNER','APPROVED','2-for-1 lattes today (DEMO)')`, [campaign]);
    });

    const summary = {
      created: true as const,
      logins: { password: pw, fleetAdmin: 'demo-fleet@azothadz.test', advertiser: 'demo-advertiser@azothadz.test', creator: 'demo-creator@azothadz.test' },
      tabletCodes: ids.codes,
      videos: clips.map((c) => c.title),
    };
    log({ msg: 'DEMO CONTENT READY', ...summary });
    return summary;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

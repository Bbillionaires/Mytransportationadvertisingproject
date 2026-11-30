/**
 * Staging demo content: created through the real video pipeline (ffmpeg), and a tablet enrolled with one of its codes
 * gets a playlist with the demo videos and the demo ad. Guards: DEMO_MODE only, never alongside real businesses, once.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPool, type Db } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { populateDemo } from '../src/modules/platform/demo.js';
import { FakeTablet } from './helpers.js';

const BASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://rmn:rmn@localhost:5432/rmn_test';
const DB_NAME = 'rmn_demo_test';
const DB_URL = BASE_URL.replace(/\/[^/?]+(\?|$)/, `/${DB_NAME}$1`);
const env = { NODE_ENV: 'test', DATABASE_URL: DB_URL, APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'), MEDIA_SIGNING_KEY: randomBytes(32).toString('base64'),
  PAYMENTS_PROVIDER: 'disabled', LOG_LEVEL: 'silent', MEDIA_ROOT: mkdtempSync(path.join(tmpdir(), 'rmn-demo-media-')), MEDIA_BASE_URL: 'https://cdn.example.test' };
const config = loadConfig({ ...env, DEMO_MODE: 'true' });
let db: Db;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: BASE_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  await admin.end();
  await migrate(DB_URL, () => {});
  db = createPool(DB_URL);
}, 60_000);
afterAll(async () => { await db?.end(); });

describe('staging demo content', () => {
  it('refuses unless DEMO_MODE=true', async () => {
    await expect(populateDemo(db, loadConfig(env))).rejects.toThrow(/staging copy/);
  });

  let demo: Awaited<ReturnType<typeof populateDemo>>;
  it('creates businesses, approved rules, and videos processed by the real pipeline (ffmpeg)', async () => {
    demo = await populateDemo(db, config);
    expect(demo).toMatchObject({ created: true, tabletCodes: expect.arrayContaining([expect.any(String)]), videos: expect.arrayContaining(['Downtown murals (DEMO)']) });
    const assets = (await db.query(`SELECT a.kind, a.duration_ms, a.rendition_key FROM media_assets a`)).rows;
    expect(assets).toHaveLength(3);
    for (const a of assets) { expect(a.kind).toBe('VIDEO'); expect(a.rendition_key).toMatch(/^assets\/.+\/720p\.mp4$/); expect(a.duration_ms).toBeGreaterThan(9000); }
    expect((await db.query(`SELECT count(*)::int AS n FROM revenue_rule_versions WHERE status = 'APPROVED'`)).rows[0].n).toBe(4);
    expect((await db.query(`SELECT count(*)::int AS n FROM organizations WHERE NOT is_synthetic AND kind <> 'PLATFORM'`)).rows[0].n).toBe(0);
  }, 180_000);

  it('a tablet enrolled with a demo code and assigned to a demo vehicle gets the videos and the ad', async () => {
    if (!demo.created) throw new Error('demo not created');
    const app = await buildApp({ config, db, logger: false });
    const t = new FakeTablet(app);
    const e = await app.inject({ method: 'POST', url: '/v1/devices/enroll', payload: { code: demo.tabletCodes[0], serial: t.serial, publicKey: t.publicKeyB64, appVersion: 'demo' } });
    expect(e.statusCode, e.body).toBe(201);
    t.deviceId = e.json().deviceId;
    const login = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: demo.logins.fleetAdmin, password: demo.logins.password } });
    expect(login.statusCode, login.body).toBe(200);
    const h = { authorization: `Bearer ${login.json().token}` };
    const fleetOrg = (await db.query(`SELECT id FROM organizations WHERE name = 'Demo Rides (DEMO)'`)).rows[0].id;
    const vehicle = (await db.query(`SELECT id FROM vehicles WHERE label = 'DEMO-101'`)).rows[0].id;
    const a = await app.inject({ method: 'POST', url: `/v1/orgs/${fleetOrg}/devices/${t.deviceId}/assignments`, headers: h, payload: { vehicleId: vehicle } });
    expect(a.statusCode, a.body).toBe(201);
    const p = await t.call('GET', '/v1/devices/playlist');
    expect(p.statusCode, p.body).toBe(200);
    const body = JSON.stringify(p.json());
    expect(body).toContain('Downtown murals (DEMO)');
    expect(body).toContain('Riverside walk (DEMO)');
    expect(body).toMatch(/2-for-1 lattes today \(DEMO\)|Fresh coffee on your route/);
    await app.close();
  });

  it('runs only once, and never alongside real businesses', async () => {
    expect(await populateDemo(db, config)).toEqual({ created: false });
    // Pretend a real business exists and the demo marker is gone: it must still refuse.
    await db.query(`INSERT INTO organizations (kind, name, is_synthetic) VALUES ('FLEET_OPERATOR', 'A Real Fleet', false)`);
    await db.query(`UPDATE organizations SET name = 'Main Street Coffee (DEMO, renamed)' WHERE name = 'Main Street Coffee (DEMO)'`);
    await expect(populateDemo(db, config)).rejects.toThrow(/real organization/);
  });
});

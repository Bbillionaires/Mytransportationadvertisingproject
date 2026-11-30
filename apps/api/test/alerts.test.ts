/** System health alert emails: new problem, quiet while unchanged, 6-hour reminder, resolved, recipients. */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createPool, type Db } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { trackJob } from '../src/lib/jobStatus.js';
import { runHealthAlerts } from '../src/modules/ops/alerts.js';

const BASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://rmn:rmn@localhost:5432/rmn_test';
const DB_NAME = 'rmn_alerts_test';
const DB_URL = BASE_URL.replace(/\/[^/?]+(\?|$)/, `/${DB_NAME}$1`);
const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: DB_URL, APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'), MEDIA_SIGNING_KEY: randomBytes(32).toString('base64'),
  PAYMENTS_PROVIDER: 'disabled', LOG_LEVEL: 'silent', APP_PUBLIC_URL: 'https://app.azothadz.example', HEALTH_ALERT_EMAILS: 'oncall@azothadz.example' });
let db: Db;
const outbox = async () => (await db.query(`SELECT to_email, subject, body_text FROM email_outbox WHERE template = 'health_alert' ORDER BY id`)).rows;
const at = (msFromNow: number) => new Date(Date.now() + msFromNow);
/** Keep the frequent worker jobs healthy at a (simulated) time, so only the job a test breaks is red. */
const aliveAt = async (when: Date) => {
  for (const job of ['process-media', 'validate-events', 'send-email', 'backup-media']) {
    await db.query(`INSERT INTO job_status (job, last_started_at, last_ok_at) VALUES ($1,$2,$2)
                    ON CONFLICT (job) DO UPDATE SET last_started_at = $2, last_ok_at = $2, consecutive_failures = 0`, [job, when]);
  }
};

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: BASE_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  await admin.end();
  await migrate(DB_URL, () => {});
  db = createPool(DB_URL);
  const platform = (await db.query(`INSERT INTO organizations (kind, name) VALUES ('PLATFORM','Platform') RETURNING id`)).rows[0].id;
  const add = async (email: string, role: string, verified = true) => {
    const u = (await db.query(`INSERT INTO users (email, password_hash, display_name, email_verified_at) VALUES ($1,'x',$2,$3) RETURNING id`, [email, email.split('@')[0], verified ? new Date() : null])).rows[0].id;
    await db.query(`INSERT INTO memberships (user_id, org_id, role_code) VALUES ($1,$2,$3)`, [u, platform, role]);
  };
  await add('owner@azothadz.example', 'super_admin');
  await add('unverified-admin@azothadz.example', 'super_admin', false);
  await add('finance@azothadz.example', 'finance_admin');
  await aliveAt(new Date()); // the worker is alive
}, 60_000);
afterAll(async () => { await db?.end(); });

describe('System health alert emails', () => {
  it('nothing wrong: no email (launch-checklist to-dos never alert)', async () => {
    expect(await runHealthAlerts(db, config)).toMatchObject({ newly: [], emailsQueued: 0 });
    expect(await outbox()).toEqual([]);
  });

  it('a job starts failing: one email to verified super admins and the extra address, with the error and what to do', async () => {
    await expect(trackJob(db, 'allocate-windows', async () => { throw new Error('database timeout'); })).rejects.toThrow();
    const r = await runHealthAlerts(db, config);
    expect(r).toMatchObject({ newly: ['job:allocate-windows'], emailsQueued: 2 });
    const mails = await outbox();
    expect(mails.map((m) => m.to_email).sort()).toEqual(['oncall@azothadz.example', 'owner@azothadz.example']); // not unverified, not finance
    expect(mails[0].subject).toBe('[Azoth] 1 system check needs attention');
    expect(mails[0].body_text).toMatch(/NEW PROBLEMS[\s\S]*Revenue split for ad plays[\s\S]*database timeout[\s\S]*What to do:/);
    expect(mails[0].body_text).toContain('https://app.azothadz.example/portal/#/health');
  });

  it('stays quiet while nothing changes, reminds after 6 hours, and survives restarts (state is in the database)', async () => {
    await db.query(`DELETE FROM email_outbox`);
    await aliveAt(at(10 * 60_000));
    expect(await runHealthAlerts(db, config, at(10 * 60_000))).toMatchObject({ newly: [], reminders: [], emailsQueued: 0 });
    expect(await outbox()).toEqual([]);
    await aliveAt(at(6 * 3600_000 + 60_000));
    const later = await runHealthAlerts(db, config, at(6 * 3600_000 + 60_000));
    expect(later).toMatchObject({ reminders: ['job:allocate-windows'], emailsQueued: 2 });
    expect((await outbox())[0].body_text).toMatch(/STILL FAILING/);
  });

  it('recovery sends a short "resolved" email and clears the state', async () => {
    await db.query(`DELETE FROM email_outbox`);
    await aliveAt(new Date());
    await trackJob(db, 'allocate-windows', async () => ({ allocated: 1, skipped: 0 }));
    const r = await runHealthAlerts(db, config);
    expect(r).toMatchObject({ resolved: ['Revenue split for ad plays'], emailsQueued: 2 });
    const [m] = await outbox();
    expect(m.subject).toBe('[Azoth] Resolved: Revenue split for ad plays');
    expect(m.body_text).toMatch(/RESOLVED[\s\S]*was failing since/);
    expect((await db.query('SELECT count(*)::int AS n FROM health_alert_state')).rows[0].n).toBe(0);
    await db.query(`DELETE FROM email_outbox`);
    expect(await runHealthAlerts(db, config)).toMatchObject({ emailsQueued: 0 });
  });
});

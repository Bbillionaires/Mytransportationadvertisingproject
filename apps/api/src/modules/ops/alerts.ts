import type { Config } from '../../config.js';
import { withTx, type Db } from '../../db/pool.js';
import { enqueueEmail } from '../../lib/email.js';
import { systemHealth, type HealthCheck } from './health.js';

/** Re-send a reminder while a check stays red this often. */
export const REMIND_EVERY_MS = 6 * 3600_000;

/**
 * Emails platform super admins (plus HEALTH_ALERT_EMAILS) when System health checks turn red, reminds every 6 hours
 * while they stay red, and says when they recover. Launch-checklist items never alert. Run by the worker every
 * 10 minutes. Idempotent: state lives in health_alert_state, so restarts don't re-send.
 */
export async function runHealthAlerts(db: Db, config: Config, now = new Date()) {
  const health = await systemHealth(db, config, now);
  const failing = new Map(health.checks.filter((c) => c.status === 'fail' && c.group !== 'Launch checklist').map((c) => [c.id, c]));

  return withTx(db, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['health-alerts']);
    const state = new Map((await tx.query('SELECT * FROM health_alert_state')).rows.map((r) => [r.check_id as string, r]));
    const newly: HealthCheck[] = [], reminders: HealthCheck[] = [], resolved: Array<{ title: string; since: Date }> = [];

    for (const [id, c] of failing) {
      const s = state.get(id);
      if (!s) {
        newly.push(c);
        await tx.query(`INSERT INTO health_alert_state (check_id, title, failing_since, last_detail) VALUES ($1,$2,$3,$4)`, [id, c.title, now, c.detail]);
      } else if (!s.last_notified_at || now.getTime() - new Date(s.last_notified_at).getTime() >= REMIND_EVERY_MS) {
        reminders.push(c);
        await tx.query(`UPDATE health_alert_state SET last_detail = $2 WHERE check_id = $1`, [id, c.detail]);
      }
    }
    for (const [id, s] of state) {
      if (failing.has(id)) continue;
      resolved.push({ title: s.title, since: new Date(s.failing_since) });
      await tx.query('DELETE FROM health_alert_state WHERE check_id = $1', [id]);
    }

    const recipients = await alertRecipients(tx, config);
    let emailsQueued = 0;
    if ((newly.length || reminders.length || resolved.length) && recipients.length) {
      const link = `${config.APP_PUBLIC_URL}/portal/#/health`;
      const n = newly.length + reminders.length;
      const subject = n ? `[Azoth] ${n} system check${n > 1 ? 's' : ''} need${n > 1 ? '' : 's'} attention` : `[Azoth] Resolved: ${resolved.map((r) => r.title).join(', ').slice(0, 120)}`;
      const line = (c: HealthCheck) => `• ${c.title}\n  ${c.detail}${c.action ? `\n  What to do: ${c.action}` : ''}`;
      const body = [
        newly.length ? `NEW PROBLEMS\n${newly.map(line).join('\n\n')}` : '',
        reminders.length ? `STILL FAILING (reminder every 6 hours)\n${reminders.map(line).join('\n\n')}` : '',
        resolved.length ? `RESOLVED\n${resolved.map((r) => `• ${r.title} (was failing since ${r.since.toISOString().replace('T', ' ').slice(0, 16)} UTC)`).join('\n')}` : '',
        `See everything: ${link}`,
        'You get this because you are a platform super admin on Azoth Ads.',
      ].filter(Boolean).join('\n\n');
      for (const to of recipients) await enqueueEmail(tx, to, 'health_alert', subject, body);
      emailsQueued = recipients.length;
      const notified = [...newly, ...reminders].map((c) => c.id);
      if (notified.length) await tx.query('UPDATE health_alert_state SET last_notified_at = $2 WHERE check_id = ANY($1)', [notified, now]);
    }
    // Arrays (ids) for callers and tests; the worker only logs when a number is non-zero, i.e. when email went out.
    return { newly: newly.map((c) => c.id), reminders: reminders.map((c) => c.id), resolved: resolved.map((r) => r.title), emailsQueued };
  });
}

/** Active platform super admins with a verified email, plus any extra addresses configured. */
async function alertRecipients(q: { query: Db['query'] }, config: Config): Promise<string[]> {
  const r = await q.query(`SELECT DISTINCT u.email FROM users u JOIN memberships m ON m.user_id = u.id JOIN organizations o ON o.id = m.org_id
                            WHERE o.kind = 'PLATFORM' AND m.role_code = 'super_admin' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE' AND u.email_verified_at IS NOT NULL`);
  const extra = (config.HEALTH_ALERT_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  return [...new Set([...r.rows.map((x) => String(x.email).toLowerCase()), ...extra])];
}

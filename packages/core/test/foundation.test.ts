import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import pg from 'pg';
import { and, eq } from 'drizzle-orm';
import { companyProfiles, emailOutbox, memberships, tenants, withTenant, jobs } from '@okun/db';
import {
  ActionRegistry,
  AppError,
  defineAction,
  enqueueJob,
  JobWorker,
  login,
  registerUser,
  requestPasswordReset,
  resetPassword,
  runAction,
  verifyAuditChain,
  activeSessionCount,
  type CoreDeps,
} from '../src/index.js';
import { createUserWithTenant, latestMailLink, testCore, uniqueEmail, TEST_PASSWORD } from './helpers.js';

const deps = testCore();

describe('Authentifizierung (O01–O05)', () => {
  it('Registrierung → Verifizierung → Anmeldung', async () => {
    const { email, tenantId } = await createUserWithTenant(deps);
    const res = await login(deps, { email, password: TEST_PASSWORD });
    expect(res.session.emailVerified).toBe(true);
    expect(res.session.memberships.map((m) => m.tenantId)).toContain(tenantId);
    expect(res.session.memberships[0]?.role).toBe('owner');
  });

  it('falsches Passwort wird generisch abgelehnt', async () => {
    const { email } = await createUserWithTenant(deps);
    await expect(login(deps, { email, password: 'falsch-falsch-falsch' })).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(login(deps, { email: uniqueEmail('nobody'), password: 'falsch-falsch-falsch' })).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('doppelte Registrierung legt kein zweites Konto an und verrät nichts', async () => {
    const { email } = await createUserWithTenant(deps);
    const res = await registerUser(deps, { email, password: TEST_PASSWORD, displayName: 'X', acceptTerms: true, acceptPrivacy: true });
    expect(res.status).toBe('check_email');
    const mails = await deps.db.system.select().from(emailOutbox).where(and(eq(emailOutbox.toEmail, email), eq(emailOutbox.template, 'register_existing')));
    expect(mails).toHaveLength(1);
  });

  it('Passwort-Reset setzt das Passwort und beendet alle Sitzungen', async () => {
    const { email, userId } = await createUserWithTenant(deps);
    expect(await activeSessionCount(deps, userId)).toBe(1);
    await requestPasswordReset(deps, email);
    const token = await latestMailLink(deps, email, '/auth/reset');
    await resetPassword(deps, token, 'Ganz-Neues-Passwort-77');
    expect(await activeSessionCount(deps, userId)).toBe(0);
    await expect(login(deps, { email, password: TEST_PASSWORD })).rejects.toBeInstanceOf(AppError);
    await expect(login(deps, { email, password: 'Ganz-Neues-Passwort-77' })).resolves.toBeTruthy();
    // Link ist nur einmal verwendbar
    await expect(resetPassword(deps, token, 'Noch-Ein-Passwort-88')).rejects.toMatchObject({ code: 'precondition_failed' });
  });
});

describe('Mandantentrennung per RLS (negativ)', () => {
  it('Mandant B sieht und verändert keine Daten von Mandant A', async () => {
    const a = await createUserWithTenant(deps, { tenantName: 'Alpha GmbH' });
    const b = await createUserWithTenant(deps, { tenantName: 'Beta GmbH' });

    const seenByB = await withTenant(deps.db.app, { tenantId: b.tenantId, userId: b.userId }, (tx) =>
      tx.select().from(companyProfiles).where(eq(companyProfiles.tenantId, a.tenantId)),
    );
    expect(seenByB).toHaveLength(0);

    const tenantRowsForB = await withTenant(deps.db.app, { tenantId: b.tenantId, userId: b.userId }, (tx) => tx.select().from(tenants));
    expect(tenantRowsForB.map((t) => t.id)).toEqual([b.tenantId]);

    // Schreibversuch mit fremder tenant_id scheitert an WITH CHECK
    await expect(
      withTenant(deps.db.app, { tenantId: b.tenantId, userId: b.userId }, (tx) =>
        tx.insert(memberships).values({ tenantId: a.tenantId, userId: b.userId, role: 'admin' }),
      ),
    ).rejects.toThrow();

    // Update auf fremde Zeilen trifft nichts
    const updated = await withTenant(deps.db.app, { tenantId: b.tenantId, userId: b.userId }, (tx) =>
      tx.update(companyProfiles).set({ description: 'gehackt' }).where(eq(companyProfiles.tenantId, a.tenantId)).returning(),
    );
    expect(updated).toHaveLength(0);
  });

  it('ohne Mandantenkontext liefert die App-Rolle keine Mandantendaten', async () => {
    await createUserWithTenant(deps);
    const rows = await deps.db.app.select().from(companyProfiles);
    expect(rows).toHaveLength(0);
  });
});

describe('Aktionsschnittstelle (D08, AI02)', () => {
  const registry = new ActionRegistry();
  let counter = 0;
  registry.register(
    defineAction({
      name: 'test.increment',
      title: 'Testzähler erhöhen',
      description: 'Erhöht einen Zähler',
      input: z.object({ by: z.number().int() }),
      permission: 'campaign:write',
      effect: 'internal',
      aiExposed: true,
      async handler(_ctx, input) {
        counter += input.by;
        return { data: { counter }, summary: `Zähler um ${input.by} erhöht` };
      },
    }),
    defineAction({
      name: 'test.publish',
      title: 'Test veröffentlichen',
      description: 'Externe Aktion',
      input: z.object({}),
      permission: 'campaign:publish',
      effect: 'external',
      aiExposed: true,
      async handler() {
        return { data: {}, summary: 'veröffentlicht' };
      },
    }),
  );
  const local: CoreDeps = { ...deps, registry };

  it('Idempotenz: gleicher Schlüssel führt nicht doppelt aus', async () => {
    const { tenantId, userId } = await createUserWithTenant(deps);
    const actor = { type: 'user' as const, userId, role: 'owner' as const };
    const before = counter;
    const r1 = await runAction(local, registry, { tenantId, actor, name: 'test.increment', input: { by: 2 }, idempotencyKey: 'k-1' });
    const r2 = await runAction(local, registry, { tenantId, actor, name: 'test.increment', input: { by: 2 }, idempotencyKey: 'k-1' });
    expect(counter - before).toBe(2);
    expect(r1.replayed).toBe(false);
    expect(r2.replayed).toBe(true);
    await expect(runAction(local, registry, { tenantId, actor, name: 'test.increment', input: { by: 3 }, idempotencyKey: 'k-1' })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('Rollen- und KI-Grenzen werden serverseitig erzwungen', async () => {
    const { tenantId, userId } = await createUserWithTenant(deps);
    await expect(
      runAction(local, registry, { tenantId, actor: { type: 'user', userId, role: 'viewer' }, name: 'test.increment', input: { by: 1 } }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      runAction(local, registry, { tenantId, actor: { type: 'ai', userId, role: 'owner' }, name: 'test.publish', input: {} }),
    ).rejects.toMatchObject({ code: 'approval_required' });
    await expect(
      runAction(local, registry, { tenantId, actor: { type: 'user', userId, role: 'owner' }, name: 'test.increment', input: { by: 'x' } }),
    ).rejects.toMatchObject({ code: 'validation' });
  });

  it('Audit-Kette ist gültig und erkennt Manipulation', async () => {
    const { tenantId, userId } = await createUserWithTenant(deps);
    await runAction(local, registry, { tenantId, actor: { type: 'user', userId, role: 'owner' }, name: 'test.increment', input: { by: 1 } });
    const ok = await withTenant(deps.db.app, { tenantId, userId }, (tx) => verifyAuditChain(tx, tenantId));
    expect(ok.ok).toBe(true);
    expect(ok.checked).toBeGreaterThanOrEqual(2);
    // Manipulation nur als Schema-Owner möglich (App-/Systemrolle haben kein UPDATE-Recht)
    const owner = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
    await owner.connect();
    // Auch der Owner unterliegt FORCE ROW LEVEL SECURITY → Mandantenkontext setzen
    await owner.query(`select set_config('app.tenant_id', $1, false)`, [tenantId]);
    const tampered = await owner.query(`update audit_log set changes = '{"x":1}' where id = (select max(id) from audit_log where tenant_id = $1)`, [tenantId]);
    expect(tampered.rowCount).toBe(1);
    await owner.end();
    const broken = await withTenant(deps.db.app, { tenantId, userId }, (tx) => verifyAuditChain(tx, tenantId));
    expect(broken.ok).toBe(false);
    // App-Rolle darf das Audit-Log nicht verändern
    await expect(
      withTenant(deps.db.app, { tenantId, userId }, (tx) => tx.execute(`delete from audit_log where tenant_id = '${tenantId}'` as never)),
    ).rejects.toThrow();
  });
});

describe('Dauerhafte Job-Queue (API14)', () => {
  it('verarbeitet, wiederholt mit Backoff und verhindert Doppel-Jobs', async () => {
    const queue = `test.queue.${Date.now()}`;
    const seen: number[] = [];
    let failuresLeft = 1;
    const worker = new JobWorker(deps.db.system, {
      [queue]: async (job) => {
        if (failuresLeft-- > 0) throw new Error('vorübergehender Fehler');
        seen.push(job.id);
        return { ok: true };
      },
    }, { workerId: 'test', queues: [queue] });

    const id1 = await enqueueJob(deps.db.system, queue, { singletonKey: 'only-once' });
    const id2 = await enqueueJob(deps.db.system, queue, { singletonKey: 'only-once' });
    expect(id1).not.toBeNull();
    expect(id2).toBeNull();

    await worker.runOnce();
    let [row] = await deps.db.system.select().from(jobs).where(eq(jobs.id, id1!));
    expect(row?.status).toBe('queued');
    expect(row?.attempts).toBe(1);
    // Backoff überspringen
    await deps.db.system.update(jobs).set({ runAt: new Date() }).where(eq(jobs.id, id1!));
    await worker.runOnce();
    [row] = await deps.db.system.select().from(jobs).where(eq(jobs.id, id1!));
    expect(row?.status).toBe('succeeded');
    expect(seen).toEqual([id1]);
  });
});

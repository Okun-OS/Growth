/**
 * Dauerhafte Job-Warteschlange auf PostgreSQL (API14: keine kritischen Prozesse im Browser
 * oder in kurzlebigen Requests).
 *  - enqueueJob() schreibt in derselben Transaktion wie die Domänenänderung (Outbox-Muster).
 *  - Der Worker holt Jobs mit FOR UPDATE SKIP LOCKED, wiederholt mit exponentiellem Backoff
 *    und markiert endgültig gescheiterte Jobs als "dead" (Superadmin SA28: gezielt wiederholen).
 *  - singletonKey verhindert doppelte gleichzeitige Jobs (z. B. Publishing je Plattform).
 */
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import { featureFlags, jobs, jobSchedules, tenants, type Db, type DbOrTx } from '@okun/db';

export interface EnqueueOptions {
  tenantId?: string | null;
  payload?: Record<string, unknown>;
  runAt?: Date;
  singletonKey?: string;
  maxAttempts?: number;
  priority?: number;
}

export async function enqueueJob(tx: DbOrTx, queue: string, opts: EnqueueOptions = {}): Promise<number | null> {
  const rows = await tx
    .insert(jobs)
    .values({
      queue,
      tenantId: opts.tenantId ?? null,
      payload: opts.payload ?? {},
      runAt: opts.runAt ?? new Date(),
      singletonKey: opts.singletonKey ?? null,
      maxAttempts: opts.maxAttempts ?? 5,
      priority: opts.priority ?? 0,
    })
    .onConflictDoNothing()
    .returning({ id: jobs.id });
  return rows[0]?.id ?? null;
}

export type JobRecord = typeof jobs.$inferSelect;

export interface JobHelpers {
  /** Signalisiert eine nicht wiederholbare Ursache (z. B. fehlende Berechtigung) → sofort "failed". */
  fatal(message: string): never;
}

export type JobHandler = (job: JobRecord, helpers: JobHelpers) => Promise<unknown>;

class FatalJobError extends Error {}

export interface WorkerOptions {
  workerId: string;
  queues?: string[];
  pollIntervalMs?: number;
  batchSize?: number;
  lockSeconds?: number;
  log?: (level: 'info' | 'warn' | 'error', msg: string, meta?: Record<string, unknown>) => void;
}

export function backoffSeconds(attempt: number): number {
  // 15 s, 60 s, 4 min, 16 min, 64 min … (max. 6 h)
  return Math.min(15 * 4 ** Math.max(0, attempt - 1), 6 * 3600);
}

/**
 * Notfall-Warteschlangen (SA40): laufen auch bei globalem Stopp und für gesperrte oder geschlossene Kunden – sie
 * dienen ausschließlich dem Anhalten externer Auslieferung.
 */
export const EMERGENCY_QUEUES = ['emergency.pauseExternal'];

export class JobWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  constructor(
    private readonly db: Db,
    private readonly handlers: Record<string, JobHandler>,
    private readonly opts: WorkerOptions,
  ) {}

  private get queues(): string[] {
    return this.opts.queues ?? Object.keys(this.handlers);
  }

  private log(level: 'info' | 'warn' | 'error', msg: string, meta?: Record<string, unknown>) {
    this.opts.log?.(level, msg, meta);
  }

  /** Abgelaufene Sperren (abgestürzter Worker) wieder freigeben. */
  async recoverStale(): Promise<number> {
    const res = await this.db
      .update(jobs)
      .set({ status: 'queued', lockedBy: null, lockedUntil: null, lastError: 'Sperre abgelaufen – erneut eingeplant' })
      .where(and(eq(jobs.status, 'running'), lte(jobs.lockedUntil, new Date())))
      .returning({ id: jobs.id });
    return res.length;
  }

  async claim(only?: string[]): Promise<JobRecord[]> {
    const lockSeconds = this.opts.lockSeconds ?? 300;
    const batch = this.opts.batchSize ?? 5;
    const queues = only ? this.queues.filter((q) => only.includes(q)) : this.queues;
    if (queues.length === 0) return [];
    const result = await this.db.execute<JobRecord>(sql`
      update jobs set status = 'running', attempts = attempts + 1, locked_by = ${this.opts.workerId},
        locked_until = now() + make_interval(secs => ${lockSeconds}), started_at = now()
      where id in (
        select id from jobs
        where status = 'queued' and run_at <= now() and queue in (${sql.join(queues.map((q) => sql`${q}`), sql`, `)})
        order by priority desc, run_at asc
        limit ${batch}
        for update skip locked
      )
      returning id, queue, tenant_id as "tenantId", payload, status, priority, run_at as "runAt", attempts,
        max_attempts as "maxAttempts", singleton_key as "singletonKey", locked_by as "lockedBy",
        locked_until as "lockedUntil", last_error as "lastError", result, created_at as "createdAt",
        started_at as "startedAt", finished_at as "finishedAt"
    `);
    // int8-Spalten liefert node-postgres als String
    return result.rows.map((r) => ({ ...r, id: Number(r.id) }));
  }

  async process(job: JobRecord): Promise<void> {
    // Gesperrte Kunden (SA14): automatische Folgeprozesse pausieren, ohne Versuche zu verbrauchen – außer Notfall-Aufträgen
    if (job.tenantId && !EMERGENCY_QUEUES.includes(job.queue)) {
      const [t] = await this.db.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, job.tenantId));
      if (t && t.status !== 'active') {
        await this.db
          .update(jobs)
          .set({ status: 'queued', attempts: Math.max(0, job.attempts - 1), runAt: new Date(Date.now() + 3600_000), lockedBy: null, lockedUntil: null, lastError: 'Kunde gesperrt – pausiert' })
          .where(eq(jobs.id, job.id));
        return;
      }
    }
    const handler = this.handlers[job.queue];
    if (!handler) {
      await this.db.update(jobs).set({ status: 'dead', lastError: `Kein Handler für Queue ${job.queue}`, finishedAt: new Date() }).where(eq(jobs.id, job.id));
      return;
    }
    try {
      const result = await handler(job, {
        fatal(message: string): never {
          throw new FatalJobError(message);
        },
      });
      await this.db
        .update(jobs)
        .set({ status: 'succeeded', result: (result ?? null) as never, finishedAt: new Date(), lockedBy: null, lockedUntil: null })
        .where(eq(jobs.id, job.id));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const fatal = err instanceof FatalJobError;
      const exhausted = job.attempts >= job.maxAttempts;
      if (fatal || exhausted) {
        await this.db
          .update(jobs)
          .set({ status: fatal ? 'failed' : 'dead', lastError: message, finishedAt: new Date(), lockedBy: null, lockedUntil: null })
          .where(eq(jobs.id, job.id));
        this.log('error', `Job ${job.id} (${job.queue}) endgültig fehlgeschlagen`, { error: message });
      } else {
        const delay = backoffSeconds(job.attempts);
        await this.db
          .update(jobs)
          .set({ status: 'queued', lastError: message, runAt: new Date(Date.now() + delay * 1000), lockedBy: null, lockedUntil: null })
          .where(eq(jobs.id, job.id));
        this.log('warn', `Job ${job.id} (${job.queue}) fehlgeschlagen, Wiederholung in ${delay}s`, { error: message });
      }
    }
  }

  /** Einen Durchlauf ausführen (für Tests und den Poll-Loop). Liefert die Anzahl verarbeiteter Jobs. */
  private stopCache: { at: number; on: boolean } | null = null;

  /** Globaler Notfall-Stopp (SA40) – Flag `global_job_stop`, alle 10 s neu gelesen. */
  async globalStopActive(): Promise<boolean> {
    if (this.stopCache && Date.now() - this.stopCache.at < 10_000) return this.stopCache.on;
    const [f] = await this.db.select({ on: featureFlags.defaultEnabled }).from(featureFlags).where(eq(featureFlags.key, 'global_job_stop'));
    this.stopCache = { at: Date.now(), on: Boolean(f?.on) };
    return this.stopCache.on;
  }

  async runOnce(): Promise<number> {
    if (await this.globalStopActive()) {
      // Nur Notfall-Aufträge (externe Auslieferung anhalten) laufen weiter
      await this.recoverStale();
      const urgent = await this.claim(EMERGENCY_QUEUES);
      for (const job of urgent) await this.process(job);
      if (!urgent.length) this.log('warn', 'Globaler Stopp aktiv – keine Hintergrundjobs werden ausgeführt');
      return urgent.length;
    }
    await this.recoverStale();
    await enqueueDueSchedules(this.db);
    const claimed = await this.claim();
    for (const job of claimed) {
      await this.process(job);
    }
    return claimed.length;
  }

  /** Arbeitet, bis keine fälligen Jobs mehr vorliegen (Tests). */
  async drain(maxRounds = 50): Promise<number> {
    let total = 0;
    for (let i = 0; i < maxRounds; i++) {
      const n = await this.runOnce();
      total += n;
      if (n === 0) break;
    }
    return total;
  }

  start(): void {
    this.stopped = false;
    const tick = async () => {
      if (this.stopped) return;
      if (!this.running) {
        this.running = true;
        try {
          const n = await this.runOnce();
          if (n > 0) {
            this.running = false;
            setImmediate(tick);
            return;
          }
        } catch (err) {
          this.log('error', 'Worker-Durchlauf fehlgeschlagen', { error: err instanceof Error ? err.message : String(err) });
        } finally {
          this.running = false;
        }
      }
      this.timer = setTimeout(tick, this.opts.pollIntervalMs ?? 1000);
    };
    void tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}

/** Fällige wiederkehrende Jobs einplanen; SKIP LOCKED verhindert Doppelplanung mehrerer Worker. */
export async function enqueueDueSchedules(db: Db): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx.execute<{ name: string; queue: string; payload: Record<string, unknown> }>(sql`
      select name, queue, payload from job_schedules
      where enabled and (last_enqueued_at is null or last_enqueued_at + make_interval(secs => interval_seconds) <= now())
      for update skip locked
    `);
    for (const s of due.rows) {
      await enqueueJob(tx, s.queue, { payload: s.payload, singletonKey: `schedule:${s.name}` });
      await tx.update(jobSchedules).set({ lastEnqueuedAt: new Date() }).where(eq(jobSchedules.name, s.name));
    }
    return due.rows.length;
  });
}

export async function retryDeadJob(db: Db, jobId: number): Promise<boolean> {
  const res = await db
    .update(jobs)
    .set({ status: 'queued', runAt: new Date(), attempts: 0, lastError: null, finishedAt: null })
    .where(and(eq(jobs.id, jobId), inArray(jobs.status, ['dead', 'failed'])))
    .returning({ id: jobs.id });
  return res.length > 0;
}

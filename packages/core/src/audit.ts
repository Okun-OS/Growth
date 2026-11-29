/**
 * Revisionssicheres Audit-Log mit Hash-Kette je Mandant (SA38).
 * Jeder Eintrag enthält den Hash des Vorgängers; Manipulation wird beim Prüfen erkannt.
 */
import { and, desc, eq, isNull, sql, asc } from 'drizzle-orm';
import { auditLog, type DbOrTx } from '@okun/db';
import type { ActorType } from '@okun/shared';
import { sha256Hex, stableStringify } from './crypto.js';

export interface AuditEntry {
  tenantId: string | null;
  actorType: ActorType;
  actorId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  changes?: Record<string, unknown>;
  requestId?: string | null;
}

/** Geheimnisse und unnötige personenbezogene Inhalte werden vor dem Schreiben entfernt (SA27). */
const REDACT_KEYS = /pass(word)?|secret|token|authorization|cookie|api[_-]?key|credential|iban|card/i;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[…]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = REDACT_KEYS.test(k) ? '[entfernt]' : redact(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 2000) return `${value.slice(0, 2000)}…`;
  return value;
}

export async function writeAudit(tx: DbOrTx, entry: AuditEntry): Promise<void> {
  const chainKey = entry.tenantId ?? 'global';
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`audit:${chainKey}`}))`);
  const [last] = await tx
    .select({ hash: auditLog.hash })
    .from(auditLog)
    .where(entry.tenantId ? eq(auditLog.tenantId, entry.tenantId) : isNull(auditLog.tenantId))
    .orderBy(desc(auditLog.id))
    .limit(1);
  const prevHash = last?.hash ?? null;
  const changes = (redact(entry.changes ?? {}) as Record<string, unknown>) ?? {};
  const createdAt = new Date();
  const hash = sha256Hex(
    stableStringify({
      tenantId: entry.tenantId,
      actorType: entry.actorType,
      actorId: entry.actorId ?? null,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      changes,
      prevHash,
      createdAt: createdAt.toISOString(),
    }),
  );
  await tx.insert(auditLog).values({
    tenantId: entry.tenantId,
    actorType: entry.actorType,
    actorId: entry.actorId ?? null,
    action: entry.action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    changes,
    requestId: entry.requestId ?? null,
    prevHash,
    hash,
    createdAt,
  });
}

/** Prüft die Hash-Kette eines Mandanten; liefert die erste beschädigte Eintrags-ID. */
export async function verifyAuditChain(tx: DbOrTx, tenantId: string | null): Promise<{ ok: boolean; checked: number; brokenAt?: number }> {
  const rows = await tx
    .select()
    .from(auditLog)
    .where(tenantId ? eq(auditLog.tenantId, tenantId) : isNull(auditLog.tenantId))
    .orderBy(asc(auditLog.id));
  let prev: string | null = null;
  for (const r of rows) {
    const expected = sha256Hex(
      stableStringify({
        tenantId: r.tenantId,
        actorType: r.actorType,
        actorId: r.actorId,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        changes: r.changes,
        prevHash: r.prevHash,
        createdAt: r.createdAt.toISOString(),
      }),
    );
    if (r.prevHash !== prev || r.hash !== expected) return { ok: false, checked: rows.length, brokenAt: r.id };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length };
}

export { and };

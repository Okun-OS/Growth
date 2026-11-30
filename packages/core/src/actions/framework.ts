/**
 * Gemeinsame, typisierte Aktionsschnittstelle für UI und Growth AI (D08.2–D08.4, E21, S39, F35,
 * L39, P40, LC38, WA37, U38, AI02).
 *
 * Jede Aktion
 *  - validiert ihre Eingabe (Zod) – dieselbe Definition liefert das Tool-Schema für die KI,
 *  - prüft Mandant und Rolle serverseitig,
 *  - läuft in einer mandantengebundenen Transaktion (RLS),
 *  - ist über einen Idempotenzschlüssel gegen doppelte Ausführung geschützt,
 *  - wird mit Akteur (Mensch, KI, System) im Audit-Log protokolliert,
 *  - meldet Erfolg erst nach bestätigter Speicherung (Commit).
 */
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { actionExecutions, withTenant, type Tx } from '@okun/db';
import { roleHas, type ActionEffect, type ActorType, type Permission, type TenantRole } from '@okun/shared';
import { AppError, conflict, forbidden, isAppError } from '../errors.js';
import { randomToken, sha256Hex, stableStringify } from '../crypto.js';
import { writeAudit } from '../audit.js';
import type { CoreDeps } from '../deps.js';

export interface Actor {
  type: ActorType;
  /** Nutzer, in dessen Auftrag gehandelt wird (bei KI: der chattende Nutzer) */
  userId: string | null;
  role: TenantRole | null;
  staffId?: string | null;
  /** Nur bei API-Schlüsseln (type „integration“): ausdrücklich gewährte Rechte (I33, I37) */
  apiPermissions?: Permission[];
  apiKeyId?: string | null;
  /** Testschlüssel: erzeugt und sieht nur Testleads */
  apiTest?: boolean;
  /** Nur OKUN-Support (type „staff“): freigegebene Schreibsitzung (SA16) */
  supportSessionId?: string | null;
}

/**
 * Unterstützende Aktionen, die der OKUN-Support mit freigegebenem Schreibzugriff ausführen darf (SA16).
 * Keine Kosten, keine Veröffentlichung, keine Vertrags-, Zahlungs- oder Rechteänderung.
 */
export const SUPPORT_ACTIONS: ReadonlySet<string> = new Set(['integration.test', 'crm.retryFailed', 'campaign.syncStatus', 'setter.pause']);

export interface ActionContext {
  deps: CoreDeps;
  tx: Tx;
  tenantId: string;
  actor: Actor;
  requestId: string;
  aiConversationId: string | null;
  executionId: string | null;
}

export interface ActionObjectRef {
  type: string;
  id: string;
  linkPath?: string;
}

export interface ActionOutcome<O> {
  data: O;
  /** Verständliche Bestätigung dessen, was tatsächlich gespeichert wurde */
  summary: string;
  object?: ActionObjectRef;
  /**
   * Einmalig anzuzeigende Werte (z. B. neuer API-Schlüssel, Webhook-Geheimnis). Werden an den Aufrufer
   * zurückgegeben, aber weder im Ausführungsprotokoll noch im Audit-Log gespeichert (I38).
   */
  ephemeral?: Record<string, string>;
}

export interface ActionDefinition<S extends z.ZodType = z.ZodType, O = unknown> {
  name: string;
  title: string;
  /** Beschreibung für Growth AI (Tool-Beschreibung) */
  description: string;
  input: S;
  permission: Permission;
  effect: ActionEffect;
  aiExposed: boolean;
  /**
   * Eingabe- bzw. Ergebnisfelder mit Personenbezug (z. B. Kontaktdaten, Notiztexte). Sie werden im
   * Ausführungsprotokoll und im Audit-Log maskiert – dort bleiben nur Feldname, Akteur und Zeitpunkt (LC39, SA39).
   */
  personalData?: readonly string[];
  handler(ctx: ActionContext, input: z.output<S>): Promise<ActionOutcome<O>>;
}

export const PERSONAL_DATA_MASK = '[personenbezogen]';

/** Kontaktfelder eines Leads (Identität, Formularantworten, Einwilligungstexte). */
export const CONTACT_PERSONAL_FIELDS = ['firstName', 'lastName', 'fullName', 'email', 'phone', 'company', 'jobTitle', 'city', 'country', 'answers', 'consent'] as const;

/** Maskiert die genannten Felder (tiefe Suche nach Feldnamen); leere Werte bleiben erkennbar leer. */
export function maskPersonalData(value: unknown, keys: readonly string[], depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => maskPersonalData(v, keys, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = keys.includes(k) && v !== null && v !== undefined && v !== '' ? (Array.isArray(v) ? `${PERSONAL_DATA_MASK} (${v.length})` : PERSONAL_DATA_MASK) : maskPersonalData(v, keys, depth + 1);
    }
    return out;
  }
  return value;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyAction = ActionDefinition<any, any>;

export function defineAction<S extends z.ZodType, O>(def: ActionDefinition<S, O>): ActionDefinition<S, O> {
  return def;
}

export class ActionRegistry {
  private readonly actions = new Map<string, AnyAction>();

  register(...defs: AnyAction[]): this {
    for (const def of defs) {
      if (this.actions.has(def.name)) throw new Error(`Aktion doppelt registriert: ${def.name}`);
      if (!/^[a-z][a-zA-Z]*(\.[a-z][a-zA-Z]*)+$/.test(def.name)) throw new Error(`Ungültiger Aktionsname: ${def.name}`);
      this.actions.set(def.name, def);
    }
    return this;
  }

  get(name: string): AnyAction | undefined {
    return this.actions.get(name);
  }

  list(): AnyAction[] {
    return [...this.actions.values()];
  }

  /** Tool-Definitionen für die KI – ausschließlich freigegebene Aktionen, die die Rolle ausführen darf. */
  toolsFor(role: TenantRole): { name: string; toolName: string; description: string; inputSchema: Record<string, unknown>; effect: ActionEffect }[] {
    return this.list()
      .filter((a) => a.aiExposed && roleHas(role, a.permission))
      .map((a) => ({
        name: a.name,
        toolName: toToolName(a.name),
        description: a.description,
        inputSchema: z.toJSONSchema(a.input, { target: 'draft-7', io: 'input', unrepresentable: 'any' }) as Record<string, unknown>,
        effect: a.effect,
      }));
  }

  fromToolName(toolName: string): AnyAction | undefined {
    return this.list().find((a) => toToolName(a.name) === toolName);
  }
}

/** Tool-Namen müssen ^[a-zA-Z0-9_-]{1,64}$ entsprechen (Anthropic/OpenAI). */
export function toToolName(actionName: string): string {
  return actionName.replace(/\./g, '__');
}

export interface RunActionRequest {
  tenantId: string;
  actor: Actor;
  name: string;
  input: unknown;
  idempotencyKey?: string | null;
  requestId?: string;
  aiConversationId?: string | null;
}

export interface RunActionResult<O = unknown> {
  executionId: string | null;
  action: string;
  title: string;
  replayed: boolean;
  data: O;
  summary: string;
  object?: ActionObjectRef;
}

function assertPermitted(def: AnyAction, actor: Actor): void {
  if (actor.type === 'system') return;
  if (actor.type === 'integration') {
    // API-Schlüssel: nur ausdrücklich gewährte Rechte, keine externen oder kostenpflichtigen Aktionen
    if (!actor.apiPermissions?.includes(def.permission)) throw forbidden(`Der API-Schlüssel hat keine Berechtigung für „${def.title}“.`);
    if (def.effect === 'external' || def.effect === 'cost') throw forbidden(`„${def.title}“ ist über die API nicht verfügbar.`);
    return;
  }
  if (actor.type === 'staff') {
    // Nur im freigegebenen Supportweg und nur für ausgewählte, kostenfreie Aktionen
    if (!actor.supportSessionId || !actor.staffId || !SUPPORT_ACTIONS.has(def.name) || def.effect === 'cost') {
      throw forbidden('Supportzugriffe nutzen den gesonderten, protokollierten Supportweg.');
    }
    return;
  }
  if (!actor.role || !actor.userId) throw new AppError('unauthenticated', 'Bitte melde dich an.');
  if (!roleHas(actor.role, def.permission)) {
    throw forbidden(`Für „${def.title}“ fehlt dir die Berechtigung (${def.permission}).`);
  }
  if (actor.type === 'ai') {
    if (!def.aiExposed) throw forbidden(`Growth AI darf „${def.title}“ nicht direkt ausführen.`);
    if (def.effect === 'external') {
      throw new AppError(
        'approval_required',
        `„${def.title}“ ist eine externe Aktion und erfordert deine ausdrückliche Freigabe. Growth AI hat sie nur vorbereitet.`,
      );
    }
  }
}

export async function runAction<O = unknown>(deps: CoreDeps, registry: ActionRegistry, req: RunActionRequest): Promise<RunActionResult<O>> {
  const def = registry.get(req.name);
  if (!def) throw new AppError('not_found', `Unbekannte Aktion: ${req.name}`);
  assertPermitted(def, req.actor);

  const parsed = def.input.safeParse(req.input);
  if (!parsed.success) {
    throw new AppError('validation', 'Die Eingaben sind unvollständig oder ungültig.', z.flattenError(parsed.error));
  }
  const input = parsed.data;
  const requestId = req.requestId ?? randomToken(8);

  if (def.effect === 'read') {
    const outcome = await withTenant(deps.db.app, { tenantId: req.tenantId, userId: req.actor.userId }, (tx) =>
      def.handler({ deps, tx, tenantId: req.tenantId, actor: req.actor, requestId, aiConversationId: req.aiConversationId ?? null, executionId: null }, input),
    );
    return { executionId: null, action: def.name, title: def.title, replayed: false, ...outcome } as RunActionResult<O>;
  }

  const idempotencyKey = req.idempotencyKey ?? `auto:${randomToken(16)}`;
  const inputHash = sha256Hex(stableStringify(input));
  // Protokolle ohne Personenbezug (Idempotenz über den Hash der vollständigen Eingabe)
  const loggedInput = def.personalData?.length ? maskPersonalData(input, def.personalData) : input;

  try {
    return await withTenant(deps.db.app, { tenantId: req.tenantId, userId: req.actor.userId }, async (tx) => {
      const inserted = await tx
        .insert(actionExecutions)
        .values({
          tenantId: req.tenantId,
          actionName: def.name,
          actorType: req.actor.type,
          actorId: req.actor.type === 'ai' ? null : req.actor.userId,
          onBehalfOfUserId: req.actor.userId,
          aiConversationId: req.aiConversationId ?? null,
          idempotencyKey,
          inputHash,
          input: loggedInput as never,
          status: 'running',
        })
        .onConflictDoUpdate({
          target: [actionExecutions.tenantId, actionExecutions.actionName, actionExecutions.idempotencyKey],
          set: { status: 'running', inputHash, input: loggedInput as never, error: null, createdAt: new Date() },
          setWhere: sql`${actionExecutions.status} = 'failed' and ${actionExecutions.inputHash} = ${inputHash}`,
        })
        .returning({ id: actionExecutions.id });

      if (!inserted[0]) {
        const [existing] = await tx
          .select()
          .from(actionExecutions)
          .where(
            and(
              eq(actionExecutions.tenantId, req.tenantId),
              eq(actionExecutions.actionName, def.name),
              eq(actionExecutions.idempotencyKey, idempotencyKey),
            ),
          );
        if (!existing) throw conflict('Die Aktion konnte nicht eindeutig zugeordnet werden.');
        if (existing.inputHash !== inputHash) {
          throw conflict('Dieser Idempotenzschlüssel wurde bereits für andere Eingaben verwendet.');
        }
        if (existing.status === 'succeeded') {
          const stored = existing.result as ActionOutcome<O>;
          return { executionId: existing.id, action: def.name, title: def.title, replayed: true, ...stored };
        }
        throw conflict('Diese Aktion wird bereits ausgeführt.');
      }

      const executionId = inserted[0].id;
      const outcome = await def.handler(
        { deps, tx, tenantId: req.tenantId, actor: req.actor, requestId, aiConversationId: req.aiConversationId ?? null, executionId },
        input,
      );
      // Einmalige Geheimnisse nie persistieren
      const { ephemeral: _secret, ...stored } = outcome;
      const storedResult = def.personalData?.length ? { ...stored, data: maskPersonalData(stored.data, def.personalData) } : stored;
      await tx
        .update(actionExecutions)
        .set({ status: 'succeeded', result: storedResult as never, finishedAt: new Date() })
        .where(eq(actionExecutions.id, executionId));
      await writeAudit(tx, {
        tenantId: req.tenantId,
        actorType: req.actor.type,
        actorId: req.actor.type === 'staff' ? (req.actor.staffId ?? null) : req.actor.userId,
        action: def.name,
        targetType: outcome.object?.type ?? null,
        targetId: outcome.object?.id ?? null,
        changes: { input: loggedInput, summary: outcome.summary, aiConversationId: req.aiConversationId ?? null, ...(req.actor.supportSessionId ? { supportSessionId: req.actor.supportSessionId } : {}) },
        requestId,
      });
      return { executionId, action: def.name, title: def.title, replayed: false, ...outcome };
    });
  } catch (err) {
    // Fehler separat protokollieren (die Haupttransaktion wurde zurückgerollt).
    const appErr = isAppError(err) ? err : null;
    try {
      await withTenant(deps.db.app, { tenantId: req.tenantId, userId: req.actor.userId }, async (tx) => {
        await tx
          .insert(actionExecutions)
          .values({
            tenantId: req.tenantId,
            actionName: def.name,
            actorType: req.actor.type,
            actorId: req.actor.type === 'ai' ? null : req.actor.userId,
            onBehalfOfUserId: req.actor.userId,
            aiConversationId: req.aiConversationId ?? null,
            idempotencyKey,
            inputHash,
            input: loggedInput as never,
            status: 'failed',
            error: { code: appErr?.code ?? 'internal', message: appErr?.message ?? 'Interner Fehler' },
            finishedAt: new Date(),
          })
          .onConflictDoNothing();
      });
    } catch (logErr) {
      deps.log.warn('Fehlgeschlagene Aktion konnte nicht protokolliert werden', { action: def.name, error: String(logErr) });
    }
    throw err;
  }
}

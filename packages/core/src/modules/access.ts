/**
 * Produktzugang (Vorgabe OKUN, ersetzt O16 „Dashboard sofort zugänglich“): Selbst registrierte Unternehmen erhalten
 * Zugang erst, wenn ein Tarif gebucht ist (sofort freigeschaltet) oder nach einer Demo (Freischaltung durch OKUN im
 * Superadmin). Bis dahin sind serverseitig nur Tarifbuchung und Demo-Anfrage möglich.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { demoRequests, tenants, withTenant, type Tx } from '@okun/db';
import { defineAction } from '../actions/framework.js';
import { AppError, notFound, precondition } from '../errors.js';
import type { CoreDeps } from '../deps.js';
import { writeAudit } from '../audit.js';
import { sendEmail } from '../email/send.js';
import { requireStaffRole, type StaffSession } from '../staff/staff-auth.js';
import { notify } from './notifications.js';

/** Aktionen, die ein Unternehmen ohne Freischaltung ausführen darf */
export const ACCESS_PENDING_ACTIONS = new Set(['billing.saveDetails', 'billing.startTariffSelection', 'billing.confirmTariff', 'access.requestDemo']);

export async function accessOverview(deps: CoreDeps, tx: Tx, tenantId: string) {
  const [t] = await tx.select({ access: tenants.access, grantedAt: tenants.accessGrantedAt, via: tenants.accessGrantedVia, name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
  const requests = await tx.select().from(demoRequests).orderBy(desc(demoRequests.createdAt)).limit(5);
  return {
    access: t?.access ?? 'pending',
    grantedAt: t?.grantedAt?.toISOString() ?? null,
    grantedVia: t?.via ?? null,
    companyName: t?.name ?? '',
    demoRequests: requests.map((r) => ({ id: r.id, status: r.status, contactName: r.contactName, phone: r.phone, preferredTimes: r.preferredTimes, scheduledFor: r.scheduledFor?.toISOString() ?? null, createdAt: r.createdAt.toISOString() })),
    /** Optionaler Link zu einem externen Buchungskalender von OKUN (z. B. Cal.com) */
    demoBookingUrl: deps.config.DEMO_BOOKING_URL ?? null,
  };
}

/** Zugang freischalten (idempotent); Benachrichtigung an das Unternehmen */
export async function grantTenantAccess(tx: Tx, tenantId: string, via: 'subscription' | 'demo' | 'staff') {
  const rows = await tx
    .update(tenants)
    .set({ access: 'granted', accessGrantedAt: new Date(), accessGrantedVia: via, updatedAt: new Date() })
    .where(and(eq(tenants.id, tenantId), eq(tenants.access, 'pending')))
    .returning({ id: tenants.id });
  if (!rows.length) return false;
  await tx.update(demoRequests).set({ status: 'completed', updatedAt: new Date() }).where(and(eq(demoRequests.tenantId, tenantId), inArray(demoRequests.status, ['requested', 'scheduled'])));
  if (via !== 'subscription') {
    await notify(tx, { tenantId, type: 'system', title: 'Dein Zugang zu OKUN Growth ist freigeschaltet', body: 'Du kannst jetzt mit der Einrichtung starten: Unternehmensprofil, Werbekonten und deine erste Kampagne.', linkPath: '/onboarding', dedupeKey: `access-granted:${tenantId}` });
  }
  return true;
}

export const requestDemo = defineAction({
  name: 'access.requestDemo',
  title: 'Demo anfragen',
  description: 'Fragt eine Demo bei OKUN an. Nach der Demo schaltet OKUN den Zugang frei.',
  input: z.object({
    contactName: z.string().trim().min(2).max(120),
    phone: z
      .string()
      .trim()
      .max(40)
      .regex(/^[+0-9 ()/-]*$/, 'Bitte nur Ziffern, Leerzeichen und + ( ) / -')
      .optional()
      .transform((v) => v || null),
    preferredTimes: z.string().trim().max(500).default(''),
    message: z.string().trim().max(2000).default(''),
  }),
  permission: 'tenant:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [t] = await ctx.tx.select({ access: tenants.access, name: tenants.name }).from(tenants).where(eq(tenants.id, ctx.tenantId));
    if (t?.access === 'granted') throw precondition('Dein Zugang ist bereits freigeschaltet.');
    // Eine offene Anfrage je Unternehmen: erneutes Absenden aktualisiert sie
    const [open] = await ctx.tx.select().from(demoRequests).where(inArray(demoRequests.status, ['requested', 'scheduled'])).limit(1);
    const values = { contactName: input.contactName, phone: input.phone, preferredTimes: input.preferredTimes, message: input.message, updatedAt: new Date() };
    const [row] = open
      ? await ctx.tx.update(demoRequests).set(values).where(eq(demoRequests.id, open.id)).returning()
      : await ctx.tx.insert(demoRequests).values({ tenantId: ctx.tenantId, requestedBy: ctx.actor.userId, ...values }).returning();
    await writeAudit(ctx.tx, { tenantId: ctx.tenantId, actorType: 'user', actorId: ctx.actor.userId, action: open ? 'access.demo_request_updated' : 'access.demo_requested', targetType: 'demo_request', targetId: row!.id });
    // Hinweis an OKUN (optional konfigurierte Adresse; ohne Adresse erscheint die Anfrage nur im Superadmin)
    const inbox = ctx.deps.config.DEMO_REQUEST_EMAIL;
    if (inbox && !open) {
      await sendEmail(
        ctx.deps,
        {
          to: inbox,
          template: 'notification',
          data: {
            title: `Neue Demo-Anfrage: ${t?.name ?? 'Unternehmen'}`,
            body: [`Ansprechpartner: ${input.contactName}`, input.phone ? `Telefon: ${input.phone}` : null, input.preferredTimes ? `Wunschzeiten: ${input.preferredTimes}` : null, input.message ? `Nachricht: ${input.message}` : null].filter(Boolean).join('\n'),
            url: `${ctx.deps.config.APP_BASE_URL.replace(/\/$/, '')}/admin/tenants/${ctx.tenantId}`,
          },
        },
        ctx.deps.db.system,
      ).catch(() => undefined);
    }
    return { data: { demoRequestId: row!.id }, summary: open ? 'Demo-Anfrage aktualisiert' : 'Demo angefragt – OKUN meldet sich zur Terminabstimmung' };
  },
});

export const accessActions = [requestDemo];

// ---------------------------------------------------------------- Superadmin

export const grantAccessInput = z.object({ tenantId: z.uuid(), via: z.enum(['demo', 'staff']), reason: z.string().trim().min(5).max(500) });

/** Zugang nach Demo bzw. aus anderem Grund freischalten (Management, Support) */
export async function adminGrantAccess(deps: CoreDeps, staff: StaffSession | null, input: z.infer<typeof grantAccessInput>) {
  const s = requireStaffRole(staff, ['management', 'support']);
  const [t] = await deps.db.system.select({ id: tenants.id, access: tenants.access }).from(tenants).where(eq(tenants.id, input.tenantId));
  if (!t) throw notFound('Kunde');
  if (t.access === 'granted') throw precondition('Der Zugang ist bereits freigeschaltet.');
  await withTenant(deps.db.app, { tenantId: t.id }, async (tx) => {
    await grantTenantAccess(tx, t.id, input.via);
    await writeAudit(tx, { tenantId: t.id, actorType: 'staff', actorId: s.staffId, action: 'tenant.access_granted', targetType: 'tenant', targetId: t.id, changes: { via: input.via, reason: input.reason } });
  });
  return { ok: true };
}

export const demoRequestUpdateInput = z.object({
  id: z.uuid(),
  status: z.enum(['scheduled', 'completed', 'cancelled']),
  scheduledFor: z.iso.datetime({ offset: true }).nullable().optional(),
  staffNote: z.string().trim().max(1000).optional(),
});

/** Termin bestätigen, Demo als durchgeführt bzw. abgesagt markieren (ohne automatische Freischaltung) */
export async function adminUpdateDemoRequest(deps: CoreDeps, staff: StaffSession | null, input: z.infer<typeof demoRequestUpdateInput>) {
  const s = requireStaffRole(staff, ['management', 'support']);
  const [r] = await deps.db.system.select().from(demoRequests).where(eq(demoRequests.id, input.id));
  if (!r) throw notFound('Demo-Anfrage');
  if (input.status === 'scheduled' && !input.scheduledFor) throw new AppError('validation', 'Bitte den vereinbarten Termin angeben.');
  await withTenant(deps.db.app, { tenantId: r.tenantId }, async (tx) => {
    await tx
      .update(demoRequests)
      .set({ status: input.status, ...(input.scheduledFor !== undefined ? { scheduledFor: input.scheduledFor ? new Date(input.scheduledFor) : null } : {}), ...(input.staffNote !== undefined ? { staffNote: input.staffNote } : {}), handledBy: s.staffId, updatedAt: new Date() })
      .where(eq(demoRequests.id, r.id));
    await writeAudit(tx, { tenantId: r.tenantId, actorType: 'staff', actorId: s.staffId, action: `access.demo_${input.status}`, targetType: 'demo_request', targetId: r.id });
    if (input.status === 'scheduled' && input.scheduledFor) {
      const when = new Intl.DateTimeFormat('de-DE', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Europe/Berlin' }).format(new Date(input.scheduledFor));
      await notify(tx, { tenantId: r.tenantId, type: 'system', title: 'Dein Demo-Termin steht', body: `Termin: ${when}. OKUN meldet sich zum vereinbarten Zeitpunkt.`, linkPath: '/access', dedupeKey: `demo-scheduled:${r.id}:${input.scheduledFor}` });
    }
  });
  return { ok: true };
}

/** Offene Demo-Anfragen und Unternehmen ohne Freischaltung (Superadmin-Übersicht) */
export async function adminAccessQueue(deps: CoreDeps, staff: StaffSession | null) {
  requireStaffRole(staff, ['management', 'support', 'finance', 'tech', 'audit']);
  const pending = await deps.db.system
    .select({ id: tenants.id, name: tenants.name, createdAt: tenants.createdAt })
    .from(tenants)
    .where(eq(tenants.access, 'pending'))
    .orderBy(desc(tenants.createdAt))
    .limit(200);
  const requests = pending.length
    ? await deps.db.system
        .select()
        .from(demoRequests)
        .where(inArray(demoRequests.tenantId, pending.map((p) => p.id)))
        .orderBy(desc(demoRequests.createdAt))
    : [];
  return pending.map((p) => {
    const r = requests.find((x) => x.tenantId === p.id) ?? null;
    return {
      tenantId: p.id,
      name: p.name,
      registeredAt: p.createdAt.toISOString(),
      demo: r ? { id: r.id, status: r.status, contactName: r.contactName, phone: r.phone, preferredTimes: r.preferredTimes, message: r.message, scheduledFor: r.scheduledFor?.toISOString() ?? null, staffNote: r.staffNote, requestedAt: r.createdAt.toISOString() } : null,
    };
  });
}

/**
 * Proaktive Begleitung (O39, D08): erkennt aus echten Zuständen, was gerade blockiert, fehlt oder auf eine
 * Entscheidung wartet – blockierte Veröffentlichungen, abgelehnte Anzeigen, gestörte Verbindungen, offene Freigaben,
 * nicht übertragene Kampagnenänderungen, fehlende Pflichtdaten und offene Optimierungsempfehlungen. Jeder Hinweis
 * verweist auf die Stelle, an der er erledigt wird. Nichts davon löst Kosten oder externe Aktionen aus.
 */
import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ads, approvals, campaignChanges, campaignPlatforms, campaigns, integrationConnections, recommendations, type Tx } from '@okun/db';
import type { Platform } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { INTEGRATION_CATALOG } from './integrations.js';
import { onboardingState } from './onboarding.js';

export interface GuidanceItem {
  key: string;
  kind: 'blocked' | 'decision' | 'missing' | 'opportunity';
  severity: 'high' | 'medium' | 'low';
  title: string;
  text: string;
  linkPath: string;
  linkLabel: string;
}

const NAME: Record<Platform, string> = { meta: 'Meta', google: 'Google' };
const RANK = { high: 0, medium: 1, low: 2 } as const;
const providerName = (p: string) => INTEGRATION_CATALOG.find((c) => c.provider === p)?.name ?? p;

const APPROVAL_TEXT: Record<string, { title: (name: string) => string; path: (id: string) => string }> = {
  publish: { title: (n) => `Veröffentlichung von „${n}“ wartet auf Freigabe`, path: (id) => `/campaigns/${id}/ads` },
  budget_change: { title: (n) => `Änderungsvorschlag für „${n}“ wartet auf Freigabe`, path: (id) => `/campaigns/${id}/settings` },
  recommendation: { title: (n) => `Empfehlung für „${n}“ wartet auf Entscheidung`, path: (id) => `/campaigns/${id}/automation` },
};

export async function proactiveGuidance(tx: Tx, tenantId: string): Promise<GuidanceItem[]> {
  const items: GuidanceItem[] = [];

  // Blockierte bzw. abgelehnte Veröffentlichungen je Plattform
  const blocked = await tx
    .select({ campaignId: campaigns.id, name: campaigns.name, platform: campaignPlatforms.platform, status: campaignPlatforms.status, detail: campaignPlatforms.statusDetail, lastError: campaignPlatforms.lastError })
    .from(campaignPlatforms)
    .innerJoin(campaigns, eq(campaigns.id, campaignPlatforms.campaignId))
    .where(and(inArray(campaignPlatforms.status, ['error', 'rejected']), ne(campaigns.status, 'archived')));
  for (const b of blocked) {
    items.push({
      key: `platform:${b.campaignId}:${b.platform}`,
      kind: 'blocked',
      severity: 'high',
      title: `${b.status === 'rejected' ? 'Abgelehnt' : 'Veröffentlichung blockiert'}: „${b.name}“ bei ${NAME[b.platform]}`,
      text: b.lastError?.message ?? b.detail ?? 'Die Plattform hat die Übermittlung nicht angenommen.',
      linkPath: `/campaigns/${b.campaignId}/ads`,
      linkLabel: 'Anzeigen prüfen',
    });
  }

  // Abgelehnte Anzeigen (je Kampagne zusammengefasst)
  const rejected = await tx
    .select({ campaignId: campaigns.id, name: campaigns.name, n: sql<number>`count(*)::int` })
    .from(ads)
    .innerJoin(campaigns, eq(campaigns.id, ads.campaignId))
    .where(and(eq(ads.status, 'rejected'), ne(campaigns.status, 'archived')))
    .groupBy(campaigns.id, campaigns.name);
  for (const r of rejected) {
    if (items.some((i) => i.key.startsWith(`platform:${r.campaignId}:`))) continue;
    items.push({ key: `ads:${r.campaignId}`, kind: 'blocked', severity: 'high', title: `${r.n} Anzeige(n) in „${r.name}“ abgelehnt`, text: 'Prüfe den Hinweis der Plattform und überarbeite die Anzeige.', linkPath: `/campaigns/${r.campaignId}/ads`, linkLabel: 'Anzeigen prüfen' });
  }

  // Nicht vollständig übertragene Kampagnenänderungen (jeweils letzte Änderung einer Kampagne)
  const changes = await tx
    .selectDistinctOn([campaignChanges.campaignId], { campaignId: campaignChanges.campaignId, status: campaignChanges.status, name: campaigns.name })
    .from(campaignChanges)
    .innerJoin(campaigns, eq(campaigns.id, campaignChanges.campaignId))
    .orderBy(campaignChanges.campaignId, desc(campaignChanges.createdAt));
  for (const ch of changes.filter((x) => x.status === 'failed' || x.status === 'partially_applied')) {
    items.push({ key: `change:${ch.campaignId}`, kind: 'blocked', severity: 'high', title: `Änderung an „${ch.name}“ nicht vollständig übertragen`, text: 'Die Plattform hat die freigegebene Budget- bzw. Laufzeitänderung nicht bestätigt.', linkPath: `/campaigns/${ch.campaignId}/settings`, linkLabel: 'Erneut übertragen' });
  }

  // Gestörte Verbindungen
  const conns = await tx.select({ id: integrationConnections.id, provider: integrationConnections.provider, status: integrationConnections.status }).from(integrationConnections).where(inArray(integrationConnections.status, ['error', 'expired']));
  for (const c of conns) {
    items.push({
      key: `connection:${c.id}`,
      kind: 'blocked',
      severity: 'medium',
      title: `Verbindung zu ${providerName(c.provider)} ${c.status === 'expired' ? 'abgelaufen' : 'gestört'}`,
      text: 'Solange die Verbindung nicht erneuert ist, werden keine Daten übertragen.',
      linkPath: '/settings/integrations',
      linkLabel: 'Verbindung erneuern',
    });
  }

  // Offene Freigaben
  const pending = await tx
    .select({ id: approvals.id, kind: approvals.kind, subjectType: approvals.subjectType, subjectId: approvals.subjectId, requestedByType: approvals.requestedByType, name: campaigns.name })
    .from(approvals)
    .leftJoin(campaigns, and(eq(approvals.subjectType, 'campaign'), eq(campaigns.id, approvals.subjectId)))
    .where(and(eq(approvals.decision, 'pending'), or(isNull(approvals.expiresAt), gt(approvals.expiresAt, new Date()))))
    .orderBy(desc(approvals.createdAt))
    .limit(10);
  for (const a of pending) {
    const t = APPROVAL_TEXT[a.kind];
    if (!t || a.subjectType !== 'campaign' || !a.name) continue;
    items.push({
      key: `approval:${a.id}`,
      kind: 'decision',
      severity: 'medium',
      title: t.title(a.name),
      text: a.requestedByType === 'ai' ? 'Growth AI hat das vorbereitet – ohne deine Freigabe passiert nichts.' : 'Vorbereitet, aber noch nicht freigegeben.',
      linkPath: t.path(a.subjectId),
      linkLabel: 'Prüfen und entscheiden',
    });
  }

  // Fehlende Pflichtdaten aus der Einrichtung
  const ob = await onboardingState(tx, tenantId);
  const missing = ob.steps.filter((s) => s.required && !s.done);
  if (missing.length && !ob.completedAt) {
    items.push({
      key: 'onboarding',
      kind: 'missing',
      severity: missing.some((m) => m.key === 'ad_accounts' || m.key === 'tariff') ? 'medium' : 'low',
      title: `Einrichtung: noch ${missing.length} Pflichtschritt(e) offen`,
      text: `Als Nächstes: ${missing[0]!.label}. ${missing[0]!.description}`,
      linkPath: missing[0]!.linkPath,
      linkLabel: 'Jetzt erledigen',
    });
  }

  // Optimierungspotenzial aus echten Daten (Empfehlungen der Optimization Engine)
  const [recs] = await tx.select({ n: sql<number>`count(*)::int` }).from(recommendations).where(eq(recommendations.status, 'open'));
  if (recs?.n) {
    items.push({ key: 'recommendations', kind: 'opportunity', severity: 'low', title: `${recs.n} Optimierungsempfehlung(en) zur Prüfung`, text: 'Aus echten Kampagnendaten abgeleitet – mit Begründung, Risiken und erwarteter Wirkung.', linkPath: '/overview#empfehlungen', linkLabel: 'Empfehlungen ansehen' });
  }

  return items.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}

export const guidanceAction = defineAction({
  name: 'guidance.list',
  title: 'Nächste sinnvolle Schritte',
  description: 'Listet, was gerade blockiert ist, fehlt oder auf eine Entscheidung wartet (Veröffentlichungen, Anzeigen, Verbindungen, Freigaben, Einrichtung, Empfehlungen) – mit Link zur Stelle, an der es erledigt wird. Liest nur.',
  input: z.object({}),
  permission: 'tenant:read',
  effect: 'read',
  aiExposed: true,
  async handler(ctx) {
    const items = await proactiveGuidance(ctx.tx, ctx.tenantId);
    return { data: { items }, summary: items.length ? `${items.length} Hinweis(e) gefunden` : 'Aktuell ist nichts blockiert oder offen' };
  },
});

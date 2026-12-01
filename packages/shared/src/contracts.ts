/**
 * Gemeinsame Eingabe-Schemas (Zod) für Web-Formulare, API und Growth-AI-Aktionen.
 * Eine Definition – identische Validierung in allen Einstiegspunkten (E22, F35, L39).
 */
import { z } from 'zod';
import { retargetingInput } from './retargeting.js';
import { CAMPAIGN_GOALS, CONVERSION_PATHS, PLATFORMS, AUTOMATION_MODES } from './domain.js';

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Datum im Format JJJJ-MM-TT');
export const uuid = z.string().uuid();
const shortText = (max: number) => z.string().trim().max(max);

export const audienceInput = z.object({
  regions: z.array(shortText(120)).max(30).optional(),
  industries: z.array(shortText(120)).max(30).optional(),
  decisionMakers: z.array(shortText(120)).max(30).optional(),
  companySizes: z.array(shortText(60)).max(20).optional(),
  problems: z.array(shortText(300)).max(30).optional(),
  motives: z.array(shortText(300)).max(30).optional(),
  notes: shortText(2000).optional(),
});
export type AudienceInput = z.infer<typeof audienceInput>;

export const budgetInput = z.object({
  budgetType: z.enum(['daily', 'total']),
  amountCents: z.number().int().positive().max(100_000_000),
  split: z.partialRecord(z.enum(PLATFORMS), z.number().int().nonnegative()).optional(),
  hardSpendLimitCents: z.number().int().positive().max(1_000_000_000).nullable().optional(),
  startDate: isoDate.nullable().optional(),
  endDate: isoDate.nullable().optional(),
});
export type BudgetInput = z.infer<typeof budgetInput>;

export const conversionPathInput = z.object({
  platform: z.enum(PLATFORMS),
  path: z.enum(CONVERSION_PATHS),
  ref: z.string().max(200).nullable().optional(),
  url: z.string().url().max(2000).nullable().optional(),
});

/** Gemeinsamer Patch für den Kampagnenentwurf – Assistent und Growth AI nutzen ihn identisch (E22). */
export const campaignDraftPatch = z.object({
  name: shortText(120).min(2).optional(),
  shortDescription: shortText(500).optional(),
  goalType: z.enum(CAMPAIGN_GOALS).optional(),
  goalTargetValue: z.number().int().positive().max(1_000_000).nullable().optional(),
  goalPeriodStart: isoDate.nullable().optional(),
  goalPeriodEnd: isoDate.nullable().optional(),
  offerId: uuid.nullable().optional(),
  /** Freitext zum Angebot, falls noch kein Angebot gepflegt ist (wird als Angebotsentwurf gespeichert) */
  offerNote: shortText(2000).optional(),
  personaIds: z.array(uuid).max(10).optional(),
  audience: audienceInput.optional(),
  platforms: z.array(z.enum(PLATFORMS)).max(2).optional(),
  budget: budgetInput.optional(),
  conversionPaths: z.array(conversionPathInput).max(2).optional(),
  leadProcess: z
    .object({ crmConnectionId: uuid.nullable().optional(), setterEnabled: z.boolean().optional(), trackingChecked: z.boolean().optional(), consentChecked: z.boolean().optional() })
    .optional(),
  automationMode: z.enum(AUTOMATION_MODES).optional(),
  /** Retargeting auf Meta (eigene Anzeigengruppe, Anteil am Meta-Budget); wirkt mit der nächsten Veröffentlichung */
  retargeting: retargetingInput.optional(),
});
export type CampaignDraftPatch = z.infer<typeof campaignDraftPatch>;

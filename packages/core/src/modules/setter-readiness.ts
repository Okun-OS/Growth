/**
 * Bereitschaft des WhatsApp-Setters vor dem Versand (O28, WA40): offizielle Verbindung, Kontaktberechtigung
 * (Opt-in-Erfassung), genehmigte Vorlage, festgelegte Erstnachricht, freigegebene Gesprächsvorgaben und
 * Simulationstest. Reine Leseprüfung – die verbindlichen Sperren setzt `setter.activate` serverseitig durch.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { contactConsents, forms, integrationConnections, setterConfigs, setterConfigVersions, simulationRuns, waTemplates, type Tx } from '@okun/db';

export interface ReadinessItem {
  key: 'connection' | 'consent' | 'template' | 'first_message' | 'guidelines' | 'simulation' | 'active';
  label: string;
  done: boolean;
  required: boolean;
  detail: string;
  linkPath: string;
}

export async function setterReadiness(tx: Tx) {
  const [wa] = await tx
    .select({ mode: integrationConnections.mode, label: integrationConnections.accountLabel })
    .from(integrationConnections)
    .where(and(eq(integrationConnections.provider, 'whatsapp'), eq(integrationConnections.status, 'connected')))
    .limit(1);
  const [base] = await tx.select().from(setterConfigs).where(isNull(setterConfigs.campaignId));
  const [published] = base?.publishedVersionNo
    ? await tx.select({ definition: setterConfigVersions.definition }).from(setterConfigVersions).where(and(eq(setterConfigVersions.setterConfigId, base.id), eq(setterConfigVersions.versionNo, base.publishedVersionNo)))
    : [];
  const tpls = await tx.select({ id: waTemplates.id, status: waTemplates.status, purpose: waTemplates.purpose }).from(waTemplates);
  const approvedFirst = tpls.filter((t) => t.purpose === 'first_message' && t.status === 'approved');
  const firstId = published?.definition.firstMessage.templateId ?? null;
  const firstOk = Boolean(firstId && tpls.some((t) => t.id === firstId && t.status === 'approved'));
  const [optIn] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(forms)
    .where(and(isNull(forms.archivedAt), sql`coalesce((${forms.draft}->'settings'->>'whatsappOptInEnabled')::boolean, false)`));
  const [consents] = await tx.select({ n: sql<number>`count(*)::int` }).from(contactConsents).where(and(eq(contactConsents.channel, 'whatsapp'), eq(contactConsents.status, 'granted')));
  const configIds = (await tx.select({ id: setterConfigs.id }).from(setterConfigs)).map((c) => c.id);
  const [sims] = configIds.length ? await tx.select({ n: sql<number>`count(*)::int` }).from(simulationRuns).where(inArray(simulationRuns.setterConfigId, configIds)) : [{ n: 0 }];

  const items: ReadinessItem[] = [
    {
      key: 'connection',
      label: 'Offizielle WhatsApp-Verbindung',
      done: Boolean(wa),
      required: true,
      detail: wa ? (wa.mode === 'sandbox' ? 'Testverbindung verbunden – Nachrichten werden nicht zugestellt' : `Verbunden${wa.label ? `: ${wa.label}` : ''}`) : 'Rufnummer über die WhatsApp Business Platform (Cloud API) verbinden',
      linkPath: '/settings/integrations',
    },
    {
      key: 'consent',
      label: 'Kontaktberechtigung (WhatsApp-Opt-in)',
      done: (optIn?.n ?? 0) > 0 || (consents?.n ?? 0) > 0,
      required: true,
      detail:
        (optIn?.n ?? 0) > 0
          ? `${optIn!.n} Formular(e) erfassen das WhatsApp-Opt-in getrennt von der Datenschutzzustimmung`
          : (consents?.n ?? 0) > 0
            ? `${consents!.n} dokumentierte WhatsApp-Einwilligung(en) vorhanden`
            : 'Im Formular das separate WhatsApp-Opt-in aktivieren – ohne Einwilligung sendet der Setter nichts',
      linkPath: '/campaigns',
    },
    {
      key: 'template',
      label: 'Genehmigte Vorlage für die Erstnachricht',
      done: approvedFirst.length > 0,
      required: true,
      detail: approvedFirst.length ? `${approvedFirst.length} genehmigte Vorlage(n)` : tpls.some((t) => t.purpose === 'first_message') ? 'Vorlage eingereicht bzw. noch nicht genehmigt' : 'Vorlage anlegen und bei WhatsApp zur Prüfung einreichen',
      linkPath: '/leads/setter/automation',
    },
    {
      key: 'first_message',
      label: 'Erstnachricht festgelegt',
      done: firstOk,
      required: true,
      detail: firstOk ? 'Freigegebene Version nutzt eine genehmigte Vorlage' : 'In den Abläufen die genehmigte Vorlage als Erstnachricht wählen und freigeben',
      linkPath: '/leads/setter/automation',
    },
    {
      key: 'guidelines',
      label: 'Gesprächsvorgaben freigegeben',
      done: Boolean(base?.publishedVersionNo),
      required: true,
      detail: base?.publishedVersionNo ? `Version ${base.publishedVersionNo} freigegeben (Ziele, Fragen, Regeln, Ton)` : 'Ziele, Qualifizierungsfragen, Regeln und Ton festlegen und als Version freigeben',
      linkPath: '/leads/setter/settings',
    },
    {
      key: 'simulation',
      label: 'In der Simulation getestet',
      done: (sims?.n ?? 0) > 0,
      required: false,
      detail: (sims?.n ?? 0) > 0 ? `${sims!.n} Testgespräch(e) – ohne echte Nachrichten oder Termine` : 'Empfohlen: typische Gespräche (interessiert, skeptisch, Preisfrage, Opt-out) vorab durchspielen',
      linkPath: '/leads/setter/simulation',
    },
    {
      key: 'active',
      label: 'Versand aktiviert',
      done: base?.status === 'active',
      required: false,
      detail: base?.status === 'active' ? (wa?.mode === 'sandbox' ? 'Aktiv mit Testverbindung' : 'Aktiv – der Setter schreibt neue Leads an') : 'Erst aktivieren, wenn alle Punkte erfüllt sind',
      linkPath: '/leads/setter/settings',
    },
  ];
  const ready = items.filter((i) => i.required).every((i) => i.done);
  return { items, ready, active: base?.status === 'active', simulated: (sims?.n ?? 0) > 0 };
}

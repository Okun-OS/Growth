/**
 * Datenschutz & Aufbewahrung (SA39, LC39, WA39, U39): Fristen legt das Unternehmen als Verantwortlicher fest;
 * ohne Festlegung löscht OKUN nichts automatisch. Register der Datenauskünfte, Löschungen und Fristenläufe;
 * Komplettexport der Unternehmensdaten.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ClipboardList, Clock, ShieldCheck } from 'lucide-react';
import { ERASURE_REASON_LABEL, PRIVACY_REQUEST_KIND_LABEL, RETENTION_MONTH_OPTIONS, formatDateTimeDe, retentionLabel, roleHas, type ErasureReason } from '@okun/shared';
import { apiGet, apiPost } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Notice, Skeleton, Toggle } from '../../components/ui';
import { TenantExportCard } from './TenantExportCard';
import { AccountClosureCard } from './AccountClosureCard';

interface Settings {
  leadRetentionMonths: number | null;
  excludeCustomers: boolean;
  messageRetentionMonths: number | null;
  importRetentionMonths: number | null;
}

interface Overview {
  settings: Settings & { lastRunAt: string | null; lastRunResult: Record<string, number> | null; updatedAt: string | null };
  requests: {
    id: string;
    kind: 'access' | 'erasure';
    trigger: 'manual' | 'retention';
    subjectHint: string;
    reason: ErasureReason | 'retention' | null;
    status: string;
    result: { counts?: Record<string, number>; manualFollowUps?: { system: string; detail: string }[] };
    createdAt: string;
    requestedBy: string | null;
  }[];
  erasedContacts: number;
}

interface Preview {
  contacts: number;
  messageBodies: number;
  importSources: number;
  capped: boolean;
}

/** Ergebnis-Zähler mit Einzahl/Mehrzahl in fester Reihenfolge. */
const COUNT_LABEL: [key: string, one: string, many: string][] = [
  ['contacts', 'Kontakt anonymisiert', 'Kontakte anonymisiert'],
  ['leads', 'Anfrage', 'Anfragen'],
  ['anfragen', 'Anfrage', 'Anfragen'],
  ['notes', 'Notiz', 'Notizen'],
  ['notizen', 'Notiz', 'Notizen'],
  ['files', 'Datei', 'Dateien'],
  ['messages', 'Nachricht', 'Nachrichten'],
  ['nachrichten', 'Nachricht', 'Nachrichten'],
  ['messageBodies', 'Nachrichteninhalt entfernt', 'Nachrichteninhalte entfernt'],
  ['importSources', 'Importquelle bereinigt', 'Importquellen bereinigt'],
];

function countText(counts: Record<string, number> | null | undefined): string {
  if (!counts) return '';
  return COUNT_LABEL.filter(([k]) => counts[k])
    .map(([k, one, many]) => `${counts[k]} ${counts[k] === 1 ? one : many}`)
    .join(' · ');
}

function MonthsSelect({ id, value, onChange, disabled }: { id: string; value: number | null; onChange: (v: number | null) => void; disabled: boolean }) {
  return (
    <select id={id} className="select" value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">Nicht festgelegt – keine automatische Löschung</option>
      {RETENTION_MONTH_OPTIONS.map((m) => (
        <option key={m} value={m}>
          {retentionLabel(m)}
        </option>
      ))}
    </select>
  );
}

export default function PrivacySettings() {
  const { role } = useSession();
  const canManage = Boolean(role && roleHas(role, 'privacy:manage'));
  const q = useQuery({ queryKey: ['privacy'], queryFn: () => apiGet<Overview>('/api/privacy'), enabled: canManage });
  const [form, setForm] = useState<Settings | null>(null);
  useEffect(() => {
    if (q.data && !form) {
      const { leadRetentionMonths, excludeCustomers, messageRetentionMonths, importRetentionMonths } = q.data.settings;
      setForm({ leadRetentionMonths, excludeCustomers, messageRetentionMonths, importRetentionMonths });
    }
  }, [q.data, form]);
  const active = Boolean(form && (form.leadRetentionMonths || form.messageRetentionMonths || form.importRetentionMonths));
  const preview = useQuery({ queryKey: ['privacy-preview', form], queryFn: () => apiPost<Preview>('/api/privacy/preview', form), enabled: Boolean(canManage && form && active) });
  const save = useActionMutation<Settings>('privacy.saveSettings', { invalidate: [['privacy']] });
  const saved = q.data?.settings;
  const changed = Boolean(form && saved && (form.leadRetentionMonths !== saved.leadRetentionMonths || form.excludeCustomers !== saved.excludeCustomers || form.messageRetentionMonths !== saved.messageRetentionMonths || form.importRetentionMonths !== saved.importRetentionMonths));

  if (!canManage) {
    return (
      <Card>
        <h2 className="card__title">
          <ShieldCheck size={20} aria-hidden /> Datenschutz & Aufbewahrung
        </h2>
        <Notice tone="info">Aufbewahrungsfristen, Datenauskünfte und Löschungen verwalten Inhaber:innen und Admins deines Unternehmens.</Notice>
      </Card>
    );
  }
  if (q.isError) return <ErrorState message="Die Datenschutzeinstellungen konnten nicht geladen werden." onRetry={() => void q.refetch()} />;
  if (!q.data || !form) return <Skeleton height={420} />;
  const set = (patch: Partial<Settings>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const p = preview.data;

  return (
    <div className="stack" style={{ gap: 20 }}>
      <Card>
        <h2 className="card__title">
          <Clock size={20} aria-hidden /> Aufbewahrungsfristen
        </h2>
        <p className="muted small" style={{ maxWidth: 860 }}>
          Für die Daten deiner Leads bist du verantwortlich und legst fest, wie lange sie gespeichert werden. OKUN wendet nur die Fristen an, die du hier wählst – ohne Festlegung wird nichts automatisch gelöscht. Stimme die Fristen mit deinem Verzeichnis von Verarbeitungstätigkeiten bzw. deiner Datenschutzberatung ab; OKUN gibt keine pauschale Konformitätsgarantie.
        </p>
        <div className="grid grid--2" style={{ marginTop: 14 }}>
          <Field label="Leads und Kontakte ohne Aktivität anonymisieren nach" hint="Aktivität: Eingang, Bearbeitung, Notizen, Termine, Nachrichten. Bei offener Reklamation wird nicht gelöscht.">
            {(fp) => <MonthsSelect {...fp} value={form.leadRetentionMonths} disabled={save.isPending} onChange={(v) => set({ leadRetentionMonths: v })} />}
          </Field>
          <Field label="Inhalte von WhatsApp-Nachrichten entfernen nach" hint="Zeitpunkte und Zustellstatus bleiben für Auswertungen erhalten.">
            {(fp) => <MonthsSelect {...fp} value={form.messageRetentionMonths} disabled={save.isPending} onChange={(v) => set({ messageRetentionMonths: v })} />}
          </Field>
          <Field label="Archivierte Importquellen endgültig löschen nach" hint="Rohtexte und Originaldateien archivierter Website- und Dokumentimporte. Bestätigtes Wissen bleibt.">
            {(fp) => <MonthsSelect {...fp} value={form.importRetentionMonths} disabled={save.isPending} onChange={(v) => set({ importRetentionMonths: v })} />}
          </Field>
          <div className="row" style={{ alignSelf: 'center', gap: 12 }}>
            <Toggle checked={form.excludeCustomers} onChange={(v) => set({ excludeCustomers: v })} label="Kunden ausnehmen" disabled={save.isPending} />
            <span className="small" style={{ flex: 1, minWidth: 0 }}>Kontakte mit Abschluss (Phase „Kunde“) von der automatischen Löschung ausnehmen</span>
          </div>
        </div>
        {active ? (
          <div className="privacy-preview" aria-live="polite">
            {preview.isFetching ? <Skeleton height={20} width={320} /> : null}
            {p && !preview.isFetching ? (
              <p style={{ margin: 0 }}>
                <strong>Mit diesen Fristen wären heute betroffen:</strong> {p.contacts}
                {p.capped ? '+' : ''} Kontakt(e) · {p.messageBodies} Nachrichteninhalt(e) · {p.importSources} archivierte Importquelle(n). Der tägliche Lauf verarbeitet höchstens 200 Kontakte je Durchgang.
              </p>
            ) : null}
            {preview.isError ? <p className="text-error small">Vorschau nicht verfügbar.</p> : null}
          </div>
        ) : null}
        <div className="row" style={{ marginTop: 16, gap: 10, flexWrap: 'wrap' }}>
          <Button variant="primary" loading={save.isPending} disabled={!changed} onClick={() => save.mutate(form)}>
            Fristen speichern
          </Button>
          {changed ? (
            <Button variant="ghost" onClick={() => setForm(null)}>
              Änderungen verwerfen
            </Button>
          ) : null}
          <span className="muted small">
            {saved?.lastRunAt ? `Letzter Lauf: ${formatDateTimeDe(saved.lastRunAt)}` : 'Noch kein Lauf'}
            {saved?.lastRunResult ? ` – ${countText(saved.lastRunResult) || 'nichts zu tun'}` : ''}
          </span>
        </div>
      </Card>

      <Card>
        <h2 className="card__title">
          <ClipboardList size={20} aria-hidden /> Datenauskünfte und Löschungen
        </h2>
        <p className="muted small" style={{ maxWidth: 860 }}>
          Nachweis aller Auskünfte, Löschungen und Fristenläufe – ohne Kopie der Daten. Auskunft und Löschung startest du im Lead-Profil (
          <Link to="/leads">Leads</Link> → Lead öffnen → „Datenauskunft“ bzw. „Personenbezogene Daten löschen“). Bisher gelöschte Kontakte: {q.data.erasedContacts}.
        </p>
        {!q.data.requests.length ? (
          <EmptyState title="Noch keine Einträge" text="Hier erscheinen Datenauskünfte, Löschungen und automatische Fristenläufe." />
        ) : (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Zeitpunkt</th>
                  <th scope="col">Vorgang</th>
                  <th scope="col">Betroffene Person</th>
                  <th scope="col">Grund</th>
                  <th scope="col">Ausgeführt von</th>
                  <th scope="col">Ergebnis</th>
                </tr>
              </thead>
              <tbody>
                {q.data.requests.map((r) => (
                  <tr key={r.id}>
                    <td className="small">{formatDateTimeDe(r.createdAt)}</td>
                    <td>
                      <Badge tone={r.kind === 'erasure' ? 'warning' : 'info'}>{r.trigger === 'retention' ? 'Fristenlauf' : PRIVACY_REQUEST_KIND_LABEL[r.kind]}</Badge>
                    </td>
                    <td className="small">{r.subjectHint || '–'}</td>
                    <td className="small">{r.reason ? ERASURE_REASON_LABEL[r.reason] : '–'}</td>
                    <td className="small">{r.trigger === 'retention' ? 'Automatisch' : (r.requestedBy ?? '–')}</td>
                    <td className="small">
                      {countText(r.result.counts) || '–'}
                      {r.result.manualFollowUps?.length ? <span className="text-warning" style={{ display: 'block' }}>Nacharbeit: {r.result.manualFollowUps.map((f) => f.system).join(', ')}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <TenantExportCard />

      <Card>
        <h2 className="card__title">
          <ShieldCheck size={20} aria-hidden /> Was OKUN beim Löschen tut
        </h2>
        <ul className="muted small privacy-facts">
          <li>Kontaktdaten, Formularantworten, Notizen, Dateien, Einwilligungsnachweise und WhatsApp-Nachrichteninhalte werden entfernt; geplante Nachrichten werden storniert.</li>
          <li>Der Abrechnungsnachweis bleibt ohne Personenbezug erhalten (Zeitpunkt, Quelle, Kampagne, Status). Läuft eine Reklamation, ist die Löschung erst nach der Entscheidung möglich.</li>
          <li>Auf Wunsch bleibt ein Sperrvermerk (nur Telefonnummer bzw. E-Mail), damit die Person nicht erneut angesprochen wird – etwa bei einem späteren Import.</li>
          <li>Daten in verbundenen Systemen (CRM, Kalender, Werbeplattformen, WhatsApp) löscht OKUN nicht automatisch; sie werden dir nach der Löschung als Nacharbeit angezeigt.</li>
          <li>Protokolle (Audit-Log, Ausführungsprotokoll) enthalten keine Kontaktdaten oder Notiztexte, sondern nur Vorgang, Zeitpunkt und handelnde Person.</li>
        </ul>
      </Card>

      <AccountClosureCard />
    </div>
  );
}

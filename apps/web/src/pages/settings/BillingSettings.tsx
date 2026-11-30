/**
 * Abrechnung & Preismodell (S. 99–101, O09–O13, B01–B12): Tarifwahl (Subscription ODER Performance –
 * nie beides), Lead-Definition, Vertragsübersicht, Zahlungsmethode beim Zahlungsdienstleister,
 * Leadnachweise je Abrechnungszeitraum. Werbebudget wird getrennt von den Plattformen abgerechnet.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, CreditCard, FileText, ReceiptText } from 'lucide-react';
import {
  BILLABLE_STATUS_LABEL,
  EXCLUSION_REASON_LABEL,
  formatCurrencyCents,
  formatDateDe,
  formatDateTimeDe,
  type ExclusionReason,
} from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, Modal, Notice, SandboxBadge, Skeleton } from '../../components/ui';
import { CostExplanation } from './CostExplanation';

interface BillingData {
  contract: { id: string; tariff: 'subscription' | 'performance'; status: string; priceCents: number; effectiveFrom: string; paymentProvider: 'stripe' | 'sandbox'; termsVersion: string } | null;
  history: { id: string; tariff: string; status: string; effectiveFrom: string; effectiveTo: string | null }[];
  periodKey: string;
  leads: { billable: number; excluded: number; inReview: number; credited: number; exclusions: { reason: ExclusionReason | null; n: number }[] };
  software: { tariff: string | null; softwareFeeCents: number; leadFeesCents: number; totalCents: number; taxNote: string };
  nextBillingDate: string | null;
  paymentMethods: { id: string; provider: string; type: string; brand: string | null; last4: string | null; isDefault: boolean }[];
  invoices: { id: string; number: string | null; kind: string; periodStart: string; periodEnd: string; netCents: number; grossCents: number | null; status: string; provider: string; pdfUrl: string | null }[];
  settings: { requiredContactFields: string[][]; requireName: boolean; duplicateWindowDays: number | null; disputeWindowDays: number | null; rulesVersion: string } | null;
}

interface RecordsData {
  items: { id: string; leadId: string; status: keyof typeof BILLABLE_STATUS_LABEL; exclusionReason: ExclusionReason | null; priceCents: number; enteredAt: string; platform: string; tariffAtEntry: string; firstName: string; lastName: string }[];
  total: number;
}

const PLATFORM_LABEL: Record<string, string> = { meta: 'Meta', google: 'Google', okun: 'OKUN', external: 'Externe Website', manual: 'Manuell', import: 'Import' };

const TARIFFS = {
  subscription: { name: 'Growth Subscription', price: '199 €', unit: 'pro Monat', text: 'Feste monatliche Softwaregebühr. Keine Gebühr je Lead.' },
  performance: { name: 'Growth Performance', price: '50 €', unit: 'je gültigem Lead', text: 'Keine Grundgebühr. Abgerechnet werden nur gültige, abrechenbare Leads.' },
} as const;

function currentPeriodKey() {
  return new Date().toISOString().slice(0, 7);
}

export default function BillingSettings() {
  const { role } = useSession();
  const canManage = role === 'owner' || role === 'admin';
  const [periodKey, setPeriodKey] = useState(currentPeriodKey());
  const [status, setStatus] = useState<string>('');
  const q = useQuery({ queryKey: ['billing', periodKey], queryFn: () => apiGet<BillingData>('/api/billing', { periodKey }) });
  const records = useQuery({ queryKey: ['billing-records', periodKey, status], queryFn: () => apiGet<RecordsData>('/api/billing/records', { periodKey, status: status || undefined }) });
  const [choose, setChoose] = useState<'subscription' | 'performance' | null>(null);
  const d = q.data;

  if (q.isLoading) return <Skeleton height={400} />;
  if (!d) return <Notice tone="error">Die Abrechnungsdaten konnten nicht geladen werden.</Notice>;

  return (
    <div className="stack" style={{ gap: 18 }}>
      {d.contract ? (
        <Card glow>
          <div className="card__header">
            <h2 className="card__title">
              <CheckCircle2 size={20} color="#22c55e" aria-hidden /> Aktiver Tarif: {TARIFFS[d.contract.tariff].name}
            </h2>
            {d.contract.paymentProvider === 'sandbox' ? <SandboxBadge label="Testmodus – keine echte Zahlung" /> : null}
          </div>
          <dl className="dl dl--2">
            <dt>Preis</dt>
            <dd>
              {TARIFFS[d.contract.tariff].price} {TARIFFS[d.contract.tariff].unit}
            </dd>
            <dt>Wirksam seit</dt>
            <dd>{formatDateTimeDe(d.contract.effectiveFrom)}</dd>
            <dt>Nächste Abrechnung</dt>
            <dd>{d.nextBillingDate ? formatDateDe(d.nextBillingDate) : '–'}</dd>
            <dt>Bedingungen</dt>
            <dd>Version {d.contract.termsVersion}</dd>
            <dt>Steuer</dt>
            <dd>{d.software.taxNote}</dd>
          </dl>
          <p className="muted small" style={{ marginTop: 10 }}>
            Ein Tarifwechsel wird gesondert geplant (Bedingungen noch festzulegen). Beide Tarife gelten nie gleichzeitig.
          </p>
        </Card>
      ) : (
        <Card glow>
          <h2 className="card__title">Preismodell wählen</h2>
          <p className="muted">Zwei Alternativen – nicht kombinierbar. Das Werbebudget zahlst du direkt an Meta bzw. Google; es ist nicht Teil der OKUN-Gebühr.</p>
          <div className="grid grid--2" style={{ marginTop: 14 }}>
            {(['subscription', 'performance'] as const).map((t) => (
              <div key={t} className="tariff-card">
                <strong className="tariff-card__name">{TARIFFS[t].name}</strong>
                <span className="tariff-card__price">
                  {TARIFFS[t].price} <span className="muted">{TARIFFS[t].unit}</span>
                </span>
                <span className="muted">{TARIFFS[t].text}</span>
                {canManage ? (
                  <Button variant="primary" onClick={() => setChoose(t)}>
                    {TARIFFS[t].name} wählen
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
          {!canManage ? (
            <div style={{ marginTop: 12 }}>
              <Notice tone="info">Den Tarif buchen Inhaber:innen oder Admins.</Notice>
            </div>
          ) : null}
        </Card>
      )}

      <LeadDefinition settings={d.settings} />

      <Card>
        <div className="card__header">
          <h2 className="card__title">
            <ReceiptText size={20} aria-hidden /> Leadnachweise
          </h2>
          <div className="row">
            <label className="sr-only" htmlFor="period-key">
              Abrechnungsmonat
            </label>
            <input id="period-key" type="month" className="input" style={{ width: 'auto' }} value={periodKey} max={currentPeriodKey()} onChange={(e) => e.target.value && setPeriodKey(e.target.value)} />
          </div>
        </div>
        <div className="grid grid--4" style={{ marginBottom: 14 }}>
          <Stat label="Abrechenbar" value={d.leads.billable} />
          <Stat label="Ausgeschlossen" value={d.leads.excluded} />
          <Stat label="In Prüfung" value={d.leads.inReview} />
          <Stat label="Gutgeschrieben" value={d.leads.credited} />
        </div>
        <CostExplanation periodKey={periodKey} />
        <div className="row" style={{ margin: '12px 0' }}>
          <label className="sr-only" htmlFor="record-status">
            Status
          </label>
          <select id="record-status" className="select select--auto" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Alle Status</option>
            {Object.entries(BILLABLE_STATUS_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Eingang</th>
                <th scope="col">Lead</th>
                <th scope="col">Plattform</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Betrag
                </th>
              </tr>
            </thead>
            <tbody>
              {(records.data?.items ?? []).map((r) => (
                <tr key={r.id}>
                  <td className="small">{formatDateTimeDe(r.enteredAt)}</td>
                  <th scope="row">
                    <a href={`/leads?lead=${r.leadId}&includeTests=true`}>{`${r.firstName} ${r.lastName}`.trim() || 'Ohne Namen'}</a>
                  </th>
                  <td>{PLATFORM_LABEL[r.platform] ?? r.platform}</td>
                  <td>
                    <Badge tone={r.status === 'billable' ? 'success' : r.status === 'excluded' ? 'neutral' : 'warning'}>{BILLABLE_STATUS_LABEL[r.status]}</Badge>
                    {r.exclusionReason ? <span className="muted small" style={{ display: 'block' }}>{EXCLUSION_REASON_LABEL[r.exclusionReason]}</span> : null}
                  </td>
                  <td className="num">{formatCurrencyCents(r.priceCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {records.data && records.data.total === 0 ? <p className="muted">Keine Nachweise in diesem Monat.</p> : null}
      </Card>

      <div className="grid grid--2">
        <Card>
          <h2 className="card__title">
            <CreditCard size={20} aria-hidden /> Zahlungsmethode
          </h2>
          {d.paymentMethods.length === 0 ? <p className="muted">Noch keine Zahlungsmethode hinterlegt. Sie wird bei der Tarifbuchung sicher beim Zahlungsdienstleister erfasst.</p> : null}
          <ul className="list">
            {d.paymentMethods.map((m) => (
              <li key={m.id} className="list__item">
                <span style={{ flex: 1 }}>
                  {m.type === 'sepa_debit' ? 'SEPA-Lastschrift' : m.brand ?? 'Karte'} •••• {m.last4 ?? '–'}
                </span>
                {m.provider === 'sandbox' ? <SandboxBadge label="Test" /> : null}
                {m.isDefault ? <Badge tone="success">Standard</Badge> : null}
              </li>
            ))}
          </ul>
          <p className="muted small" style={{ marginTop: 8 }}>
            Kartendaten werden nie in OKUN Growth oder im KI-Chat gespeichert.
          </p>
        </Card>
        <Card>
          <h2 className="card__title">
            <FileText size={20} aria-hidden /> Rechnungen
          </h2>
          {d.invoices.length === 0 ? <p className="muted">Noch keine Rechnungen.</p> : null}
          <ul className="list">
            {d.invoices.map((i) => (
              <li key={i.id} className="list__item">
                <span style={{ flex: 1 }}>
                  {i.number ?? 'Entwurf'} · {formatDateDe(i.periodStart.slice(0, 10))} – {formatDateDe(i.periodEnd.slice(0, 10))}
                </span>
                <span className="num" title={i.grossCents === null ? 'Netto – Steuerdarstellung noch festzulegen' : 'Brutto'}>
                  {formatCurrencyCents(i.grossCents ?? i.netCents)}
                  {i.grossCents === null ? ' netto' : ''}
                </span>
                {i.provider === 'sandbox' ? <SandboxBadge label="Test" /> : INVOICE_STATUS[i.status] ? <Badge tone={INVOICE_STATUS[i.status]![1]}>{INVOICE_STATUS[i.status]![0]}</Badge> : null}
                {i.pdfUrl ? (
                  <a href={i.pdfUrl} target="_blank" rel="noopener noreferrer" className="small">
                    PDF
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <TariffModal tariff={choose} onClose={() => setChoose(null)} />
    </div>
  );
}

/** Rechnungsstatus beim Zahlungsanbieter (Stripe) */
const INVOICE_STATUS: Record<string, [string, 'success' | 'warning' | 'error' | 'neutral']> = {
  draft: ['Entwurf', 'neutral'],
  open: ['Offen', 'warning'],
  paid: ['Bezahlt', 'success'],
  void: ['Storniert', 'neutral'],
  uncollectible: ['Nicht eingezogen', 'error'],
  refunded: ['Erstattet', 'neutral'],
};

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="card" style={{ background: 'var(--surface-2)', padding: 14 }}>
      <span className="muted small">{label}</span>
      <strong className="num" style={{ display: 'block', fontSize: 24 }}>
        {value}
      </strong>
    </div>
  );
}

/** O10: Lead-Definition (S. 99–101) inkl. aktuell hinterlegter, noch freizugebender Parameter. */
function LeadDefinition({ settings }: { settings: BillingData['settings'] }) {
  return (
    <Card>
      <h2 className="card__title">Was ist ein abrechenbarer Lead?</h2>
      <div className="grid grid--2" style={{ marginTop: 10 }}>
        <div>
          <p>
            Eine reale Eintragung, die einer über OKUN Growth verwalteten Anzeige zugeordnet werden kann und vollständige, gültige Pflichtkontaktdaten enthält.
          </p>
          <p className="small" style={{ marginTop: 8 }}>
            Abrechenbar auch dann, wenn die Person nicht erreichbar ist, keinen Bedarf oder kein Budget hat, nicht zur Zielgruppe passt oder kein Termin bzw. Abschluss entsteht.
          </p>
        </div>
        <div>
          <strong className="small">Nicht abrechenbar:</strong>
          <ul className="small" style={{ paddingLeft: 18, marginTop: 4 }}>
            <li>Dubletten</li>
            <li>Unvollständige Pflichtkontaktdaten</li>
            <li>Nachweislich falsche Daten</li>
            <li>Spam, Bots und Testeinträge</li>
          </ul>
        </div>
      </div>
      {settings ? (
        <p className="muted small" style={{ marginTop: 10 }}>
          Hinterlegte Parameter (Regelstand {settings.rulesVersion}, noch nicht final freigegeben): Pflichtkontakt {settings.requiredContactFields.map((g) => g.map((f) => (f === 'email' ? 'E-Mail' : f === 'phone' ? 'Telefon' : f)).join(' + ')).join(' oder ')}
          {settings.requireName ? ', Name erforderlich' : ''}; Dublettenfenster {settings.duplicateWindowDays ? `${settings.duplicateWindowDays} Tage` : 'noch festzulegen'}; Reklamationsfrist {settings.disputeWindowDays ? `${settings.disputeWindowDays} Tage` : 'noch festzulegen'}.
        </p>
      ) : null}
    </Card>
  );
}

/** O11–O13: Vertragsübersicht und verbindliche Bestätigung; Zahlungsmethode beim Zahlungsdienstleister. */
function TariffModal({ tariff, onClose }: { tariff: 'subscription' | 'performance' | null; onClose: () => void }) {
  const navigate = useNavigate();
  const [accepted, setAccepted] = useState(false);
  const start = useActionMutation<{ tariff: string; acceptTerms: true; returnPath: string }, { url: string; sessionId: string; provider: string }>('billing.startTariffSelection', {
    successToast: false,
    onSuccess: (r) => {
      const u = new URL(r.data.url, window.location.origin);
      // Testmodus: interne Bestätigungsseite; Live: gehostete Seite des Zahlungsdienstleisters
      if (u.origin === window.location.origin) navigate(`${u.pathname}${u.search}`);
      else window.location.assign(r.data.url);
    },
  });
  if (!tariff) return null;
  const t = TARIFFS[tariff];
  return (
    <Modal
      open
      onClose={onClose}
      title={`${t.name} buchen`}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={start.isPending} disabled={!accepted} onClick={() => start.mutate({ tariff, acceptTerms: true, returnPath: '/settings/billing' })}>
            Weiter zur Zahlungsmethode
          </Button>
        </>
      }
    >
      <dl className="dl">
        <dt>Preis</dt>
        <dd>
          {t.price} {t.unit}
        </dd>
        <dt>Werbebudget</dt>
        <dd>separat, direkt bei Meta bzw. Google</dd>
        <dt>Steuer</dt>
        <dd>Darstellung noch festzulegen (offener Punkt)</dd>
        <dt>Laufzeit & Kündigung</dt>
        <dd>gemäß Tarifbedingungen (Entwurf, noch freizugeben)</dd>
        <dt>Abrechnungsbeginn</dt>
        <dd>{tariff === 'subscription' ? 'mit Aktivierung, monatlich' : 'ab dem ersten abrechenbaren Lead, monatliche Abrechnung'}</dd>
      </dl>
      <label className="check" style={{ marginTop: 14 }}>
        <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
        <span>Ich habe die Tarifbedingungen und Datenschutzinformationen gelesen und buche {t.name} verbindlich. Beide Tarife können nicht kombiniert werden.</span>
      </label>
      <p className="muted small" style={{ marginTop: 10 }}>
        Der Tarif wird erst aktiv, wenn der Zahlungsdienstleister die Zahlungsmethode bestätigt hat.
      </p>
    </Modal>
  );
}

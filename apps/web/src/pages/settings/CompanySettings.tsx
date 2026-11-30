/**
 * Unternehmensprofil (U01–U22, O17–O23): Stammdaten, Nutzenversprechen, Referenzen, Angebote und Zielgruppen.
 * KI-Vorschläge bleiben unbestätigt, bis sie bestätigt werden; Preise und Referenzen werden nie erfunden.
 */
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, History, Plus, Sparkles, Trash2 } from 'lucide-react';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, EmptyState, Field, Input, Modal, Notice, ProgressBar, Skeleton, Textarea } from '../../components/ui';
import { VersionHistoryPanel } from '../../components/VersionHistoryPanel';

interface Claim {
  id: string;
  title: string;
  text: string;
  confirmed: boolean;
}
export interface CompanyData {
  tenant: { name: string; timezone: string };
  profile: {
    legalName: string;
    legalForm: string;
    industry: string;
    website: string;
    location: string;
    sizeRange: string;
    contactEmail: string;
    contactPhone: string;
    responsiblePerson: string;
    description: string;
    usps: Claim[];
    references: Claim[];
    confirmedFields: string[];
    version: number;
  };
  status: { percent: number; checks: { key: string; label: string; done: boolean; required: boolean }[] };
}
interface Offer {
  id: string;
  name: string;
  description: string;
  priceText: string;
  conditions: string;
  targetAudienceText: string;
  status: 'draft' | 'active' | 'archived';
  source: string;
  version: number;
  activeCampaigns: number;
}
interface Persona {
  id: string;
  name: string;
  industry: string;
  companySize: string;
  role: string;
  region: string;
  needs: string;
  motivations: string;
  exclusions: string;
  status: 'draft' | 'confirmed' | 'archived';
  source: string;
}

const FIELDS: { key: keyof CompanyData['profile']; label: string; required?: boolean; multiline?: boolean }[] = [
  { key: 'legalName', label: 'Unternehmensname', required: true },
  { key: 'legalForm', label: 'Rechtsform' },
  { key: 'industry', label: 'Branche', required: true },
  { key: 'website', label: 'Website' },
  { key: 'location', label: 'Standort' },
  { key: 'sizeRange', label: 'Unternehmensgröße' },
  { key: 'contactEmail', label: 'Kontakt-E-Mail' },
  { key: 'contactPhone', label: 'Kontakttelefon' },
  { key: 'responsiblePerson', label: 'Ansprechperson' },
  { key: 'description', label: 'Beschreibung (Geschäftsmodell, Leistungen, Besonderheiten)', required: true, multiline: true },
];

const SUBS = [
  { key: '', label: 'Stammdaten' },
  { key: 'offers', label: 'Angebote' },
  { key: 'personas', label: 'Zielgruppen' },
] as const;

export default function CompanySettings() {
  const { '*': rest } = useParams();
  const sub = (rest ?? '').split('/')[0] ?? '';
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="segmented" role="group" aria-label="Bereiche des Unternehmensprofils">
        {SUBS.map((s) => (
          <Link key={s.key} to={`/settings/company${s.key ? `/${s.key}` : ''}`} className="segmented__item" aria-pressed={sub === s.key}>
            {s.label}
          </Link>
        ))}
      </div>
      {sub === 'offers' ? <OffersSection /> : sub === 'personas' ? <PersonasSection /> : <ProfileSection />}
    </div>
  );
}

export function ProfileSection() {
  const { role } = useSession();
  const canWrite = role !== 'viewer' && role !== 'sales';
  const q = useQuery({ queryKey: ['company'], queryFn: () => apiGet<CompanyData>('/api/company') });
  const [form, setForm] = useState<CompanyData['profile'] | null>(null);
  const save = useActionMutation('company.updateProfile', { invalidate: [['company'], ['onboarding'], ['company-overview']] });
  const [historyOpen, setHistoryOpen] = useState(false);
  useEffect(() => {
    if (q.data) setForm(q.data.profile);
  }, [q.data]);
  if (!q.data || !form) return <Skeleton height={400} />;
  const p = q.data.profile;
  const changed = FIELDS.filter((f) => form[f.key] !== p[f.key]).map((f) => f.key);
  const unconfirmed = FIELDS.filter((f) => String(p[f.key] ?? '').trim() && !p.confirmedFields.includes(f.key));
  const claimsChanged = JSON.stringify(form.usps) !== JSON.stringify(p.usps) || JSON.stringify(form.references) !== JSON.stringify(p.references);

  return (
    <div className="stack" style={{ gap: 16 }}>
      <VersionHistoryPanel
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title="Verlauf des Unternehmensprofils"
        queryKey={['company-history']}
        url="/api/company/history"
        restoreAction="company.restoreVersion"
        restoreInput={(version) => ({ version })}
        invalidate={[['company'], ['onboarding'], ['company-overview'], ['knowledge-conflicts']]}
        canWrite={canWrite}
      />
      <Card>
        <div className="row row--between" style={{ flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 300px' }}>
            <strong>Profil zu {q.data.status.percent} % vollständig (Pflichtangaben)</strong>
            <div style={{ marginTop: 8 }}>
              <ProgressBar value={q.data.status.percent} label="Profilvollständigkeit" />
            </div>
          </div>
          <button type="button" className="link-btn small" onClick={() => setHistoryOpen(true)} aria-label={`Version ${p.version} – Verlauf anzeigen`}>
            Version {p.version} · Verlauf
          </button>
        </div>
        {unconfirmed.length ? (
          <div style={{ marginTop: 12 }}>
            <Notice tone="warning" title="Unbestätigte Angaben">
              Diese Angaben stammen aus einem Vorschlag (z. B. Growth AI) und werden erst nach deiner Bestätigung verwendet: {unconfirmed.map((f) => f.label).join(', ')}.{' '}
              {canWrite ? (
                <Button size="sm" onClick={() => save.mutate({ confirmFields: unconfirmed.map((f) => f.key) })}>
                  Alle bestätigen
                </Button>
              ) : null}
            </Notice>
          </div>
        ) : null}
      </Card>

      <Card>
        <h2 className="card__title">Stammdaten</h2>
        <div className="grid grid--2" style={{ marginTop: 12 }}>
          {FIELDS.filter((f) => !f.multiline).map((f) => (
            <Field key={f.key} label={`${f.label}${f.required ? ' *' : ''}`} hint={String(p[f.key] ?? '').trim() && !p.confirmedFields.includes(f.key) ? 'Vorschlag – noch nicht bestätigt' : undefined}>
              {(fp) => <Input {...fp} value={String(form[f.key] ?? '')} readOnly={!canWrite} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />}
            </Field>
          ))}
        </div>
        {FIELDS.filter((f) => f.multiline).map((f) => (
          <div key={f.key} style={{ marginTop: 12 }}>
            <Field label={`${f.label}${f.required ? ' *' : ''}`}>{(fp) => <Textarea {...fp} rows={5} maxLength={4000} value={String(form[f.key] ?? '')} readOnly={!canWrite} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />}</Field>
          </div>
        ))}
      </Card>

      <ClaimsCard title="Nutzenversprechen (USPs)" hint="Nur belegbare Aussagen. Unbestätigte Aussagen werden in Creatives nicht verwendet." claims={form.usps} onChange={(usps) => setForm({ ...form, usps })} readOnly={!canWrite} />
      <ClaimsCard title="Referenzen" hint="Nur echte Referenzen mit Zustimmung der Kunden – keine erfundenen Namen oder Zahlen." claims={form.references} onChange={(references) => setForm({ ...form, references })} readOnly={!canWrite} />

      {canWrite ? (
        <div className="row save-bar">
          <Button
            variant="primary"
            loading={save.isPending}
            disabled={!changed.length && !claimsChanged}
            onClick={() =>
              save.mutate({
                ...Object.fromEntries(changed.map((k) => [k, form[k]])),
                ...(claimsChanged
                  ? {
                      usps: form.usps.filter((c) => c.title.trim() || c.text.trim()).map((c) => ({ ...c, id: c.id || undefined })),
                      references: form.references.filter((c) => c.title.trim() || c.text.trim()).map((c) => ({ ...c, id: c.id || undefined })),
                    }
                  : {}),
              })
            }
          >
            Änderungen speichern
          </Button>
          {changed.length || claimsChanged ? <span className="muted small">Ungespeicherte Änderungen</span> : null}
        </div>
      ) : null}
    </div>
  );
}

function ClaimsCard({ title, hint, claims, onChange, readOnly }: { title: string; hint: string; claims: Claim[]; onChange: (c: Claim[]) => void; readOnly: boolean }) {
  return (
    <Card>
      <h2 className="card__title">{title}</h2>
      <p className="muted small">{hint}</p>
      <div className="stack" style={{ marginTop: 10, gap: 10 }}>
        {claims.length === 0 ? <p className="muted">Noch keine Einträge.</p> : null}
        {claims.map((c, i) => (
          <div key={c.id || i} className="card" style={{ background: 'var(--surface-2)' }}>
            <div className="grid grid--2">
              <Field label="Titel">{(p) => <Input {...p} value={c.title} maxLength={120} readOnly={readOnly} onChange={(e) => onChange(claims.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />}</Field>
              <Field label="Aussage">{(p) => <Input {...p} value={c.text} maxLength={600} readOnly={readOnly} onChange={(e) => onChange(claims.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />}</Field>
            </div>
            <div className="row row--between" style={{ marginTop: 8 }}>
              <label className="check">
                <input type="checkbox" checked={c.confirmed} disabled={readOnly} onChange={(e) => onChange(claims.map((x, j) => (j === i ? { ...x, confirmed: e.target.checked } : x)))} />
                <span>Bestätigt und belegbar</span>
              </label>
              {!readOnly ? (
                <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => onChange(claims.filter((_, j) => j !== i))}>
                  Entfernen
                </Button>
              ) : null}
            </div>
          </div>
        ))}
        {!readOnly ? (
          <div>
            <Button size="sm" icon={<Plus size={14} />} onClick={() => onChange([...claims, { id: '', title: '', text: '', confirmed: false }])}>
              Eintrag hinzufügen
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- Angebote (U09–U14)

export function OffersSection() {
  const [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ['offers'], queryFn: () => apiGet<Offer[]>('/api/offers') });
  const [editing, setEditing] = useState<Partial<Offer> | null>(null);
  const [historyOf, setHistoryOf] = useState<Offer | null>(null);
  const selected = params.get('offer');
  useEffect(() => {
    if (selected && q.data) {
      const o = q.data.find((x) => x.id === selected);
      if (o) setEditing(o);
    }
  }, [selected, q.data]);
  const inv = { invalidate: [['offers'], ['onboarding'], ['company'], ['company-overview'], ['knowledge-conflicts'], ['knowledge'], ['knowledge-health']] };
  const create = useActionMutation('offer.create', { ...inv, onSuccess: () => setEditing(null) });
  const update = useActionMutation('offer.update', {
    ...inv,
    onSuccess: () => {
      setEditing(null);
      setParams({}, { replace: true });
    },
  });
  return (
    <Card>
      <div className="card__header">
        <h2 className="card__title">Angebote & Leistungen</h2>
        <Button variant="primary" icon={<Plus size={16} />} onClick={() => setEditing({ name: '', description: '', priceText: '', conditions: '', targetAudienceText: '' })}>
          Angebot anlegen
        </Button>
      </div>
      {q.isLoading ? <Skeleton height={140} /> : null}
      {q.data?.length === 0 ? <EmptyState title="Noch keine Angebote" text="Lege an, was du bewirbst – oder lass Growth AI Entwürfe aus dem Gespräch erstellen." /> : null}
      <div className="stack" style={{ gap: 10 }}>
        {(q.data ?? []).map((o) => (
          <div key={o.id} className="list__item card" style={{ background: 'var(--surface-2)' }}>
            <span style={{ flex: 1 }}>
              <strong>{o.name}</strong>
              <span className="muted small" style={{ display: 'block' }}>
                {o.description.slice(0, 160) || 'Ohne Beschreibung'}
              </span>
              <span className="small">{o.priceText ? `Preis: ${o.priceText}` : 'Kein Preis angegeben'} · Version {o.version} · {o.activeCampaigns} Kampagne(n)</span>
            </span>
            {o.status === 'draft' ? (
              <>
                <Badge tone="warning">{o.source === 'ai' ? 'KI-Entwurf' : 'Entwurf'}</Badge>
                <Button size="sm" icon={<CheckCircle2 size={14} />} loading={update.isPending} onClick={() => update.mutate({ offerId: o.id, status: 'active' })}>
                  Bestätigen
                </Button>
              </>
            ) : (
              <Badge tone="success">Aktiv</Badge>
            )}
            {o.version > 1 ? (
              <Button size="sm" variant="ghost" icon={<History size={14} />} onClick={() => setHistoryOf(o)}>
                Verlauf
              </Button>
            ) : null}
            <Button size="sm" onClick={() => setEditing(o)}>
              Bearbeiten
            </Button>
          </div>
        ))}
      </div>
      {historyOf ? (
        <VersionHistoryPanel
          open
          onClose={() => setHistoryOf(null)}
          title={`Verlauf: ${historyOf.name}`}
          queryKey={['offer-history', historyOf.id]}
          url={`/api/offers/${historyOf.id}/history`}
          restoreAction="offer.restoreVersion"
          restoreInput={(version) => ({ offerId: historyOf.id, version })}
          invalidate={inv.invalidate}
          canWrite
          notice={(d) => (d.campaignsUsingOffer ? `${d.campaignsUsingOffer} Kampagne(n) nutzen dieses Angebot. Sie behalten ihre festgelegte Angebotsversion, bis du sie in der Kampagne bewusst aktualisierst.` : null)}
        />
      ) : null}
      {editing ? (
        <Modal
          open
          wide
          onClose={() => {
            setEditing(null);
            setParams({}, { replace: true });
          }}
          title={editing.id ? 'Angebot bearbeiten' : 'Angebot anlegen'}
          footer={
            <>
              {editing.id && editing.status !== 'archived' ? (
                <Button variant="ghost" onClick={() => update.mutate({ offerId: editing.id, status: 'archived' })}>
                  Archivieren
                </Button>
              ) : null}
              <Button
                variant="primary"
                loading={create.isPending || update.isPending}
                disabled={(editing.name ?? '').trim().length < 2}
                onClick={() => {
                  const body = { name: editing.name, description: editing.description ?? '', priceText: editing.priceText ?? '', conditions: editing.conditions ?? '', targetAudienceText: editing.targetAudienceText ?? '' };
                  if (editing.id) update.mutate({ offerId: editing.id, ...body });
                  else create.mutate({ ...body, activate: true });
                }}
              >
                Speichern
              </Button>
            </>
          }
        >
          <div className="stack">
            {editing.activeCampaigns ? <Notice tone="info">Laufende Kampagnen behalten ihre bisherige Angebotsversion; Änderungen wirken nur auf neue Entwürfe.</Notice> : null}
            <Field label="Name">{(p) => <Input {...p} value={editing.name ?? ''} maxLength={160} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />}</Field>
            <Field label="Beschreibung">{(p) => <Textarea {...p} rows={4} value={editing.description ?? ''} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />}</Field>
            <div className="grid grid--2">
              <Field label="Preis / Konditionen" hint="Nur tatsächlich kommunizierte Preise.">
                {(p) => <Input {...p} value={editing.priceText ?? ''} maxLength={300} onChange={(e) => setEditing({ ...editing, priceText: e.target.value })} />}
              </Field>
              <Field label="Bedingungen">{(p) => <Input {...p} value={editing.conditions ?? ''} maxLength={1000} onChange={(e) => setEditing({ ...editing, conditions: e.target.value })} />}</Field>
            </div>
            <Field label="Für wen ist das Angebot?">{(p) => <Textarea {...p} rows={2} value={editing.targetAudienceText ?? ''} onChange={(e) => setEditing({ ...editing, targetAudienceText: e.target.value })} />}</Field>
          </div>
        </Modal>
      ) : null}
    </Card>
  );
}

// ---------------------------------------------------------------- Zielgruppen (U15–U18)

export function PersonasSection() {
  const q = useQuery({ queryKey: ['personas'], queryFn: () => apiGet<Persona[]>('/api/personas') });
  const [editing, setEditing] = useState<Partial<Persona> | null>(null);
  const inv = { invalidate: [['personas'], ['onboarding'], ['company'], ['company-overview']] };
  const create = useActionMutation('persona.create', { ...inv, onSuccess: () => setEditing(null) });
  const update = useActionMutation('persona.update', { ...inv, onSuccess: () => setEditing(null) });
  const F: { key: keyof Persona; label: string; multiline?: boolean }[] = [
    { key: 'name', label: 'Bezeichnung' },
    { key: 'role', label: 'Rolle / Entscheider' },
    { key: 'industry', label: 'Branche' },
    { key: 'companySize', label: 'Unternehmensgröße' },
    { key: 'region', label: 'Region' },
    { key: 'needs', label: 'Probleme & Bedarf', multiline: true },
    { key: 'motivations', label: 'Kaufmotive', multiline: true },
    { key: 'exclusions', label: 'Ausschlüsse', multiline: true },
  ];
  return (
    <Card>
      <div className="card__header">
        <h2 className="card__title">Zielgruppen</h2>
        <Button variant="primary" icon={<Plus size={16} />} onClick={() => setEditing({ name: '' })}>
          Zielgruppe anlegen
        </Button>
      </div>
      <p className="muted small">Strategische Wunschkunden – das technische Targeting je Plattform wird daraus abgeleitet.</p>
      {q.data?.length === 0 ? <EmptyState icon={<Sparkles size={24} />} title="Noch keine Zielgruppen" /> : null}
      <div className="grid grid--2" style={{ marginTop: 10 }}>
        {(q.data ?? []).map((p) => (
          <div key={p.id} className="card" style={{ background: 'var(--surface-2)' }}>
            <div className="row row--between">
              <strong>{p.name}</strong>
              {p.status === 'draft' ? <Badge tone="warning">Vorschlag</Badge> : <Badge tone="success">Bestätigt</Badge>}
            </div>
            <p className="small" style={{ marginTop: 6 }}>
              {[p.role, p.industry, p.companySize, p.region].filter(Boolean).join(' · ') || '–'}
            </p>
            {p.needs ? <p className="muted small">{p.needs.slice(0, 160)}</p> : null}
            <div className="row" style={{ marginTop: 10 }}>
              {p.status === 'draft' ? (
                <Button size="sm" icon={<CheckCircle2 size={14} />} onClick={() => update.mutate({ personaId: p.id, status: 'confirmed' })}>
                  Bestätigen
                </Button>
              ) : null}
              <Button size="sm" onClick={() => setEditing(p)}>
                Bearbeiten
              </Button>
            </div>
          </div>
        ))}
      </div>
      {editing ? (
        <Modal
          open
          wide
          onClose={() => setEditing(null)}
          title={editing.id ? 'Zielgruppe bearbeiten' : 'Zielgruppe anlegen'}
          footer={
            <>
              {editing.id ? (
                <Button variant="ghost" onClick={() => update.mutate({ personaId: editing.id, status: 'archived' })}>
                  Archivieren
                </Button>
              ) : null}
              <Button
                variant="primary"
                loading={create.isPending || update.isPending}
                disabled={(editing.name ?? '').trim().length < 2}
                onClick={() => {
                  const body = Object.fromEntries(F.map((f) => [f.key, (editing[f.key] as string | undefined) ?? '']));
                  if (editing.id) update.mutate({ personaId: editing.id, ...body });
                  else create.mutate(body);
                }}
              >
                Speichern
              </Button>
            </>
          }
        >
          <div className="grid grid--2">
            {F.map((f) =>
              f.multiline ? (
                <Field key={f.key} label={f.label}>
                  {(p) => <Textarea {...p} rows={3} value={(editing[f.key] as string) ?? ''} onChange={(e) => setEditing({ ...editing, [f.key]: e.target.value })} />}
                </Field>
              ) : (
                <Field key={f.key} label={f.label}>
                  {(p) => <Input {...p} value={(editing[f.key] as string) ?? ''} onChange={(e) => setEditing({ ...editing, [f.key]: e.target.value })} />}
                </Field>
              ),
            )}
          </div>
        </Modal>
      ) : null}
    </Card>
  );
}

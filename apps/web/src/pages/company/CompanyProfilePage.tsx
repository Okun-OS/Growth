/**
 * Unternehmensprofil & Wissensbasis (Referenz 10, U01–U40): erreichbar über das Profilmenü (D06), keine weitere
 * Hauptnavigation. Kopfzeile mit echten Kennzahlen, Bereiche als Unternavigation, Übersicht mit Profil-Assistent,
 * Einrichtungsfortschritt, Schnell-Import, Profil, USPs, Angeboten, Wissenskategorien und KI-Profilen.
 */
import { lazy, Suspense, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Building2,
  Check,
  ChevronRight,
  CircleDashed,
  ExternalLink,
  FileText,
  Folder,
  Globe,
  Layers,
  Link2,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Target,
  Upload,
  Users,
  TrendingUp,
} from 'lucide-react';
import { AI_PROFILE_ROLE_HINT, formatDateDe } from '@okun/shared';
import { apiGet } from '../../app/api';
import { Badge, Button, Card, Notice, ProgressBar, Skeleton } from '../../components/ui';
import { GrowthAiInput } from '../../components/GrowthAiInput';
import { startConversation } from '../ai/startConversation';
import type { CompanyData } from '../settings/CompanySettings';
import { DocumentImportModal, ExistingContentModal, WebsiteImportModal } from './ImportDialogs';
import { KnowledgePreviewModal } from './KnowledgePreview';
import { KnowledgeSection, useCanEditProfile } from './KnowledgeSection';
import { AiProfilesSection, ROLE_ICON } from './AiProfilesSection';
import type { CompanyOverview } from './types';

const ProfileSection = lazy(() => import('../settings/CompanySettings').then((m) => ({ default: m.ProfileSection })));
const OffersSection = lazy(() => import('../settings/CompanySettings').then((m) => ({ default: m.OffersSection })));
const PersonasSection = lazy(() => import('../settings/CompanySettings').then((m) => ({ default: m.PersonasSection })));
const BrandSettings = lazy(() => import('../settings/BrandSettings'));

const TABS = [
  { key: '', label: 'Unternehmensprofil', icon: Building2 },
  { key: 'offers', label: 'Angebote & Leistungen', icon: Layers },
  { key: 'personas', label: 'Zielgruppen & Personas', icon: Target },
  { key: 'brand', label: 'Marke & Branding', icon: Palette },
  { key: 'knowledge', label: 'Wissensbasis', icon: BookOpen },
  { key: 'ai-profiles', label: 'KI-Profile & Tonalität', icon: Sparkles },
  { key: 'integrations', label: 'Integrationen', icon: Link2 },
] as const;

export default function CompanyProfilePage() {
  const { tab = '' } = useParams();
  const [preview, setPreview] = useState(false);
  const canEdit = useCanEditProfile();
  const overview = useQuery({ queryKey: ['company-overview'], queryFn: () => apiGet<CompanyOverview>('/api/company/overview') });
  if (tab === 'integrations') return <Navigate to="/settings/integrations" replace />;
  const known = tab === 'edit' || TABS.some((t) => t.key === tab);
  if (!known) return <Navigate to="/settings/company" replace />;
  const o = overview.data;
  return (
    <div className="page cp">
      <nav className="breadcrumb small" aria-label="Brotkrumen">
        <Link to="/settings/account">
          <ArrowLeft size={14} aria-hidden /> Einstellungen
        </Link>
        <ChevronRight size={14} aria-hidden />
        <span aria-current="page">Unternehmensprofil & Wissensbasis</span>
      </nav>
      <div className="page-header cp-header">
        <div className="page-header__main">
          <span className="icon-tile">
            <Building2 size={30} aria-hidden />
          </span>
          <div className="page-header__title">
            <h1>Unternehmensprofil & Wissensbasis</h1>
            <p>Zentrale Informationen für deine gesamte KI-Automatisierung.</p>
          </div>
        </div>
        <section className="card cp-kpis" aria-label="Kennzahlen des Unternehmensprofils">
          {!o ? (
            <Skeleton height={48} />
          ) : (
            <>
              <div className="cp-kpi" title="Anteil bestätigter Pflichtangaben (Unternehmensdaten, Angebote)">
                {o.status.percent === 100 ? <ShieldCheck size={26} aria-hidden className="cp-kpi__icon cp-kpi__icon--ok" /> : <CircleDashed size={26} aria-hidden className="cp-kpi__icon" />}
                <span className="cp-kpi__value num">{o.status.percent} %</span>
                <span className="cp-kpi__label">Profil-Status</span>
              </div>
              <div className="cp-kpi" title="Hochgeladene Dokumente (nicht archiviert)">
                <Layers size={26} aria-hidden className="cp-kpi__icon" />
                <span className="cp-kpi__value num">{o.counts.documents}</span>
                <span className="cp-kpi__label">Dokumente</span>
              </div>
              <div className="cp-kpi" title={`${o.counts.confirmedEntries} davon bestätigt und für die KI nutzbar`}>
                <BookOpen size={26} aria-hidden className="cp-kpi__icon" />
                <span className="cp-kpi__value num">{o.counts.entries}</span>
                <span className="cp-kpi__label">Wissenseinträge</span>
              </div>
              <div className="cp-kpi" title="Aktive KI-Profile (Strategie, Creatives, Setter)">
                <Sparkles size={26} aria-hidden className="cp-kpi__icon" />
                <span className="cp-kpi__value num">{o.counts.activeProfiles}</span>
                <span className="cp-kpi__label">KI-Profile</span>
              </div>
              {canEdit ? (
                <Button variant="primary" pill className="cp-kpis__btn" onClick={() => setPreview(true)}>
                  Vorschau (KI-Wissen) <ChevronRight size={16} aria-hidden />
                </Button>
              ) : null}
            </>
          )}
        </section>
      </div>
      <nav className="cp-tabs" aria-label="Bereiche des Unternehmensprofils">
        {TABS.map((t) => {
          const Icon = t.icon;
          const current = tab === t.key || (tab === 'edit' && t.key === '');
          return (
            <Link key={t.key} to={t.key === 'integrations' ? '/settings/integrations' : `/settings/company${t.key ? `/${t.key}` : ''}`} className="cp-tab" aria-current={current ? 'page' : undefined}>
              <Icon size={20} aria-hidden /> {t.label}
            </Link>
          );
        })}
      </nav>
      <Suspense fallback={<Skeleton height={420} />}>
        {tab === '' ? (
          <Overview o={o} />
        ) : tab === 'edit' ? (
          <div className="stack" style={{ gap: 12 }}>
            <Link to="/settings/company" className="small">
              <ArrowLeft size={14} aria-hidden /> Zurück zur Übersicht
            </Link>
            <ProfileSection />
          </div>
        ) : tab === 'offers' ? (
          <OffersSection />
        ) : tab === 'personas' ? (
          <PersonasSection />
        ) : tab === 'brand' ? (
          <BrandSettings />
        ) : tab === 'knowledge' ? (
          <KnowledgeSection overview={o} />
        ) : (
          <AiProfilesSection />
        )}
      </Suspense>
      <KnowledgePreviewModal open={preview} onClose={() => setPreview(false)} />
    </div>
  );
}

interface BrandData {
  logoAssetIds: string[];
}

const PROFILE_KEYS = ['legalName', 'legalForm', 'industry', 'website', 'location', 'sizeRange', 'contactEmail', 'contactPhone', 'responsiblePerson', 'description'];

/** Kurzbeschreibung eines KI-Profils: erster Satz der Anweisungen, sonst Stil. */
function profileSummary(instructions: string, style: string): string {
  const first = instructions.split(/(?<=[.!?])\s/)[0]?.trim() ?? '';
  return (first || style).replace(/[.!?]$/, '');
}

function Overview({ o }: { o: CompanyOverview | undefined }) {
  const navigate = useNavigate();
  const canEdit = useCanEditProfile();
  const company = useQuery({ queryKey: ['company'], queryFn: () => apiGet<CompanyData>('/api/company') });
  const brand = useQuery({ queryKey: ['brand'], queryFn: () => apiGet<BrandData>('/api/brand') });
  const [modal, setModal] = useState<'website' | 'document' | 'existing' | null>(null);
  const [sending, setSending] = useState(false);
  const ask = async (text: string, attachments?: { assetId: string; name: string; mimeType: string }[], transcribed?: boolean) => {
    setSending(true);
    try {
      const id = await startConversation({ contextType: 'profile', focus: 'profile', message: text, attachments, transcribed });
      navigate(`/ai/${id}`);
    } finally {
      setSending(false);
    }
  };
  if (!o || !company.data) return <Skeleton height={520} />;
  const p = company.data.profile;
  const logo = brand.data?.logoAssetIds[0];
  const usps = p.usps.slice(0, 3);
  const warnings = o.health.items.filter((i) => i.level === 'warning');
  return (
    <>
      <div className="cp-grid">
        {/* Linke Spalte */}
        <div className="stack cp-col" style={{ gap: 16 }}>
          <Card glow className="cp-assistant">
            <h2 className="cp-card-title">
              <Sparkles size={22} aria-hidden className="cp-accent" /> Growth AI – Profil-Assistent
            </h2>
            <p className="small">Ich helfe dir, dein Unternehmensprofil schnell und vollständig einzurichten. Erzähl einfach, was dein Unternehmen macht – ich lege Entwürfe an, die du prüfst und bestätigst.</p>
            {canEdit ? (
              <>
                <Button variant="primary" block icon={<Sparkles size={16} />} loading={sending} onClick={() => void ask('Hilf mir, mein Unternehmensprofil vollständig einzurichten. Frag nur nach dem, was noch fehlt.')}>
                  Profil mit KI erstellen
                </Button>
                <GrowthAiInput draftKey="company-profile" compact busy={sending} placeholder="Erzähl kurz von deinem Unternehmen …" onSend={(text, att, tr) => void ask(text, att, tr)} />
              </>
            ) : null}
          </Card>
          <Card>
            <div className="row row--between">
              <h2 className="cp-card-title">Einrichtungsfortschritt</h2>
              <strong className="num">{o.status.percent} %</strong>
            </div>
            <ProgressBar value={o.status.percent} label="Einrichtungsfortschritt (Pflichtangaben)" tone={o.status.percent === 100 ? 'success' : undefined} />
            <ul className="cp-checklist">
              {o.status.checks.map((c) => (
                <li key={c.key} className={c.done ? 'is-done' : ''}>
                  {c.done ? <Check size={14} aria-hidden className="cp-check" /> : <CircleDashed size={14} aria-hidden className="cp-check cp-check--open" />}
                  <span>{c.label}</span>
                  {!c.required ? <span className="muted small">optional</span> : null}
                </li>
              ))}
            </ul>
            {o.status.missing.length ? (
              <p className="muted small" style={{ margin: '8px 0 0' }}>
                Fehlt noch: {o.status.missing.map((m) => m.label).join(', ')}
              </p>
            ) : null}
          </Card>
          <Card>
            <h2 className="cp-card-title">
              <Upload size={20} aria-hidden className="cp-accent" /> Schnell-Import
            </h2>
            <div className="cp-quick">
              <button type="button" className="cp-quick__item" disabled={!canEdit} onClick={() => setModal('website')}>
                <Globe size={18} aria-hidden /> Website analysieren <ArrowRight size={16} aria-hidden />
              </button>
              <button type="button" className="cp-quick__item" disabled={!canEdit} onClick={() => setModal('document')}>
                <FileText size={18} aria-hidden /> Dokumente hochladen <ArrowRight size={16} aria-hidden />
              </button>
              <button type="button" className="cp-quick__item" disabled={!canEdit} onClick={() => setModal('existing')}>
                <Layers size={18} aria-hidden /> Bestehende Inhalte übernehmen <ArrowRight size={16} aria-hidden />
              </button>
            </div>
          </Card>
        </div>

        {/* Mittlere Spalte */}
        <div className="stack cp-col" style={{ gap: 16 }}>
          <Card>
            <div className="row row--between">
              <h2 className="cp-card-title">
                <Pencil size={20} aria-hidden className="cp-accent" /> Unternehmensprofil
              </h2>
              {canEdit ? (
                <Link className="btn btn--sm btn--outline" to="/settings/company/edit">
                  <Pencil size={14} aria-hidden /> Bearbeiten
                </Link>
              ) : null}
            </div>
            <div className="cp-company">
              <div className="cp-logo">{logo ? <img src={`/api/assets/${logo}`} alt={`Logo ${p.legalName}`} /> : <span aria-hidden>{(p.legalName || '?').slice(0, 2).toUpperCase()}</span>}</div>
              <dl className="cp-facts">
                <dt>Unternehmen</dt>
                <dd>
                  {p.legalName || '–'}
                  {p.legalForm ? ` ${p.legalForm}` : ''}
                </dd>
                <dt>Branche</dt>
                <dd>{p.industry || <span className="muted">fehlt</span>}</dd>
                <dt>Größe</dt>
                <dd>{p.sizeRange || <span className="muted">–</span>}</dd>
                <dt>Standort</dt>
                <dd>{p.location || <span className="muted">–</span>}</dd>
                <dt>Website</dt>
                <dd>
                  {p.website ? (
                    <a href={p.website.startsWith('http') ? p.website : `https://${p.website}`} target="_blank" rel="noopener noreferrer">
                      {p.website.replace(/^https?:\/\//, '')} <ExternalLink size={12} aria-hidden />
                    </a>
                  ) : (
                    <span className="muted">–</span>
                  )}
                </dd>
              </dl>
            </div>
            {PROFILE_KEYS.some((f) => String((p as unknown as Record<string, string>)[f] ?? '').trim() && !p.confirmedFields.includes(f)) ? (
              <p className="small text-warning" style={{ margin: '8px 0 0' }}>
                Einige Angaben sind noch nicht bestätigt und werden erst danach von der KI genutzt. <Link to="/settings/company/edit">Jetzt prüfen</Link>
              </p>
            ) : null}
          </Card>
          <Card>
            <div className="row row--between">
              <h2 className="cp-card-title">Unternehmensbeschreibung</h2>
              {canEdit ? (
                <Link to="/settings/company/edit" className="icon-btn" aria-label="Beschreibung bearbeiten">
                  <Pencil size={16} />
                </Link>
              ) : null}
            </div>
            <p className="small" style={{ margin: 0 }}>
              {p.description || <span className="muted">Noch keine Beschreibung. Erzähl Growth AI, was dein Unternehmen macht, oder analysiere deine Website.</span>}
            </p>
          </Card>
          <Card>
            <h2 className="cp-card-title">Wichtigste Vorteile & Alleinstellungsmerkmale</h2>
            {usps.length ? (
              <div className="cp-usps">
                {usps.map((u) => (
                  <div key={u.id} className="cp-usp">
                    <strong>{u.title || '–'}</strong>
                    <span className="small muted">{u.text}</span>
                    {!u.confirmed ? <Badge tone="warning">unbestätigt</Badge> : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted small" style={{ margin: 0 }}>
                Noch keine Nutzenversprechen. Nur belegbare Aussagen – sie werden in Creatives erst nach Bestätigung genutzt. <Link to="/settings/company/edit">Hinzufügen</Link>
              </p>
            )}
          </Card>
          <Card>
            <div className="row row--between">
              <h2 className="cp-card-title">Angebotsübersicht</h2>
              <Link to="/settings/company/offers" className="small">
                Alle anzeigen <ChevronRight size={14} aria-hidden />
              </Link>
            </div>
            {o.offers.length ? (
              <div className="cp-offers">
                {o.offers.slice(0, 4).map((x) => (
                  <Link key={x.id} to={`/settings/company/offers?offer=${x.id}`} className="cp-offer">
                    <span className="row row--between" style={{ gap: 8 }}>
                      <strong>{x.name}</strong>
                      <Badge tone={x.status === 'active' ? 'success' : 'neutral'}>{x.status === 'active' ? 'Aktiv' : 'Entwurf'}</Badge>
                    </span>
                    <span className="small muted">{x.description ? (x.description.length > 110 ? `${x.description.slice(0, 110)} …` : x.description) : 'Ohne Beschreibung'}</span>
                    <span className="small">{x.priceText || <span className="muted">Kein Preis hinterlegt</span>}</span>
                  </Link>
                ))}
              </div>
            ) : (
              <p className="muted small" style={{ margin: 0 }}>
                Noch keine Angebote. <Link to="/settings/company/offers">Angebot anlegen</Link>
              </p>
            )}
          </Card>
        </div>

        {/* Rechte Spalte */}
        <div className="stack cp-col" style={{ gap: 16 }}>
          <Card>
            <div className="row row--between" style={{ alignItems: 'flex-start' }}>
              <div>
                <h2 className="cp-card-title">
                  <BookOpen size={20} aria-hidden className="cp-accent" /> Wissensbasis
                </h2>
                <p className="muted small" style={{ margin: 0 }}>
                  Alle relevanten Informationen für deine KI – zentral an einem Ort.
                </p>
              </div>
              {canEdit ? (
                <Link className="btn btn--sm btn--outline" to="/settings/company/knowledge">
                  <Plus size={14} aria-hidden /> Wissen hinzufügen
                </Link>
              ) : null}
            </div>
            <ul className="cp-folders">
              {o.categories.map((c) => (
                <li key={c.id}>
                  <Link to={`/settings/company/knowledge?category=${c.id}`}>
                    <Folder size={18} aria-hidden className="cp-accent" />
                    <span>{c.name}</span>
                    {c.review ? (
                      <span className="cp-pill cp-pill--review" title={`${c.review} zu prüfen`}>
                        {c.review} offen
                      </span>
                    ) : null}
                    <span className="cp-pill" title={`${c.confirmed} bestätigt`}>
                      {c.total}
                    </span>
                    <ChevronRight size={16} aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
            {warnings.length ? (
              <div className="stack" style={{ gap: 6, marginTop: 10 }}>
                {warnings.map((w) => (
                  <Link key={w.key} to={w.linkPath} className="cp-warning small">
                    <RefreshCw size={14} aria-hidden /> {w.title}
                  </Link>
                ))}
              </div>
            ) : null}
          </Card>
          <LearningsCard />
          <Card>
            <div className="row row--between" style={{ alignItems: 'flex-start' }}>
              <div>
                <h2 className="cp-card-title">
                  <Sparkles size={20} aria-hidden className="cp-accent" /> KI-Profile & Tonalität
                </h2>
                <p className="muted small" style={{ margin: 0 }}>
                  Lege fest, wie deine KI in verschiedenen Bereichen kommuniziert.
                </p>
              </div>
              <Link className="btn btn--sm btn--outline" to="/settings/company/ai-profiles">
                <Pencil size={14} aria-hidden /> Bearbeiten
              </Link>
            </div>
            <ul className="cp-profiles">
              {o.profiles.map((x) => {
                const Icon = ROLE_ICON[x.role];
                return (
                  <li key={x.role}>
                    <Link to={`/settings/company/ai-profiles?role=${x.role}`}>
                      <Icon size={22} aria-hidden className="cp-accent" />
                      <span className="cp-profiles__text">
                        <strong>{x.name}</strong>
                        <span className="small muted">{profileSummary(x.instructions, x.tone.style) || AI_PROFILE_ROLE_HINT[x.role]}</span>
                      </span>
                      {x.status === 'active' ? <Badge tone="success">Aktiv</Badge> : <Badge tone="neutral">Inaktiv</Badge>}
                      {x.hasDraft ? <Badge tone="warning">Entwurf</Badge> : null}
                      <ChevronRight size={16} aria-hidden />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Card>
          {!o.importInfo.malwareScan ? null : (
            <p className="muted small">
              <ShieldCheck size={12} aria-hidden /> Hochgeladene Dokumente werden auf Schadsoftware geprüft.
            </p>
          )}
        </div>
      </div>

      <section className="card cp-strip" aria-label="Nutzen der Wissensbasis">
        <span className="cp-strip__item">
          <ShieldCheck size={22} aria-hidden /> Zentrale Wissensbasis für alle KI-Bereiche
        </span>
        <span className="cp-strip__item">
          <Layers size={22} aria-hidden /> Bessere Ergebnisse in Marketing, Vertrieb & Service
        </span>
        <span className="cp-strip__item">
          <Users size={22} aria-hidden /> Einheitliche Markenkommunikation
        </span>
        <span className="cp-strip__item">
          <RefreshCw size={22} aria-hidden /> Kontinuierliche Aktualisierung mit Freigabe
        </span>
        <span className="cp-strip__item">
          <Building2 size={22} aria-hidden /> Mandantengetrennt gespeichert
        </span>
        {canEdit ? (
          <Button variant="primary" pill icon={<Sparkles size={16} />} loading={sending} onClick={() => void ask('Prüfe mein Unternehmensprofil und meine Wissensbasis auf Lücken, veraltete Inhalte und Widersprüche und schlage konkrete Verbesserungen vor.')}>
            Mit Growth AI optimieren <ArrowRight size={16} aria-hidden />
          </Button>
        ) : null}
      </section>
      {o.health.items.length === 0 && o.status.percent === 100 ? null : (
        <Notice tone="info">
          Nur bestätigtes, gültiges Wissen wird von der KI genutzt. Vorschläge aus Website, Dokumenten und Growth AI bleiben Entwürfe, bis du sie bestätigst.
        </Notice>
      )}
      <WebsiteImportModal open={modal === 'website'} onClose={() => setModal(null)} defaultUrl={p.website} />
      <DocumentImportModal open={modal === 'document'} onClose={() => setModal(null)} available={o.importInfo.documentImportAvailable} scanned={o.importInfo.malwareScan} />
      <ExistingContentModal open={modal === 'existing'} onClose={() => setModal(null)} />
    </>
  );
}

interface Learning {
  id: string;
  dimension: 'creative' | 'audience' | 'platform' | 'conversion_path' | 'form' | 'landing_page' | 'setter';
  observation: string;
  metric: string;
  sampleSize: number;
  periodStart: string;
  periodEnd: string;
  dataQuality: 'high' | 'medium' | 'low';
  campaignId: string | null;
  campaignName: string | null;
}

const DIMENSION_LABEL: Record<Learning['dimension'], string> = { creative: 'Creative', audience: 'Zielgruppe', platform: 'Plattform', conversion_path: 'Conversion-Weg', form: 'Formular', landing_page: 'Landingpage', setter: 'WhatsApp-Setter' };
const QUALITY: Record<Learning['dataQuality'], [string, 'success' | 'warning' | 'neutral']> = { high: ['hohe Datenqualität', 'success'], medium: ['mittlere Datenqualität', 'warning'], low: ['geringe Datenbasis', 'neutral'] };

/** U35: Ergebnisse umgesetzter Empfehlungen – mit Stichprobe, Zeitraum und Datenqualität, keine allgemeinen Regeln. */
function LearningsCard() {
  const q = useQuery({ queryKey: ['company-learnings'], queryFn: () => apiGet<Learning[]>('/api/company/learnings') });
  const items = q.data ?? [];
  return (
    <Card>
      <h2 className="cp-card-title">
        <TrendingUp size={20} aria-hidden className="cp-accent" /> Marketingerfahrungen
      </h2>
      <p className="muted small" style={{ margin: '0 0 8px' }}>
        Was umgesetzte Empfehlungen in deinen Kampagnen bewirkt haben – kontextabhängig, nicht als allgemeine Regel.
      </p>
      {q.isLoading ? <Skeleton height={80} /> : null}
      {!q.isLoading && !items.length ? (
        <p className="muted small" style={{ margin: 0 }}>
          Noch keine Erfahrungen. Sie entstehen automatisch, wenn eine umgesetzte Empfehlung nach sieben Tagen mit echten Daten ausgewertet wurde.
        </p>
      ) : null}
      {items.length ? (
        <ul className="cp-learnings">
          {items.slice(0, 5).map((l) => {
            const [qLabel, tone] = QUALITY[l.dataQuality];
            return (
              <li key={l.id}>
                <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <Badge tone="info">{DIMENSION_LABEL[l.dimension]}</Badge>
                  <Badge tone={tone}>{qLabel}</Badge>
                </span>
                <span>{l.observation}</span>
                <span className="muted small">
                  {l.metric} · Stichprobe {l.sampleSize.toLocaleString('de-DE')} Leads · {formatDateDe(l.periodStart.slice(0, 10))} – {formatDateDe(l.periodEnd.slice(0, 10))}
                  {l.campaignId && l.campaignName ? (
                    <>
                      {' · '}
                      <Link to={`/campaigns/${l.campaignId}`}>{l.campaignName}</Link>
                    </>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Card>
  );
}

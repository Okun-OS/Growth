/**
 * Kampagnen-Workspace (C01–C15): Kopfbereich mit Status, Zeitraum, Growth AI, Menü und Plattformen,
 * lokale horizontale Navigation (URL enthält Kampagnen-ID und Unterbereich; Hauptnavigation bleibt sichtbar).
 */
import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useNavigate, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  CheckCircle2,
  Copy,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { CAMPAIGN_STATUS_LABEL, PLATFORM_STATUS_LABEL, formatDateTimeDe, type Platform } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation, usePeriod } from '../../app/hooks';
import { Badge, Button, ErrorState, Field, Input, Modal, Notice, Panel, SandboxBadge, Skeleton, Textarea, usePopover } from '../../components/ui';
import { PeriodSelect } from '../../components/PeriodSelect';
import { startConversation } from '../ai/startConversation';
import { lastListUrl } from '../../app/nav-memory';
import { TABS, type TabKey, type WorkspaceData, PLATFORM_NAME } from './workspace/types';
import { PerformanceTab } from './workspace/PerformanceTab';
import { StrategyTab } from './workspace/StrategyTab';
import { AutomationTab } from './workspace/AutomationTab';
import { SettingsTab } from './workspace/SettingsTab';
import { CampaignLeadsTab } from './workspace/LeadsTab';
import { CreativesTab } from './workspace/CreativesTab';
import { AdsTab } from './workspace/AdsTab';

export default function CampaignWorkspacePage() {
  const { id, tab: tabParam } = useParams();
  const tab: TabKey = (TABS.find((t) => t.key === tabParam)?.key ?? 'performance') as TabKey;
  const period = usePeriod();
  const q = useQuery({
    queryKey: ['campaign', id, period.query],
    queryFn: () => apiGet<WorkspaceData>(`/api/campaigns/${id}`, period.query),
    placeholderData: (prev) => prev,
  });
  const d = q.data;

  if (q.isLoading) {
    return (
      <div className="page">
        <Skeleton height={110} />
        <div style={{ height: 16 }} />
        <Skeleton height={60} />
        <div style={{ height: 16 }} />
        <Skeleton height={320} />
      </div>
    );
  }
  if (q.isError || !d) {
    return (
      <div className="page">
        <ErrorState message="Die Kampagne konnte nicht geladen werden. Sie existiert nicht oder gehört nicht zu deinem Unternehmen." onRetry={() => void q.refetch()} />
      </div>
    );
  }

  const search = new URLSearchParams(window.location.search);
  const qs = search.toString() ? `?${search.toString()}` : '';
  return (
    <div className="page">
      <WorkspaceHeader d={d} period={period} />
      <nav className="subnav" aria-label="Bereiche der Kampagne">
        {TABS.map((t) => (
          <NavLink key={t.key} to={`/campaigns/${d.campaign.id}${t.key === 'performance' ? '' : `/${t.key}`}${qs}`} end className="subnav__item" aria-current={tab === t.key ? 'page' : undefined}>
            {t.label}
          </NavLink>
        ))}
      </nav>
      {d.campaign.status === 'draft' ? (
        <div style={{ marginBottom: 16 }}>
          <Notice tone="info" title="Entwurf – noch nicht veröffentlicht">
            Kennzahlen entstehen erst nach dem Start. <Link to={`/campaigns/${d.campaign.id}/setup`}>Im Assistenten weiter bearbeiten</Link> ({d.evaluation.progressPercent} % vollständig).
          </Notice>
        </div>
      ) : null}
      {tab === 'performance' ? <PerformanceTab d={d} period={period} /> : null}
      {tab === 'strategy' ? <StrategyTab d={d} /> : null}
      {tab === 'creatives' ? <CreativesTab d={d} /> : null}
      {tab === 'ads' ? <AdsTab d={d} /> : null}
      {tab === 'leads' ? <CampaignLeadsTab d={d} /> : null}
      {tab === 'automation' ? <AutomationTab d={d} /> : null}
      {tab === 'settings' ? <SettingsTab d={d} /> : null}
    </div>
  );
}

function statusTone(d: WorkspaceData): 'success' | 'warning' | 'error' | 'neutral' {
  if (d.platforms.some((p) => p.status === 'error' || p.status === 'rejected')) return 'error';
  if (d.campaign.status === 'active') return 'success';
  if (d.campaign.status === 'paused') return 'warning';
  return 'neutral';
}

function WorkspaceHeader({ d, period }: { d: WorkspaceData; period: ReturnType<typeof usePeriod> }) {
  const navigate = useNavigate();
  const c = d.campaign;
  const [editing, setEditing] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [platformOpen, setPlatformOpen] = useState<Platform | null>(null);
  const [addPlatform, setAddPlatform] = useState(false);
  const back = lastListUrl();
  const attention = d.platforms.some((p) => p.status === 'error' || p.status === 'rejected');
  const activeCount = d.platforms.filter((p) => p.status === 'active').length;
  const partial = c.status === 'active' && activeCount > 0 && activeCount < d.platforms.length;
  const sandbox = d.platforms.some((p) => p.mode === 'sandbox' && p.status !== 'draft');
  const pending = c.status === 'active' && activeCount === 0 && d.platforms.some((p) => ['submitting', 'in_review', 'unknown'].includes(p.status));
  const label = attention ? 'Handlungsbedarf' : pending ? 'In Prüfung' : partial ? 'Teilaktiv' : CAMPAIGN_STATUS_LABEL[c.status];
  const assignedPlatforms = c.platforms;
  const missingPlatforms = (['meta', 'google'] as const).filter((p) => !assignedPlatforms.includes(p));

  return (
    <header className="ws-header">
      <Link to={back} className="btn btn--ghost" style={{ alignSelf: 'flex-start' }}>
        <ArrowLeft size={18} aria-hidden /> Alle Kampagnen
      </Link>
      <div className="ws-header__row">
        <div className="ws-header__title">
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <h1>{c.name}</h1>
            <button type="button" className="icon-btn" aria-label="Name und Kurzbeschreibung bearbeiten" onClick={() => setEditing(true)}>
              <Pencil size={18} />
            </button>
            <button type="button" className="badge-btn" onClick={() => setStatusOpen(true)} aria-label={`Status: ${label}${sandbox ? ' (Testmodus)' : ''}. Statusdetails öffnen`}>
              <Badge tone={statusTone(d)} dot>
                {label}
              </Badge>
            </button>
            {sandbox ? <SandboxBadge label="Testmodus" title="Über eine Testverbindung veröffentlicht – keine echte Auslieferung" /> : null}
          </div>
          {c.shortDescription ? <p className="muted">{c.shortDescription}</p> : null}
          <p className="muted small">Kampagnen-ID {c.id.slice(0, 8)}</p>
        </div>
        <div className="row" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <PeriodSelect value={period} />
          <Button
            variant="primary"
            icon={<Sparkles size={16} />}
            onClick={async () => {
              const convId = await startConversation({ contextType: 'campaign', contextId: c.id, message: '' });
              navigate(`/ai/${convId}`);
            }}
          >
            Growth AI anfragen
          </Button>
          <HeaderMenu d={d} onRename={() => setEditing(true)} />
        </div>
      </div>
      <div className="platform-chips" aria-label="Plattformen">
        {assignedPlatforms.map((p) => {
          const row = d.platforms.find((x) => x.platform === p);
          return (
            <button key={p} type="button" className="chip" onClick={() => setPlatformOpen(p)} aria-label={`${PLATFORM_NAME[p]}: ${row ? PLATFORM_STATUS_LABEL[row.status] : 'Entwurf'} – Details`}>
              <span className={`chip__dot chip__dot--${row?.status ?? 'draft'}`} aria-hidden />
              {PLATFORM_NAME[p]} Ads · {row ? PLATFORM_STATUS_LABEL[row.status] : 'Entwurf'}
              {row?.mode === 'sandbox' && row.status !== 'draft' ? ' · Testmodus' : ''}
            </button>
          );
        })}
        {missingPlatforms.length ? (
          <button type="button" className="chip chip--dashed" onClick={() => setAddPlatform(true)}>
            <Plus size={16} aria-hidden /> Plattform hinzufügen
          </button>
        ) : null}
      </div>

      <EditTitleModal open={editing} onClose={() => setEditing(false)} d={d} />
      <StatusPanel open={statusOpen} onClose={() => setStatusOpen(false)} d={d} />
      <PlatformPanel platform={platformOpen} onClose={() => setPlatformOpen(null)} d={d} />
      <AddPlatformModal open={addPlatform} onClose={() => setAddPlatform(false)} d={d} missing={missingPlatforms} />
    </header>
  );
}

function EditTitleModal({ open, onClose, d }: { open: boolean; onClose: () => void; d: WorkspaceData }) {
  const [name, setName] = useState(d.campaign.name);
  const [desc, setDesc] = useState(d.campaign.shortDescription);
  const update = useActionMutation('campaign.updateDraft', { invalidate: [['campaign', d.campaign.id], ['campaigns']], onSuccess: onClose });
  useEffect(() => {
    if (open) {
      setName(d.campaign.name);
      setDesc(d.campaign.shortDescription);
    }
  }, [open, d.campaign.name, d.campaign.shortDescription]);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Kampagne bearbeiten"
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={update.isPending} disabled={name.trim().length < 2} onClick={() => update.mutate({ campaignId: d.campaign.id, expectedRevision: d.campaign.revision, name: name.trim(), shortDescription: desc.trim() })}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Kampagnenname" hint="2–120 Zeichen. Die Kampagnen-ID bleibt unverändert.">
          {(p) => <Input {...p} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label="Kurzbeschreibung (optional)">{(p) => <Textarea {...p} value={desc} maxLength={500} onChange={(e) => setDesc(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

function HeaderMenu({ d, onRename }: { d: WorkspaceData; onRename: () => void }) {
  const pop = usePopover();
  const navigate = useNavigate();
  const c = d.campaign;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inv = { invalidate: [['campaign', c.id], ['campaigns'], ['dashboard']] };
  const duplicate = useActionMutation<{ campaignId: string }, { campaignId: string }>('campaign.duplicate', { ...inv, onSuccess: (r) => navigate(`/campaigns/${r.data.campaignId}/setup`) });
  const archive = useActionMutation('campaign.archive', inv);
  const restore = useActionMutation('campaign.restore', inv);
  const del = useActionMutation('campaign.deleteDraft', { ...inv, onSuccess: () => navigate('/campaigns') });
  const close = () => pop.setOpen(false);
  return (
    <div ref={pop.ref} style={{ position: 'relative' }}>
      <button type="button" className="icon-btn" aria-label="Weitere Aktionen" aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <MoreHorizontal size={20} />
      </button>
      {pop.open ? (
        <div className="popover" role="menu" style={{ width: 260, right: 0 }}>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { close(); onRename(); }}>
            <Pencil size={16} /> Umbenennen
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { close(); duplicate.mutate({ campaignId: c.id }); }}>
            <Copy size={16} /> Duplizieren (als Entwurf)
          </button>
          {c.status === 'active' || c.status === 'paused' ? (
            <button type="button" role="menuitem" className="menu__item" onClick={() => { close(); navigate(`/campaigns/${c.id}/ads`); }}>
              {c.status === 'active' ? <Pause size={16} /> : <Play size={16} />} {c.status === 'active' ? 'Pausieren' : 'Fortsetzen'} (Anzeigenmanager)
            </button>
          ) : null}
          {c.status === 'archived' ? (
            <button type="button" role="menuitem" className="menu__item" onClick={() => { close(); restore.mutate({ campaignId: c.id }); }}>
              <RotateCcw size={16} /> Wiederherstellen
            </button>
          ) : c.status === 'active' ? (
            <span className="menu__item muted small" aria-disabled="true">
              <Archive size={16} /> Archivieren erst nach Pausieren
            </span>
          ) : (
            <button type="button" role="menuitem" className="menu__item" onClick={() => { close(); archive.mutate({ campaignId: c.id }); }}>
              <Archive size={16} /> Archivieren
            </button>
          )}
          {c.status === 'draft' && !c.everPublished ? (
            <button type="button" role="menuitem" className="menu__item" style={{ color: '#f87171' }} onClick={() => { close(); setConfirmDelete(true); }}>
              <Trash2 size={16} /> Entwurf löschen
            </button>
          ) : null}
        </div>
      ) : null}
      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Entwurf endgültig löschen?"
        footer={
          <>
            <Button onClick={() => setConfirmDelete(false)}>Abbrechen</Button>
            <Button variant="danger" loading={del.isPending} onClick={() => del.mutate({ campaignId: c.id, confirm: true })}>
              Endgültig löschen
            </Button>
          </>
        }
      >
        <p>„{c.name}“ wird mit Strategie und Einstellungen gelöscht. Nur bei nie veröffentlichten Entwürfen ohne Leads möglich; nicht umkehrbar.</p>
      </Modal>
    </div>
  );
}

/** C03: Gesamtstatus und Status je Plattform; kein Statusklick veröffentlicht etwas. */
function StatusPanel({ open, onClose, d }: { open: boolean; onClose: () => void; d: WorkspaceData }) {
  const navigate = useNavigate();
  if (!open) return null;
  return (
    <Panel open onClose={onClose} title="Statusdetails" subtitle="Nur von der Plattform bestätigte Zustände werden als aktiv angezeigt.">
      <div className="stack">
        <p>
          Gesamtstatus: <strong>{CAMPAIGN_STATUS_LABEL[d.campaign.status]}</strong>
        </p>
        {d.platforms.length === 0 ? <p className="muted">Noch keine Plattform übermittelt. Die Veröffentlichung erfolgt im Bereich „Anzeigen“ nach Startprüfung und ausdrücklicher Freigabe.</p> : null}
        {d.platforms.map((p) => (
          <div key={p.id} className="card" style={{ background: 'var(--surface-2)' }}>
            <div className="row row--between">
              <strong>{PLATFORM_NAME[p.platform]} Ads</strong>
              <Badge tone={p.status === 'active' ? 'success' : p.status === 'error' || p.status === 'rejected' ? 'error' : p.status === 'paused' ? 'warning' : 'neutral'} dot>
                {PLATFORM_STATUS_LABEL[p.status]}
              </Badge>
            </div>
            {p.statusDetail ? <p className="small">{p.statusDetail}</p> : null}
            {p.lastError ? (
              <p className="small" style={{ color: '#f87171' }}>
                <AlertTriangle size={14} aria-hidden /> {p.lastError.message}
              </p>
            ) : null}
            <p className="muted small">
              {p.statusConfirmedAt ? `Von der Plattform bestätigt: ${formatDateTimeDe(p.statusConfirmedAt)}` : 'Noch keine Bestätigung durch die Plattform'}
              {p.lastSyncedAt ? ` · Letzter Abgleich ${formatDateTimeDe(p.lastSyncedAt)}` : ''}
            </p>
          </div>
        ))}
        <Button
          variant="outline"
          onClick={() => {
            onClose();
            navigate(`/campaigns/${d.campaign.id}/ads`);
          }}
        >
          Zum Anzeigenmanager (Pausieren, Fortsetzen, Fehler beheben)
        </Button>
      </div>
    </Panel>
  );
}

/** C07: zugeordnete Werbekonten, Plattformkampagnen, Synchronisierung, Status und Fehler. */
function PlatformPanel({ platform, onClose, d }: { platform: Platform | null; onClose: () => void; d: WorkspaceData }) {
  if (!platform) return null;
  const row = d.platforms.find((p) => p.platform === platform);
  const cp = d.campaign.conversionPaths[platform];
  return (
    <Panel open onClose={onClose} title={`${PLATFORM_NAME[platform]} Ads`} subtitle="Zuordnung dieser Kampagne – nur innerhalb deines Unternehmens">
      <dl className="dl">
        <dt>Status</dt>
        <dd>{row ? PLATFORM_STATUS_LABEL[row.status] : 'Entwurf – noch nicht übermittelt'}</dd>
        <dt>Werbekonto</dt>
        <dd>{row?.adAccountResourceId ? 'Zugeordnet' : 'Noch nicht zugeordnet'}</dd>
        <dt>Plattformkampagne</dt>
        <dd>{row?.externalCampaignId ?? '–'}</dd>
        <dt>Kampagnentyp</dt>
        <dd>{row?.campaignType ?? '–'}</dd>
        <dt>Conversion-Weg</dt>
        <dd>{cp?.path ?? '–'}</dd>
        <dt>Letzte Synchronisierung</dt>
        <dd>{row?.lastSyncedAt ? formatDateTimeDe(row.lastSyncedAt) : 'Noch keine'}</dd>
        <dt>Letzter Fehler</dt>
        <dd>{row?.lastError ? `${row.lastError.message} (${formatDateTimeDe(row.lastError.at)})` : 'Keiner'}</dd>
      </dl>
      {!row?.adAccountResourceId ? (
        <div style={{ marginTop: 16 }}>
          <Link className="btn btn--outline" to="/settings/integrations">
            Werbekonto im Integrationscenter verbinden
          </Link>
        </div>
      ) : null}
    </Panel>
  );
}

/** C08: Plattform hinzufügen – legt nur einen Entwurf an; keine Live-Schaltung oder Budgeterhöhung ohne Freigabe. */
function AddPlatformModal({ open, onClose, d, missing }: { open: boolean; onClose: () => void; d: WorkspaceData; missing: Platform[] }) {
  const navigate = useNavigate();
  const add = useActionMutation('campaign.updateDraft', { invalidate: [['campaign', d.campaign.id], ['campaigns']], onSuccess: onClose });
  const addLive = useActionMutation('campaign.addPlatform', { invalidate: [['campaign', d.campaign.id], ['campaigns'], ['campaign-changes', d.campaign.id]], onSuccess: onClose });
  const isDraft = d.campaign.status === 'draft';
  const ref = useRef<Platform | null>(null);
  const [budget, setBudget] = useState('');
  const budgetCents = Math.round(Number(budget.replace(/\./g, '').replace(',', '.')) * 100);
  const budgetOk = Number.isFinite(budgetCents) && budgetCents >= 100;
  return (
    <Modal open={open} onClose={onClose} title="Plattform hinzufügen">
      <div className="stack">
        {isDraft ? (
          <>
            <p>Die Plattform wird dem Entwurf hinzugefügt. Budgetverteilung und Conversion-Weg legst du anschließend im Assistenten fest.</p>
            {missing.map((p) => (
              <Button
                key={p}
                loading={add.isPending && ref.current === p}
                onClick={() => {
                  ref.current = p;
                  add.mutate({ campaignId: d.campaign.id, expectedRevision: d.campaign.revision, platforms: [...d.campaign.platforms, p] }, { onSuccess: () => navigate(`/campaigns/${d.campaign.id}/setup`) });
                }}
              >
                {PLATFORM_NAME[p]} Ads hinzufügen
              </Button>
            ))}
          </>
        ) : (
          <>
            <p>
              Die Plattform wird als eigener Entwurf mit eigenem Budget angelegt. Live geht sie erst, wenn du im Bereich „Anzeigen“ Anzeigen anlegst und die Veröffentlichung nach Startprüfung freigibst. Das Werbekonto verbindest du im <Link to="/settings/integrations">Integrationscenter</Link>.
            </p>
            <Field label={`Budget für die neue Plattform (€ ${d.campaign.budgetType === 'daily' ? 'pro Tag' : 'gesamt'})`} error={budget && !budgetOk ? 'Mindestens 1,00 €' : null}>
              {(fp) => <Input {...fp} inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} />}
            </Field>
            {missing.map((p) => (
              <Button
                key={p}
                disabled={!budgetOk}
                loading={addLive.isPending && ref.current === p}
                onClick={() => {
                  ref.current = p;
                  addLive.mutate({ campaignId: d.campaign.id, platform: p, budgetCents }, { onSuccess: () => navigate(`/campaigns/${d.campaign.id}/ads`) });
                }}
              >
                {PLATFORM_NAME[p]} Ads als Entwurf hinzufügen
              </Button>
            ))}
          </>
        )}
        <p className="muted small">
          <CheckCircle2 size={14} aria-hidden /> Kein Werbebudget wird ohne deine ausdrückliche Freigabe ausgegeben.
        </p>
        <Button variant="ghost" icon={<X size={16} />} onClick={onClose}>
          Schließen
        </Button>
      </div>
    </Modal>
  );
}

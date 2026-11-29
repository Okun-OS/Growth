/**
 * Leadliste und Pipeline (LC16–LC25): gemeinsame Komponente für das Lead Center und den Kampagnen-Tab
 * „Leads“ (C13) – dieselben Daten, im Kampagnen-Tab auf die Kampagnen-ID gefiltert.
 * Filter liegen im URL-Zustand; das Detailpanel öffnet sich, ohne die Listenposition zu verlieren.
 */
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Columns3, List, MoreHorizontal, Search, Star, X } from 'lucide-react';
import {
  BILLABLE_STATUS_LABEL,
  CONVERSION_PATH_LABEL,
  PIPELINE_STAGE_LABEL,
  PIPELINE_STAGES,
  QUALIFICATION_LABEL,
  formatDateDe,
  formatDateTimeDe,
  type ConversionPath,
  type PipelineStage,
  type QualificationStatus,
} from '@okun/shared';
import { apiGet, errorMessage, newIdempotencyKey, runAction } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { Badge, Button, EmptyState, ErrorState, Field, Input, Modal, Skeleton, usePopover, useToast } from '../ui';
import { LeadDetailPanel } from './LeadDetailPanel';

export interface LeadRow {
  id: string;
  firstName: string;
  lastName: string;
  company: string;
  jobTitle: string;
  email: string | null;
  phone: string | null;
  campaignId: string | null;
  campaignName: string | null;
  platform: string;
  source: string;
  conversionPath: ConversionPath | null;
  stage: PipelineStage;
  qualification: QualificationStatus;
  score: number | null;
  submittedAt: string;
  favorite: boolean;
  isTest: boolean;
  duplicateOfLeadId: string | null;
  contactStop: boolean;
  billingStatus: keyof typeof BILLABLE_STATUS_LABEL | null;
  assigneeUserId: string | null;
}

interface LeadListData {
  items: LeadRow[];
  total: number;
  page: number;
  pageSize: number;
  stageCounts: Record<PipelineStage, number>;
  sourceCounts: Record<string, number>;
}

export const LEAD_PLATFORM_LABEL: Record<string, string> = { meta: 'Meta', google: 'Google', okun: 'OKUN', external: 'Externe Website', manual: 'Manuell', import: 'Import' };

export function leadName(l: { firstName: string; lastName: string; email?: string | null }) {
  const n = `${l.firstName} ${l.lastName}`.trim();
  return n || l.email || 'Ohne Namen';
}

const FILTER_KEYS = ['stage', 'platform', 'conversionPath', 'campaignId', 'q', 'sort', 'page', 'from', 'to', 'day', 'appointments', 'customers', 'qualification', 'favorite', 'assigneeUserId', 'includeTests'] as const;

export function LeadList({ fixedCampaignId, defaultRange, campaigns }: { fixedCampaignId?: string; defaultRange?: { from: string; to: string } | null; campaigns?: { id: string; name: string }[] }) {
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const view = params.get('view') === 'pipeline' ? 'pipeline' : 'list';
  const selectedLead = params.get('lead');
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [searchText, setSearchText] = useState(params.get('q') ?? '');

  const day = params.get('day');
  const explicitFrom = params.get('from');
  const explicitTo = params.get('to');
  const range = day ? { from: day, to: day } : explicitFrom && explicitTo ? { from: explicitFrom, to: explicitTo } : (defaultRange ?? null);

  const query = useMemo(() => {
    const q: Record<string, string | undefined> = {};
    for (const k of FILTER_KEYS) {
      if (['from', 'to', 'day'].includes(k)) continue;
      const v = params.get(k);
      if (v) q[k] = v;
    }
    if (fixedCampaignId) q.campaignId = fixedCampaignId;
    if (range) {
      q.from = range.from;
      q.to = range.to;
    }
    if (view === 'pipeline') {
      delete q.stage;
      q.pageSize = '100';
    }
    return q;
  }, [params, fixedCampaignId, range?.from, range?.to, view]);

  const listQ = useQuery({ queryKey: ['leads', query], queryFn: () => apiGet<LeadListData>('/api/leads', query), placeholderData: keepPreviousData });
  const teamQ = useQuery({ queryKey: ['team'], queryFn: () => apiGet<{ userId: string; displayName: string | null; email: string; status: string }[]>('/api/team'), staleTime: 60_000 });
  const d = listQ.data;
  const total = d ? Object.values(d.stageCounts).reduce((a, b) => a + b, 0) : 0;

  const setParam = (key: string, value: string | null, resetPage = true) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
        if (resetPage && key !== 'page') next.delete('page');
        return next;
      },
      { replace: true },
    );
  const openLead = (id: string | null) => setParam('lead', id, false);
  const stage = (params.get('stage') as PipelineStage | null) ?? null;
  const page = Number(params.get('page') ?? '1');
  const pages = d ? Math.max(1, Math.ceil(d.total / d.pageSize)) : 1;

  const chips: { key: string; label: string; clear: () => void }[] = [];
  if (day) chips.push({ key: 'day', label: `Tag: ${formatDateDe(day)}`, clear: () => setParam('day', null) });
  else if (explicitFrom && explicitTo && !defaultRange) chips.push({ key: 'range', label: `Zeitraum: ${formatDateDe(explicitFrom)} – ${formatDateDe(explicitTo)}`, clear: () => setParams((p) => { const n = new URLSearchParams(p); n.delete('from'); n.delete('to'); return n; }, { replace: true }) });
  if (params.get('appointments')) chips.push({ key: 'appointments', label: params.get('appointments') === 'qualified_booked' ? 'Mit qualifiziertem Termin' : 'Mit Termin', clear: () => setParam('appointments', null) });
  if (params.get('customers') === 'true') chips.push({ key: 'customers', label: 'Abschlüsse', clear: () => setParam('customers', null) });
  if (params.get('qualification')) chips.push({ key: 'qualification', label: QUALIFICATION_LABEL[params.get('qualification') as QualificationStatus] ?? 'Qualifizierung', clear: () => setParam('qualification', null) });
  if (params.get('favorite') === 'true') chips.push({ key: 'favorite', label: 'Favoriten', clear: () => setParam('favorite', null) });
  if (params.get('includeTests') === 'true') chips.push({ key: 'tests', label: 'inkl. Testleads', clear: () => setParam('includeTests', null) });

  const toggleSel = (id: string) =>
    setSelection((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="stack" style={{ gap: 14 }}>
      {/* LC16/LC18 – disjunkte Stufen im aktuellen Filterkontext */}
      <div className="pipeline-bar" role="group" aria-label="Status filtern">
        <button type="button" className="pipeline-bar__item" aria-pressed={!stage} onClick={() => setParam('stage', null)}>
          <span>Alle</span>
          <strong className="num">{d ? total : '–'}</strong>
        </button>
        {PIPELINE_STAGES.map((s) => (
          <button key={s} type="button" className="pipeline-bar__item" data-stage={s} aria-pressed={stage === s} onClick={() => setParam('stage', stage === s ? null : s)}>
            <span>{PIPELINE_STAGE_LABEL[s]}</span>
            <strong className="num">{d ? d.stageCounts[s] : '–'}</strong>
          </button>
        ))}
      </div>

      {/* LC19/LC20 */}
      <div className="toolbar">
        <form
          className="search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setParam('q', searchText.trim() || null);
          }}
        >
          <Search size={18} aria-hidden />
          <label className="sr-only" htmlFor="lead-search">
            Leads durchsuchen
          </label>
          <input id="lead-search" className="search__input" placeholder="Name, Unternehmen, E-Mail, Telefon …" value={searchText} onChange={(e) => setSearchText(e.target.value)} onBlur={() => setParam('q', searchText.trim() || null)} />
        </form>
        <label className="sr-only" htmlFor="lead-platform">
          Quelle
        </label>
        <select id="lead-platform" className="select select--auto" value={params.get('platform') ?? ''} onChange={(e) => setParam('platform', e.target.value || null)}>
          <option value="">Alle Quellen</option>
          {Object.entries(LEAD_PLATFORM_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
              {d?.sourceCounts[k] !== undefined ? ` (${d.sourceCounts[k]})` : ''}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="lead-path">
          Conversion-Weg
        </label>
        <select id="lead-path" className="select select--auto" value={params.get('conversionPath') ?? ''} onChange={(e) => setParam('conversionPath', e.target.value || null)}>
          <option value="">Alle Conversion-Wege</option>
          {Object.entries(CONVERSION_PATH_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        {!fixedCampaignId && campaigns?.length ? (
          <>
            <label className="sr-only" htmlFor="lead-campaign">
              Kampagne
            </label>
            <select id="lead-campaign" className="select select--auto" value={params.get('campaignId') ?? ''} onChange={(e) => setParam('campaignId', e.target.value || null)}>
              <option value="">Alle Kampagnen</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </>
        ) : null}
        <label className="sr-only" htmlFor="lead-sort">
          Sortierung
        </label>
        <select id="lead-sort" className="select select--auto" value={params.get('sort') ?? 'newest'} onChange={(e) => setParam('sort', e.target.value === 'newest' ? null : e.target.value)}>
          <option value="newest">Neueste zuerst</option>
          <option value="oldest">Älteste zuerst</option>
          <option value="score">Höchster Score</option>
          <option value="name">Name A–Z</option>
        </select>
        <AdvancedFilters params={params} setParam={setParam} team={teamQ.data ?? []} />
        <div className="segmented" role="group" aria-label="Ansicht">
          <button type="button" className="segmented__item" aria-pressed={view === 'list'} onClick={() => setParam('view', null, false)}>
            <List size={16} aria-hidden /> Liste
          </button>
          <button type="button" className="segmented__item" aria-pressed={view === 'pipeline'} onClick={() => setParam('view', 'pipeline', false)}>
            <Columns3 size={16} aria-hidden /> Pipeline
          </button>
        </div>
      </div>

      {chips.length ? (
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          {chips.map((c) => (
            <button key={c.key} type="button" className="chip" onClick={c.clear} aria-label={`Filter ${c.label} entfernen`}>
              {c.label} <X size={14} aria-hidden />
            </button>
          ))}
        </div>
      ) : null}

      {selection.size > 0 ? <BulkBar ids={[...selection]} team={teamQ.data ?? []} onDone={() => { setSelection(new Set()); void qc.invalidateQueries({ queryKey: ['leads'] }); }} /> : null}

      {listQ.isError ? <ErrorState message={errorMessage(listQ.error)} onRetry={() => void listQ.refetch()} /> : null}
      {!d && listQ.isLoading ? <Skeleton height={320} /> : null}
      {d && d.items.length === 0 ? (
        <EmptyState
          icon={<Search size={28} />}
          title={params.get('q') || stage || chips.length ? 'Keine Leads für diese Filter' : 'Noch keine Leads'}
          text={params.get('q') || stage || chips.length ? 'Passe Suche oder Filter an.' : fixedCampaignId ? 'Sobald die Kampagne Anfragen erhält, erscheinen sie hier. Mit einem Testlead kannst du den Ablauf prüfen.' : 'Leads aus Meta, Google, OKUN-Formularen, manuellen Einträgen und Importen erscheinen hier.'}
        />
      ) : null}

      {d && d.items.length > 0 && view === 'list' ? (
        <div className="table-wrap" aria-busy={listQ.isFetching}>
          <table className="table table--interactive">
            <caption className="sr-only">Leads</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: 36 }}>
                  <input
                    type="checkbox"
                    aria-label="Alle sichtbaren Leads auswählen"
                    checked={d.items.every((l) => selection.has(l.id))}
                    onChange={(e) => setSelection(e.target.checked ? new Set(d.items.map((l) => l.id)) : new Set())}
                  />
                </th>
                <th scope="col">Name</th>
                {!fixedCampaignId ? <th scope="col">Kampagne</th> : null}
                <th scope="col">Quelle</th>
                <th scope="col">Status</th>
                <th scope="col">Qualifizierung</th>
                <th scope="col" className="num">
                  Score
                </th>
                <th scope="col">Eingang</th>
                <th scope="col">Abrechnung</th>
                <th scope="col">
                  <span className="sr-only">Aktionen</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((l) => (
                <tr key={l.id} aria-selected={selectedLead === l.id}>
                  <td>
                    <input type="checkbox" aria-label={`${leadName(l)} auswählen`} checked={selection.has(l.id)} onChange={() => toggleSel(l.id)} />
                  </td>
                  <th scope="row" style={{ fontWeight: 500 }}>
                    <button type="button" className="link-btn" onClick={() => openLead(l.id)}>
                      {l.favorite ? <Star size={14} fill="var(--brand)" color="var(--brand)" aria-label="Favorit" /> : null} {leadName(l)}
                    </button>
                    <span className="muted small" style={{ display: 'block' }}>
                      {[l.jobTitle, l.company].filter(Boolean).join(' · ') || l.email || l.phone || ''}
                    </span>
                    {l.isTest ? <Badge tone="info">Testlead</Badge> : null} {l.duplicateOfLeadId ? <Badge tone="warning">Dublette</Badge> : null} {l.contactStop ? <Badge tone="error">Kontaktstopp</Badge> : null}
                  </th>
                  {!fixedCampaignId ? <td>{l.campaignName ?? <span className="muted">–</span>}</td> : null}
                  <td>
                    {LEAD_PLATFORM_LABEL[l.platform] ?? l.platform}
                    {l.conversionPath ? <span className="muted small" style={{ display: 'block' }}>{CONVERSION_PATH_LABEL[l.conversionPath]}</span> : null}
                  </td>
                  <td>
                    <Badge tone={l.stage === 'customer' ? 'success' : l.stage === 'lost' ? 'error' : 'neutral'}>{PIPELINE_STAGE_LABEL[l.stage]}</Badge>
                  </td>
                  <td>{QUALIFICATION_LABEL[l.qualification]}</td>
                  <td className="num">{l.score ?? '–'}</td>
                  <td className="small">{formatDateTimeDe(l.submittedAt)}</td>
                  <td className="small">{l.billingStatus ? BILLABLE_STATUS_LABEL[l.billingStatus] : <span className="muted">–</span>}</td>
                  <td>
                    <RowMenu l={l} onOpen={() => openLead(l.id)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {d && d.items.length > 0 && view === 'pipeline' ? <PipelineBoard items={d.items} onOpen={openLead} truncated={d.total > d.items.length} /> : null}

      {d && view === 'list' && d.total > d.pageSize ? (
        <nav className="row row--between" aria-label="Seiten">
          <span className="muted small">
            {(page - 1) * d.pageSize + 1}–{Math.min(d.total, page * d.pageSize)} von {d.total}
          </span>
          <div className="row">
            <Button size="sm" icon={<ChevronLeft size={16} />} disabled={page <= 1} onClick={() => setParam('page', String(page - 1), false)}>
              Zurück
            </Button>
            <Button size="sm" disabled={page >= pages} onClick={() => setParam('page', String(page + 1), false)}>
              Weiter <ChevronRight size={16} aria-hidden />
            </Button>
          </div>
        </nav>
      ) : null}

      <LeadDetailPanel leadId={selectedLead} onClose={() => openLead(null)} team={teamQ.data ?? []} />
    </div>
  );
}

function AdvancedFilters({ params, setParam, team }: { params: URLSearchParams; setParam: (k: string, v: string | null) => void; team: { userId: string; displayName: string | null; email: string }[] }) {
  const pop = usePopover();
  const active = ['qualification', 'favorite', 'assigneeUserId', 'includeTests', 'appointments'].filter((k) => params.get(k)).length;
  return (
    <div ref={pop.ref} style={{ position: 'relative' }}>
      <Button size="sm" aria-expanded={pop.open} onClick={pop.toggle}>
        Weitere Filter{active ? ` (${active})` : ''}
      </Button>
      {pop.open ? (
        <div className="popover" role="dialog" aria-label="Weitere Filter" style={{ width: 300, padding: 14 }}>
          <div className="stack" style={{ gap: 10 }}>
            <Field label="Qualifizierung">
              {(p) => (
                <select {...p} className="select" value={params.get('qualification') ?? ''} onChange={(e) => setParam('qualification', e.target.value || null)}>
                  <option value="">Alle</option>
                  {Object.entries(QUALIFICATION_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Termine">
              {(p) => (
                <select {...p} className="select" value={params.get('appointments') ?? ''} onChange={(e) => setParam('appointments', e.target.value || null)}>
                  <option value="">Alle</option>
                  <option value="booked">Mit bestätigtem Termin</option>
                  <option value="qualified_booked">Mit qualifiziertem Termin</option>
                </select>
              )}
            </Field>
            <Field label="Zuständigkeit">
              {(p) => (
                <select {...p} className="select" value={params.get('assigneeUserId') ?? ''} onChange={(e) => setParam('assigneeUserId', e.target.value || null)}>
                  <option value="">Alle</option>
                  {team.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.displayName || m.email}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <label className="check">
              <input type="checkbox" checked={params.get('favorite') === 'true'} onChange={(e) => setParam('favorite', e.target.checked ? 'true' : null)} />
              <span>Nur Favoriten</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={params.get('includeTests') === 'true'} onChange={(e) => setParam('includeTests', e.target.checked ? 'true' : null)} />
              <span>Testleads einblenden</span>
            </label>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** LC25: Favorit & Schnellmenü */
function RowMenu({ l, onOpen }: { l: LeadRow; onOpen: () => void }) {
  const pop = usePopover();
  const inv = { invalidate: [['leads'], ['lead', l.id]] };
  const fav = useActionMutation('lead.setFavorite', inv);
  const stop = useActionMutation('lead.setContactStop', inv);
  const archive = useActionMutation('lead.archive', inv);
  const [confirmArchive, setConfirmArchive] = useState(false);
  return (
    <div ref={pop.ref} style={{ position: 'relative' }}>
      <button type="button" className="icon-btn" aria-label={`Aktionen für ${leadName(l)}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <MoreHorizontal size={18} />
      </button>
      {pop.open ? (
        <div className="popover" role="menu" style={{ width: 230, right: 0 }}>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); onOpen(); }}>
            Öffnen
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); fav.mutate({ leadId: l.id, favorite: !l.favorite }); }}>
            <Star size={16} /> {l.favorite ? 'Favorit entfernen' : 'Als Favorit markieren'}
          </button>
          {!l.contactStop ? (
            <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); stop.mutate({ leadId: l.id }); }}>
              Kontaktstopp setzen
            </button>
          ) : null}
          <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); setConfirmArchive(true); }}>
            Archivieren
          </button>
        </div>
      ) : null}
      <Modal
        open={confirmArchive}
        onClose={() => setConfirmArchive(false)}
        title="Lead archivieren?"
        footer={
          <>
            <Button onClick={() => setConfirmArchive(false)}>Abbrechen</Button>
            <Button variant="primary" loading={archive.isPending} onClick={() => archive.mutate({ leadId: l.id }, { onSuccess: () => setConfirmArchive(false) })}>
              Archivieren
            </Button>
          </>
        }
      >
        <p>„{leadName(l)}“ wird aus der Liste ausgeblendet. Abrechnungsnachweis und Historie bleiben erhalten.</p>
      </Modal>
    </div>
  );
}

/** LC22: Sammelaktionen mit Vorschau und Bestätigung; jede Änderung einzeln protokolliert, Teilerfolge sichtbar. */
function BulkBar({ ids, team, onDone }: { ids: string[]; team: { userId: string; displayName: string | null; email: string }[]; onDone: () => void }) {
  const toast = useToast();
  const [action, setAction] = useState<'stage' | 'assign' | null>(null);
  const [stage, setStage] = useState<PipelineStage>('qualifying');
  const [assignee, setAssignee] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    let ok = 0;
    const failed: string[] = [];
    for (const id of ids) {
      try {
        if (action === 'stage') await runAction('lead.setStage', { leadId: id, stage }, newIdempotencyKey());
        else await runAction('lead.assign', { leadId: id, userId: assignee || null }, newIdempotencyKey());
        ok++;
      } catch (err) {
        failed.push(errorMessage(err));
      }
    }
    setBusy(false);
    setAction(null);
    toast.push({ tone: failed.length ? 'error' : 'success', title: `${ok} von ${ids.length} Leads geändert`, text: failed.length ? `Nicht geändert: ${failed.length} (${failed[0]})` : undefined });
    onDone();
  };
  return (
    <div className="bulk-bar" role="region" aria-label="Sammelaktionen">
      <strong>{ids.length} ausgewählt</strong>
      <Button size="sm" onClick={() => setAction('stage')}>
        Status ändern
      </Button>
      <Button size="sm" onClick={() => setAction('assign')}>
        Zuständigkeit zuweisen
      </Button>
      <Button size="sm" variant="ghost" onClick={onDone}>
        Auswahl aufheben
      </Button>
      <Modal
        open={action !== null}
        onClose={() => setAction(null)}
        title={action === 'stage' ? 'Status für Auswahl ändern' : 'Zuständigkeit für Auswahl'}
        footer={
          <>
            <Button onClick={() => setAction(null)}>Abbrechen</Button>
            <Button variant="primary" loading={busy} onClick={() => void run()}>
              {ids.length} Leads ändern
            </Button>
          </>
        }
      >
        {action === 'stage' ? (
          <Field label="Neuer Status" hint="„Verloren“ erfordert je Lead einen Grund und ist daher nur einzeln möglich. Ein Statuswechsel bucht keinen Termin.">
            {(p) => (
              <select {...p} className="select" value={stage} onChange={(e) => setStage(e.target.value as PipelineStage)}>
                {PIPELINE_STAGES.filter((s) => s !== 'lost').map((s) => (
                  <option key={s} value={s}>
                    {PIPELINE_STAGE_LABEL[s]}
                  </option>
                ))}
              </select>
            )}
          </Field>
        ) : (
          <Field label="Zuständig">
            {(p) => (
              <select {...p} className="select" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                <option value="">Niemand</option>
                {team.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.displayName || m.email}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        <p className="muted small" style={{ marginTop: 10 }}>
          Jede Änderung wird einzeln geprüft und im Audit-Log protokolliert.
        </p>
      </Modal>
    </div>
  );
}

/** LC16/LC17/LC24: Pipeline mit Drag-and-drop und Tastatur-Alternative (Statusmenü im Detailpanel). */
function PipelineBoard({ items, onOpen, truncated }: { items: LeadRow[]; onOpen: (id: string) => void; truncated: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [dragId, setDragId] = useState<string | null>(null);
  const [lostFor, setLostFor] = useState<string | null>(null);
  const [lostReason, setLostReason] = useState('');
  const move = async (id: string, stage: PipelineStage, extra: Record<string, unknown> = {}) => {
    try {
      const r = await runAction('lead.setStage', { leadId: id, stage, ...extra }, newIdempotencyKey());
      toast.push({ tone: 'success', title: r.summary });
    } catch (err) {
      toast.push({ tone: 'error', title: 'Status nicht geändert', text: errorMessage(err) });
    }
    await qc.invalidateQueries({ queryKey: ['leads'] });
  };
  return (
    <>
      {truncated ? <p className="muted small">Die Pipeline zeigt die ersten 100 Leads des Filters. Für alle Datensätze die Listenansicht verwenden.</p> : null}
      <div className="pipeline" aria-label="Pipeline">
        {PIPELINE_STAGES.map((s) => {
          const col = items.filter((l) => l.stage === s);
          return (
            <section
              key={s}
              className="pipeline__col"
              aria-label={`${PIPELINE_STAGE_LABEL[s]}: ${col.length}`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (!dragId) return;
                const l = items.find((x) => x.id === dragId);
                setDragId(null);
                if (!l || l.stage === s) return;
                if (s === 'lost') {
                  setLostFor(l.id);
                  setLostReason('');
                } else void move(l.id, s);
              }}
            >
              <h3 className="pipeline__head">
                {PIPELINE_STAGE_LABEL[s]} <span className="muted num">{col.length}</span>
              </h3>
              {col.map((l) => (
                <button key={l.id} type="button" draggable className="pipeline__card" onDragStart={() => setDragId(l.id)} onClick={() => onOpen(l.id)}>
                  <strong>{leadName(l)}</strong>
                  <span className="muted small">{l.company || l.campaignName || LEAD_PLATFORM_LABEL[l.platform]}</span>
                  <span className="small">{formatDateDe(l.submittedAt.slice(0, 10))}</span>
                </button>
              ))}
            </section>
          );
        })}
      </div>
      <Modal
        open={lostFor !== null}
        onClose={() => setLostFor(null)}
        title="Als „Verloren“ markieren"
        footer={
          <>
            <Button onClick={() => setLostFor(null)}>Abbrechen</Button>
            <Button variant="primary" disabled={lostReason.trim().length < 3} onClick={() => { const id = lostFor!; setLostFor(null); void move(id, 'lost', { lostReason: lostReason.trim() }); }}>
              Speichern
            </Button>
          </>
        }
      >
        <Field label="Grund" hint="Der Abrechnungsstatus bleibt davon unberührt.">
          {(p) => <Input {...p} value={lostReason} maxLength={300} onChange={(e) => setLostReason(e.target.value)} />}
        </Field>
      </Modal>
    </>
  );
}

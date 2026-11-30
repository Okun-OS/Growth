/**
 * Wissensbasis (U05, U26–U28, U36, U37, U40): Kategorien inkl. eigener, Einträge mit Quelle, Version, Gültigkeit,
 * Prüfzeitpunkt und zuständiger Person; Status Entwurf/bestätigt/veraltet/archiviert; Quellen (Website/Dokumente)
 * mit Abrufprotokoll und Vorschlägen; Widersprüche (nie still aufgelöst); proaktive Wissenspflege.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Archive, BookOpen, Check, CircleAlert, ExternalLink, FileText, FolderOpen, Globe, History, Pencil, Plus, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { diffLines, formatDateTimeDe, KNOWLEDGE_IMPORT_STATUS_LABEL, KNOWLEDGE_SOURCE_LABEL, KNOWLEDGE_STATUS_LABEL, roleHas } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, Notice, Panel, Select, Skeleton, Textarea } from '../../components/ui';
import { DocumentImportModal, ExistingContentModal, WebsiteImportModal } from './ImportDialogs';
import type { CompanyOverview, KnowledgeCategory, KnowledgeConflict, KnowledgeEntryDetail, KnowledgeEntryRow, KnowledgeHealth, KnowledgeSourceDetail, KnowledgeSourceRow, KnowledgeStatus } from './types';

const STATUS_TONE: Record<KnowledgeStatus, 'success' | 'neutral' | 'warning' | 'error'> = { draft: 'neutral', confirmed: 'success', outdated: 'warning', archived: 'error' };
export const KNOWLEDGE_INVALIDATE = [['knowledge'], ['knowledge-entry'], ['knowledge-categories'], ['knowledge-conflicts'], ['knowledge-health'], ['company-overview'], ['setter-overview']];

export function useCanEditProfile() {
  const { role } = useSession();
  return Boolean(role && roleHas(role, 'profile:write'));
}

type SubTab = 'entries' | 'sources' | 'conflicts' | 'care';

export function KnowledgeSection({ overview }: { overview: CompanyOverview | undefined }) {
  const [params, setParams] = useSearchParams();
  const sub = (['entries', 'sources', 'conflicts', 'care'].includes(params.get('tab') ?? '') ? params.get('tab') : 'entries') as SubTab;
  const conflicts = useQuery({ queryKey: ['knowledge-conflicts', 'open'], queryFn: () => apiGet<KnowledgeConflict[]>('/api/knowledge/conflicts', { status: 'open' }) });
  const health = useQuery({ queryKey: ['knowledge-health'], queryFn: () => apiGet<KnowledgeHealth>('/api/knowledge/health') });
  const setSub = (t: SubTab) => {
    const p = new URLSearchParams(params);
    if (t === 'entries') p.delete('tab');
    else p.set('tab', t);
    setParams(p, { replace: true });
  };
  const tabs: { key: SubTab; label: string; count?: number }[] = [
    { key: 'entries', label: 'Einträge' },
    { key: 'sources', label: 'Quellen & Importe' },
    { key: 'conflicts', label: 'Widersprüche', count: conflicts.data?.length },
    { key: 'care', label: 'Wissenspflege', count: health.data?.items.filter((i) => i.level === 'warning').length },
  ];
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="segmented cp-segmented" role="group" aria-label="Bereiche der Wissensbasis">
        {tabs.map((t) => (
          <button key={t.key} type="button" className="segmented__item" aria-pressed={sub === t.key} onClick={() => setSub(t.key)}>
            {t.label}
            {t.count ? <span className="cp-count">{t.count}</span> : null}
          </button>
        ))}
      </div>
      {sub === 'entries' ? <EntriesView /> : sub === 'sources' ? <SourcesView overview={overview} /> : sub === 'conflicts' ? <ConflictsView rows={conflicts.data} /> : <CareView health={health.data} />}
    </div>
  );
}

// ---------------------------------------------------------------- Einträge

function EntriesView() {
  const [params, setParams] = useSearchParams();
  const canEdit = useCanEditProfile();
  const categoryId = params.get('category') ?? '';
  const status = params.get('status') ?? '';
  const entryId = params.get('entry');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  const cats = useQuery({ queryKey: ['knowledge-categories'], queryFn: () => apiGet<KnowledgeCategory[]>('/api/knowledge/categories') });
  const list = useQuery({
    queryKey: ['knowledge', { categoryId, status, q }],
    queryFn: () => apiGet<KnowledgeEntryRow[]>('/api/knowledge', { categoryId: categoryId || undefined, status: status || undefined, q: q || undefined }),
  });
  const [editor, setEditor] = useState<{ entry: KnowledgeEntryRow | null } | null>(null);
  const [catModal, setCatModal] = useState(false);
  const setParam = (k: string, v: string | null) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    setParams(p, { replace: true });
  };
  const rows = list.data ?? [];
  return (
    <div className="cp-kb">
      <Card className="cp-kb__cats">
        <CardHeader title="Kategorien" icon={<FolderOpen size={18} aria-hidden />} actions={canEdit ? <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => setCatModal(true)} aria-label="Eigene Kategorie anlegen" /> : null} />
        <ul className="cp-catlist">
          <li>
            <button type="button" aria-pressed={!categoryId} onClick={() => setParam('category', null)}>
              <span>Alle Kategorien</span>
              <span className="cp-pill">{(cats.data ?? []).reduce((n, c) => n + c.total, 0)}</span>
            </button>
          </li>
          {(cats.data ?? []).map((c) => (
            <li key={c.id}>
              <button type="button" aria-pressed={categoryId === c.id} onClick={() => setParam('category', c.id)}>
                <span>
                  {c.name}
                  {!c.systemKey ? <span className="muted small"> · eigene</span> : null}
                </span>
                <span className="cp-pill" title={`${c.confirmed} bestätigt, ${c.review} zu prüfen`}>
                  {c.total}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      <div className="stack" style={{ gap: 12, minWidth: 0 }}>
        <div className="cp-toolbar">
          <span className="cp-search">
            <Search size={16} aria-hidden />
            <input type="search" aria-label="Wissen durchsuchen" placeholder="Titel, Inhalt oder Tag suchen …" value={search} onChange={(e) => setSearch(e.target.value)} />
          </span>
          <Select aria-label="Status filtern" value={status} onChange={(e) => setParam('status', e.target.value || null)}>
            <option value="">Alle aktiven</option>
            <option value="review">Zu prüfen (Entwurf/veraltet)</option>
            <option value="confirmed">Bestätigt</option>
            <option value="draft">Entwurf</option>
            <option value="outdated">Veraltet</option>
            <option value="archived">Archiviert</option>
          </Select>
          {canEdit ? (
            <Button variant="primary" icon={<Plus size={16} />} onClick={() => setEditor({ entry: null })}>
              Wissen hinzufügen
            </Button>
          ) : null}
        </div>
        {list.isLoading ? (
          <Skeleton height={240} />
        ) : !rows.length ? (
          <EmptyState icon={<BookOpen size={28} />} title="Keine Einträge" text="Lege Wissen manuell an oder importiere Website und Dokumente. Die KI nutzt nur bestätigte, gültige Einträge." />
        ) : (
          <ul className="cp-entries">
            {rows.map((r) => (
              <li key={r.id}>
                <button type="button" className="cp-entry" onClick={() => setParam('entry', r.id)}>
                  <span className="cp-entry__head">
                    <strong>{r.title}</strong>
                    <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <Badge tone={STATUS_TONE[r.status]}>{KNOWLEDGE_STATUS_LABEL[r.status]}</Badge>
                      {r.expired ? <Badge tone="warning">Abgelaufen</Badge> : null}
                      {r.openConflicts ? (
                        <Badge tone="error">
                          <AlertTriangle size={12} aria-hidden /> Widerspruch
                        </Badge>
                      ) : null}
                      {r.status === 'confirmed' && r.usable ? (
                        <Badge tone="success">
                          <ShieldCheck size={12} aria-hidden /> von KI genutzt
                        </Badge>
                      ) : null}
                    </span>
                  </span>
                  <span className="small cp-entry__body">{r.body.length > 220 ? `${r.body.slice(0, 220)} …` : r.body}</span>
                  <span className="muted small">
                    {r.categoryName ?? 'Ohne Kategorie'} · {KNOWLEDGE_SOURCE_LABEL[r.sourceType]}
                    {r.sourceRef ? ` (${r.sourceRef.startsWith('http') ? new URL(r.sourceRef).pathname || '/' : r.sourceRef})` : ''} · v{r.version}
                    {r.offerName ? ` · Angebot: ${r.offerName}` : ''}
                    {r.validUntil ? ` · gültig bis ${formatDateTimeDe(r.validUntil)}` : ''}
                    {r.lastReviewedAt ? ` · geprüft ${formatDateTimeDe(r.lastReviewedAt)}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {editor ? <EntryEditor entry={editor.entry} categories={cats.data ?? []} onClose={() => setEditor(null)} /> : null}
      {entryId ? <EntryDetail id={entryId} onClose={() => setParam('entry', null)} onEdit={(e) => setEditor({ entry: e })} /> : null}
      <CategoryModal open={catModal} onClose={() => setCatModal(false)} />
    </div>
  );
}

function CategoryModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const create = useActionMutation('knowledge.createCategory', {
    invalidate: KNOWLEDGE_INVALIDATE,
    onSuccess: () => {
      setName('');
      setDescription('');
      onClose();
    },
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Eigene Kategorie anlegen"
      footer={
        <Button variant="primary" loading={create.isPending} disabled={name.trim().length < 2} onClick={() => create.mutate({ name: name.trim(), description: description.trim() })}>
          Anlegen
        </Button>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <Field label="Name">{(p) => <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoFocus />}</Field>
        <Field label="Beschreibung (optional)">{(p) => <Input {...p} value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

interface TeamMember {
  userId: string;
  displayName: string | null;
  email: string;
  status: string;
}

function EntryEditor({ entry, categories, onClose }: { entry: KnowledgeEntryRow | null; categories: KnowledgeCategory[]; onClose: () => void }) {
  const offers = useQuery({ queryKey: ['offers'], queryFn: () => apiGet<{ id: string; name: string; status: string }[]>('/api/offers') });
  const team = useQuery({ queryKey: ['team'], queryFn: () => apiGet<TeamMember[]>('/api/team') });
  const defaultCat = categories.find((c) => c.systemKey === 'faq_objections')?.id ?? categories[0]?.id ?? '';
  const [f, setF] = useState({
    title: entry?.title ?? '',
    body: entry?.body ?? '',
    categoryId: entry?.categoryId ?? defaultCat,
    offerId: entry?.offerId ?? '',
    validFrom: entry?.validFrom?.slice(0, 10) ?? '',
    validUntil: entry?.validUntil?.slice(0, 10) ?? '',
    ownerUserId: entry?.ownerUserId ?? '',
    tags: entry?.tags.join(', ') ?? '',
  });
  const close = { invalidate: KNOWLEDGE_INVALIDATE, onSuccess: onClose };
  const create = useActionMutation('knowledge.createEntry', close);
  const update = useActionMutation('knowledge.updateEntry', close);
  const day = (d: string, end = false) => (d ? new Date(`${d}T${end ? '23:59:59' : '00:00:00'}`).toISOString() : null);
  const tags = f.tags
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 10);
  const base = { title: f.title.trim(), body: f.body.trim(), categoryId: f.categoryId || undefined, offerId: f.offerId || null, validFrom: day(f.validFrom), validUntil: day(f.validUntil, true), ownerUserId: f.ownerUserId || null, tags };
  const valid = base.title.length >= 2 && base.body.length >= 2;
  const contentChanged = entry && (entry.title !== base.title || entry.body !== base.body);
  return (
    <Modal
      open
      onClose={onClose}
      wide
      title={entry ? 'Wissenseintrag bearbeiten' : 'Wissen hinzufügen'}
      footer={
        entry ? (
          <Button variant="primary" loading={update.isPending} disabled={!valid} onClick={() => update.mutate({ entryId: entry.id, ...base })}>
            Speichern{contentChanged ? ' (neue Version)' : ''}
          </Button>
        ) : (
          <span className="row" style={{ gap: 8 }}>
            <Button loading={create.isPending} disabled={!valid} onClick={() => create.mutate({ ...base, confirm: false })}>
              Als Entwurf speichern
            </Button>
            <Button variant="primary" icon={<Check size={16} />} loading={create.isPending} disabled={!valid} onClick={() => create.mutate({ ...base, confirm: true })}>
              Speichern & bestätigen
            </Button>
          </span>
        )
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <Field label="Titel">{(p) => <Input {...p} value={f.title} maxLength={160} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus />}</Field>
        <Field label="Inhalt" hint="Nur belegbare Angaben. Preise, Rabatte und Garantien nur, wenn sie verbindlich gelten.">
          {(p) => <Textarea {...p} rows={8} maxLength={20000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />}
        </Field>
        <div className="grid grid--2">
          <Field label="Kategorie">
            {(p) => (
              <Select {...p} value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Angebot (optional)">
            {(p) => (
              <Select {...p} value={f.offerId} onChange={(e) => setF({ ...f, offerId: e.target.value })}>
                <option value="">Kein bestimmtes Angebot</option>
                {(offers.data ?? []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Gültig ab (optional)">{(p) => <Input {...p} type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} />}</Field>
          <Field label="Gültig bis (optional)">{(p) => <Input {...p} type="date" value={f.validUntil} onChange={(e) => setF({ ...f, validUntil: e.target.value })} />}</Field>
          <Field label="Zuständige Person">
            {(p) => (
              <Select {...p} value={f.ownerUserId} onChange={(e) => setF({ ...f, ownerUserId: e.target.value })}>
                <option value="">Keine</option>
                {(team.data ?? [])
                  .filter((m) => m.status === 'active')
                  .map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.displayName || m.email}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label="Tags (kommagetrennt)">{(p) => <Input {...p} value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} />}</Field>
        </div>
        {entry && contentChanged && entry.status === 'confirmed' ? (
          <Notice tone="warning">Inhaltliche Änderungen erzeugen eine neue Version. Sie wird erst nach erneuter Bestätigung von der KI genutzt.</Notice>
        ) : null}
      </div>
    </Modal>
  );
}

function EntryDetail({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (e: KnowledgeEntryRow) => void }) {
  const canEdit = useCanEditProfile();
  const q = useQuery({ queryKey: ['knowledge-entry', id], queryFn: () => apiGet<KnowledgeEntryDetail>(`/api/knowledge/entries/${id}`) });
  const setStatus = useActionMutation('knowledge.setStatus', { invalidate: KNOWLEDGE_INVALIDATE });
  const restore = useActionMutation('knowledge.restoreVersion', { invalidate: KNOWLEDGE_INVALIDATE });
  const [diffOf, setDiffOf] = useState<number | null>(null);
  const d = q.data;
  const e = d?.entry;
  const current = d?.versions.find((v) => v.version === e?.version);
  const compare = d?.versions.find((v) => v.version === diffOf);
  const lines = useMemo(() => (compare && current ? diffLines(`${compare.title}\n\n${compare.body}`, `${current.title}\n\n${current.body}`) : []), [compare, current]);
  return (
    <Panel open onClose={onClose} wide title={e?.title ?? 'Wissenseintrag'} subtitle={e ? `${e.categoryName ?? 'Ohne Kategorie'} · Version ${e.version}` : undefined}>
      {!d || !e ? (
        <Skeleton height={300} />
      ) : (
        <div className="stack" style={{ gap: 16 }}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Badge tone={STATUS_TONE[e.status]}>{KNOWLEDGE_STATUS_LABEL[e.status]}</Badge>
            {e.expired ? <Badge tone="warning">Abgelaufen</Badge> : null}
            {e.usable ? <Badge tone="success">Wird von der KI genutzt</Badge> : <Badge tone="neutral">Wird von der KI nicht genutzt</Badge>}
          </div>
          {d.conflicts.filter((c) => c.status === 'open').map((c) => (
            <Notice key={c.id} tone="error" title="Widerspruch erkannt">
              {c.detail}{' '}
              <Link to="/settings/company/knowledge?tab=conflicts" onClick={onClose}>
                Zu den Widersprüchen
              </Link>
            </Notice>
          ))}
          <p className="cp-body">{e.body}</p>
          <dl className="cp-meta">
            <dt>Quelle</dt>
            <dd>
              {KNOWLEDGE_SOURCE_LABEL[e.sourceType]}
              {e.sourceTitle ? ` · ${e.sourceTitle}` : ''}
              {e.sourceRef && !e.sourceRef.startsWith('http') ? ` · ${e.sourceRef}` : ''}
              {e.sourceUrl ? (
                <>
                  {' '}
                  ·{' '}
                  <a href={e.sourceUrl} target="_blank" rel="noopener noreferrer">
                    Seite öffnen <ExternalLink size={12} aria-hidden />
                  </a>
                </>
              ) : null}
              {e.sourceStatus === 'archived' ? <Badge tone="error">Quelle archiviert</Badge> : null}
            </dd>
            {d.sourceExcerpt ? (
              <>
                <dt>Beleg (Auszug)</dt>
                <dd className="cp-quote">„{d.sourceExcerpt}“</dd>
              </>
            ) : null}
            {e.retrievedAt ? (
              <>
                <dt>Abgerufen</dt>
                <dd>{formatDateTimeDe(e.retrievedAt)}</dd>
              </>
            ) : null}
            <dt>Gültigkeit</dt>
            <dd>{e.validFrom || e.validUntil ? `${e.validFrom ? `ab ${formatDateTimeDe(e.validFrom)}` : ''}${e.validUntil ? ` bis ${formatDateTimeDe(e.validUntil)}` : ''}` : 'unbegrenzt'}</dd>
            <dt>Zuletzt geprüft</dt>
            <dd>{e.lastReviewedAt ? formatDateTimeDe(e.lastReviewedAt) : 'noch nie bestätigt'}</dd>
            <dt>Zuständig</dt>
            <dd>{e.ownerName ?? '–'}</dd>
            {e.offerName ? (
              <>
                <dt>Angebot</dt>
                <dd>{e.offerName}</dd>
              </>
            ) : null}
            {e.tags.length ? (
              <>
                <dt>Tags</dt>
                <dd>{e.tags.join(', ')}</dd>
              </>
            ) : null}
          </dl>
          {canEdit ? (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {e.status !== 'confirmed' && e.status !== 'archived' ? (
                <Button variant="primary" icon={<Check size={16} />} loading={setStatus.isPending} onClick={() => setStatus.mutate({ entryId: e.id, status: 'confirmed' })}>
                  Bestätigen
                </Button>
              ) : null}
              {e.status === 'confirmed' ? (
                <Button onClick={() => setStatus.mutate({ entryId: e.id, status: 'confirmed' })} loading={setStatus.isPending} icon={<RefreshCw size={16} />}>
                  Erneut als aktuell bestätigen
                </Button>
              ) : null}
              {e.status !== 'archived' ? (
                <Button icon={<Pencil size={16} />} onClick={() => onEdit(e)}>
                  Bearbeiten
                </Button>
              ) : null}
              {e.status === 'confirmed' ? (
                <Button variant="ghost" onClick={() => setStatus.mutate({ entryId: e.id, status: 'outdated' })}>
                  Als veraltet markieren
                </Button>
              ) : null}
              {e.status !== 'archived' ? (
                <Button variant="ghost" icon={<Archive size={16} />} onClick={() => setStatus.mutate({ entryId: e.id, status: 'archived' })}>
                  Archivieren
                </Button>
              ) : null}
            </div>
          ) : null}
          <div>
            <h3 className="cp-h3">
              <History size={16} aria-hidden /> Versionen
            </h3>
            <ul className="cp-versions">
              {d.versions.map((v) => (
                <li key={v.version}>
                  <span>
                    <strong>Version {v.version}</strong> <Badge tone={STATUS_TONE[v.status]}>{KNOWLEDGE_STATUS_LABEL[v.status]}</Badge>
                    <span className="muted small" style={{ display: 'block' }}>
                      {formatDateTimeDe(v.createdAt)} · {v.changedByName ?? (v.changedByType === 'import' ? 'Import' : v.changedByType === 'ai' ? 'Growth AI' : v.changedByType === 'system' ? 'System' : '–')}
                    </span>
                  </span>
                  {v.version !== e.version ? (
                    <span className="row" style={{ gap: 6 }}>
                      <Button size="sm" variant="ghost" onClick={() => setDiffOf(diffOf === v.version ? null : v.version)}>
                        {diffOf === v.version ? 'Vergleich ausblenden' : 'Mit aktueller vergleichen'}
                      </Button>
                      {canEdit ? (
                        <Button size="sm" onClick={() => restore.mutate({ entryId: e.id, version: v.version })} loading={restore.isPending}>
                          Wiederherstellen
                        </Button>
                      ) : null}
                    </span>
                  ) : (
                    <span className="muted small">aktuell</span>
                  )}
                </li>
              ))}
            </ul>
            {lines.length ? (
              <pre className="cp-diff" aria-label={`Unterschiede zwischen Version ${diffOf} und Version ${e.version}`}>
                {lines.map((l, i) => (
                  <span key={i} className={`cp-diff__${l.type}`}>
                    {l.type === 'added' ? '+ ' : l.type === 'removed' ? '− ' : '  '}
                    {l.text}
                    {'\n'}
                  </span>
                ))}
              </pre>
            ) : null}
          </div>
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- Quellen & Importe

function SourcesView({ overview }: { overview: CompanyOverview | undefined }) {
  const canEdit = useCanEditProfile();
  const q = useQuery({
    queryKey: ['knowledge-sources'],
    queryFn: () => apiGet<KnowledgeSourceRow[]>('/api/knowledge/sources'),
    refetchInterval: (query) => ((query.state.data ?? []).some((s) => s.status === 'queued' || s.status === 'processing') ? 3000 : false),
  });
  const [modal, setModal] = useState<'website' | 'document' | 'existing' | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const reimport = useActionMutation('knowledge.reimportSource', { invalidate: [['knowledge-sources']] });
  const archive = useActionMutation('knowledge.archiveSource', { invalidate: [...KNOWLEDGE_INVALIDATE, ['knowledge-sources']] });
  const rows = q.data ?? [];
  return (
    <div className="stack" style={{ gap: 12 }}>
      {canEdit ? (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Button icon={<Globe size={16} />} onClick={() => setModal('website')}>
            Website analysieren
          </Button>
          <Button icon={<FileText size={16} />} onClick={() => setModal('document')}>
            Dokumente hochladen
          </Button>
          <Button icon={<FolderOpen size={16} />} onClick={() => setModal('existing')}>
            Bestehende Inhalte übernehmen
          </Button>
        </div>
      ) : null}
      {q.isLoading ? (
        <Skeleton height={200} />
      ) : !rows.length ? (
        <EmptyState icon={<Globe size={28} />} title="Noch keine Importe" text="Importiere deine Website oder Dokumente. Vorschläge erscheinen als Entwurf und werden erst nach deiner Bestätigung genutzt." />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Quelle</th>
                <th>Status</th>
                <th>Ergebnis</th>
                <th>Abgerufen</th>
                <th aria-label="Aktionen" />
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id}>
                  <td>
                    <button type="button" className="link-btn" onClick={() => setDetail(s.id)}>
                      {s.kind === 'website' ? <Globe size={14} aria-hidden /> : <FileText size={14} aria-hidden />} {s.title}
                    </button>
                    <span className="muted small" style={{ display: 'block' }}>
                      {s.kind === 'website' ? s.url : `${s.fileName ?? ''}${s.sizeBytes ? ` · ${Math.max(1, Math.round(s.sizeBytes / 1024))} KB` : ''}`}
                    </span>
                  </td>
                  <td>
                    <Badge tone={s.status === 'ready' ? 'success' : s.status === 'failed' ? 'error' : s.status === 'archived' ? 'neutral' : 'warning'}>{KNOWLEDGE_IMPORT_STATUS_LABEL[s.status]}</Badge>
                    {s.kind === 'document' && s.scanStatus === 'not_scanned' && s.status === 'ready' ? (
                      <span className="muted small" style={{ display: 'block' }}>
                        nicht auf Schadsoftware geprüft
                      </span>
                    ) : null}
                    {s.error ? (
                      <span className="small text-error" style={{ display: 'block' }}>
                        {s.error}
                      </span>
                    ) : null}
                  </td>
                  <td className="small">
                    {s.status === 'ready' || s.status === 'archived' ? (
                      <>
                        {s.entries} Einträge ({s.confirmed} bestätigt)
                        <span className="muted" style={{ display: 'block' }}>
                          {s.method === 'ai' ? 'KI-Extraktion mit Quellenprüfung' : 'Regelbasiert nach Überschriften (ohne KI)'}
                          {s.stats.dropped ? ` · ${s.stats.dropped} ungeprüfte Vorschläge verworfen` : ''}
                        </span>
                      </>
                    ) : (
                      '–'
                    )}
                  </td>
                  <td className="small">{s.retrievedAt ? formatDateTimeDe(s.retrievedAt) : '–'}</td>
                  <td>
                    {canEdit && s.status !== 'archived' ? (
                      <span className="row" style={{ gap: 6 }}>
                        {s.status === 'ready' || s.status === 'failed' ? (
                          <Button size="sm" variant="ghost" icon={<RefreshCw size={14} />} onClick={() => reimport.mutate({ sourceId: s.id })}>
                            Erneut abrufen
                          </Button>
                        ) : null}
                        {s.status !== 'processing' ? (
                          <Button size="sm" variant="ghost" icon={<Archive size={14} />} onClick={() => archive.mutate({ sourceId: s.id })}>
                            Archivieren
                          </Button>
                        ) : null}
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">Archivierte Quellen fließen nicht mehr in KI-Antworten ein; daraus entstandene Einträge werden mit archiviert.</p>
      <WebsiteImportModal open={modal === 'website'} onClose={() => setModal(null)} />
      <DocumentImportModal open={modal === 'document'} onClose={() => setModal(null)} available={overview?.importInfo.documentImportAvailable ?? true} scanned={overview?.importInfo.malwareScan ?? false} />
      <ExistingContentModal open={modal === 'existing'} onClose={() => setModal(null)} />
      {detail ? <SourceDetail id={detail} onClose={() => setDetail(null)} /> : null}
    </div>
  );
}

const PROFILE_FIELD_LABEL: Record<string, string> = { description: 'Beschreibung', industry: 'Branche', location: 'Standort', website: 'Website', contactEmail: 'Kontakt-E-Mail', contactPhone: 'Kontakttelefon', legalForm: 'Rechtsform' };
const PAGE_STATUS: Record<string, [string, 'success' | 'neutral' | 'warning' | 'error']> = { imported: ['gelesen', 'success'], skipped: ['übersprungen', 'neutral'], blocked: ['nicht erlaubt', 'warning'], failed: ['fehlgeschlagen', 'error'] };

function SourceDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const canEdit = useCanEditProfile();
  const q = useQuery({ queryKey: ['knowledge-source', id], queryFn: () => apiGet<KnowledgeSourceDetail>(`/api/knowledge/sources/${id}`) });
  const apply = useActionMutation('knowledge.applySuggestion', { invalidate: [['knowledge-source', id], ['company'], ['company-overview'], ['offers']] });
  const s = q.data?.source;
  const profile = Object.entries(s?.suggestions.profile ?? {});
  const offers = s?.suggestions.offers ?? [];
  return (
    <Panel open onClose={onClose} wide title={s?.title ?? 'Quelle'} subtitle={s ? `${s.kind === 'website' ? 'Website' : 'Dokument'} · ${KNOWLEDGE_IMPORT_STATUS_LABEL[s.status]}` : undefined}>
      {!s ? (
        <Skeleton height={300} />
      ) : (
        <div className="stack" style={{ gap: 16 }}>
          {s.error ? <Notice tone="error">{s.error}</Notice> : null}
          <p className="small muted" style={{ margin: 0 }}>
            {s.retrievedAt ? `Abgerufen am ${formatDateTimeDe(s.retrievedAt)}. ` : ''}
            {s.method === 'ai' ? 'Vorschläge per KI erstellt; jedes Zitat und jeder Betrag wurde gegen den Quelltext geprüft.' : s.method === 'rules' ? 'Vorschläge regelbasiert nach Überschriften gebildet (ohne KI).' : ''}{' '}
            <Link to={`/settings/company/knowledge?category=&status=review`} onClick={onClose}>
              Einträge prüfen
            </Link>
          </p>
          {profile.length || offers.length ? (
            <Card>
              <CardHeader title="Vorschläge für dein Profil" subtitle="Werden erst nach deiner Übernahme gespeichert." />
              <ul className="cp-suggestions">
                {profile.map(([field, v]) => (
                  <li key={field}>
                    <span>
                      <strong>{PROFILE_FIELD_LABEL[field] ?? field}:</strong> {v!.value}
                      <span className="muted small" style={{ display: 'block' }}>
                        Quelle: {v!.sourceRef}
                      </span>
                    </span>
                    {canEdit ? (
                      <Button size="sm" onClick={() => apply.mutate({ kind: 'profile', sourceId: s.id, field })} loading={apply.isPending}>
                        Übernehmen
                      </Button>
                    ) : null}
                  </li>
                ))}
                {offers.map((o, i) => (
                  <li key={`${o.name}-${i}`}>
                    <span>
                      <strong>Angebot:</strong> {o.name}
                      {o.priceText ? ` · ${o.priceText}` : ''}
                      <span className="muted small" style={{ display: 'block' }}>
                        {o.description.slice(0, 200)} · Quelle: {o.sourceRef}
                      </span>
                    </span>
                    {canEdit ? (
                      <Button size="sm" onClick={() => apply.mutate({ kind: 'offer', sourceId: s.id, index: i })} loading={apply.isPending}>
                        Als Entwurf anlegen
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
          <div>
            <h3 className="cp-h3">{s.kind === 'website' ? 'Abgerufene Seiten' : 'Gelesene Abschnitte'}</h3>
            <ul className="cp-pages">
              {s.pages.map((p, i) => (
                <li key={`${p.ref}-${i}`}>
                  <Badge tone={PAGE_STATUS[p.status]![1]}>{PAGE_STATUS[p.status]![0]}</Badge>
                  <span className="small">
                    {p.ref.startsWith('http') ? (
                      <a href={p.ref} target="_blank" rel="noopener noreferrer">
                        {p.title || p.ref}
                      </a>
                    ) : (
                      `${p.ref}${p.title ? ` – ${p.title}` : ''}`
                    )}
                    {p.reason ? <span className="muted"> · {p.reason}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- Widersprüche

function ConflictsView({ rows }: { rows: KnowledgeConflict[] | undefined }) {
  const canEdit = useCanEditProfile();
  const dismiss = useActionMutation('knowledge.dismissConflict', { invalidate: KNOWLEDGE_INVALIDATE });
  if (!rows) return <Skeleton height={160} />;
  if (!rows.length) return <EmptyState icon={<ShieldCheck size={28} />} title="Keine offenen Widersprüche" text="Abweichende Preise und widersprüchliche Doppeleinträge werden hier angezeigt – nie still aufgelöst." />;
  return (
    <div className="stack" style={{ gap: 12 }}>
      <Notice tone="warning">Betroffene Einträge werden der KI nicht als Fakt gegeben, bis du den Widerspruch geklärt hast. Korrigiere den Eintrag oder das Angebot – oder markiere den Fall nach Prüfung als „kein Widerspruch“.</Notice>
      {rows.map((c) => (
        <Card key={c.id}>
          <div className="row row--between" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div style={{ flex: '1 1 320px' }}>
              <strong className="row" style={{ gap: 6 }}>
                <CircleAlert size={16} aria-hidden className="text-error" /> {c.kind === 'price' ? 'Widersprüchliche Preisangabe' : 'Abweichender Doppeleintrag'}: {c.subject}
              </strong>
              <p className="small" style={{ margin: '6px 0' }}>
                {c.detail}
              </p>
              <ul className="cp-refs">
                {c.refs.map((r) => (
                  <li key={`${r.type}${r.id}`} className="small">
                    {r.type === 'offer' ? (
                      <Link to={`/settings/company/offers?offer=${r.id}`}>Angebot „{r.label}“</Link>
                    ) : (
                      <Link to={`/settings/company/knowledge?entry=${r.id}`}>Eintrag „{r.label}“</Link>
                    )}
                    {r.values.length ? <span className="muted"> · {r.values.join(' / ')}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
            {canEdit ? (
              <Button size="sm" variant="ghost" onClick={() => dismiss.mutate({ conflictId: c.id })} loading={dismiss.isPending}>
                Geprüft: kein Widerspruch
              </Button>
            ) : null}
          </div>
        </Card>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Wissenspflege (U36)

function CareView({ health }: { health: KnowledgeHealth | undefined }) {
  if (!health) return <Skeleton height={160} />;
  if (!health.items.length) return <EmptyState icon={<ShieldCheck size={28} />} title="Alles aktuell" text="Keine Lücken, abgelaufenen Einträge oder Widersprüche erkannt." />;
  return (
    <Card>
      <CardHeader title="Vorschläge zur Wissenspflege" subtitle="Growth AI prüft täglich auf Lücken, veraltete Inhalte und Widersprüche und meldet wichtige Punkte einmal pro Woche." />
      <ul className="cp-care">
        {health.items.map((i) => (
          <li key={i.key} className={`cp-care__item cp-care__item--${i.level}`}>
            {i.level === 'warning' ? <AlertTriangle size={16} aria-hidden /> : <CircleAlert size={16} aria-hidden />}
            <span>
              <strong>{i.title}</strong>
              <span className="muted small" style={{ display: 'block' }}>
                {i.detail}
              </span>
            </span>
            <Link className="btn btn--sm" to={i.linkPath}>
              Öffnen
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

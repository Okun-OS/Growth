/**
 * Superadmin – Feature-Management mit abgesichertem Rollout (SA29/SA32), Änderungsprotokoll (SA32) und
 * Schnellaktionen (SA32). Schnellaktionen verlinken nur auf bestehende, für die Rolle erlaubte Vorgänge; Gutschrift,
 * Sperre, Rollout und Notfall verlangen dort ihre eigene Bestätigung. Das Änderungsprotokoll dokumentiert Versionen –
 * die Auslieferung selbst erfolgt über den Release-Prozess des Hostings.
 */
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Building2, CircleStop, FileClock, Flag, History, LifeBuoy, Megaphone, Plus, Receipt, RotateCcw, Search, ShieldAlert, Sparkles, UserPlus, Zap } from 'lucide-react';
import { formatDateTimeDe, type StaffRole } from '@okun/shared';
import { errorMessage } from '../../app/api';
import { Badge, Button, EmptyState, ErrorState, Field, Input, Modal, Notice, Select, Skeleton, Textarea } from '../../components/ui';
import { hasRole, useStaff } from './AdminApp';
import { PageHead, useAdmin, useAdminPost } from './AdminPages';

// ---------------------------------------------------------------- Schnellaktionen

const QUICK: { to: string; label: string; hint: string; icon: ReactNode; roles?: StaffRole[] }[] = [
  { to: '/admin/tenants', label: 'Kunden suchen', hint: 'Details, Verträge, Support', icon: <Search size={18} /> },
  { to: '/admin/tenants', label: 'Kunden anlegen', hint: 'mit Einladung an die Inhaberin bzw. den Inhaber', icon: <UserPlus size={18} />, roles: ['management', 'support'] },
  { to: '/admin/billing', label: 'Reklamation entscheiden', hint: 'Gutschrift nur mit Begründung', icon: <Receipt size={18} />, roles: ['management', 'finance'] },
  { to: '/admin/tenants', label: 'Kunden sperren', hint: 'im Kundendetail – Auswirkungen und Begründung', icon: <ShieldAlert size={18} />, roles: ['management'] },
  { to: '/admin/flags', label: 'Funktion ausrollen', hint: 'für alle nur mit Begründung und Schlüssel', icon: <Flag size={18} />, roles: ['management', 'tech'] },
  { to: '/admin/changelog', label: 'Änderung dokumentieren', hint: 'Version, Teststatus, Zielgruppe', icon: <Megaphone size={18} />, roles: ['management', 'tech'] },
  { to: '/admin/support', label: 'Support-Zugriff', hint: 'zeitlich begrenzt, protokolliert', icon: <LifeBuoy size={18} />, roles: ['management', 'support', 'tech'] },
  { to: '/admin/system', label: 'Notfall-Pausierung', hint: 'mit Bestätigungswort', icon: <CircleStop size={18} />, roles: ['management', 'tech'] },
  { to: '/admin/assistant', label: 'Lagebericht', hint: 'Analyse und Maßnahmenentwürfe', icon: <Sparkles size={18} /> },
  { to: '/admin/audit', label: 'Audit-Log', hint: 'wer hat was wann geändert', icon: <FileClock size={18} />, roles: ['management', 'tech', 'audit'] },
];

export function QuickActionsCard() {
  const staff = useStaff();
  const items = QUICK.filter((q) => !q.roles || hasRole(staff, ...q.roles));
  return (
    <section className="card" aria-labelledby="quick-actions-title">
      <h2 className="card__title" id="quick-actions-title">
        <Zap size={20} aria-hidden /> Schnellaktionen
      </h2>
      <p className="muted small" style={{ margin: '0 0 10px' }}>
        Verlinkt auf die bestehenden Vorgänge – Bestätigungen und Begründungen verlangt der jeweilige Vorgang.
      </p>
      <ul className="quick-actions">
        {items.map((q) => (
          <li key={q.label}>
            <Link to={q.to} className="quick-actions__item">
              <span className="quick-actions__icon" aria-hidden>
                {q.icon}
              </span>
              <span>
                <strong>{q.label}</strong>
                <span className="muted small">{q.hint}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- Feature-Management

interface FlagRow {
  key: string;
  description: string;
  defaultEnabled: boolean;
  dependsOn: string[];
  updatedAt: string;
  /** Wo das Flag im Code wirkt; null = vorbereitet, noch ohne Wirkung */
  effect: string | null;
  dependents: string[];
  assignments: { tenantId: string; tenantName: string; enabled: boolean; updatedAt: string }[];
  history: { action: string; changes: Record<string, unknown>; at: string; staffName: string | null; tenantName: string | null }[];
}

const GLOBAL_STOP = 'global_job_stop';
const FLAG_ACTION: Record<string, string> = {
  'feature_flag.created': 'angelegt',
  'feature_flag.changed': 'geändert',
  'feature_flag.rolled_out': 'für alle eingeschaltet',
  'feature_flag.rolled_back': 'für alle ausgeschaltet',
  'feature_flag.assigned': 'Kundenzuweisung',
  'feature_flag.assignment_removed': 'Zuweisung entfernt',
  'system.global_stop': 'globaler Stopp',
};

export function AdminFlagsPage() {
  const staff = useStaff();
  const can = hasRole(staff, 'tech', 'management');
  const q = useAdmin<FlagRow[]>(['flags'], '/api/admin/flags');
  const [rollout, setRollout] = useState<FlagRow | null>(null);
  const [assign, setAssign] = useState<{ flag: FlagRow; tenant?: { id: string; name: string } } | null>(null);
  const flags = q.data ?? [];
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<Flag size={28} />} title="Feature-Management" subtitle="Funktionen für interne Tests oder ausgewählte Kunden aktivieren – Rollout für alle nur mit Bestätigung, jede Änderung im Verlauf." />
      {q.isLoading ? <Skeleton height={200} /> : null}
      {q.isError ? <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} /> : null}
      {q.data && !flags.length ? <EmptyState title="Noch keine Feature Flags" /> : null}
      {flags.map((f) => {
        const stop = f.key === GLOBAL_STOP;
        return (
          <article key={f.key} className="card flag-card" aria-labelledby={`flag-${f.key}`}>
            <div className="flag-card__head">
              <div>
                <code id={`flag-${f.key}`} className="flag-card__key">
                  {f.key}
                </code>
                <p className="muted small" style={{ margin: '2px 0 0' }}>
                  {f.description || 'Ohne Beschreibung'}
                </p>
                {f.effect ? (
                  <p className="small" style={{ margin: '4px 0 0' }}>
                    <strong>Wirkung:</strong> {f.effect}
                  </p>
                ) : (
                  <p className="small" style={{ margin: '4px 0 0' }}>
                    <Badge tone="neutral">Vorbereitet</Badge> <span className="muted">noch ohne Wirkung im Code – ein Rollout ändert derzeit nichts.</span>
                  </p>
                )}
                {f.dependsOn.length ? <p className="small" style={{ margin: '4px 0 0' }}>Benötigt: {f.dependsOn.join(', ')}</p> : null}
                {f.dependents.length ? <p className="small muted" style={{ margin: '2px 0 0' }}>Wird benötigt von: {f.dependents.join(', ')}</p> : null}
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <Badge tone={stop ? (f.defaultEnabled ? 'error' : 'neutral') : f.defaultEnabled ? 'success' : 'neutral'}>{f.defaultEnabled ? 'Standard: für alle ein' : 'Standard: aus'}</Badge>
                {stop ? (
                  <span className="muted small">Steuerung unter Plattform-Status</span>
                ) : can ? (
                  <Button size="sm" variant={f.defaultEnabled ? 'danger' : 'primary'} onClick={() => setRollout(f)}>
                    {f.defaultEnabled ? 'Für alle zurücknehmen' : 'Für alle ausrollen'}
                  </Button>
                ) : null}
              </div>
            </div>
            {!stop ? (
              <div className="flag-card__assign">
                <span className="small">
                  <strong>Ausgewählte Kunden</strong> (haben Vorrang vor dem Standard):
                </span>
                {f.assignments.length ? (
                  <ul className="chip-list">
                    {f.assignments.map((a) => (
                      <li key={a.tenantId}>
                        <button type="button" className="chip" disabled={!can} onClick={() => setAssign({ flag: f, tenant: { id: a.tenantId, name: a.tenantName } })} title={can ? 'Zuweisung ändern oder entfernen' : undefined}>
                          {a.tenantName}: {a.enabled ? 'ein' : 'aus'}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="muted small">keine</span>
                )}
                {can ? (
                  <Button size="sm" icon={<Building2 size={14} />} onClick={() => setAssign({ flag: f })}>
                    Kunden festlegen
                  </Button>
                ) : null}
              </div>
            ) : null}
            {f.history.length ? (
              <details className="flag-card__history">
                <summary className="small">
                  <History size={14} aria-hidden /> Verlauf ({f.history.length})
                </summary>
                <ul className="list small">
                  {f.history.map((h, i) => (
                    <li key={i} className="list__item">
                      <span className="muted">{formatDateTimeDe(h.at)}</span> · {FLAG_ACTION[h.action] ?? h.action}
                      {h.tenantName ? ` · ${h.tenantName}` : ''}
                      {typeof h.changes.enabled === 'boolean' ? ` (${h.changes.enabled ? 'ein' : 'aus'})` : ''} · {h.staffName ?? 'System'}
                      {typeof h.changes.reason === 'string' ? <span className="muted"> – {h.changes.reason}</span> : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </article>
        );
      })}
      {can ? <CreateFlagForm flags={flags} /> : null}
      {rollout ? <RolloutModal flag={rollout} flags={flags} onClose={() => setRollout(null)} /> : null}
      {assign ? <AssignModal flag={assign.flag} tenant={assign.tenant} onClose={() => setAssign(null)} /> : null}
    </div>
  );
}

function CreateFlagForm({ flags }: { flags: FlagRow[] }) {
  const save = useAdminPost<{ key: string; description: string; defaultEnabled: false; dependsOn: string[]; reason: string }>('/api/admin/flags', [['flags']], 'Feature Flag angelegt (Standard aus)');
  const [key, setKey] = useState('');
  const [desc, setDesc] = useState('');
  const [deps, setDeps] = useState<string[]>([]);
  const candidates = flags.filter((f) => f.key !== GLOBAL_STOP);
  return (
    <form
      className="card stack"
      style={{ gap: 12 }}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ key, description: desc, defaultEnabled: false, dependsOn: deps, reason: 'Neues Flag angelegt (Standard aus)' }, { onSuccess: () => { setKey(''); setDesc(''); setDeps([]); } });
      }}
    >
      <h2 className="card__title" style={{ margin: 0 }}>
        <Plus size={18} aria-hidden /> Neues Flag
      </h2>
      <div className="grid grid--2">
        <Field label="Schlüssel (klein, mit _)">{(p) => <Input {...p} pattern="[a-z][a-z0-9_]{2,60}" value={key} onChange={(e) => setKey(e.target.value)} />}</Field>
        <Field label="Beschreibung">{(p) => <Input {...p} maxLength={300} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
      </div>
      {candidates.length ? (
        <fieldset className="rewrite-fields">
          <legend className="field__label">Abhängigkeiten (optional)</legend>
          {candidates.map((f) => (
            <label key={f.key} className="check">
              <input type="checkbox" checked={deps.includes(f.key)} onChange={(e) => setDeps((d) => (e.target.checked ? [...d, f.key] : d.filter((x) => x !== f.key)))} />
              <code>{f.key}</code>
            </label>
          ))}
        </fieldset>
      ) : null}
      <div>
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!/^[a-z][a-z0-9_]{2,60}$/.test(key)}>
          Anlegen (Standard aus)
        </Button>
      </div>
    </form>
  );
}

function RolloutModal({ flag, flags, onClose }: { flag: FlagRow; flags: FlagRow[]; onClose: () => void }) {
  const enabling = !flag.defaultEnabled;
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState('');
  const save = useAdminPost<{ key: string; defaultEnabled: boolean; reason: string; confirm: string }>('/api/admin/flags', [['flags']], enabling ? 'Für alle Kunden eingeschaltet' : 'Für alle Kunden zurückgenommen');
  const depsOff = enabling ? flag.dependsOn.filter((k) => !flags.find((f) => f.key === k)?.defaultEnabled) : [];
  const ok = reason.trim().length >= 10 && confirm.trim() === flag.key && !depsOff.length;
  return (
    <Modal
      open
      onClose={onClose}
      title={enabling ? `„${flag.key}“ für alle Kunden ausrollen?` : `„${flag.key}“ für alle Kunden zurücknehmen?`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant={enabling ? 'primary' : 'danger'} loading={save.isPending} disabled={!ok} onClick={() => save.mutate({ key: flag.key, defaultEnabled: enabling, reason, confirm }, { onSuccess: onClose })}>
            {enabling ? 'Für alle ausrollen' : 'Für alle zurücknehmen'}
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <Notice tone="warning">
          {enabling ? 'Die Funktion wird für alle Kunden aktiv, die keine eigene Zuweisung haben.' : 'Rückfall: Die Funktion wird für alle Kunden ohne eigene Zuweisung deaktiviert.'} Kundenzuweisungen ({flag.assignments.length}) haben weiterhin Vorrang.
        </Notice>
        {!flag.effect ? <Notice tone="info">Dieses Flag ist vorbereitet und hat noch keine Wirkung im Code.</Notice> : null}
        {depsOff.length ? <Notice tone="error">Erst die Abhängigkeiten für alle ausrollen: {depsOff.join(', ')}.</Notice> : null}
        {!enabling && flag.dependents.length ? <Notice tone="info">Abhängige Funktionen werden für die betroffenen Kunden ebenfalls inaktiv: {flag.dependents.join(', ')}.</Notice> : null}
        <Field label="Begründung (Audit-Log, mindestens 10 Zeichen)">{(p) => <Textarea {...p} rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        <Field label={`Zur Bestätigung den Schlüssel „${flag.key}“ eingeben`}>{(p) => <Input {...p} autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

function AssignModal({ flag, tenant, onClose }: { flag: FlagRow; tenant?: { id: string; name: string }; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(tenant ?? null);
  const current = picked ? flag.assignments.find((a) => a.tenantId === picked.id) : undefined;
  const [mode, setMode] = useState<'on' | 'off' | 'default'>(current ? (current.enabled ? 'off' : 'on') : 'on');
  const [reason, setReason] = useState('');
  const search = useAdmin<{ rows: { id: string; name: string }[] }>(['tenants', 'flag-assign', query], '/api/admin/tenants', { q: query, page: 1 }, { enabled: !picked && query.trim().length >= 2 });
  const save = useAdminPost<{ key: string; tenantId: string; enabled: boolean | null; reason: string }>('/api/admin/flags/assignments', [['flags']], 'Kundenzuweisung gespeichert');
  return (
    <Modal
      open
      onClose={onClose}
      title={`„${flag.key}“ für ausgewählte Kunden`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!picked || reason.trim().length < 5} onClick={() => picked && save.mutate({ key: flag.key, tenantId: picked.id, enabled: mode === 'default' ? null : mode === 'on', reason }, { onSuccess: onClose })}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        {picked ? (
          <p style={{ margin: 0 }}>
            Kunde: <strong>{picked.name}</strong>
            {current ? <span className="muted"> · derzeit {current.enabled ? 'ein' : 'aus'}</span> : <span className="muted"> · folgt dem Standard ({flag.defaultEnabled ? 'ein' : 'aus'})</span>}{' '}
            {!tenant ? (
              <button type="button" className="link-btn" onClick={() => setPicked(null)}>
                ändern
              </button>
            ) : null}
          </p>
        ) : (
          <>
            <Field label="Kunden suchen (mindestens 2 Zeichen)">{(p) => <Input {...p} value={query} onChange={(e) => setQuery(e.target.value)} />}</Field>
            {search.data?.rows.length ? (
              <ul className="list">
                {search.data.rows.slice(0, 8).map((t) => (
                  <li key={t.id} className="list__item">
                    <button type="button" className="link-btn" onClick={() => setPicked({ id: t.id, name: t.name })}>
                      {t.name}
                    </button>
                  </li>
                ))}
              </ul>
            ) : query.trim().length >= 2 && search.data ? (
              <p className="muted small">Kein Kunde gefunden.</p>
            ) : null}
          </>
        )}
        <Field label="Für diesen Kunden">
          {(p) => (
            <Select {...p} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="on">Einschalten</option>
              <option value="off">Ausschalten</option>
              <option value="default">Zuweisung entfernen (Standard gilt)</option>
            </Select>
          )}
        </Field>
        {mode === 'on' && flag.dependsOn.length ? <p className="muted small">Benötigt für diesen Kunden: {flag.dependsOn.join(', ')} – wird beim Speichern geprüft.</p> : null}
        <Field label="Begründung (Audit-Log)">{(p) => <Textarea {...p} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Änderungsprotokoll

interface ReleaseRow {
  id: string;
  version: string;
  title: string;
  notes: string;
  audience: 'internal' | 'customers';
  status: 'planned' | 'approved' | 'rolling_out' | 'released' | 'rolled_back';
  testStatus: 'unknown' | 'passed' | 'failed';
  statusReason: string | null;
  createdAt: string;
  releasedAt: string | null;
  createdByName: string | null;
  approvedByName: string | null;
}

const STATUS: Record<ReleaseRow['status'], [string, 'neutral' | 'success' | 'warning' | 'error' | 'info']> = {
  planned: ['Entwurf', 'neutral'],
  approved: ['Freigegeben', 'info'],
  rolling_out: ['Wird ausgeliefert', 'info'],
  released: ['Veröffentlicht', 'success'],
  rolled_back: ['Zurückgenommen', 'error'],
};
const TESTS: Record<ReleaseRow['testStatus'], [string, 'neutral' | 'success' | 'error']> = { unknown: ['Tests offen', 'neutral'], passed: ['Tests bestanden', 'success'], failed: ['Tests fehlgeschlagen', 'error'] };

export function AdminChangelogPage() {
  const staff = useStaff();
  const can = hasRole(staff, 'tech', 'management');
  const q = useAdmin<ReleaseRow[]>(['releases'], '/api/admin/releases');
  const [editing, setEditing] = useState<ReleaseRow | 'new' | null>(null);
  const [publishing, setPublishing] = useState<ReleaseRow | null>(null);
  const [rolling, setRolling] = useState<ReleaseRow | null>(null);
  const list = q.data ?? [];
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead
        icon={<Megaphone size={28} />}
        title="Änderungsprotokoll"
        subtitle="Versionen und Änderungen dokumentieren. Kundeneinträge erscheinen nach der Veröffentlichung unter „Neuigkeiten“ – die Auslieferung selbst erfolgt über den Release-Prozess des Hostings."
        actions={
          can ? (
            <Button variant="primary" icon={<Plus size={16} />} onClick={() => setEditing('new')}>
              Neuer Eintrag
            </Button>
          ) : undefined
        }
      />
      {q.isLoading ? <Skeleton height={200} /> : null}
      {q.isError ? <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} /> : null}
      {q.data && !list.length ? <EmptyState title="Noch keine Einträge" text="Dokumentiere hier Versionen mit Teststatus und Zielgruppe." /> : null}
      {list.map((r) => (
        <article key={r.id} className="card release-card">
          <div className="release-card__head">
            <h2 className="release-card__title">
              <span className="num">{r.version}</span> · {r.title}
            </h2>
            <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <Badge tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge>
              <Badge tone={r.audience === 'customers' ? 'info' : 'neutral'}>{r.audience === 'customers' ? 'Für Kunden' : 'Intern'}</Badge>
              <Badge tone={TESTS[r.testStatus][1]}>{TESTS[r.testStatus][0]}</Badge>
            </span>
          </div>
          {r.notes ? <p className="release-card__notes">{r.notes}</p> : null}
          {r.status === 'rolled_back' && r.statusReason ? <Notice tone="warning" title="Zurückgenommen">{r.statusReason}</Notice> : null}
          <p className="muted small" style={{ margin: 0 }}>
            Angelegt {formatDateTimeDe(r.createdAt)}
            {r.createdByName ? ` von ${r.createdByName}` : ''}
            {r.releasedAt ? ` · veröffentlicht ${formatDateTimeDe(r.releasedAt)}${r.approvedByName ? ` von ${r.approvedByName}` : ''}` : ''}
          </p>
          {can && (r.status === 'planned' || r.status === 'released') ? (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {r.status === 'planned' ? (
                <>
                  <Button size="sm" onClick={() => setEditing(r)}>
                    Bearbeiten
                  </Button>
                  <Button size="sm" variant="primary" disabled={r.testStatus === 'failed'} title={r.testStatus === 'failed' ? 'Mit fehlgeschlagenen Tests wird nichts veröffentlicht' : undefined} onClick={() => setPublishing(r)}>
                    Veröffentlichen
                  </Button>
                </>
              ) : (
                <Button size="sm" variant="danger" icon={<RotateCcw size={14} />} onClick={() => setRolling(r)}>
                  Zurücknehmen
                </Button>
              )}
            </div>
          ) : null}
        </article>
      ))}
      {editing ? <ReleaseEditor row={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}
      {publishing ? <PublishModal row={publishing} onClose={() => setPublishing(null)} /> : null}
      {rolling ? <RollbackModal row={rolling} onClose={() => setRolling(null)} /> : null}
    </div>
  );
}

function ReleaseEditor({ row, onClose }: { row: ReleaseRow | null; onClose: () => void }) {
  const [v, setV] = useState({ version: row?.version ?? '', title: row?.title ?? '', notes: row?.notes ?? '', audience: row?.audience ?? 'internal', testStatus: row?.testStatus ?? 'unknown' });
  const save = useAdminPost<typeof v & { id?: string }>('/api/admin/releases', [['releases']], row ? 'Entwurf gespeichert' : 'Eintrag als Entwurf angelegt');
  const validVersion = /^\d{1,4}\.\d{1,4}(\.\d{1,4})?([-+][0-9A-Za-z.-]{1,30})?$/.test(v.version.trim());
  return (
    <Modal
      open
      onClose={onClose}
      wide
      title={row ? `Entwurf ${row.version} bearbeiten` : 'Neuer Eintrag'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!validVersion || v.title.trim().length < 3} onClick={() => save.mutate({ ...v, ...(row ? { id: row.id } : {}) }, { onSuccess: onClose })}>
            Als Entwurf speichern
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="grid grid--2">
          <Field label="Version" hint="z. B. 1.4.0 oder 1.4.0-beta" error={v.version && !validVersion ? 'Format 1.2 oder 1.2.3' : null}>
            {(p) => <Input {...p} value={v.version} onChange={(e) => setV({ ...v, version: e.target.value })} />}
          </Field>
          <Field label="Titel">{(p) => <Input {...p} maxLength={140} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}</Field>
        </div>
        <Field label="Änderungen" hint="Was ist neu, was wurde verbessert oder behoben?">
          {(p) => <Textarea {...p} rows={6} maxLength={5000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}
        </Field>
        <div className="grid grid--2">
          <Field label="Zielgruppe">
            {(p) => (
              <Select {...p} value={v.audience} onChange={(e) => setV({ ...v, audience: e.target.value as ReleaseRow['audience'] })}>
                <option value="internal">Intern (nur Superadmin)</option>
                <option value="customers">Für Kunden („Neuigkeiten“)</option>
              </Select>
            )}
          </Field>
          <Field label="Teststatus">
            {(p) => (
              <Select {...p} value={v.testStatus} onChange={(e) => setV({ ...v, testStatus: e.target.value as ReleaseRow['testStatus'] })}>
                <option value="unknown">Offen</option>
                <option value="passed">Bestanden</option>
                <option value="failed">Fehlgeschlagen</option>
              </Select>
            )}
          </Field>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          Veröffentlichte Einträge werden nicht mehr verändert; Korrekturen erfolgen über eine neue Version oder eine begründete Rücknahme.
        </p>
      </div>
    </Modal>
  );
}

function PublishModal({ row, onClose }: { row: ReleaseRow; onClose: () => void }) {
  const publish = useAdminPost<{ id: string }>((b) => `/api/admin/releases/${b.id}/publish`, [['releases']], `Version ${row.version} veröffentlicht`);
  return (
    <Modal
      open
      onClose={onClose}
      title={`Version ${row.version} veröffentlichen?`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" loading={publish.isPending} onClick={() => publish.mutate({ id: row.id }, { onSuccess: onClose })}>
            Veröffentlichen
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 10 }}>
        {row.audience === 'customers' ? <Notice tone="info">Der Eintrag erscheint sofort für alle Kunden unter „Neuigkeiten“.</Notice> : <Notice tone="info">Interner Eintrag – nur im Superadmin sichtbar.</Notice>}
        {row.testStatus !== 'passed' ? <Notice tone="warning">Der Teststatus ist offen. Veröffentliche nur, wenn die Änderung geprüft ist.</Notice> : null}
        <p className="muted small" style={{ margin: 0 }}>
          Danach ist der Eintrag unveränderlich; die Veröffentlichung wird mit deinem Namen protokolliert.
        </p>
      </div>
    </Modal>
  );
}

function RollbackModal({ row, onClose }: { row: ReleaseRow; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const rollback = useAdminPost<{ id: string; reason: string }>((b) => `/api/admin/releases/${b.id}/rollback`, [['releases']], `Version ${row.version} zurückgenommen`);
  return (
    <Modal
      open
      onClose={onClose}
      title={`Version ${row.version} zurücknehmen?`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="danger" loading={rollback.isPending} disabled={reason.trim().length < 10} onClick={() => rollback.mutate({ id: row.id, reason }, { onSuccess: onClose })}>
            Zurücknehmen
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 10 }}>
        <Notice tone="warning">Dokumentiert die Rücknahme dieser Version{row.audience === 'customers' ? '; der Eintrag verschwindet aus den Neuigkeiten der Kunden' : ''}. Die technische Rücknahme erfolgt über den Release-Prozess.</Notice>
        <Field label="Begründung (mindestens 10 Zeichen)">{(p) => <Textarea {...p} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

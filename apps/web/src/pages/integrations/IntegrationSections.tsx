/**
 * Bereiche des Integrationscenters: Daten-Synchronisation (I02, I28, I29), Zugriffsrechte (I04, I37),
 * Einstellungen (I05). Echte Zustände – Testverbindungen bleiben gekennzeichnet.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleSlash, Clock3, RefreshCw, ShieldCheck, Table2 } from 'lucide-react';
import { formatDateTimeDe, ROLE_LABEL, roleHas, type TenantRole } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, Notice, SandboxBadge, Skeleton, Toggle } from '../../components/ui';
import { FieldMappingModal } from './FieldMappingModal';
import type { CenterOverview, Connection, LibraryEntry, SyncRunRow } from './types';

export const RUN_STATUS: Record<string, [string, 'success' | 'warning' | 'error' | 'info']> = { running: ['läuft', 'info'], succeeded: ['erfolgreich', 'success'], partial: ['teilweise', 'warning'], failed: ['fehlgeschlagen', 'error'] };
const TRIGGER: Record<string, string> = { manual: 'manuell', schedule: 'automatisch', webhook: 'Webhook', reconcile: 'Abgleich' };
const STAT_LABEL: Record<string, string> = { campaigns: 'Kampagnen', updated: 'aktualisiert', failed: 'fehlgeschlagen', leads: 'Leads', synced: 'übertragen', skipped: 'übersprungen', templates: 'Vorlagen', checked: 'geprüft', busyIntervals: 'belegte Zeiträume', affected: 'betroffene Datensätze' };
export const INVALIDATE = [['integration-center'], ['integration-logs'], ['sync-runs'], ['onboarding']];

const STAT_ORDER = ['campaigns', 'updated', 'leads', 'synced', 'templates', 'checked', 'busyIntervals', 'skipped', 'failed'];
const statRank = (k: string) => (STAT_ORDER.includes(k) ? STAT_ORDER.indexOf(k) : STAT_ORDER.length);

export function statsText(stats: Record<string, number>) {
  return Object.entries(stats)
    .filter(([k, v]) => k !== 'affected' && !(k === 'failed' && v === 0) && !(k === 'skipped' && v === 0))
    .sort(([a], [b]) => statRank(a) - statRank(b))
    .map(([k, v]) => `${v} ${STAT_LABEL[k] ?? k}`)
    .join(' · ');
}

export function ageText(iso: string | null): string {
  if (!iso) return 'noch nie';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 2) return 'gerade eben';
  if (mins < 90) return `vor ${mins} Min.`;
  const h = Math.round(mins / 60);
  if (h < 48) return `vor ${h} Std.`;
  return `vor ${Math.round(h / 24)} Tagen`;
}

export function HealthBadge({ level }: { level: 'ok' | 'warning' | 'error' }) {
  return level === 'ok' ? <Badge tone="success">in Ordnung</Badge> : level === 'warning' ? <Badge tone="warning">Hinweis</Badge> : <Badge tone="error">gestört</Badge>;
}

// ---------------------------------------------------------------- Daten-Synchronisation

export function SyncSection({ d, canManage }: { d: CenterOverview; canManage: boolean }) {
  const runs = useQuery({
    queryKey: ['sync-runs'],
    queryFn: () => apiGet<SyncRunRow[]>('/api/integrations/sync-runs'),
    refetchInterval: (q) => ((q.state.data ?? []).some((r) => r.run.status === 'running') ? 2500 : false),
  });
  const sync = useActionMutation<{ connectionId: string | null }>('integration.syncNow', { invalidate: INVALIDATE });
  const [mapping, setMapping] = useState<{ id: string; title: string } | null>(null);
  const rows = d.library.flatMap((l) => l.connections.map((c) => ({ l, c })));
  const nameOf = (p: string) => d.library.find((l) => l.provider === p)?.name ?? p;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <Card>
        <CardHeader
          title="Datenaustausch je Verbindung"
          icon={<RefreshCw size={18} aria-hidden />}
          subtitle={`Automatische Abgleiche: ${d.settings.autoSync ? 'aktiv' : 'pausiert'} · Kampagnenstatus alle 15 Minuten, Wartung stündlich · veraltet nach ${d.settings.staleAfterHours} Std.`}
          actions={
            canManage && rows.length ? (
              <Button size="sm" variant="primary" icon={<RefreshCw size={14} />} loading={sync.isPending} onClick={() => sync.mutate({ connectionId: null })}>
                Alle synchronisieren
              </Button>
            ) : null
          }
        />
        {!rows.length ? (
          <EmptyState title="Noch keine Verbindungen" text="Verbinde zuerst ein System unter „Integrationen“." />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">System</th>
                  <th scope="col">Datenarten</th>
                  <th scope="col">Letzte Aktualisierung</th>
                  <th scope="col">Zustand</th>
                  <th scope="col">Letzter Lauf</th>
                  <th scope="col" aria-label="Aktionen" />
                </tr>
              </thead>
              <tbody>
                {rows.map(({ l, c }) => (
                  <tr key={c.id}>
                    <th scope="row">
                      {l.name} {c.mode === 'sandbox' ? <SandboxBadge label="Testmodus" /> : null}
                      <span className="muted small" style={{ display: 'block' }}>
                        {c.accountLabel}
                      </span>
                    </th>
                    <td className="small">{l.syncScope.join(', ') || '–'}</td>
                    <td className="small">
                      {c.lastSuccessAt ? formatDateTimeDe(c.lastSuccessAt) : 'noch keine'}
                      <span className="muted" style={{ display: 'block' }}>
                        <Clock3 size={12} aria-hidden /> {ageText(c.lastSuccessAt)}
                      </span>
                    </td>
                    <td className="small">
                      <HealthBadge level={c.health.level} />
                      {c.health.issues
                        .filter((i) => i.level !== 'info')
                        .slice(0, 2)
                        .map((i) => (
                          <span key={i.code} className="muted" style={{ display: 'block' }}>
                            {i.message}
                          </span>
                        ))}
                    </td>
                    <td className="small">
                      {c.health.lastRun ? (
                        <>
                          <Badge tone={RUN_STATUS[c.health.lastRun.status]![1]}>{RUN_STATUS[c.health.lastRun.status]![0]}</Badge>
                          <span className="muted" style={{ display: 'block' }}>
                            {statsText(c.health.lastRun.stats) || '–'}
                          </span>
                        </>
                      ) : (
                        '–'
                      )}
                    </td>
                    <td>
                      <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {canManage && c.status === 'connected' && ['ads', 'crm', 'communication', 'calendar'].includes(l.category) ? (
                          <Button size="sm" icon={<RefreshCw size={14} />} onClick={() => sync.mutate({ connectionId: c.id })}>
                            Starten
                          </Button>
                        ) : null}
                        {l.category === 'crm' ? (
                          <Button size="sm" variant="ghost" icon={<Table2 size={14} />} onClick={() => setMapping({ id: c.id, title: l.name })}>
                            Feldzuordnung
                          </Button>
                        ) : null}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card>
        <CardHeader title="Synchronisierungsläufe" subtitle="Ergebnis, betroffene Datensätze und Fehler je Lauf. Wiederholungen erzeugen keine Dubletten (externe IDs, Idempotenzschlüssel)." />
        {runs.isLoading ? (
          <Skeleton height={120} />
        ) : !(runs.data ?? []).length ? (
          <p className="muted small">Noch keine Läufe.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Start</th>
                  <th scope="col">System</th>
                  <th scope="col">Auslöser</th>
                  <th scope="col">Status</th>
                  <th scope="col">Ergebnis</th>
                </tr>
              </thead>
              <tbody>
                {(runs.data ?? []).slice(0, 30).map((r) => (
                  <tr key={r.run.id}>
                    <td className="small">{formatDateTimeDe(r.run.startedAt)}</td>
                    <td className="small">
                      {nameOf(r.provider)}
                      {r.mode === 'sandbox' ? <span className="muted"> (Testmodus)</span> : null}
                    </td>
                    <td className="small">{TRIGGER[r.run.trigger] ?? r.run.trigger}</td>
                    <td>
                      <Badge tone={RUN_STATUS[r.run.status]![1]}>{RUN_STATUS[r.run.status]![0]}</Badge>
                    </td>
                    <td className="small">
                      {statsText(r.run.stats) || '–'}
                      {r.run.stats.affected ? <span className="muted"> · {r.run.stats.affected} Datensätze</span> : null}
                      {r.run.error ? (
                        <span className="text-error" style={{ display: 'block' }}>
                          {r.run.error}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {mapping ? <FieldMappingModal connectionId={mapping.id} title={mapping.title} canEdit={canManage} onClose={() => setMapping(null)} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Zugriffsrechte

const ROLES: TenantRole[] = ['owner', 'admin', 'marketing', 'sales', 'viewer'];

export function AccessSection({ d, canManage }: { d: CenterOverview; canManage: boolean }) {
  const setUsage = useActionMutation<{ connectionId: string; usage: Record<string, boolean> }>('integration.setUsage', { invalidate: INVALIDATE });
  const rows = d.library.flatMap((l) => l.connections.map((c) => ({ l, c })));
  return (
    <div className="stack" style={{ gap: 16 }}>
      <Notice tone="info" title="Wer darf was?">
        Berechtigungen beim Anbieter erteilst und erweiterst ausschließlich du über die offizielle Autorisierung. Growth AI erweitert niemals Rechte. Hier legst du fest, wofür OKUN Growth eine Verbindung nutzen darf.
      </Notice>
      {!rows.length ? <EmptyState title="Noch keine Verbindungen" text="Nach dem Verbinden siehst du hier die gewährten Berechtigungen je Verbindung." /> : null}
      {rows.map(({ l, c }) => (
        <ConnectionAccess key={c.id} entry={l} conn={c} canManage={canManage} onToggle={(key, allowed) => setUsage.mutate({ connectionId: c.id, usage: { [key]: allowed } })} />
      ))}
      <Card>
        <CardHeader title="Rollen im Integrationscenter" subtitle="Mandantengrenzen werden serverseitig erzwungen; Zugangsdaten sind verschlüsselt und werden nie angezeigt." />
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Rolle</th>
                <th scope="col">Verbindungen sehen</th>
                <th scope="col">Verbinden, testen, trennen, synchronisieren</th>
              </tr>
            </thead>
            <tbody>
              {ROLES.map((r) => (
                <tr key={r}>
                  <th scope="row">{ROLE_LABEL[r]}</th>
                  <td>{roleHas(r, 'integration:read') ? <CheckCircle2 size={16} className="ic-ok" aria-label="ja" /> : <CircleSlash size={16} aria-label="nein" />}</td>
                  <td>{roleHas(r, 'integration:manage') ? <CheckCircle2 size={16} className="ic-ok" aria-label="ja" /> : <CircleSlash size={16} aria-label="nein" />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function ConnectionAccess({ entry, conn, canManage, onToggle }: { entry: LibraryEntry; conn: Connection; canManage: boolean; onToggle: (key: string, allowed: boolean) => void }) {
  return (
    <Card>
      <CardHeader
        title={
          <span className="row" style={{ gap: 8 }}>
            {entry.name} {conn.mode === 'sandbox' ? <SandboxBadge label="Testmodus" /> : null}
          </span>
        }
        subtitle={conn.accountLabel}
        actions={<HealthBadge level={conn.health.level} />}
      />
      <div className="grid grid--2">
        <div>
          <span className="field__label">Beim Anbieter gewährt</span>
          <p className="small" style={{ margin: '4px 0 0' }}>
            {conn.scopes.length ? conn.scopes.join(', ') : '–'}
          </p>
          {conn.resources.length ? (
            <ul className="ic-resources">
              {conn.resources.map((r) => (
                <li key={r.id} className="small">
                  {r.permissionsOk ? <CheckCircle2 size={14} className="ic-ok" aria-label="Rechte ausreichend" /> : <AlertTriangle size={14} className="text-warning" aria-label="Rechte unzureichend" />} {r.name}
                  <span className="muted"> · {r.externalId}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div>
          <span className="field__label">Nutzung in OKUN Growth</span>
          {conn.health.usage.length ? (
            <ul className="ic-usage">
              {conn.health.usage.map((u) => (
                <li key={u.key}>
                  <span>
                    {u.label}
                    <span className="muted small" style={{ display: 'block' }}>
                      {u.hint}
                    </span>
                  </span>
                  <Toggle checked={u.allowed} label={u.label} disabled={!canManage} onChange={(v) => onToggle(u.key, v)} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Keine einschränkbaren Funktionen.</p>
          )}
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- Einstellungen

export function SettingsSection({ d, canManage }: { d: CenterOverview; canManage: boolean }) {
  const [s, setS] = useState({ autoSync: d.settings.autoSync, notifyOnError: d.settings.notifyOnError, staleAfterHours: String(d.settings.staleAfterHours) });
  const save = useActionMutation('integration.saveSettings', { invalidate: INVALIDATE });
  const hours = Number(s.staleAfterHours);
  const valid = Number.isInteger(hours) && hours >= 1 && hours <= 336;
  return (
    <Card>
      <CardHeader title="Allgemeine Integrationsregeln" icon={<ShieldCheck size={18} aria-hidden />} subtitle="Gelten für alle Verbindungen dieses Unternehmens." />
      <div className="stack" style={{ gap: 14 }}>
        <label className="ic-setting">
          <span>
            <strong>Automatische Abgleiche</strong>
            <span className="muted small" style={{ display: 'block' }}>
              Fehlgeschlagene CRM-Übertragungen und eingereichte WhatsApp-Vorlagen werden stündlich erneut geprüft. Kampagnenstatus wird unabhängig davon alle 15 Minuten abgeglichen.
            </span>
          </span>
          <Toggle checked={s.autoSync} label="Automatische Abgleiche" disabled={!canManage} onChange={(v) => setS({ ...s, autoSync: v })} />
        </label>
        <label className="ic-setting">
          <span>
            <strong>Handlungsbedarf melden</strong>
            <span className="muted small" style={{ display: 'block' }}>
              Abgelaufene Rechte, fehlgeschlagene Synchronisierung und veraltete Daten als Benachrichtigung (höchstens einmal täglich je Verbindung und Thema), mit Lösung und betroffenen Kampagnen.
            </span>
          </span>
          <Toggle checked={s.notifyOnError} label="Handlungsbedarf melden" disabled={!canManage} onChange={(v) => setS({ ...s, notifyOnError: v })} />
        </label>
        <Field label="Daten gelten als veraltet nach (Stunden)" hint="Bei veralteten Daten setzt die Optimization Engine datenabhängige Autopilot-Änderungen aus.">
          {(p) => <Input {...p} type="number" min={1} max={336} value={s.staleAfterHours} readOnly={!canManage} onChange={(e) => setS({ ...s, staleAfterHours: e.target.value })} />}
        </Field>
        {canManage ? (
          <div>
            <Button variant="primary" loading={save.isPending} disabled={!valid} onClick={() => save.mutate({ autoSync: s.autoSync, notifyOnError: s.notifyOnError, staleAfterHours: hours })}>
              Speichern
            </Button>
          </div>
        ) : null}
        {d.settings.updatedAt ? <p className="muted small">Zuletzt geändert: {formatDateTimeDe(d.settings.updatedAt)}</p> : null}
      </div>
    </Card>
  );
}

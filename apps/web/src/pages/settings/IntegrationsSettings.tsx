/**
 * Integrationscenter (I01–I40): Bibliothek mit echten Zuständen (verbunden, verfügbar, gestört, nicht
 * verfügbar), Details je Verbindung, Test/Trennen, Verbindungsprotokoll. Testverbindungen sind klar
 * gekennzeichnet; Live-Verbindungen nur mit produktiv freigegebenem Adapter und hinterlegten Zugängen.
 */
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleSlash, PlugZap, Search } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { apiGet, errorMessage } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, Modal, Notice, Panel, SandboxBadge, Skeleton } from '../../components/ui';

type State = 'connected' | 'disturbed' | 'available' | 'unavailable';
interface Connection {
  id: string;
  mode: 'live' | 'sandbox';
  status: string;
  accountLabel: string;
  connectedAt: string | null;
  lastSuccessAt: string | null;
  lastError: { code: string; message: string; at: string } | null;
  scopes: string[];
  resources: { id: string; type: string; name: string; externalId: string; currency: string | null; paymentStatus: string; verificationStatus: string; permissionsOk: boolean; selected: boolean }[];
}
interface LibraryEntry {
  provider: string;
  name: string;
  category: 'ads' | 'communication' | 'crm' | 'calendar' | 'tracking' | 'automation';
  description: string;
  dataTypes: string[];
  requirement: string;
  core: boolean;
  liveAvailable: boolean;
  sandboxAvailable: boolean;
  state: State;
  connections: Connection[];
}
interface Overview {
  counts: Record<State, number>;
  sandboxConnectionsEnabled: boolean;
  library: LibraryEntry[];
}
interface LogRow {
  id: string;
  provider: string;
  action: string;
  status: 'success' | 'failure' | 'info';
  message: string;
  actorType: string;
  createdAt: string;
}

const ACTION_LABEL: Record<string, string> = { connect: 'Verbunden', disconnect: 'Getrennt', test: 'Test', 'crm.syncLead': 'CRM-Sync' };
const CATEGORY: Record<LibraryEntry['category'], string> = { ads: 'Werbung', communication: 'Kommunikation', crm: 'CRM', calendar: 'Kalender', tracking: 'Tracking', automation: 'Automatisierung' };
const STATE: Record<State, { label: string; tone: 'success' | 'error' | 'neutral' | 'info' }> = {
  connected: { label: 'Verbunden', tone: 'success' },
  disturbed: { label: 'Gestört', tone: 'error' },
  available: { label: 'Verfügbar', tone: 'info' },
  unavailable: { label: 'Nicht verfügbar', tone: 'neutral' },
};

export default function IntegrationsSettings() {
  const { role } = useSession();
  const canManage = role === 'owner' || role === 'admin';
  const [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ['integrations'], queryFn: () => apiGet<Overview>('/api/integrations') });
  const logs = useQuery({ queryKey: ['integration-logs'], queryFn: () => apiGet<LogRow[]>('/api/integrations/logs') });
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string>('');
  const [stateFilter, setStateFilter] = useState<string>('');
  const selected = params.get('provider');
  const d = q.data;
  const list = useMemo(
    () =>
      (d?.library ?? []).filter(
        (e) => (!category || e.category === category) && (!stateFilter || e.state === stateFilter) && (!search || `${e.name} ${e.description}`.toLowerCase().includes(search.toLowerCase())),
      ),
    [d, category, stateFilter, search],
  );
  if (q.isLoading || !d) return <Skeleton height={400} />;
  const entry = d.library.find((e) => e.provider === selected) ?? null;

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="grid grid--4">
        {(['connected', 'available', 'disturbed', 'unavailable'] as const).map((s) => (
          <button key={s} type="button" className="card kpi" aria-pressed={stateFilter === s} onClick={() => setStateFilter(stateFilter === s ? '' : s)}>
            <span className="kpi__label">{STATE[s].label}</span>
            <span className="kpi__value num">{d.counts[s]}</span>
          </button>
        ))}
      </div>
      {d.sandboxConnectionsEnabled ? (
        <Notice tone="sandbox" title="Testverbindungen verfügbar">
          Mit Testverbindungen lassen sich Abläufe ohne echte Konten prüfen: Es wird nichts veröffentlicht, keine Nachricht versendet und kein Budget ausgegeben. Live-Anbindungen werden freigeschaltet, sobald die Zugänge vorliegen.
        </Notice>
      ) : null}

      <div className="toolbar">
        <form className="search" role="search" onSubmit={(e) => e.preventDefault()}>
          <Search size={18} aria-hidden />
          <label className="sr-only" htmlFor="integration-search">
            Integrationen durchsuchen
          </label>
          <input id="integration-search" className="search__input" placeholder="Anbieter suchen …" value={search} onChange={(e) => setSearch(e.target.value)} />
        </form>
        <label className="sr-only" htmlFor="integration-category">
          Kategorie
        </label>
        <select id="integration-category" className="select select--auto" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">Alle Kategorien</option>
          {Object.entries(CATEGORY).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid--3">
        {list.map((e) => (
          <button key={e.provider} type="button" className="card card--interactive integration-card" onClick={() => setParams({ provider: e.provider }, { replace: true })}>
            <span className="row row--between">
              <strong>{e.name}</strong>
              <Badge tone={STATE[e.state].tone}>{STATE[e.state].label}</Badge>
            </span>
            <span className="muted small">{CATEGORY[e.category]}</span>
            <span className="small">{e.description}</span>
            <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {e.connections.some((c) => c.mode === 'sandbox') ? <SandboxBadge label="Testverbindung" /> : null}
              {e.core ? <Badge tone="orange">Kernanbindung</Badge> : null}
            </span>
          </button>
        ))}
      </div>

      <Card>
        <h2 className="card__title">Verbindungsprotokoll</h2>
        {logs.data?.length === 0 ? <p className="muted">Noch keine Einträge.</p> : null}
        <div className="table-wrap">
          <table className="table">
            <tbody>
              {(logs.data ?? []).slice(0, 20).map((l) => (
                <tr key={l.id}>
                  <td className="small">{formatDateTimeDe(l.createdAt)}</td>
                  <td>{d.library.find((x) => x.provider === l.provider)?.name ?? l.provider}</td>
                  <td>
                    <Badge tone={l.status === 'success' ? 'success' : l.status === 'failure' ? 'error' : 'neutral'}>{ACTION_LABEL[l.action] ?? l.action}</Badge>
                  </td>
                  <td className="small">{l.message}</td>
                  <td className="muted small">{l.actorType === 'ai' ? 'Growth AI' : l.actorType === 'system' ? 'System' : 'Nutzer'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {entry ? <IntegrationPanel entry={entry} canManage={canManage} onClose={() => setParams({}, { replace: true })} /> : null}
    </div>
  );
}

function IntegrationPanel({ entry, canManage, onClose }: { entry: LibraryEntry; canManage: boolean; onClose: () => void }) {
  const inv = { invalidate: [['integrations'], ['integration-logs'], ['onboarding']] };
  const connect = useActionMutation<{ provider: string }>('integration.connectSandbox', inv);
  const live = useActionMutation<{ provider: string }>('integration.startLiveConnect', { ...inv, successToast: false });
  const test = useActionMutation<{ connectionId: string }>('integration.test', inv);
  const disconnect = useActionMutation<{ connectionId: string; confirm: true }>('integration.disconnect', inv);
  const [confirmDisconnect, setConfirmDisconnect] = useState<string | null>(null);
  return (
    <Panel open wide onClose={onClose} title={entry.name} subtitle={`${CATEGORY[entry.category]} · ${entry.dataTypes.join(', ')}`}>
      <div className="stack" style={{ gap: 14 }}>
        <p>{entry.description}</p>
        {entry.connections.length === 0 ? <p className="muted">Noch nicht verbunden.</p> : null}
        {entry.connections.map((c) => (
          <Card key={c.id} style={{ background: 'var(--surface-2)' }}>
            <div className="row row--between">
              <strong>{c.accountLabel || 'Verbindung'}</strong>
              <span className="row" style={{ gap: 6 }}>
                {c.mode === 'sandbox' ? <SandboxBadge label="Testverbindung" /> : <Badge tone="info">Live</Badge>}
                <Badge tone={c.status === 'connected' ? 'success' : 'error'}>{c.status === 'connected' ? 'Verbunden' : c.status}</Badge>
              </span>
            </div>
            <dl className="dl dl--2" style={{ marginTop: 10 }}>
              <dt>Verbunden seit</dt>
              <dd>{c.connectedAt ? formatDateTimeDe(c.connectedAt) : '–'}</dd>
              <dt>Letzte erfolgreiche Prüfung</dt>
              <dd>{c.lastSuccessAt ? formatDateTimeDe(c.lastSuccessAt) : 'noch keine'}</dd>
              <dt>Berechtigungen</dt>
              <dd>{c.scopes.join(', ') || '–'}</dd>
              {c.lastError ? (
                <>
                  <dt>Letzter Fehler</dt>
                  <dd style={{ color: '#f87171' }}>
                    <AlertTriangle size={14} aria-hidden /> {c.lastError.message}
                  </dd>
                </>
              ) : null}
            </dl>
            {c.resources.length ? (
              <table className="table" style={{ marginTop: 10 }}>
                <thead>
                  <tr>
                    <th scope="col">Ressource</th>
                    <th scope="col">Zahlung</th>
                    <th scope="col">Rechte</th>
                  </tr>
                </thead>
                <tbody>
                  {c.resources.map((r) => (
                    <tr key={r.id}>
                      <th scope="row">
                        {r.name}
                        <span className="muted small" style={{ display: 'block' }}>
                          {r.externalId}
                        </span>
                      </th>
                      <td>{r.paymentStatus === 'ok' ? 'in Ordnung' : r.paymentStatus === 'unknown' ? '–' : r.paymentStatus}</td>
                      <td>{r.permissionsOk ? <CheckCircle2 size={16} color="#22c55e" aria-label="ausreichend" /> : <CircleSlash size={16} aria-label="unzureichend" />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            {canManage ? (
              <div className="row" style={{ marginTop: 10 }}>
                <Button size="sm" loading={test.isPending} onClick={() => test.mutate({ connectionId: c.id })}>
                  Verbindung testen
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDisconnect(c.id)}>
                  Trennen
                </Button>
              </div>
            ) : null}
          </Card>
        ))}

        {canManage ? (
          <Card>
            <h3 style={{ fontSize: 16 }}>Verbinden</h3>
            <div className="stack" style={{ gap: 10, marginTop: 8 }}>
              <div>
                <Button variant="primary" icon={<PlugZap size={16} />} disabled={!entry.liveAvailable} loading={live.isPending} onClick={() => live.mutate({ provider: entry.provider })}>
                  Mit {entry.name} verbinden
                </Button>
                {!entry.liveAvailable ? <p className="muted small" style={{ marginTop: 6 }}>Live-Anbindung noch nicht freigeschaltet. Benötigt: {entry.requirement}.</p> : null}
                {live.isError ? <Notice tone="error">{errorMessage(live.error)}</Notice> : null}
              </div>
              {entry.sandboxAvailable && !entry.connections.some((c) => c.mode === 'sandbox') ? (
                <div>
                  <Button loading={connect.isPending} onClick={() => connect.mutate({ provider: entry.provider })}>
                    Testverbindung herstellen
                  </Button>
                  <p className="muted small" style={{ marginTop: 6 }}>
                    Nur zum Prüfen von Abläufen: keine echten Konten, keine Veröffentlichung, keine Nachrichten, keine Kosten.
                  </p>
                </div>
              ) : null}
            </div>
          </Card>
        ) : (
          <Notice tone="info">Verbindungen verwalten Inhaber:innen und Admins.</Notice>
        )}
        <p className="muted small">Zugangsdaten werden verschlüsselt gespeichert und nie angezeigt oder an Growth AI weitergegeben.</p>
      </div>
      <Modal
        open={confirmDisconnect !== null}
        onClose={() => setConfirmDisconnect(null)}
        title="Verbindung trennen?"
        footer={
          <>
            <Button onClick={() => setConfirmDisconnect(null)}>Abbrechen</Button>
            <Button variant="danger" loading={disconnect.isPending} onClick={() => confirmDisconnect && disconnect.mutate({ connectionId: confirmDisconnect, confirm: true }, { onSuccess: () => setConfirmDisconnect(null) })}>
              Trennen
            </Button>
          </>
        }
      >
        <p>Über diese Verbindung sind danach keine neuen Aktionen mehr möglich. Bereits laufende Anzeigen beim Anbieter werden dadurch nicht automatisch gestoppt.</p>
      </Modal>
    </Panel>
  );
}

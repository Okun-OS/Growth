/**
 * API & Webhooks (I03, I33, I34): eingeschränkte API-Schlüssel mit Ablauf, Rotation und Widerruf;
 * ausgehende Webhooks mit Signatur, Testereignis und Zustellprotokoll; Dokumentation und Testmodus.
 * Geheimnisse werden genau einmal angezeigt und nie erneut abgerufen.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Plus, RefreshCw, RotateCcw, Send, ShieldAlert, Webhook } from 'lucide-react';
import { formatDateTimeDe, roleHas } from '@okun/shared';
import { apiGet, runAction, errorMessage } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, Notice, Select, Skeleton, useToast } from '../../components/ui';

interface Overview {
  apiBaseUrl: string;
  keys: { id: string; name: string; keyPrefix: string; scopes: string[]; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; createdAt: string }[];
  endpoints: { id: string; name: string; url: string; events: string[]; status: 'active' | 'disabled'; createdAt: string }[];
  deliveries: { id: string; endpointId: string; eventType: string; eventId: string; status: 'pending' | 'delivered' | 'failed'; attempts: number; responseCode: number | null; lastError: string | null; createdAt: string; deliveredAt: string | null; hasPayload: boolean }[];
  scopes: Record<string, { label: string }>;
  events: Record<string, string>;
}

function SecretOnce({ title, value, onClose, hint }: { title: string; value: string; onClose: () => void; hint: string }) {
  const toast = useToast();
  return (
    <Modal open onClose={onClose} title={title} footer={<Button variant="primary" onClick={onClose}>Ich habe den Wert sicher gespeichert</Button>}>
      <Notice tone="warning" title="Nur jetzt sichtbar">
        {hint}
      </Notice>
      <div className="row" style={{ gap: 8, marginTop: 12 }}>
        <code className="secret" style={{ flex: 1, overflowWrap: 'anywhere' }}>
          {value}
        </code>
        <Button
          icon={<Copy size={16} />}
          onClick={() => {
            void navigator.clipboard?.writeText(value).then(() => toast.push({ tone: 'success', title: 'In die Zwischenablage kopiert' }));
          }}
        >
          Kopieren
        </Button>
      </div>
    </Modal>
  );
}

function KeysCard({ d }: { d: Overview }) {
  const qc = useQueryClient();
  const toast = useToast();
  const revoke = useActionMutation('apiKey.revoke', { invalidate: [['api-access']] });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['leads:read']);
  const [test, setTest] = useState(false);
  const [expires, setExpires] = useState('365');
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const withSecret = async (fn: () => Promise<{ ephemeral?: Record<string, string> }>) => {
    setBusy(true);
    try {
      const r = await fn();
      setSecret(r.ephemeral?.key ?? null);
      setOpen(false);
      await qc.invalidateQueries({ queryKey: ['api-access'] });
    } catch (err) {
      toast.push({ tone: 'error', title: 'Nicht gespeichert', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader title="API-Schlüssel" subtitle="Für eigene Systeme (Website, Automatisierung). Rechte so eng wie möglich wählen." actions={<Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setOpen(true)}>Schlüssel</Button>} />
      {d.keys.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Rechte</th>
                <th>Zuletzt genutzt</th>
                <th>Gültig bis</th>
                <th>Status</th>
                <th aria-label="Aktionen" />
              </tr>
            </thead>
            <tbody>
              {d.keys.map((k) => {
                const expired = k.expiresAt ? new Date(k.expiresAt) < new Date() : false;
                const active = !k.revokedAt && !expired;
                return (
                  <tr key={k.id}>
                    <td>
                      <strong>{k.name}</strong>
                      <div className="muted small">
                        <code>{k.keyPrefix}_…</code>
                      </div>
                    </td>
                    <td className="small">
                      {k.scopes.filter((s) => s !== 'test').map((s) => d.scopes[s]?.label ?? s).join(', ')}
                      {k.scopes.includes('test') ? (
                        <>
                          {' '}
                          <Badge tone="warning">Testschlüssel</Badge>
                        </>
                      ) : null}
                    </td>
                    <td className="small">{k.lastUsedAt ? formatDateTimeDe(k.lastUsedAt) : 'nie'}</td>
                    <td className="small">{k.expiresAt ? formatDateTimeDe(k.expiresAt) : 'unbegrenzt'}</td>
                    <td>{k.revokedAt ? <Badge tone="neutral">Widerrufen</Badge> : expired ? <Badge tone="warning">Abgelaufen</Badge> : <Badge tone="success">Aktiv</Badge>}</td>
                    <td>
                      {active ? (
                        <span className="row" style={{ gap: 6 }}>
                          <Button size="sm" icon={<RotateCcw size={14} />} loading={busy} onClick={() => void withSecret(() => runAction('apiKey.rotate', { keyId: k.id }))}>
                            Rotieren
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => revoke.mutate({ keyId: k.id })}>
                            Widerrufen
                          </Button>
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState icon={<KeyRound size={26} />} title="Noch kein API-Schlüssel" text="Erstelle einen Schlüssel, um Leads aus eigenen Systemen zu übertragen oder Daten abzurufen." />
      )}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="API-Schlüssel erstellen"
        footer={
          <Button variant="primary" loading={busy} disabled={name.trim().length < 2 || !scopes.length} onClick={() => void withSecret(() => runAction('apiKey.create', { name, scopes, test, expiresInDays: expires === 'never' ? null : Number(expires) }))}>
            Erstellen
          </Button>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          <Field label="Name">{(p) => <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="z. B. Website-Formular" />}</Field>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field__label">Rechte</legend>
            {Object.entries(d.scopes).map(([k, v]) => (
              <label key={k} className="check">
                <input type="checkbox" checked={scopes.includes(k)} onChange={(e) => setScopes(e.target.checked ? [...scopes, k] : scopes.filter((x) => x !== k))} />
                <span>{v.label}</span>
              </label>
            ))}
          </fieldset>
          <label className="check">
            <input type="checkbox" checked={test} onChange={(e) => setTest(e.target.checked)} />
            <span>Testschlüssel – erzeugt und sieht nur Testleads (nie abrechenbar, keine WhatsApp-Nachrichten)</span>
          </label>
          <Field label="Gültigkeit">
            {(p) => (
              <Select {...p} value={expires} onChange={(e) => setExpires(e.target.value)}>
                <option value="30">30 Tage</option>
                <option value="90">90 Tage</option>
                <option value="365">1 Jahr</option>
                <option value="never">Unbegrenzt (nicht empfohlen)</option>
              </Select>
            )}
          </Field>
        </div>
      </Modal>
      {secret ? <SecretOnce title="Neuer API-Schlüssel" value={secret} hint="Kopiere den Schlüssel jetzt und bewahre ihn sicher auf (z. B. in einem Passwort-Manager). OKUN speichert nur einen Hash und kann ihn nicht erneut anzeigen." onClose={() => setSecret(null)} /> : null}
    </Card>
  );
}

const DELIVERY: Record<string, [string, 'success' | 'warning' | 'error']> = { delivered: ['Zugestellt', 'success'], pending: ['Ausstehend', 'warning'], failed: ['Fehlgeschlagen', 'error'] };

function WebhooksCard({ d }: { d: Overview }) {
  const qc = useQueryClient();
  const toast = useToast();
  const inv = [['api-access']];
  const update = useActionMutation('webhook.update', { invalidate: inv });
  const test = useActionMutation('webhook.sendTest', { invalidate: inv });
  const redeliver = useActionMutation('webhook.redeliver', { invalidate: inv });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('https://');
  const [events, setEvents] = useState<string[]>(['lead.created']);
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const withSecret = async (fn: () => Promise<{ ephemeral?: Record<string, string> }>) => {
    setBusy(true);
    try {
      const r = await fn();
      setSecret(r.ephemeral?.secret ?? null);
      setOpen(false);
      await qc.invalidateQueries({ queryKey: ['api-access'] });
    } catch (err) {
      toast.push({ tone: 'error', title: 'Nicht gespeichert', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader title="Webhooks" subtitle="OKUN meldet Ereignisse signiert an deine HTTPS-Adresse. Interne Netzwerkadressen sind gesperrt." actions={<Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setOpen(true)}>Webhook</Button>} />
      {d.endpoints.length ? (
        <div className="stack" style={{ gap: 12 }}>
          {d.endpoints.map((e) => (
            <div key={e.id} className="api-endpoint">
              <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span>
                  <strong>{e.name || 'Webhook'}</strong> <Badge tone={e.status === 'active' ? 'success' : 'neutral'}>{e.status === 'active' ? 'Aktiv' : 'Deaktiviert'}</Badge>
                  <div className="muted small" style={{ overflowWrap: 'anywhere' }}>
                    {e.url}
                  </div>
                </span>
                <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <Button size="sm" icon={<Send size={14} />} loading={test.isPending} disabled={e.status !== 'active'} onClick={() => test.mutate({ endpointId: e.id })}>
                    Test senden
                  </Button>
                  <Button size="sm" icon={<RefreshCw size={14} />} loading={busy} onClick={() => void withSecret(() => runAction('webhook.rotateSecret', { endpointId: e.id }))}>
                    Geheimnis erneuern
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => update.mutate({ endpointId: e.id, status: e.status === 'active' ? 'disabled' : 'active' })}>
                    {e.status === 'active' ? 'Deaktivieren' : 'Aktivieren'}
                  </Button>
                </span>
              </div>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                {e.events.map((ev) => (
                  <Badge key={ev} tone="info">
                    {ev}
                  </Badge>
                ))}
              </div>
              <div className="table-wrap">
                <table className="table small" style={{ marginTop: 8 }}>
                  <thead>
                    <tr>
                      <th>Zeitpunkt</th>
                      <th>Ereignis</th>
                      <th>Status</th>
                      <th>Versuche</th>
                      <th>Antwort</th>
                      <th aria-label="Aktionen" />
                    </tr>
                  </thead>
                  <tbody>
                    {d.deliveries
                      .filter((x) => x.endpointId === e.id)
                      .slice(0, 10)
                      .map((x) => (
                        <tr key={x.id}>
                          <td>{formatDateTimeDe(x.createdAt)}</td>
                          <td>
                            {x.eventType}
                            <div className="muted">
                              <code>{x.eventId}</code>
                            </div>
                          </td>
                          <td>
                            <Badge tone={DELIVERY[x.status]![1]}>{DELIVERY[x.status]![0]}</Badge>
                          </td>
                          <td className="num">{x.attempts}</td>
                          <td>{x.responseCode ?? '–'}{x.lastError ? <div className="muted">{x.lastError}</div> : null}</td>
                          <td>
                            {x.status === 'failed' && x.hasPayload ? (
                              <Button size="sm" variant="ghost" onClick={() => redeliver.mutate({ deliveryId: x.id })}>
                                Erneut senden
                              </Button>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState icon={<Webhook size={26} />} title="Noch kein Webhook" text="Lass dein CRM oder Automatisierungstool (z. B. Make, Zapier) über neue Leads und Termine informieren." />
      )}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Webhook anlegen"
        footer={
          <Button variant="primary" loading={busy} disabled={!url.startsWith('https://') || !events.length} onClick={() => void withSecret(() => runAction('webhook.create', { name, url, events }))}>
            Anlegen
          </Button>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          <Field label="Name (optional)">{(p) => <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="HTTPS-Adresse" hint="Nur öffentlich erreichbare HTTPS-Ziele">{(p) => <Input {...p} type="url" value={url} onChange={(e) => setUrl(e.target.value)} />}</Field>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field__label">Ereignisse</legend>
            {Object.entries(d.events).map(([k, v]) => (
              <label key={k} className="check">
                <input type="checkbox" checked={events.includes(k)} onChange={(e) => setEvents(e.target.checked ? [...events, k] : events.filter((x) => x !== k))} />
                <span>
                  <code>{k}</code> – {v}
                </span>
              </label>
            ))}
          </fieldset>
        </div>
      </Modal>
      {secret ? <SecretOnce title="Signaturgeheimnis" value={secret} hint="Mit diesem Geheimnis prüfst du die Signatur jeder Zustellung (Kopfzeile X-OKUN-Signature). Es wird nicht erneut angezeigt." onClose={() => setSecret(null)} /> : null}
    </Card>
  );
}

function DocsCard({ base }: { base: string }) {
  return (
    <Card>
      <CardHeader title="Dokumentation" subtitle="REST-API v1 – JSON, Authentifizierung per Bearer-Schlüssel" />
      <div className="api-docs small">
        <p>
          Basis-URL: <code>{base}</code> · Kopfzeile: <code>Authorization: Bearer okg_live_…</code> · Limit: 300 Anfragen je Minute und Schlüssel.
        </p>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Methode</th>
                <th>Pfad</th>
                <th>Recht</th>
                <th>Beschreibung</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>GET</td><td><code>/ping</code></td><td>–</td><td>Schlüssel prüfen (Name, Rechte, Modus)</td></tr>
              <tr><td>GET</td><td><code>/leads?updatedSince=…&amp;limit=50&amp;page=1</code></td><td>Leads lesen</td><td>Leads, neueste Änderungen zuerst</td></tr>
              <tr><td>GET</td><td><code>/leads/:id</code></td><td>Leads lesen</td><td>Einzelner Lead mit Antworten und Status</td></tr>
              <tr><td>POST</td><td><code>/leads</code></td><td>Leads anlegen</td><td>Lead aus eigenem System; optional <code>Idempotency-Key</code>-Kopfzeile und <code>externalId</code> gegen Doppelanlagen</td></tr>
              <tr><td>PATCH</td><td><code>/leads/:id</code></td><td>Leads anlegen/aktualisieren</td><td>Vertriebsfeedback: <code>stage</code>, <code>revenueCents</code>, <code>qualificationStatus</code></td></tr>
              <tr><td>GET</td><td><code>/campaigns</code></td><td>Kampagnen lesen</td><td>Kampagnen mit Status</td></tr>
            </tbody>
          </table>
        </div>
        <pre className="api-code">{`curl -X POST ${base}/leads \\
  -H "Authorization: Bearer okg_test_…" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: formular-4711" \\
  -d '{"firstName":"Max","email":"max@example.com","externalId":"4711"}'`}</pre>
        <p>
          <strong>Webhook-Signatur prüfen:</strong> Signatur = HMAC-SHA256 über <code>Zeitstempel + "." + Rohkörper</code> mit deinem Geheimnis; Kopfzeilen <code>X-OKUN-Timestamp</code> und <code>X-OKUN-Signature: v1=…</code>. Lehne Zustellungen ab, deren Zeitstempel älter als 5 Minuten ist. <code>X-OKUN-Delivery</code> ist je Ereignis eindeutig – Wiederholungen tragen dieselbe ID.
        </p>
        <pre className="api-code">{`import { createHmac, timingSafeEqual } from 'node:crypto';
const expected = 'v1=' + createHmac('sha256', SECRET).update(ts + '.' + rawBody).digest('hex');
const ok = timingSafeEqual(Buffer.from(expected), Buffer.from(signatureHeader));`}</pre>
        <p>
          <strong>Testmodus:</strong> Testschlüssel (<code>okg_test_…</code>) legen ausschließlich Testleads an und sehen nur diese. Testleads werden nie abgerechnet und lösen keine WhatsApp-Nachrichten aus. Leads über die API sind nur abrechenbar, wenn sie nachweisbar aus einer über OKUN veröffentlichten Anzeige stammen (z. B. Klick-ID oder OKUN-Kampagnenkennung in <code>utm</code>).
        </p>
      </div>
    </Card>
  );
}

export default function ApiSettings() {
  const { role } = useSession();
  const allowed = Boolean(role && roleHas(role, 'integration:manage'));
  const q = useQuery({ queryKey: ['api-access'], queryFn: () => apiGet<Overview>('/api/integrations/api-access'), enabled: allowed, refetchInterval: 10_000 });
  if (!allowed)
    return (
      <Notice tone="warning" title="Nur für Administratoren">
        <ShieldAlert size={14} aria-hidden /> API-Schlüssel und Webhooks verwalten Inhaber und Admins.
      </Notice>
    );
  if (!q.data) return <Skeleton height={320} />;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <KeysCard d={q.data} />
      <WebhooksCard d={q.data} />
      <DocsCard base={q.data.apiBaseUrl} />
    </div>
  );
}

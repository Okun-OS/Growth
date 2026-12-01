/**
 * Einstellungen (WA05, WA07, WA22–WA25, WA30, WA32): Identität & Tonalität, WhatsApp-Verbindung,
 * Terminbuchung, Freigabe/Versionen (vergleichen, zurücksetzen), Aktivierung und Kampagnen-Setter.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, History, Pause, Play, Plus, ShieldCheck } from 'lucide-react';
import { formatDateTimeDe, SETTER_CONFIG_STATUS_LABEL, type SetterDefinition } from '@okun/shared';
import { apiGet } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Notice, Segmented, Select, Textarea } from '../../../components/ui';
import { HoursEditor } from './AutomationTab';
import { ConfigPicker, IssueList, SetterDraft, SwitchRow, useCanManageSetter, type DraftApi } from './SetterDraft';
import type { SetterOverview } from './types';
import { ReadinessList } from '../../../components/setter/ReadinessList';

function IdentitySection({ api }: { api: DraftApi }) {
  const { def, update, canEdit } = api;
  const id = def.identity;
  const set = (patch: Partial<SetterDefinition['identity']>, key?: string) => update((d) => ({ ...d, identity: { ...d.identity, ...patch } }), key);
  return (
    <Card>
      <CardHeader title="Identität & Tonalität" subtitle="Der Setter gibt sich immer als digitaler Assistent zu erkennen und bietet einen menschlichen Ansprechpartner an." />
      <div className="stack" style={{ gap: 12 }}>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Field label="Name">{(p) => <Input {...p} disabled={!canEdit} value={id.name} maxLength={60} onChange={(e) => set({ name: e.target.value }, 'name')} />}</Field>
          <Field label="Rolle">{(p) => <Input {...p} disabled={!canEdit} value={id.role} maxLength={160} onChange={(e) => set({ role: e.target.value }, 'role')} />}</Field>
        </div>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Segmented
            label="Ansprache"
            value={id.address}
            onChange={(address) => set({ address })}
            options={[
              { value: 'du', label: 'Du' },
              { value: 'sie', label: 'Sie' },
            ]}
          />
          <Segmented
            label="Emojis"
            value={id.emoji}
            onChange={(emoji) => set({ emoji })}
            options={[
              { value: 'none', label: 'Keine' },
              { value: 'sparse', label: 'Sparsam' },
              { value: 'normal', label: 'Normal' },
            ]}
          />
          <Field label="Sprache">
            {(p) => (
              <Select {...p} disabled={!canEdit} value={id.language} onChange={(e) => set({ language: e.target.value })}>
                <option value="de">Deutsch</option>
                <option value="en">Englisch</option>
              </Select>
            )}
          </Field>
          <Field label="Max. Zeichen je Nachricht">
            {(p) => (
              <Input
                {...p}
                type="number"
                min={80}
                max={1000}
                disabled={!canEdit}
                value={id.maxLength}
                onChange={(e) =>
                  set(
                    {
                      maxLength: Math.max(80, Math.min(1000, Number(e.target.value) || 80)),
                    },
                    'max',
                  )
                }
              />
            )}
          </Field>
        </div>
        <Field label="Stil">{(p) => <Textarea {...p} rows={2} disabled={!canEdit} value={id.style} maxLength={200} onChange={(e) => set({ style: e.target.value }, 'style')} />}</Field>
        <p className="row small" style={{ gap: 6 }}>
          <ShieldCheck size={16} className="accent" aria-hidden /> Kennzeichnung als digitaler Assistent ist immer aktiv (nicht abschaltbar).
        </p>
      </div>
    </Card>
  );
}

const CALENDAR_NAME: Record<string, string> = { google_calendar: 'Google Kalender', microsoft_calendar: 'Outlook-Kalender', calcom: 'Cal.com' };

function BookingSection({ api, overview }: { api: DraftApi; overview: SetterOverview }) {
  const { def, update, canEdit } = api;
  const b = def.booking;
  const set = (patch: Partial<SetterDefinition['booking']>, key?: string) => update((d) => ({ ...d, booking: { ...d.booking, ...patch } }), key);
  const num = (v: string, min: number, max: number) => Math.max(min, Math.min(max, Number(v) || min));
  return (
    <Card>
      <CardHeader title="Terminbuchung" subtitle="Nur tatsächlich freie Termine; vor der Buchung erneute Prüfung; Erfolg erst nach Kalenderbestätigung." />
      <div className="stack" style={{ gap: 12 }}>
        <SwitchRow label="Termine anbieten und buchen" disabled={!canEdit} checked={b.enabled} onChange={(v) => set({ enabled: v })} />
        <Field label="Kalender" hint={overview.calendarConnections.length ? undefined : 'Kein Kalender verbunden – im Integrationscenter verbinden.'}>
          {(p) => (
            <Select {...p} disabled={!canEdit} value={b.connectionId ?? ''} onChange={(e) => set({ connectionId: e.target.value || null })}>
              <option value="">Kein Kalender</option>
              {overview.calendarConnections.map((c) => (
                <option key={c.id} value={c.id}>
                  {CALENDAR_NAME[c.provider] ?? c.provider} · {c.label}
                  {c.mode === 'sandbox' ? ' (Testkalender)' : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Field label="Dauer (Min.)">
            {(p) => <Input {...p} type="number" min={10} max={240} disabled={!canEdit} value={b.durationMinutes} onChange={(e) => set({ durationMinutes: num(e.target.value, 10, 240) }, 'dur')} />}
          </Field>
          <Field label="Puffer (Min.)">
            {(p) => <Input {...p} type="number" min={0} max={120} disabled={!canEdit} value={b.bufferMinutes} onChange={(e) => set({ bufferMinutes: num(e.target.value, 0, 120) }, 'buf')} />}
          </Field>
          <Field label="Vorlaufzeit (Std.)">
            {(p) => <Input {...p} type="number" min={0} max={336} disabled={!canEdit} value={b.leadTimeHours} onChange={(e) => set({ leadTimeHours: num(e.target.value, 0, 336) }, 'lead')} />}
          </Field>
          <Field label="Angebotene Termine">
            {(p) => <Input {...p} type="number" min={1} max={5} disabled={!canEdit} value={b.slotsToOffer ?? 3} onChange={(e) => set({ slotsToOffer: num(e.target.value, 1, 5) }, 'slots')} />}
          </Field>
          <Field label="Suchzeitraum (Tage)">
            {(p) => <Input {...p} type="number" min={1} max={60} disabled={!canEdit} value={b.horizonDays ?? 14} onChange={(e) => set({ horizonDays: num(e.target.value, 1, 60) }, 'hor')} />}
          </Field>
        </div>
        <HoursEditor label="Buchbare Zeiten" value={b.businessHours} disabled={!canEdit} onChange={(v) => set({ businessHours: v })} />
        <SwitchRow label="Nur für qualifizierte Leads" disabled={!canEdit} checked={b.requireQualified} onChange={(v) => set({ requireQualified: v })} />
        <SwitchRow
          label="Lead erhält eine Kalendereinladung per E-Mail"
          hint="Nur wenn eine E-Mail-Adresse vorliegt und ein echter Kalender verbunden ist."
          disabled={!canEdit}
          checked={b.inviteLead !== false}
          onChange={(v) => set({ inviteLead: v })}
        />
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Field label="Erinnerung (Std. vorher, optional)">
            {(p) => (
              <Input
                {...p}
                type="number"
                min={1}
                max={72}
                disabled={!canEdit}
                value={b.reminderHoursBefore ?? ''}
                onChange={(e) =>
                  set(
                    {
                      reminderHoursBefore: e.target.value ? num(e.target.value, 1, 72) : null,
                    },
                    'rem',
                  )
                }
              />
            )}
          </Field>
          <Field label="Vorlage für Erinnerung">
            {(p) => (
              <Select {...p} disabled={!canEdit} value={b.reminderTemplateId ?? ''} onChange={(e) => set({ reminderTemplateId: e.target.value || null })}>
                <option value="">Keine</option>
                {overview.templates
                  .filter((t) => t.purpose === 'reminder')
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · {t.status === 'approved' ? 'genehmigt' : 'nicht genehmigt'}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        </div>
      </div>
    </Card>
  );
}

function ReleaseSection({ api, onRestored, overview }: { api: DraftApi; onRestored: () => void; overview: SetterOverview }) {
  const [confirmActivate, setConfirmActivate] = useState(false);
  const canManage = useCanManageSetter();
  const qc = useQueryClient();
  const d = api.detail;
  const inv = [['setter-config', d.config.id], ['setter-overview']];
  const publish = useActionMutation('setter.publish', { invalidate: inv });
  const activate = useActionMutation('setter.activate', { invalidate: inv });
  const pause = useActionMutation('setter.pause', { invalidate: inv });
  const restore = useActionMutation('setter.restoreVersion', {
    invalidate: inv,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['setter-config', d.config.id] }).then(onRestored);
    },
  });
  const [compare, setCompare] = useState<number | null>(null);
  const version = useQuery({
    queryKey: ['setter-version', d.config.id, compare],
    queryFn: () => apiGet<{ versionNo: number; definition: SetterDefinition }>(`/api/setter/configs/${d.config.id}/versions/${compare}`),
    enabled: compare !== null,
  });
  const errors = d.issues.filter((i) => i.level === 'error');
  return (
    <Card>
      <CardHeader title="Freigabe & Versionen" subtitle="Nur freigegebene Versionen wirken in echten Gesprächen. Frühere Versionen lassen sich vergleichen und zurückholen." />
      <div className="stack" style={{ gap: 12 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Badge tone={d.config.status === 'active' ? 'success' : d.config.status === 'paused' ? 'warning' : 'neutral'}>{SETTER_CONFIG_STATUS_LABEL[d.config.status]}</Badge>
          <span className="muted small">{d.config.publishedVersionNo ? `Aktuelle Version ${d.config.publishedVersionNo}` : 'Noch keine Version freigegeben'}</span>
          {d.draftDiffersFromPublished && d.config.publishedVersionNo ? <Badge tone="info">Entwurf weicht ab</Badge> : null}
        </div>
        <IssueList issues={d.issues} />
        {canManage ? (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button
              variant="primary"
              icon={<CheckCircle2 size={16} />}
              loading={publish.isPending}
              disabled={errors.length > 0 || (!d.draftDiffersFromPublished && Boolean(d.config.publishedVersionNo))}
              onClick={() => publish.mutate({ configId: d.config.id })}
            >
              Entwurf als neue Version freigeben
            </Button>
            {d.config.status === 'active' ? (
              <Button icon={<Pause size={16} />} loading={pause.isPending} onClick={() => pause.mutate({ configId: d.config.id })}>
                Pausieren
              </Button>
            ) : (
              <Button
                icon={<Play size={16} />}
                loading={activate.isPending}
                disabled={!d.config.publishedVersionNo}
                onClick={() => (overview.readiness.simulated ? activate.mutate({ configId: d.config.id }) : setConfirmActivate(true))}
              >
                {d.config.campaignId ? 'Für Kampagne aktivieren' : 'Setter aktivieren'}
              </Button>
            )}
          </div>
        ) : null}
        {!d.config.campaignId && d.config.status !== 'active' ? (
          <div className="stack" style={{ gap: 6 }}>
            <strong className="small">Vor dem Versand prüfen</strong>
            <ReadinessList items={overview.readiness.items.filter((i) => i.key !== 'active')} compact />
          </div>
        ) : null}
        <Notice tone="info">
          Aktivieren löst echte WhatsApp-Nachrichten aus (bei Live-Verbindung mit Plattformkosten). Pausieren und der globale Not-Aus stoppen auch bereits geplante KI-Nachrichten.
        </Notice>
        <Modal
          open={confirmActivate}
          onClose={() => setConfirmActivate(false)}
          title="Noch nicht in der Simulation getestet"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmActivate(false)}>
                Abbrechen
              </Button>
              <Link className="btn" to="/leads/setter/simulation" onClick={() => setConfirmActivate(false)}>
                Zur Simulation
              </Link>
              <Button
                variant="primary"
                loading={activate.isPending}
                onClick={() => activate.mutate({ configId: d.config.id }, { onSettled: () => setConfirmActivate(false) })}
              >
                Trotzdem aktivieren
              </Button>
            </>
          }
        >
          <p>Für diesen Setter gibt es noch kein Testgespräch. Spiele typische Verläufe (interessiert, skeptisch, Preisfrage, Opt-out) in der Simulation durch – ohne echte Nachrichten oder Termine.</p>
        </Modal>
        {d.versions.length ? (
          <ul className="setter-versions">
            {d.versions.map((v) => (
              <li key={v.versionNo}>
                <History size={14} aria-hidden />
                <span>
                  Version {v.versionNo} · {formatDateTimeDe(v.createdAt)}
                  {v.publishedBy ? ` · ${v.publishedBy}` : ''}
                </span>
                {d.config.publishedVersionNo === v.versionNo ? <Badge tone="success">aktuell</Badge> : null}
                <span className="row" style={{ gap: 6 }}>
                  <Button size="sm" variant="ghost" onClick={() => setCompare(v.versionNo)}>
                    Vergleichen
                  </Button>
                  {canManage ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={restore.isPending}
                      onClick={() =>
                        restore.mutate({
                          configId: d.config.id,
                          versionNo: v.versionNo,
                        })
                      }
                    >
                      In Entwurf laden
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <Modal open={compare !== null} onClose={() => setCompare(null)} title={`Version ${compare ?? ''} mit Entwurf vergleichen`} wide>
        {version.data ? <VersionDiff a={version.data.definition} b={api.def} /> : <p className="muted">Lädt …</p>}
      </Modal>
    </Card>
  );
}

const DIFF_FIELDS: [string, (d: SetterDefinition) => string][] = [
  ['Name', (d) => d.identity.name],
  ['Rolle', (d) => d.identity.role],
  ['Ansprache', (d) => (d.identity.address === 'sie' ? 'Sie' : 'Du')],
  ['Stil', (d) => d.identity.style],
  ['Erstnachricht-Vorlage', (d) => d.firstMessage.templateId ?? '–'],
  ['Zeitpunkt', (d) => (d.timing.mode === 'delay' ? `nach ${d.timing.delayMinutes} Min.` : 'sofort')],
  ['Speed-to-Lead', (d) => (d.timing.firstMessageAnyTime ? 'auch außerhalb der Geschäftszeiten (Nachtruhe 22–7 Uhr)' : 'nur in den Geschäftszeiten')],
  ['Auslöser', (d) => d.triggers.sources.join(', ')],
  [
    'Phasen',
    (d) =>
      d.phases
        .filter((p) => p.enabled)
        .map((p) => p.label)
        .join(' → '),
  ],
  ['Qualifizierungsfragen', (d) => d.qualification.questions.map((q) => q.label).join(' | ') || '–'],
  ['Schwelle', (d) => String(d.qualification.qualifiedThreshold)],
  ['Einwände', (d) => d.objections.map((o) => o.objection).join(' | ') || '–'],
  ['Follow-ups', (d) => d.followups.map((f) => `${f.afterHours} h`).join(', ') || '–'],
  ['Verbotene Aussagen', (d) => d.rules.forbidden.join(' | ')],
  ['Buchung', (d) => (d.booking.enabled ? `${d.booking.durationMinutes} Min., Puffer ${d.booking.bufferMinutes} Min., ${d.booking.slotsToOffer ?? 3} Vorschläge` : 'aus')],
  ['Übergabepunkt', (d) => (d.handoff?.atScore ? `ab Score ${d.handoff.atScore}` : 'KI bucht selbst')],
  ['Hot Leads melden', (d) => ((d.handoff?.notifyHotLeads ?? true) ? 'ja' : 'nein')],
  ['No-Show-Nachfassen', (d) => (d.noShow?.enabled ? `nach ${d.noShow.delayHours} h` : 'aus')],
];

function VersionDiff({ a, b }: { a: SetterDefinition; b: SetterDefinition }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Feld</th>
            <th>Version</th>
            <th>Entwurf</th>
          </tr>
        </thead>
        <tbody>
          {DIFF_FIELDS.map(([label, f]) => {
            const x = f(a);
            const y = f(b);
            return (
              <tr key={label} className={x !== y ? 'is-changed' : ''}>
                <td>{label}</td>
                <td className="small">{x}</td>
                <td className="small">{x !== y ? <strong>{y}</strong> : y}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CampaignOverrides({ overview, onSelect }: { overview: SetterOverview; onSelect: (id: string) => void }) {
  const canManage = useCanManageSetter();
  const create = useActionMutation<{ campaignId: string }, { configId: string }>('setter.createCampaignOverride', {
    invalidate: [['setter-overview']],
    onSuccess: (r) => onSelect(r.data.configId),
  });
  const [campaignId, setCampaignId] = useState('');
  const existing = new Set(overview.configs.filter((c) => c.campaignId).map((c) => c.campaignId));
  return (
    <Card>
      <CardHeader title="Kampagnenspezifische Setter" subtitle="Eigene Konfiguration je Kampagne; ohne eigene gilt der Standard. Der Standard ist zugleich der Gesamtschalter." />
      <ul className="setter-versions">
        {overview.configs
          .filter((c) => c.campaignId)
          .map((c) => (
            <li key={c.id}>
              <span>{c.campaignName}</span>
              <Badge tone={c.status === 'active' ? 'success' : c.status === 'paused' ? 'warning' : 'neutral'}>{SETTER_CONFIG_STATUS_LABEL[c.status]}</Badge>
              <Button size="sm" variant="ghost" onClick={() => onSelect(c.id)}>
                Bearbeiten
              </Button>
            </li>
          ))}
      </ul>
      {canManage ? (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Select aria-label="Kampagne wählen" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
            <option value="">Kampagne wählen …</option>
            {overview.campaigns
              .filter((c) => !existing.has(c.id))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </Select>
          <Button size="sm" icon={<Plus size={14} />} disabled={!campaignId} loading={create.isPending} onClick={() => create.mutate({ campaignId })}>
            Eigenen Setter anlegen
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

export function SettingsTab({ overview, configId, onConfigChange }: { overview: SetterOverview; configId: string | null; onConfigChange: (id: string) => void }) {
  const [epoch, setEpoch] = useState(0);
  if (!configId) return <Notice tone="warning">Es gibt noch keine Setter-Konfiguration.</Notice>;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="grid grid--2">
        <Card>
          <CardHeader title="WhatsApp-Verbindung" subtitle="Offizielle WhatsApp Business Cloud API (Embedded Signup)." />
          {overview.whatsapp ? (
            <p>
              <strong>{overview.whatsapp.label}</strong> {overview.whatsapp.phone ? `· ${overview.whatsapp.phone}` : ''}{' '}
              {overview.whatsapp.mode === 'sandbox' ? <Badge tone="warning">Testverbindung</Badge> : <Badge tone="success">Live</Badge>}
              {!overview.whatsapp.liveReady ? <span className="muted small"> – Live-Adapter in dieser Umgebung nicht konfiguriert</span> : null}
            </p>
          ) : (
            <p className="muted">Nicht verbunden.</p>
          )}
          <Link to="/settings/integrations" className="btn btn--outline btn--sm">
            Im Integrationscenter verwalten
          </Link>
        </Card>
        <Card>
          <CardHeader title="Berechtigungen" subtitle="Rollen gemäß Rollenmatrix." />
          <ul className="small setter-roles">
            <li>Konfigurieren, freigeben, aktivieren, übernehmen: Inhaber, Admin, Vertrieb</li>
            <li>Nachrichten senden: Inhaber, Admin, Vertrieb</li>
            <li>Lesen: alle Rollen inkl. Betrachter</li>
            <li>Growth AI: nur Entwürfe, Simulation und Pausieren – keine Freigabe, Aktivierung oder Versand</li>
          </ul>
        </Card>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <ConfigPicker overview={overview} value={configId} onChange={onConfigChange} />
      </div>
      <SetterDraft configId={configId} epoch={epoch}>
        {(api) => (
          <div className="grid grid--2 setter-sections">
            <ReleaseSection api={api} overview={overview} onRestored={() => setEpoch((e) => e + 1)} />
            <IdentitySection api={api} />
            <BookingSection api={api} overview={overview} />
          </div>
        )}
      </SetterDraft>
      <CampaignOverrides overview={overview} onSelect={onConfigChange} />
    </div>
  );
}

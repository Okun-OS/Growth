/**
 * Retargeting auf Meta: Menschen erneut ansprechen, die mit Seite, Instagram oder Formular interagiert, aber noch keine
 * Anfrage abgeschickt haben. Eigene Anzeigengruppe mit festem Anteil am Meta-Budget; Änderungen wirken mit der
 * nächsten freigegebenen Veröffentlichung. Größe der Zielgruppe und Ergebnisse nur laut Meta (keine Schätzungen).
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  formatCurrencyCents,
  formatDateTimeDe,
  META_LEAD_FORM_MAX_DAYS,
  RETARGETING_SHARE_OPTIONS,
  RETARGETING_SOURCE_LABEL,
  RETARGETING_SOURCES,
  RETARGETING_WINDOW_OPTIONS,
  retargetingSplit,
  type RetargetingSettings,
  type RetargetingSource,
} from '@okun/shared';
import { useActionMutation } from '../../../app/hooks';
import { Badge, Button, Card, CardHeader, Field, Notice, Select, Toggle } from '../../../components/ui';
import type { WorkspaceData } from './types';

const AUDIENCE_STATUS: Record<string, [string, 'success' | 'warning' | 'error' | 'neutral']> = {
  ready: ['bereit', 'success'],
  too_small: ['noch zu klein', 'warning'],
  building: ['wird befüllt', 'neutral'],
  blocked: ['nicht nutzbar', 'error'],
  unknown: ['unbekannt', 'neutral'],
  sandbox: ['Testmodus', 'warning'],
};

const num = (n: number) => n.toLocaleString('de-DE');

export function RetargetingCard({ d, canEdit = true }: { d: WorkspaceData; canEdit?: boolean }) {
  const c = d.campaign;
  const r = d.retargeting;
  const [draft, setDraft] = useState<RetargetingSettings | null>(r?.settings ?? null);
  useEffect(() => setDraft(r?.settings ?? null), [r?.settings]);
  const save = useActionMutation('campaign.updateDraft', { invalidate: [['campaign', c.id], ['campaigns'], ['publishing', c.id]] });
  if (!r || !draft || !c.platforms.includes('meta')) return null;

  const native = c.conversionPaths.meta?.path === 'meta_instant_form';
  const metaRow = d.platforms.find((p) => p.platform === 'meta');
  const metaBudget = metaRow?.budgetCents ?? (c.platforms.length <= 1 ? c.budgetAmountCents : (c.budgetSplit.meta ?? null));
  const split = draft.enabled && metaBudget ? retargetingSplit(metaBudget, draft.sharePercent) : null;
  const unit = c.budgetType === 'total' ? 'gesamt' : 'pro Tag';
  const dirty = JSON.stringify(draft) !== JSON.stringify(r.settings);
  const set = (patch: Partial<RetargetingSettings>) => setDraft({ ...draft, ...patch });
  const toggleSource = (s: RetargetingSource, on: boolean) => {
    const next = on ? [...new Set([...draft.sources, s])] : draft.sources.filter((x) => x !== s);
    if (next.length) set({ sources: next });
  };
  const applied = r.applied;
  const audience = applied?.audience ?? null;
  const [statusLabel, statusTone] = audience ? (AUDIENCE_STATUS[audience.status] ?? AUDIENCE_STATUS.unknown!) : ['', 'neutral' as const];

  return (
    <Card>
      <CardHeader
        title="Retargeting auf Meta"
        subtitle="Zeigt deine Anzeigen zusätzlich Menschen, die schon mit dir interagiert, aber noch keine Anfrage abgeschickt haben."
        actions={applied?.enabled ? <Badge tone="success">Läuft bei Meta</Badge> : null}
      />
      <div className="stack" style={{ gap: 12, marginTop: 8 }}>
        <div className="row" style={{ gap: 10, alignItems: 'center' }}>
          <Toggle label="Retargeting einschalten" checked={draft.enabled} disabled={!canEdit} onChange={(v) => set({ enabled: v })} />
          <span>Retargeting einschalten</span>
        </div>
        {draft.enabled ? (
          <>
            <div className="grid grid--2">
              <Field label="Anteil am Meta-Budget" hint={split ? `${formatCurrencyCents(split.retargetingCents)} ${unit} für Retargeting · ${formatCurrencyCents(split.mainCents)} ${unit} für neue Interessenten` : 'Budget für Meta noch nicht festgelegt'}>
                {(p) => (
                  <Select {...p} value={draft.sharePercent} disabled={!canEdit} onChange={(e) => set({ sharePercent: Number(e.target.value) })}>
                    {RETARGETING_SHARE_OPTIONS.map((o) => (
                      <option key={o} value={o}>
                        {o} %
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Zeitfenster der Interaktionen" hint={draft.windowDays > META_LEAD_FORM_MAX_DAYS && draft.sources.includes('lead_form') ? `Formular-Interaktionen berücksichtigt Meta höchstens ${META_LEAD_FORM_MAX_DAYS} Tage.` : undefined}>
                {(p) => (
                  <Select {...p} value={draft.windowDays} disabled={!canEdit} onChange={(e) => set({ windowDays: Number(e.target.value) })}>
                    {RETARGETING_WINDOW_OPTIONS.map((o) => (
                      <option key={o} value={o}>
                        letzte {o} Tage
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <fieldset className="stack" style={{ gap: 6, border: 0, padding: 0, margin: 0 }}>
              <legend className="small" style={{ fontWeight: 600, marginBottom: 4 }}>
                Wen erneut ansprechen?
              </legend>
              {RETARGETING_SOURCES.map((s) => {
                const unavailable = (s === 'lead_form' && !native) || (s === 'website' && !r.websiteAvailable);
                return (
                  <label key={s} className="row small" style={{ gap: 8, alignItems: 'center' }}>
                    <input type="checkbox" checked={draft.sources.includes(s) && !unavailable} disabled={!canEdit || unavailable || (draft.sources.length === 1 && draft.sources.includes(s))} onChange={(e) => toggleSource(s, e.target.checked)} />
                    <span>
                      {RETARGETING_SOURCE_LABEL[s]}
                      {s === 'lead_form' && !native ? <span className="muted"> – nur mit Meta-Sofortformular</span> : null}
                      {s === 'website' && !r.websiteAvailable ? (
                        <span className="muted">
                          {' '}
                          – erst mit Meta-Pixel (<Link to="/settings/tracking">Tracking & Einwilligung</Link>)
                        </span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </fieldset>
            <Notice tone="info">
              {native ? 'Wer dein Formular bereits abgeschickt hat, wird automatisch ausgeschlossen. ' : 'Ohne Meta-Sofortformular kann Meta bereits gewonnene Leads nicht automatisch ausschließen. '}
              Die Zielgruppe bildet Meta aus Interaktionen auf Facebook und Instagram – OKUN speichert dafür keine Personen. Meta liefert erst aus, wenn genug Menschen interagiert haben; bis dahin wird der Retargeting-Anteil nicht ausgegeben.
            </Notice>
          </>
        ) : null}

        {applied?.enabled ? (
          <div className="card" style={{ background: 'var(--surface-2)' }}>
            <strong className="small">Bei Meta umgesetzt</strong>
            <dl className="dl dl--2 small" style={{ marginTop: 6 }}>
              <dt>Aufteilung</dt>
              <dd>
                {applied.sharePercent} % · {formatCurrencyCents(applied.retargetingCents)} Retargeting / {formatCurrencyCents(applied.mainCents)} neue Interessenten ({unit})
              </dd>
              <dt>Zielgruppe</dt>
              <dd>
                {audience ? (
                  <span className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {audience.sizeLower !== null ? <span>ca. {audience.sizeUpper && audience.sizeUpper !== audience.sizeLower ? `${num(audience.sizeLower)}–${num(audience.sizeUpper)}` : num(audience.sizeLower)} Personen</span> : null}
                    <Badge tone={statusTone}>{statusLabel}</Badge>
                    <span className="muted">Stand {formatDateTimeDe(audience.checkedAt)}</span>
                  </span>
                ) : (
                  <span className="muted">Größe wird beim nächsten Abgleich mit Meta abgefragt.</span>
                )}
                {audience?.detail ? <span className="muted" style={{ display: 'block' }}>{audience.detail}</span> : null}
              </dd>
              <dt>Ergebnisse ({d.period.current.from} – {d.period.current.to})</dt>
              <dd>
                {r.metrics ? (
                  <>
                    {formatCurrencyCents(r.metrics.spendCents)} Ausgaben · {num(r.metrics.impressions)} Impressionen · {num(r.metrics.clicks)} Klicks · {num(r.metrics.platformLeads)} Leads laut Meta
                  </>
                ) : (
                  <span className="muted">{r.sandbox ? 'Testmodus – keine echten Kennzahlen.' : 'Noch keine Kennzahlen von Meta für diesen Zeitraum.'}</span>
                )}
              </dd>
            </dl>
          </div>
        ) : null}

        {r.pending && !dirty ? (
          <Notice tone="warning">
            Die Einstellung ist gespeichert und wird mit der nächsten Veröffentlichung an Meta übertragen. <Link to={`/campaigns/${c.id}/ads`}>Unter „Anzeigen“ prüfen und freigeben</Link>.
          </Notice>
        ) : null}
        {canEdit ? (
          <div>
            <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate({ campaignId: c.id, retargeting: draft })}>
              Retargeting speichern
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

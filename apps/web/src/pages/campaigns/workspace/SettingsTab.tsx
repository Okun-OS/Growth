/**
 * Kampagneneinstellungen (C15, C16): Stammdaten, Ziel, Budget und Kontenzuordnung dieser Kampagne.
 * Interne Felder werden direkt gespeichert; Budget, Verteilung, Enddatum und Ausgabenobergrenze einer gestarteten
 * Kampagne nur als Änderungsvorschlag nach Freigabe (CampaignChangePanel).
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { CAMPAIGN_GOAL_LABEL, CONVERSION_PATH_LABEL, formatCurrencyCents, formatDateDe, PLATFORM_STATUS_LABEL, type CampaignGoal } from '@okun/shared';
import { useActionMutation } from '../../../app/hooks';
import { Badge, Button, Card, Field, Input, Notice, Textarea } from '../../../components/ui';
import { PLATFORM_NAME, type WorkspaceData } from './types';
import { CampaignChangePanel } from './CampaignChangePanel';
import { RetargetingCard } from './RetargetingCard';

export function SettingsTab({ d }: { d: WorkspaceData }) {
  const c = d.campaign;
  const isDraft = c.status === 'draft';
  const [name, setName] = useState(c.name);
  const [desc, setDesc] = useState(c.shortDescription);
  const [goal, setGoal] = useState<CampaignGoal | ''>(c.goalType ?? '');
  const [target, setTarget] = useState(c.goalTargetValue ? String(c.goalTargetValue) : '');
  const [from, setFrom] = useState(c.goalPeriodStart ?? '');
  const [to, setTo] = useState(c.goalPeriodEnd ?? '');
  const update = useActionMutation('campaign.updateDraft', { invalidate: [['campaign', c.id], ['campaigns']] });
  const periodInvalid = Boolean(from && to && from > to);

  return (
    <div className="stack" style={{ gap: 16 }}>
      <Card>
        <h2 className="card__title">Stammdaten</h2>
        <div className="grid grid--2" style={{ marginTop: 12 }}>
          <Field label="Kampagnenname">{(p) => <Input {...p} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="Kampagnen-ID" hint="Bleibt bei Umbenennung unverändert.">{(p) => <Input {...p} value={c.id} readOnly />}</Field>
        </div>
        <Field label="Kurzbeschreibung">{(p) => <Textarea {...p} rows={2} maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
        <h3 id="ziel" style={{ fontSize: 16, marginTop: 16 }}>
          Ziel und Zielwert
        </h3>
        <div className="grid grid--4" style={{ marginTop: 8 }}>
          <Field label="Ziel">
            {(p) => (
              <select {...p} className="select" value={goal} onChange={(e) => setGoal(e.target.value as CampaignGoal)}>
                <option value="" disabled>
                  Bitte wählen
                </option>
                {(['leads', 'appointments', 'sales', 'awareness'] as const).map((g) => (
                  <option key={g} value={g}>
                    {CAMPAIGN_GOAL_LABEL[g]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Zielwert" hint={goal === 'awareness' ? 'Für Bekanntheit nicht verwendet' : 'Anzahl im Zielzeitraum'}>
            {(p) => <Input {...p} type="number" min={1} disabled={goal === 'awareness'} value={target} onChange={(e) => setTarget(e.target.value)} />}
          </Field>
          <Field label="Zielzeitraum von">{(p) => <Input {...p} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
          <Field label="bis" error={periodInvalid ? 'Ende liegt vor dem Beginn' : null}>
            {(p) => <Input {...p} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}
          </Field>
        </div>
        <div style={{ marginTop: 14 }}>
          <Button
            variant="primary"
            loading={update.isPending}
            disabled={name.trim().length < 2 || periodInvalid}
            onClick={() =>
              update.mutate({
                campaignId: c.id,
                expectedRevision: c.revision,
                name: name.trim(),
                shortDescription: desc.trim(),
                ...(goal ? { goalType: goal } : {}),
                goalTargetValue: target && goal !== 'awareness' ? Number(target) : null,
                goalPeriodStart: from || null,
                goalPeriodEnd: to || null,
              })
            }
          >
            Stammdaten speichern
          </Button>
        </div>
      </Card>

      <Card>
        <div className="card__header">
          <h2 className="card__title">Budget, Laufzeit, Zielgruppe & Conversion-Weg</h2>
          {isDraft ? (
            <Link className="btn btn--sm" to={`/campaigns/${c.id}/setup`}>
              Im Assistenten bearbeiten
            </Link>
          ) : null}
        </div>
        <dl className="dl dl--2">
          <dt>Budget</dt>
          <dd>{c.budgetAmountCents ? `${formatCurrencyCents(c.budgetAmountCents)} ${c.budgetType === 'daily' ? 'pro Tag' : 'gesamt'}` : '–'}</dd>
          <dt>Harte Ausgabengrenze</dt>
          <dd>{c.hardSpendLimitCents ? formatCurrencyCents(c.hardSpendLimitCents) : 'keine'}</dd>
          <dt>Laufzeit</dt>
          <dd>{c.startDate ? `${formatDateDe(c.startDate)} – ${c.endDate ? formatDateDe(c.endDate) : 'offen'}` : '–'}</dd>
          <dt>Conversion-Wege</dt>
          <dd>{c.platforms.map((p) => `${PLATFORM_NAME[p]}: ${c.conversionPaths[p]?.path ? CONVERSION_PATH_LABEL[c.conversionPaths[p]!.path] : 'offen'}`).join(' · ') || '–'}</dd>
        </dl>
        {!isDraft ? (
          <div style={{ marginTop: 12 }}>
            <Notice tone="info">
              Budget, Verteilung, Enddatum und Ausgabenobergrenze änderst du unten über einen Änderungsvorschlag. Neue Plattformen fügst du über „Plattform hinzufügen“ als Entwurf hinzu. Zielgruppe, Angebot und Conversion-Weg einer laufenden Kampagne änderst du über neue Anzeigen bzw. eine neue Kampagne.
            </Notice>
          </div>
        ) : null}
      </Card>

      {!isDraft && c.everPublished && c.status !== 'archived' ? <CampaignChangePanel d={d} /> : null}

      {c.status !== 'archived' ? <RetargetingCard d={d} /> : null}

      <Card>
        <h2 className="card__title">Kontenzuordnung</h2>
        <div className="stack" style={{ gap: 8, marginTop: 10 }}>
          {c.platforms.length === 0 ? <p className="muted">Keine Plattform ausgewählt.</p> : null}
          {c.platforms.map((p) => {
            const row = d.platforms.find((x) => x.platform === p);
            return (
              <div key={p} className="row row--between card" style={{ background: 'var(--surface-2)' }}>
                <span>
                  <strong>{PLATFORM_NAME[p]} Ads</strong>
                  <span className="muted small" style={{ display: 'block' }}>
                    {row?.adAccountResourceId ? 'Werbekonto zugeordnet' : 'Noch kein Werbekonto zugeordnet'}
                  </span>
                </span>
                <Badge tone={row?.status === 'active' ? 'success' : 'neutral'}>{row ? PLATFORM_STATUS_LABEL[row.status] : 'Entwurf'}</Badge>
              </div>
            );
          })}
        </div>
        <p className="small" style={{ marginTop: 10 }}>
          Werbekonten verbindest du im <Link to="/settings/integrations">Integrationscenter</Link>. Die Zuordnung zur Kampagne erfolgt bei der Startprüfung im Bereich „Anzeigen“.
        </p>
      </Card>
    </div>
  );
}

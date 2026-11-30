/**
 * Strategie (C10, E09/E10): Ziel, Angebot, Zielgruppe und Marketingplanung ausschließlich dieser Kampagne.
 * Jede Bearbeitung erzeugt eine neue Version; übernommen wird nur ausdrücklich.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { History, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { CAMPAIGN_GOAL_LABEL, CONVERSION_PATH_LABEL, formatDateTimeDe } from '@okun/shared';
import { useActionMutation } from '../../../app/hooks';
import { Badge, Button, Card, Field, Input, Notice, Textarea } from '../../../components/ui';
import { StrategyView, type CreativeIdea, type StrategyContent } from '../CampaignSetupPage';
import { PLATFORM_NAME, type WorkspaceData } from './types';

export function StrategyTab({ d }: { d: WorkspaceData }) {
  const c = d.campaign;
  const inv = { invalidate: [['campaign', c.id]] };
  const gen = useActionMutation<{ campaignId: string; guidance?: string }>('campaign.generateStrategy', inv);
  const accept = useActionMutation<{ campaignId: string; strategyId: string }>('campaign.acceptStrategy', inv);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [guidance, setGuidance] = useState('');
  const current = d.strategies.find((s) => s.id === selected) ?? d.strategies.find((s) => s.status === 'accepted') ?? d.strategies[0];

  return (
    <div className="grid grid--ws-strategy">
      <div className="stack" style={{ gap: 16 }}>
        <Card>
          <div className="card__header">
            <h2 className="card__title">Grundlagen</h2>
            <Link className="btn btn--sm" to={c.status === 'draft' ? `/campaigns/${c.id}/setup` : `/campaigns/${c.id}/settings`}>
              <Pencil size={14} aria-hidden /> Bearbeiten
            </Link>
          </div>
          <dl className="dl dl--2">
            <dt>Ziel</dt>
            <dd>{c.goalType ? CAMPAIGN_GOAL_LABEL[c.goalType] : 'Nicht festgelegt'}</dd>
            <dt>Angebot</dt>
            <dd>
              {d.offer ? (
                <>
                  {d.offer.name} {d.offer.status === 'draft' ? <Badge tone="warning">unbestätigt</Badge> : null}
                </>
              ) : (
                'Nicht festgelegt'
              )}
            </dd>
            <dt>Entscheider</dt>
            <dd>{c.audience?.decisionMakers.join(', ') || '–'}</dd>
            <dt>Branchen</dt>
            <dd>{c.audience?.industries.join(', ') || '–'}</dd>
            <dt>Region</dt>
            <dd>{c.audience?.regions.join(', ') || '–'}</dd>
            <dt>Probleme</dt>
            <dd>{c.audience?.problems.join(', ') || '–'}</dd>
            <dt>Personas</dt>
            <dd>{d.personas.map((p) => p.name).join(', ') || '–'}</dd>
          </dl>
        </Card>

        {current && !editing ? (
          <>
            <StrategyView
              s={current}
              campaignId={c.id}
              onAccept={current.status !== 'accepted' ? () => accept.mutate({ campaignId: c.id, strategyId: current.id }) : undefined}
              accepting={accept.isPending}
            />
            <Card>
              <h3 style={{ fontSize: 16 }}>Kanalmix & Conversion-Empfehlung</h3>
              <ul style={{ paddingLeft: 18 }}>
                {current.content.channelMix.map((m) => (
                  <li key={m.platform}>
                    {PLATFORM_NAME[m.platform]}: {m.share} % – {m.rationale}
                  </li>
                ))}
              </ul>
              {current.content.conversionRecommendation.map((r) => (
                <div key={r.platform} className="small" style={{ marginTop: 8 }}>
                  <strong>
                    {PLATFORM_NAME[r.platform]}: {CONVERSION_PATH_LABEL[r.path]}
                  </strong>
                  <div>Gründe: {r.reasons.join('; ') || '–'}</div>
                  <div>Risiken: {r.risks.join('; ') || '–'}</div>
                  <div className="muted">Unsicherheit: {r.uncertainty}</div>
                </div>
              ))}
              <h3 style={{ fontSize: 16, marginTop: 12 }}>KPIs</h3>
              <ul style={{ paddingLeft: 18 }}>
                {current.content.kpis.map((k) => (
                  <li key={k.name}>
                    {k.name}: {k.target ?? 'kein Zielwert festgelegt'}
                  </li>
                ))}
              </ul>
            </Card>
            <div className="row">
              <Button icon={<Pencil size={16} />} onClick={() => setEditing(true)}>
                Als neue Version bearbeiten
              </Button>
            </div>
          </>
        ) : null}
        {current && editing ? <StrategyEditor d={d} base={current.content} onDone={() => setEditing(false)} /> : null}
        {!current ? (
          <Notice tone="info" title="Noch keine Strategie">
            Growth AI erstellt die Strategie aus Ziel, Angebot, Zielgruppe, Budget und Markenprofil. Fehlen Angaben, wird nachgefragt statt erfunden.
          </Notice>
        ) : null}
      </div>

      <div className="stack" style={{ gap: 16 }}>
        <Card accent>
          <h2 className="card__title" style={{ color: 'var(--brand)' }}>
            <Sparkles size={18} aria-hidden /> Neue Version mit Growth AI
          </h2>
          <Field label="Vorgabe (optional)" hint="z. B. „Stärker auf Entscheider im Mittelstand ausrichten“">
            {(p) => <Textarea {...p} rows={3} maxLength={1000} value={guidance} onChange={(e) => setGuidance(e.target.value)} />}
          </Field>
          <div style={{ marginTop: 10 }}>
            <Button variant="primary" loading={gen.isPending} onClick={() => gen.mutate({ campaignId: c.id, guidance: guidance.trim() || undefined }, { onSuccess: () => setGuidance('') })}>
              Strategie-Version erstellen
            </Button>
          </div>
          <p className="muted small" style={{ marginTop: 8 }}>
            Verursacht KI-Kosten im Rahmen deines Kostenlimits.
          </p>
        </Card>
        <Card>
          <h2 className="card__title">
            <History size={18} aria-hidden /> Versionen
          </h2>
          {d.strategies.length === 0 ? <p className="muted">Keine Versionen.</p> : null}
          <ul className="versions">
            {d.strategies.map((s) => (
              <li key={s.id}>
                <button type="button" className="menu__item" aria-current={current?.id === s.id ? 'true' : undefined} onClick={() => { setSelected(s.id); setEditing(false); }}>
                  <span style={{ flex: 1 }}>
                    Version {s.version} · {s.source === 'ai' ? 'KI' : 'manuell'}
                    <span className="muted small" style={{ display: 'block' }}>
                      {formatDateTimeDe(s.createdAt)}
                    </span>
                  </span>
                  <Badge tone={s.status === 'accepted' ? 'success' : 'neutral'}>{s.status === 'accepted' ? 'Übernommen' : s.status === 'superseded' ? 'Ersetzt' : 'Entwurf'}</Badge>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

function StrategyEditor({ d, base, onDone }: { d: WorkspaceData; base: StrategyContent; onDone: () => void }) {
  const [s, setS] = useState<StrategyContent>(() => ({ ...structuredClone(base), creativeIdeas: structuredClone(base.creativeIdeas ?? []) }));
  const save = useActionMutation<{ campaignId: string; content: StrategyContent }>('campaign.saveStrategy', { invalidate: [['campaign', d.campaign.id]], onSuccess: onDone });
  const setMsg = (i: number, patch: Partial<StrategyContent['messages'][number]>) => setS({ ...s, messages: s.messages.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  const ideas = s.creativeIdeas ?? [];
  const setIdea = (i: number, patch: Partial<CreativeIdea>) => setS({ ...s, creativeIdeas: ideas.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  return (
    <Card glow>
      <h2 className="card__title">Strategie bearbeiten</h2>
      <p className="muted small">Wird als neue Version gespeichert; die bisherige Version bleibt erhalten.</p>
      <div className="stack" style={{ marginTop: 12 }}>
        <Field label="Positionierung">{(p) => <Textarea {...p} rows={3} maxLength={1500} value={s.positioning} onChange={(e) => setS({ ...s, positioning: e.target.value })} />}</Field>
        <Field label="Lead-Angebot">{(p) => <Input {...p} maxLength={300} value={s.leadOffer} onChange={(e) => setS({ ...s, leadOffer: e.target.value })} />}</Field>
        <fieldset className="stack" style={{ border: 0, padding: 0, gap: 10 }}>
          <legend style={{ fontWeight: 600, marginBottom: 6 }}>Werbebotschaften</legend>
          {s.messages.map((m, i) => (
            <div key={i} className="card" style={{ background: 'var(--surface-2)' }}>
              <div className="grid grid--2">
                <Field label="Ansatz">{(p) => <Input {...p} maxLength={120} value={m.angle} onChange={(e) => setMsg(i, { angle: e.target.value })} />}</Field>
                <Field label="Headline">{(p) => <Input {...p} maxLength={200} value={m.headline} onChange={(e) => setMsg(i, { headline: e.target.value })} />}</Field>
              </div>
              <Field label="Text">{(p) => <Textarea {...p} rows={2} maxLength={800} value={m.text} onChange={(e) => setMsg(i, { text: e.target.value })} />}</Field>
              {s.messages.length > 1 ? (
                <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setS({ ...s, messages: s.messages.filter((_, j) => j !== i) })}>
                  Botschaft entfernen
                </Button>
              ) : null}
            </div>
          ))}
          {s.messages.length < 8 ? (
            <div>
              <Button size="sm" icon={<Plus size={14} />} onClick={() => setS({ ...s, messages: [...s.messages, { angle: '', headline: '', text: '', platforms: d.campaign.platforms }] })}>
                Botschaft hinzufügen
              </Button>
            </div>
          ) : null}
        </fieldset>
        <fieldset className="stack" style={{ border: 0, padding: 0, gap: 10 }}>
          <legend style={{ fontWeight: 600, marginBottom: 6 }}>Creative-Ideen</legend>
          <p className="muted small" style={{ margin: 0 }}>
            Was auf dem Bild zu sehen ist, welche Texte im Bild stehen und wie es aufgebaut ist – das Creative Studio setzt die Ideen um.
          </p>
          {ideas.map((m, i) => (
            <div key={i} className="card" style={{ background: 'var(--surface-2)' }}>
              <div className="grid grid--2">
                <Field label="Titel">{(p) => <Input {...p} maxLength={80} value={m.title} onChange={(e) => setIdea(i, { title: e.target.value })} />}</Field>
                <Field label="Ansatz">{(p) => <Input {...p} maxLength={120} value={m.angle} onChange={(e) => setIdea(i, { angle: e.target.value })} />}</Field>
              </div>
              <Field label="Motiv (was ist zu sehen?)">{(p) => <Textarea {...p} rows={2} maxLength={600} value={m.visual} onChange={(e) => setIdea(i, { visual: e.target.value })} />}</Field>
              <div className="grid grid--3">
                <Field label="Headline im Bild" hint={`${m.headline.length}/40 empfohlen`}>
                  {(p) => <Input {...p} maxLength={80} value={m.headline} onChange={(e) => setIdea(i, { headline: e.target.value })} />}
                </Field>
                <Field label="Unterzeile (optional)">{(p) => <Input {...p} maxLength={160} value={m.subline} onChange={(e) => setIdea(i, { subline: e.target.value })} />}</Field>
                <Field label="Button-Text">{(p) => <Input {...p} maxLength={30} value={m.cta} onChange={(e) => setIdea(i, { cta: e.target.value })} />}</Field>
              </div>
              <Field label="Aufbau" hint="z. B. „Headline oben links, Motiv rechts, Logo oben rechts, Button unten“">
                {(p) => <Textarea {...p} rows={2} maxLength={400} value={m.layout} onChange={(e) => setIdea(i, { layout: e.target.value })} />}
              </Field>
              <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setS({ ...s, creativeIdeas: ideas.filter((_, j) => j !== i) })}>
                Idee entfernen
              </Button>
            </div>
          ))}
          {ideas.length < 6 ? (
            <div>
              <Button
                size="sm"
                icon={<Plus size={14} />}
                onClick={() => setS({ ...s, creativeIdeas: [...ideas, { title: '', angle: '', visual: '', headline: '', subline: '', cta: '', layout: '', formats: ['4:5', '1:1'], platforms: d.campaign.platforms }] })}
              >
                Creative-Idee hinzufügen
              </Button>
            </div>
          ) : null}
        </fieldset>
        <Field label="Annahmen (eine pro Zeile)">
          {(p) => <Textarea {...p} rows={3} value={s.assumptions.join('\n')} onChange={(e) => setS({ ...s, assumptions: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 12) })} />}
        </Field>
        <div className="row">
          <Button variant="primary" loading={save.isPending} disabled={s.messages.some((m) => !m.headline.trim()) || ideas.some((m) => !m.headline.trim())} onClick={() => save.mutate({ campaignId: d.campaign.id, content: s })}>
            Als neue Version speichern
          </Button>
          <Button variant="ghost" onClick={onDone}>
            Abbrechen
          </Button>
        </div>
      </div>
    </Card>
  );
}

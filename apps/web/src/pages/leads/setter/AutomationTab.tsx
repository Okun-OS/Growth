/**
 * Abläufe & Automatisierung (WA03, WA08–WA15, WA19–WA21): Erstnachricht, Versandzeitpunkt, Auslöser,
 * Gesprächsphasen, Qualifizierung, Follow-ups, Übergaben und Vorlagenverwaltung (Plattformprüfung).
 */
import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, RefreshCw, Send, Trash2 } from 'lucide-react';
import { renderTemplate, SETTER_TRIGGER_LABEL, SETTER_TRIGGER_SOURCES, TEMPLATE_VARIABLES, WA_TEMPLATE_PURPOSE_LABEL, WA_TEMPLATE_STATUS_LABEL, type SetterDefinition } from '@okun/shared';
import { useActionMutation } from '../../../app/hooks';
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Notice, Segmented, Select, Textarea } from '../../../components/ui';
import { ConfigPicker, IssueList, SetterDraft, SwitchRow, useCanManageSetter, type DraftApi } from './SetterDraft';
import type { SetterOverview, TemplatePurpose, WaTemplate } from './types';

const DAYS: [number, string][] = [
  [1, 'Mo'],
  [2, 'Di'],
  [3, 'Mi'],
  [4, 'Do'],
  [5, 'Fr'],
  [6, 'Sa'],
  [7, 'So'],
];

const SAMPLE = {
  vorname: 'Max',
  nachname: 'Mustermann',
  angebot: 'Beispielangebot',
  kampagne: 'Beispielkampagne',
  unternehmen: 'dein Unternehmen',
};

export function HoursEditor({
  value,
  onChange,
  disabled,
  label,
}: {
  value: SetterDefinition['timing']['businessHours'];
  onChange: (v: SetterDefinition['timing']['businessHours']) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <fieldset className="setter-hours" disabled={disabled}>
      <legend className="field__label">{label}</legend>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {DAYS.map(([n, l]) => (
          <label key={n} className={`day-chip ${value.days.includes(n) ? 'is-on' : ''}`}>
            <input
              type="checkbox"
              checked={value.days.includes(n)}
              onChange={(e) =>
                onChange({
                  ...value,
                  days: e.target.checked ? [...value.days, n].sort() : value.days.filter((d) => d !== n),
                })
              }
            />
            {l}
          </label>
        ))}
        <Input type="time" aria-label={`${label} von`} value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} style={{ width: 120 }} />
        <span className="muted">bis</span>
        <Input type="time" aria-label={`${label} bis`} value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} style={{ width: 120 }} />
      </div>
    </fieldset>
  );
}

function TemplateSelect({
  templates,
  purpose,
  value,
  onChange,
  disabled,
  label,
}: {
  templates: WaTemplate[];
  purpose: TemplatePurpose;
  value: string | null;
  onChange: (id: string | null) => void;
  disabled?: boolean;
  label: string;
}) {
  const list = templates.filter((t) => t.purpose === purpose);
  const cur = templates.find((t) => t.id === value);
  return (
    <Field
      label={label}
      hint={
        cur
          ? `Status: ${WA_TEMPLATE_STATUS_LABEL[cur.status]}${cur.status !== 'approved' ? ' – wird erst nach Genehmigung gesendet' : ''}`
          : 'Ohne genehmigte Vorlage keine Kontaktaufnahme außerhalb des 24-Stunden-Fensters.'
      }
    >
      {(p) => (
        <Select {...p} disabled={disabled} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Keine Vorlage</option>
          {list.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} · {WA_TEMPLATE_STATUS_LABEL[t.status]}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

function ListEditor({ items, onChange, disabled, placeholder, label }: { items: string[]; onChange: (v: string[]) => void; disabled?: boolean; placeholder: string; label: string }) {
  const [draft, setDraft] = useState('');
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="field__label">{label}</span>
      <ul className="setter-list-editor">
        {items.map((it, i) => (
          <li key={`${it}-${i}`}>
            <span>{it}</span>
            {!disabled ? (
              <button type="button" className="icon-btn" aria-label={`„${it}“ entfernen`} onClick={() => onChange(items.filter((_, k) => k !== i))}>
                <Trash2 size={14} />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {!disabled ? (
        <form
          className="row"
          style={{ gap: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim()) {
              onChange([...items, draft.trim()]);
              setDraft('');
            }
          }}
        >
          <Input aria-label={label} placeholder={placeholder} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={300} />
          <Button type="submit" size="sm" icon={<Plus size={14} />} disabled={!draft.trim()}>
            Hinzufügen
          </Button>
        </form>
      ) : null}
    </div>
  );
}

/** Kommagetrennte Liste mit lokalem Text; übernommen wird beim Verlassen des Feldes. */
function CommaListInput({ value, onCommit, ...rest }: { value: string[]; onCommit: (v: string[]) => void; disabled?: boolean; placeholder?: string; id?: string }) {
  const [text, setText] = useState(value.join(', '));
  return (
    <Input
      {...rest}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() =>
        onCommit(
          text
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 12),
        )
      }
    />
  );
}

function FirstMessageSection({ api, templates }: { api: DraftApi; templates: WaTemplate[] }) {
  const { def, update, canEdit } = api;
  const tpl = templates.find((t) => t.id === def.firstMessage.templateId);
  const preview = renderTemplate(tpl?.body ?? def.firstMessage.text, SAMPLE, def.firstMessage.fallbacks);
  return (
    <Card>
      <CardHeader title="Erstnachricht" subtitle="Kontaktaufnahme durch das Unternehmen nur mit Opt-in und genehmigter Vorlage (WhatsApp-Regel)." />
      <div className="stack" style={{ gap: 12 }}>
        <Segmented
          label="Modus"
          value={def.firstMessage.mode}
          onChange={(mode) => update((d) => ({ ...d, firstMessage: { ...d.firstMessage, mode } }))}
          options={[
            { value: 'fixed', label: 'Fest' },
            { value: 'personalized', label: 'Personalisiert' },
            { value: 'ai', label: 'KI-entworfen' },
          ]}
        />
        <p className="muted small">
          {def.firstMessage.mode === 'ai'
            ? 'KI-entworfene Erstnachrichten sind nur bei eingehenden WhatsApp-Nachrichten (offenes 24-Stunden-Fenster) möglich. Sonst wird ausschließlich die genehmigte Vorlage mit zulässigen Parametern gesendet.'
            : def.firstMessage.mode === 'personalized'
              ? 'Die genehmigte Vorlage wird mit Lead-Daten (Vorname, Angebot …) befüllt; fehlende Werte nutzen den Fallback.'
              : 'Die genehmigte Vorlage wird unverändert gesendet (nur Pflichtvariablen).'}
        </p>
        <TemplateSelect
          label="Genehmigte Vorlage für die Erstnachricht"
          templates={templates}
          purpose="first_message"
          value={def.firstMessage.templateId}
          disabled={!canEdit}
          onChange={(id) =>
            update((d) => ({
              ...d,
              firstMessage: { ...d.firstMessage, templateId: id },
            }))
          }
        />
        <Field
          label="Entwurfstext (Grundlage für eine neue Vorlage)"
          hint={`Variablen: ${Object.keys(TEMPLATE_VARIABLES)
            .map((v) => `{{${v}}}`)
            .join(', ')}`}
        >
          {(p) => (
            <Textarea
              {...p}
              rows={3}
              disabled={!canEdit}
              value={def.firstMessage.text}
              maxLength={1024}
              onChange={(e) =>
                update(
                  (d) => ({
                    ...d,
                    firstMessage: { ...d.firstMessage, text: e.target.value },
                  }),
                  'fm-text',
                )
              }
            />
          )}
        </Field>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          {(['vorname', 'angebot'] as const).map((v) => (
            <Field key={v} label={`Fallback für {{${v}}}`}>
              {(p) => (
                <Input
                  {...p}
                  disabled={!canEdit}
                  value={def.firstMessage.fallbacks[v] ?? ''}
                  maxLength={80}
                  onChange={(e) =>
                    update(
                      (d) => ({
                        ...d,
                        firstMessage: {
                          ...d.firstMessage,
                          fallbacks: {
                            ...d.firstMessage.fallbacks,
                            [v]: e.target.value,
                          },
                        },
                      }),
                      `fb-${v}`,
                    )
                  }
                />
              )}
            </Field>
          ))}
        </div>
        <div className="setter-preview">
          <span className="small muted">
            Vorschau mit Beispieldaten
            {tpl ? ` (Vorlage „${tpl.name}“)` : ' (Entwurfstext)'}
          </span>
          <p>{preview.text}</p>
        </div>
      </div>
    </Card>
  );
}

function TimingSection({ api }: { api: DraftApi }) {
  const { def, update, canEdit } = api;
  return (
    <Card>
      <CardHeader title="Versandzeitpunkt" subtitle="Geschäftszeiten, Zeitzone und Tageslimit gelten für Erstnachrichten und Follow-ups." />
      <div className="stack" style={{ gap: 12 }}>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Segmented
            label="Zeitpunkt"
            value={def.timing.mode}
            onChange={(mode) => update((d) => ({ ...d, timing: { ...d.timing, mode } }))}
            options={[
              { value: 'immediate', label: 'Sofort' },
              { value: 'delay', label: 'Verzögert' },
            ]}
          />
          {def.timing.mode === 'delay' ? (
            <Field label="Verzögerung (Minuten)">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={0}
                  max={1440}
                  disabled={!canEdit}
                  value={def.timing.delayMinutes}
                  onChange={(e) =>
                    update(
                      (d) => ({
                        ...d,
                        timing: {
                          ...d.timing,
                          delayMinutes: Math.max(0, Math.min(1440, Number(e.target.value) || 0)),
                        },
                      }),
                      'delay',
                    )
                  }
                />
              )}
            </Field>
          ) : null}
          <Field label="Zeitzone">
            {(p) => (
              <Input
                {...p}
                disabled={!canEdit}
                value={def.timing.timezone}
                onChange={(e) =>
                  update(
                    (d) => ({
                      ...d,
                      timing: { ...d.timing, timezone: e.target.value },
                    }),
                    'tz',
                  )
                }
              />
            )}
          </Field>
          <Field label="Max. Kontaktaufnahmen pro Tag">
            {(p) => (
              <Input
                {...p}
                type="number"
                min={1}
                max={10000}
                disabled={!canEdit}
                value={def.timing.dailyLimit}
                onChange={(e) =>
                  update(
                    (d) => ({
                      ...d,
                      timing: {
                        ...d.timing,
                        dailyLimit: Math.max(1, Math.min(10000, Number(e.target.value) || 1)),
                      },
                    }),
                    'limit',
                  )
                }
              />
            )}
          </Field>
        </div>
        <HoursEditor label="Versandzeiten" value={def.timing.businessHours} disabled={!canEdit} onChange={(v) => update((d) => ({ ...d, timing: { ...d.timing, businessHours: v } }))} />
      </div>
    </Card>
  );
}

function TriggerSection({ api, overview }: { api: DraftApi; overview: SetterOverview }) {
  const { def, update, canEdit } = api;
  const campaignToggle = useActionMutation('campaign.updateDraft', {
    invalidate: [['setter-overview']],
  });
  return (
    <Card>
      <CardHeader title="Quellen & Auslöser" subtitle="Kein Versand bei Testlead, Dublette oder fehlender Berechtigung." />
      <div className="stack" style={{ gap: 10 }}>
        {SETTER_TRIGGER_SOURCES.map((s) => (
          <SwitchRow
            key={s}
            label={SETTER_TRIGGER_LABEL[s]}
            disabled={!canEdit}
            checked={def.triggers.sources.includes(s)}
            onChange={(v) =>
              update((d) => ({
                ...d,
                triggers: {
                  sources: v ? [...d.triggers.sources, s] : d.triggers.sources.filter((x) => x !== s),
                },
              }))
            }
          />
        ))}
        {!api.detail.config.campaignId && overview.campaigns.length ? (
          <>
            <h3 className="small" style={{ marginTop: 8 }}>
              Pro Kampagne aktivieren
            </h3>
            <ul className="setter-campaigns">
              {overview.campaigns.map((c) => (
                <li key={c.id}>
                  <SwitchRow
                    label={c.name}
                    disabled={!canEdit || campaignToggle.isPending}
                    checked={c.setterEnabled}
                    onChange={(v) =>
                      campaignToggle.mutate({
                        campaignId: c.id,
                        leadProcess: { setterEnabled: v },
                      })
                    }
                  />
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </Card>
  );
}

function PhasesSection({ api }: { api: DraftApi }) {
  const { def, update, canEdit } = api;
  const move = (i: number, dir: -1 | 1) =>
    update((d) => {
      const p = [...d.phases];
      const j = i + dir;
      if (j < 0 || j >= p.length) return d;
      [p[i], p[j]] = [p[j]!, p[i]!];
      return { ...d, phases: p };
    });
  return (
    <Card>
      <CardHeader title="Gesprächsphasen" subtitle="Reihenfolge, Ziel und Bedingungen – deaktivierte Phasen werden übersprungen." />
      <ol className="setter-phases">
        {def.phases.map((p, i) => (
          <li key={p.key} className={p.enabled ? '' : 'is-off'}>
            <div className="row" style={{ gap: 8, justifyContent: 'space-between' }}>
              <SwitchRow
                label={p.label}
                checked={p.enabled}
                disabled={!canEdit}
                onChange={(v) =>
                  update((d) => ({
                    ...d,
                    phases: d.phases.map((x, k) => (k === i ? { ...x, enabled: v } : x)),
                  }))
                }
              />
              <span className="row" style={{ gap: 4 }}>
                <button type="button" className="icon-btn" aria-label={`${p.label} nach oben`} disabled={!canEdit || i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp size={14} />
                </button>
                <button type="button" className="icon-btn" aria-label={`${p.label} nach unten`} disabled={!canEdit || i === def.phases.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown size={14} />
                </button>
              </span>
            </div>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Field label="Ziel">
                {(fp) => (
                  <Input
                    {...fp}
                    disabled={!canEdit}
                    value={p.goal}
                    maxLength={300}
                    onChange={(e) =>
                      update(
                        (d) => ({
                          ...d,
                          phases: d.phases.map((x, k) => (k === i ? { ...x, goal: e.target.value } : x)),
                        }),
                        `goal-${i}`,
                      )
                    }
                  />
                )}
              </Field>
              <Field label="Bedingung (optional)">
                {(fp) => (
                  <Input
                    {...fp}
                    disabled={!canEdit}
                    value={p.condition ?? ''}
                    maxLength={300}
                    placeholder="z. B. nur wenn Bedarf geklärt"
                    onChange={(e) =>
                      update(
                        (d) => ({
                          ...d,
                          phases: d.phases.map((x, k) => (k === i ? { ...x, condition: e.target.value || undefined } : x)),
                        }),
                        `cond-${i}`,
                      )
                    }
                  />
                )}
              </Field>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function QualificationSection({ api }: { api: DraftApi }) {
  const { def, update, canEdit } = api;
  const add = () =>
    update((d) => {
      let n = d.qualification.questions.length + 1;
      while (d.qualification.questions.some((q) => q.key === `frage_${n}`)) n++;
      return {
        ...d,
        qualification: {
          ...d.qualification,
          questions: [...d.qualification.questions, { key: `frage_${n}`, label: '', required: false, weight: 20 }],
        },
      };
    });
  return (
    <Card>
      <CardHeader
        title="Qualifizierung"
        subtitle="Bekannte Antworten aus Formular, CRM und Chat werden übernommen und nicht erneut gefragt."
        actions={
          canEdit ? (
            <Button size="sm" icon={<Plus size={14} />} onClick={add}>
              Frage
            </Button>
          ) : null
        }
      />
      <div className="stack" style={{ gap: 10 }}>
        {def.qualification.questions.length ? (
          <p className="muted small">Tipp: Verwende denselben Schlüssel wie im Leadformular – dann übernimmt der Setter die Antwort und fragt nicht erneut.</p>
        ) : (
          <p className="muted small">
            Noch keine Qualifizierungsfragen. Ohne Fragen bleibt der Status „offen“; Buchungen mit Qualifizierungspflicht sind dann nur für bereits qualifizierte Leads möglich.
          </p>
        )}
        {def.qualification.questions.map((q, i) => (
          <div key={i} className="setter-question">
            <div className="setter-question__row setter-question__row--a">
              <Field label="Frage">
                {(p) => (
                  <Input
                    {...p}
                    disabled={!canEdit}
                    value={q.label}
                    maxLength={200}
                    placeholder="z. B. Wie viele Mitarbeitende habt ihr?"
                    onChange={(e) =>
                      update(
                        (d) => ({
                          ...d,
                          qualification: {
                            ...d.qualification,
                            questions: d.qualification.questions.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)),
                          },
                        }),
                        `ql-${i}`,
                      )
                    }
                  />
                )}
              </Field>
              <Field label="Schlüssel">
                {(p) => (
                  <Input
                    {...p}
                    disabled={!canEdit}
                    value={q.key}
                    maxLength={40}
                    onChange={(e) =>
                      update(
                        (d) => ({
                          ...d,
                          qualification: {
                            ...d.qualification,
                            questions: d.qualification.questions.map((x, k) =>
                              k === i
                                ? {
                                    ...x,
                                    key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                                  }
                                : x,
                            ),
                          },
                        }),
                        `qk-${i}`,
                      )
                    }
                  />
                )}
              </Field>
              <Field label="Gewichtung">
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    min={0}
                    max={100}
                    disabled={!canEdit}
                    value={q.weight}
                    onChange={(e) =>
                      update(
                        (d) => ({
                          ...d,
                          qualification: {
                            ...d.qualification,
                            questions: d.qualification.questions.map((x, k) =>
                              k === i
                                ? {
                                    ...x,
                                    weight: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                                  }
                                : x,
                            ),
                          },
                        }),
                        `qw-${i}`,
                      )
                    }
                  />
                )}
              </Field>
            </div>
            <div className="setter-question__row setter-question__row--b">
              <Field label="Ausschluss bei Antwort (kommagetrennt)">
                {(p) => (
                  <CommaListInput
                    {...p}
                    disabled={!canEdit}
                    value={q.disqualifying ?? []}
                    placeholder="z. B. privat, kein Budget"
                    onCommit={(list) =>
                      update((d) => ({
                        ...d,
                        qualification: {
                          ...d.qualification,
                          questions: d.qualification.questions.map((x, k) => (k === i ? { ...x, disqualifying: list } : x)),
                        },
                      }))
                    }
                  />
                )}
              </Field>
              <SwitchRow
                label="Pflichtkriterium"
                disabled={!canEdit}
                checked={q.required}
                onChange={(v) =>
                  update((d) => ({
                    ...d,
                    qualification: {
                      ...d.qualification,
                      questions: d.qualification.questions.map((x, k) => (k === i ? { ...x, required: v } : x)),
                    },
                  }))
                }
              />
              {canEdit ? (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Frage entfernen"
                  onClick={() =>
                    update((d) => ({
                      ...d,
                      qualification: {
                        ...d.qualification,
                        questions: d.qualification.questions.filter((_, k) => k !== i),
                      },
                    }))
                  }
                >
                  <Trash2 size={14} />
                </button>
              ) : null}
            </div>
          </div>
        ))}
        <Field label="Qualifiziert ab Score" hint="Score = erfüllte Gewichtungen / Summe aller Gewichtungen × 100">
          {(p) => (
            <Input
              {...p}
              type="number"
              min={0}
              max={100}
              disabled={!canEdit}
              value={def.qualification.qualifiedThreshold}
              onChange={(e) =>
                update(
                  (d) => ({
                    ...d,
                    qualification: {
                      ...d.qualification,
                      qualifiedThreshold: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                    },
                  }),
                  'thr',
                )
              }
              style={{ maxWidth: 120 }}
            />
          )}
        </Field>
      </div>
    </Card>
  );
}

function FollowupSection({ api, templates }: { api: DraftApi; templates: WaTemplate[] }) {
  const { def, update, canEdit } = api;
  return (
    <Card>
      <CardHeader
        title="Follow-ups"
        subtitle="Antwort, Opt-out, Buchung oder Übernahme stoppen die Sequenz. Außerhalb des 24-Stunden-Fensters nur mit genehmigter Vorlage."
        actions={
          canEdit && def.followups.length < 5 ? (
            <Button
              size="sm"
              icon={<Plus size={14} />}
              onClick={() =>
                update((d) => ({
                  ...d,
                  followups: [
                    ...d.followups,
                    {
                      afterHours: (d.followups.at(-1)?.afterHours ?? 0) + 24,
                      templateId: null,
                      text: '',
                    },
                  ],
                }))
              }
            >
              Stufe
            </Button>
          ) : null
        }
      />
      <ol className="setter-followups">
        {def.followups.map((f, i) => (
          <li key={i}>
            <Field label={`Stufe ${i + 1}: nach Stunden ohne Antwort`}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={1}
                  max={720}
                  disabled={!canEdit}
                  value={f.afterHours}
                  onChange={(e) =>
                    update(
                      (d) => ({
                        ...d,
                        followups: d.followups.map((x, k) =>
                          k === i
                            ? {
                                ...x,
                                afterHours: Math.max(1, Math.min(720, Number(e.target.value) || 1)),
                              }
                            : x,
                        ),
                      }),
                      `fh-${i}`,
                    )
                  }
                  style={{ maxWidth: 120 }}
                />
              )}
            </Field>
            <TemplateSelect
              label="Genehmigte Vorlage"
              templates={templates}
              purpose="followup"
              value={f.templateId}
              disabled={!canEdit}
              onChange={(id) =>
                update((d) => ({
                  ...d,
                  followups: d.followups.map((x, k) => (k === i ? { ...x, templateId: id } : x)),
                }))
              }
            />
            <Field label="Text im 24-Stunden-Fenster">
              {(p) => (
                <Textarea
                  {...p}
                  rows={2}
                  disabled={!canEdit}
                  value={f.text}
                  maxLength={1024}
                  onChange={(e) =>
                    update(
                      (d) => ({
                        ...d,
                        followups: d.followups.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)),
                      }),
                      `ft-${i}`,
                    )
                  }
                />
              )}
            </Field>
            {canEdit ? (
              <button
                type="button"
                className="icon-btn"
                aria-label={`Stufe ${i + 1} entfernen`}
                onClick={() =>
                  update((d) => ({
                    ...d,
                    followups: d.followups.filter((_, k) => k !== i),
                  }))
                }
              >
                <Trash2 size={14} />
              </button>
            ) : null}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function HandoverSection({ api }: { api: DraftApi }) {
  const { def, update, canEdit } = api;
  return (
    <Card>
      <CardHeader title="Übergaben & Abbruch" subtitle="Bei Unsicherheit übergibt die KI an einen Menschen und pausiert (WA19)." />
      <div className="grid grid--2">
        <ListEditor
          label="Übergabe an Mensch bei"
          items={def.rules.escalation}
          disabled={!canEdit}
          placeholder="z. B. Sonderwunsch, Beschwerde"
          onChange={(v) => update((d) => ({ ...d, rules: { ...d.rules, escalation: v } }))}
        />
        <ListEditor
          label="Abbruchbedingungen"
          items={def.rules.abortConditions}
          disabled={!canEdit}
          placeholder="z. B. Opt-out"
          onChange={(v) => update((d) => ({ ...d, rules: { ...d.rules, abortConditions: v } }))}
        />
      </div>
    </Card>
  );
}

function TemplatesSection({ overview }: { overview: SetterOverview }) {
  const canManage = useCanManageSetter();
  const inv = [['setter-overview']];
  const create = useActionMutation('setter.createTemplate', {
    invalidate: inv,
    onSuccess: () => setOpen(false),
  });
  const edit = useActionMutation('setter.updateTemplate', {
    invalidate: inv,
    onSuccess: () => setEditing(null),
  });
  const submit = useActionMutation('setter.submitTemplate', {
    invalidate: inv,
  });
  const sync = useActionMutation('setter.syncTemplates', { invalidate: inv });
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<WaTemplate | null>(null);
  const [form, setForm] = useState({
    name: '',
    purpose: 'first_message' as TemplatePurpose,
    category: 'marketing' as 'marketing' | 'utility',
    body: '',
  });
  const [body, setBody] = useState('');
  const tone = (s: WaTemplate['status']) => (s === 'approved' ? 'success' : s === 'rejected' || s === 'disabled' ? 'error' : s === 'submitted' ? 'info' : s === 'paused' ? 'warning' : 'neutral');
  return (
    <Card>
      <CardHeader
        title="Vorlagenverwaltung"
        subtitle="Vorlagen werden bei WhatsApp zur Prüfung eingereicht. Abgelehnte oder pausierte Vorlagen blockieren den Versand."
        actions={
          canManage ? (
            <span className="row" style={{ gap: 6 }}>
              <Button size="sm" icon={<RefreshCw size={14} />} loading={sync.isPending} onClick={() => sync.mutate({})}>
                Status abrufen
              </Button>
              <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setOpen(true)}>
                Vorlage
              </Button>
            </span>
          ) : null
        }
      />
      {overview.templates.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Zweck</th>
                <th>Status</th>
                <th>Text</th>
                <th aria-label="Aktionen" />
              </tr>
            </thead>
            <tbody>
              {overview.templates.map((t) => (
                <tr key={t.id}>
                  <td>
                    <strong>{t.name}</strong>
                    <span className="muted small"> v{t.version}</span>
                  </td>
                  <td>{WA_TEMPLATE_PURPOSE_LABEL[t.purpose]}</td>
                  <td>
                    <Badge tone={tone(t.status)}>{WA_TEMPLATE_STATUS_LABEL[t.status]}</Badge>
                    {t.rejectionReason ? <p className="muted small">{t.rejectionReason}</p> : null}
                  </td>
                  <td className="small" style={{ maxWidth: 420 }}>
                    {t.body}
                  </td>
                  <td>
                    {canManage ? (
                      <span className="row" style={{ gap: 6 }}>
                        {t.status !== 'submitted' ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setEditing(t);
                              setBody(t.body);
                            }}
                          >
                            Bearbeiten
                          </Button>
                        ) : null}
                        {t.status === 'draft' ? (
                          <Button size="sm" icon={<Send size={14} />} loading={submit.isPending} onClick={() => submit.mutate({ templateId: t.id })}>
                            Einreichen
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
      ) : (
        <p className="muted small">Noch keine Vorlagen. Lege zuerst eine Vorlage für die Erstnachricht an und reiche sie zur Prüfung ein.</p>
      )}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Neue WhatsApp-Vorlage"
        footer={
          <Button variant="primary" loading={create.isPending} disabled={!form.name || !form.body} onClick={() => create.mutate({ ...form, language: 'de' })}>
            Als Entwurf anlegen
          </Button>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          <Field label="Name" hint="Nur Kleinbuchstaben, Ziffern und Unterstriche, z. B. erstnachricht_angebot">
            {(p) => (
              <Input
                {...p}
                value={form.name}
                maxLength={100}
                onChange={(e) =>
                  setForm({
                    ...form,
                    name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                  })
                }
              />
            )}
          </Field>
          <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
            <Field label="Zweck">
              {(p) => (
                <Select
                  {...p}
                  value={form.purpose}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      purpose: e.target.value as TemplatePurpose,
                    })
                  }
                >
                  {Object.entries(WA_TEMPLATE_PURPOSE_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Kategorie" hint="Werbliche Erstansprache: Marketing; reine Terminbestätigung: Utility">
              {(p) => (
                <Select
                  {...p}
                  value={form.category}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      category: e.target.value as 'marketing' | 'utility',
                    })
                  }
                >
                  <option value="marketing">Marketing</option>
                  <option value="utility">Utility</option>
                </Select>
              )}
            </Field>
          </div>
          <Field
            label="Text"
            hint={`Variablen: ${Object.keys(TEMPLATE_VARIABLES)
              .map((v) => `{{${v}}}`)
              .join(', ')} – nicht am Anfang oder Ende. Kennzeichne den digitalen Assistenten.`}
          >
            {(p) => <Textarea {...p} rows={4} value={form.body} maxLength={1024} onChange={(e) => setForm({ ...form, body: e.target.value })} />}
          </Field>
          <Notice tone="info">Der Text wird erst nach Freigabe durch WhatsApp verwendet. Erfundene Preise, Rabatte oder Garantien sind nicht zulässig.</Notice>
        </div>
      </Modal>
      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={`Vorlage „${editing?.name ?? ''}“ bearbeiten`}
        footer={
          <Button variant="primary" loading={edit.isPending} disabled={!body.trim()} onClick={() => editing && edit.mutate({ templateId: editing.id, body })}>
            {editing?.status === 'approved' || editing?.status === 'paused' || editing?.status === 'disabled' ? 'Neue Version anlegen' : 'Speichern'}
          </Button>
        }
      >
        {editing?.status === 'approved' ? <Notice tone="info">Genehmigte Vorlagen werden nicht verändert – es entsteht eine neue Version als Entwurf, die erneut geprüft wird.</Notice> : null}
        <Textarea rows={5} aria-label="Vorlagentext" value={body} maxLength={1024} onChange={(e) => setBody(e.target.value)} />
      </Modal>
    </Card>
  );
}

export function AutomationTab({ overview, configId, onConfigChange }: { overview: SetterOverview; configId: string | null; onConfigChange: (id: string) => void }) {
  if (!configId) return <Notice tone="warning">Es gibt noch keine Setter-Konfiguration.</Notice>;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <ConfigPicker overview={overview} value={configId} onChange={onConfigChange} />
      </div>
      <SetterDraft configId={configId}>
        {(api) => (
          <>
            <IssueList issues={api.detail.issues} />
            <div className="grid grid--2 setter-sections">
              <FirstMessageSection api={api} templates={overview.templates} />
              <TimingSection api={api} />
              <TriggerSection api={api} overview={overview} />
              <PhasesSection api={api} />
              <QualificationSection api={api} />
              <FollowupSection api={api} templates={overview.templates} />
              <HandoverSection api={api} />
            </div>
          </>
        )}
      </SetterDraft>
      <TemplatesSection overview={overview} />
    </div>
  );
}

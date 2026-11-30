/**
 * Wissen & Inhalte (WA04, WA14, WA17, WA18): versionierte Wissensbasis mit Quelle, Gültigkeit und Status;
 * Einwandbehandlung mit freigegebenen Antworten; zulässige/verbotene Aussagen und Preisgrenzen.
 * Nur bestätigtes, gültiges Wissen fließt in Antworten ein.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Check, Plus, Trash2 } from 'lucide-react';
import { formatDateTimeDe, KNOWLEDGE_SYSTEM_CATEGORIES } from '@okun/shared';
import { apiGet } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { useSession } from '../../../app/session';
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, Notice, Select, Textarea } from '../../../components/ui';
import { ConfigPicker, SetterDraft, type DraftApi } from './SetterDraft';
import type { KnowledgeEntry, SetterOverview } from './types';

const CATEGORIES = KNOWLEDGE_SYSTEM_CATEGORIES.map((c) => [c.key, c.label] as const);

const STATUS: Record<KnowledgeEntry['status'], [string, 'success' | 'neutral' | 'warning' | 'error']> = {
  draft: ['Entwurf', 'neutral'],
  confirmed: ['Bestätigt', 'success'],
  outdated: ['Veraltet', 'warning'],
  archived: ['Archiviert', 'error'],
};

function KnowledgeBase() {
  const { role } = useSession();
  const canEdit = role === 'owner' || role === 'admin' || role === 'marketing';
  const q = useQuery({
    queryKey: ['knowledge'],
    queryFn: () => apiGet<KnowledgeEntry[]>('/api/knowledge'),
  });
  const inv = [['knowledge'], ['setter-overview']];
  const create = useActionMutation('knowledge.createEntry', {
    invalidate: inv,
    onSuccess: () => setOpen(false),
  });
  const setStatus = useActionMutation('knowledge.setStatus', {
    invalidate: inv,
  });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    title: '',
    body: '',
    category: 'faq_objections' as (typeof CATEGORIES)[number][0],
    sourceUrl: '',
    validUntil: '',
  });
  const [filter, setFilter] = useState<string>('');
  const rows = (q.data ?? []).filter((r) => !filter || r.categoryKey === filter);
  return (
    <Card>
      <CardHeader
        title="Wissensbasis"
        subtitle={
          <>
            Antworten des Setters stützen sich nur auf bestätigte, gültige Einträge ohne offenen Widerspruch. Von Growth AI angelegte Einträge sind Entwürfe. Importe, Quellen und Versionen verwaltest du in der{' '}
            <Link to="/settings/company/knowledge">zentralen Wissensbasis</Link>.
          </>
        }
        actions={
          <span className="row" style={{ gap: 6 }}>
            <Select aria-label="Bereich filtern" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">Alle Bereiche</option>
              {CATEGORIES.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
            {canEdit ? (
              <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setOpen(true)}>
                Eintrag
              </Button>
            ) : null}
          </span>
        }
      />
      {!rows.length ? (
        <EmptyState
          title="Noch kein Wissen hinterlegt"
          text="Lege Angebote, FAQs, Einwände und Infos zum Vertriebsprozess an. Ohne bestätigtes Wissen übergibt der Setter Fachfragen an einen Menschen."
        />
      ) : (
        <ul className="knowledge-list">
          {rows.map((r) => (
            <li key={r.id} className="knowledge-item">
              <div
                className="row"
                style={{
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <strong>{r.title}</strong>
                <span className="row" style={{ gap: 6 }}>
                  <Badge tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge>
                  {r.expired ? <Badge tone="warning">Abgelaufen</Badge> : null}
                  <span className="muted small">
                    {r.categoryName ?? '–'} · v{r.version}
                  </span>
                </span>
              </div>
              <p className="small">{r.body.length > 400 ? `${r.body.slice(0, 400)} …` : r.body}</p>
              <p className="muted small">
                Quelle: {r.sourceType === 'ai' ? 'Growth AI (Entwurf)' : r.sourceType}
                {r.sourceUrl ? ` · ${r.sourceUrl}` : ''}
                {r.validUntil ? ` · gültig bis ${formatDateTimeDe(r.validUntil)}` : ''}
                {r.lastReviewedAt ? ` · geprüft ${formatDateTimeDe(r.lastReviewedAt)}` : ''}
              </p>
              {canEdit ? (
                <span className="row" style={{ gap: 6 }}>
                  {r.status !== 'confirmed' ? (
                    <Button size="sm" icon={<Check size={14} />} onClick={() => setStatus.mutate({ entryId: r.id, status: 'confirmed' })}>
                      Bestätigen
                    </Button>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => setStatus.mutate({ entryId: r.id, status: 'outdated' })}>
                      Als veraltet markieren
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setStatus.mutate({ entryId: r.id, status: 'archived' })}>
                    Archivieren
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Wissenseintrag anlegen"
        footer={
          <Button
            variant="primary"
            loading={create.isPending}
            disabled={form.title.trim().length < 2 || form.body.trim().length < 2}
            onClick={() =>
              create.mutate({
                title: form.title,
                body: form.body,
                category: form.category,
                sourceUrl: form.sourceUrl || null,
                validUntil: form.validUntil ? new Date(`${form.validUntil}T23:59:59`).toISOString() : null,
              })
            }
          >
            Als Entwurf speichern
          </Button>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          <Field label="Bereich">
            {(p) => (
              <Select
                {...p}
                value={form.category}
                onChange={(e) =>
                  setForm({
                    ...form,
                    category: e.target.value as typeof form.category,
                  })
                }
              >
                {CATEGORIES.map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Titel">{(p) => <Input {...p} value={form.title} maxLength={160} onChange={(e) => setForm({ ...form, title: e.target.value })} />}</Field>
          <Field label="Inhalt" hint="Nur belegbare Aussagen – keine erfundenen Preise, Referenzen oder Garantien.">
            {(p) => <Textarea {...p} rows={6} value={form.body} maxLength={20000} onChange={(e) => setForm({ ...form, body: e.target.value })} />}
          </Field>
          <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
            <Field label="Quelle (URL, optional)">{(p) => <Input {...p} type="url" value={form.sourceUrl} onChange={(e) => setForm({ ...form, sourceUrl: e.target.value })} />}</Field>
            <Field label="Gültig bis (optional)">{(p) => <Input {...p} type="date" value={form.validUntil} onChange={(e) => setForm({ ...form, validUntil: e.target.value })} />}</Field>
          </div>
        </div>
      </Modal>
    </Card>
  );
}

function ObjectionsSection({ api }: { api: DraftApi }) {
  const { def, update, canEdit } = api;
  return (
    <Card>
      <CardHeader
        title="Einwandbehandlung"
        subtitle="Freigegebene Antwortstrategien je Einwand. Keine erfundenen Versprechen, Preise, Referenzen oder Rabatte."
        actions={
          canEdit ? (
            <Button
              size="sm"
              icon={<Plus size={14} />}
              onClick={() =>
                update((d) => ({
                  ...d,
                  objections: [...d.objections, { objection: '', response: '' }],
                }))
              }
            >
              Einwand
            </Button>
          ) : null
        }
      />
      {def.objections.length ? null : <p className="muted small">Noch keine Einwände hinterlegt. Tipp: Korrekturen aus der Simulation lassen sich direkt übernehmen.</p>}
      <ul className="setter-objections">
        {def.objections.map((o, i) => (
          <li key={i}>
            <Field label="Einwand">
              {(p) => (
                <Input
                  {...p}
                  disabled={!canEdit}
                  value={o.objection}
                  maxLength={200}
                  placeholder="z. B. Das ist uns zu teuer."
                  onChange={(e) =>
                    update(
                      (d) => ({
                        ...d,
                        objections: d.objections.map((x, k) => (k === i ? { ...x, objection: e.target.value } : x)),
                      }),
                      `oo-${i}`,
                    )
                  }
                />
              )}
            </Field>
            <Field label="Freigegebene Antwort">
              {(p) => (
                <Textarea
                  {...p}
                  rows={2}
                  disabled={!canEdit}
                  value={o.response}
                  maxLength={800}
                  onChange={(e) =>
                    update(
                      (d) => ({
                        ...d,
                        objections: d.objections.map((x, k) => (k === i ? { ...x, response: e.target.value } : x)),
                      }),
                      `or-${i}`,
                    )
                  }
                />
              )}
            </Field>
            {canEdit ? (
              <button
                type="button"
                className="icon-btn"
                aria-label="Einwand entfernen"
                onClick={() =>
                  update((d) => ({
                    ...d,
                    objections: d.objections.filter((_, k) => k !== i),
                  }))
                }
              >
                <Trash2 size={14} />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function RulesSection({ api }: { api: DraftApi }) {
  const { def, update, canEdit } = api;
  const lines = (v: string) =>
    v
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20);
  return (
    <Card>
      <CardHeader title="Verbindliche Vorgaben" subtitle="Muss-Fragen, zulässige und verbotene Aussagen, Preis- und Rabattgrenzen (eine Zeile je Regel)." />
      <div className="grid grid--2">
        <Field label="Muss-Fragen">
          {(p) => (
            <Textarea
              {...p}
              rows={4}
              disabled={!canEdit}
              defaultValue={def.rules.mustAsk.join('\n')}
              onBlur={(e) =>
                update((d) => ({
                  ...d,
                  rules: { ...d.rules, mustAsk: lines(e.target.value) },
                }))
              }
            />
          )}
        </Field>
        <Field label="Zulässige Aussagen">
          {(p) => (
            <Textarea
              {...p}
              rows={4}
              disabled={!canEdit}
              defaultValue={def.rules.allowed.join('\n')}
              onBlur={(e) =>
                update((d) => ({
                  ...d,
                  rules: { ...d.rules, allowed: lines(e.target.value) },
                }))
              }
            />
          )}
        </Field>
        <Field label="Verbotene Aussagen">
          {(p) => (
            <Textarea
              {...p}
              rows={4}
              disabled={!canEdit}
              defaultValue={def.rules.forbidden.join('\n')}
              onBlur={(e) =>
                update((d) => ({
                  ...d,
                  rules: { ...d.rules, forbidden: lines(e.target.value) },
                }))
              }
            />
          )}
        </Field>
        <Field label="Preis- und Rabattgrenzen" hint="Nur hier oder im Angebot genannte Preise darf der Setter verwenden.">
          {(p) => (
            <Textarea
              {...p}
              rows={4}
              disabled={!canEdit}
              value={def.rules.priceLimits}
              maxLength={500}
              onChange={(e) =>
                update(
                  (d) => ({
                    ...d,
                    rules: { ...d.rules, priceLimits: e.target.value },
                  }),
                  'price',
                )
              }
            />
          )}
        </Field>
      </div>
    </Card>
  );
}

export function KnowledgeTab({ overview, configId, onConfigChange }: { overview: SetterOverview; configId: string | null; onConfigChange: (id: string) => void }) {
  return (
    <div className="stack" style={{ gap: 16 }}>
      <Notice tone="info">Wissen gilt unternehmensweit für alle KI-Funktionen. Einwände und Regeln gehören zur gewählten Setter-Konfiguration und wirken nach Freigabe einer neuen Version.</Notice>
      <KnowledgeBase />
      {configId ? (
        <>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <ConfigPicker overview={overview} value={configId} onChange={onConfigChange} />
          </div>
          <SetterDraft configId={configId}>
            {(api) => (
              <div className="grid grid--2 setter-sections">
                <ObjectionsSection api={api} />
                <RulesSection api={api} />
              </div>
            )}
          </SetterDraft>
        </>
      ) : null}
    </div>
  );
}

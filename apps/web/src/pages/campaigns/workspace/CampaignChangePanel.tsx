/**
 * Änderungen an gestarteten Kampagnen (C15, C16): Budget, Verteilung je Plattform, Enddatum und Ausgabenobergrenze
 * als Änderungsvorschlag mit alt/neu, Werbekosten und Risiken. Übertragen wird erst nach Freigabe; Ergebnisse je
 * Plattform bleiben sichtbar, Fehler lassen sich erneut übertragen.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, RotateCcw, Send, X } from 'lucide-react';
import { formatCurrencyCents, formatDateDe, formatDateTimeDe, roleHas, type Platform } from '@okun/shared';
import { apiGet } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { useSession } from '../../../app/session';
import { Badge, Button, Card, ErrorState, Field, Input, Notice, Skeleton } from '../../../components/ui';
import { PLATFORM_NAME, type WorkspaceData } from './types';

interface Values {
  amountCents: number;
  split: Partial<Record<Platform, number>>;
  endDate: string | null;
  hardSpendLimitCents: number | null;
}
interface Snapshot {
  campaignName: string;
  budgetType: 'daily' | 'total';
  before: Values;
  after: Values;
  changedFields: string[];
  platforms: { platform: Platform; published: boolean; mode: 'live' | 'sandbox' | 'internal'; beforeCents: number | null; afterCents: number | null }[];
  costs: { label: string; beforeCents: number; afterCents: number; monthlyBeforeCents: number | null; monthlyAfterCents: number | null };
  risks: string[];
  sandbox: boolean;
}
interface ChangeRow {
  id: string;
  status: 'queued' | 'applying' | 'applied' | 'partially_applied' | 'failed';
  budgetType: 'daily' | 'total';
  before: Values;
  after: Values;
  results: Partial<Record<Platform, { status: 'pending' | 'applied' | 'failed'; mode: string; error?: string | null }>>;
  createdAt: string;
  finishedAt: string | null;
}
interface Overview {
  pending: { id: string; snapshot: Snapshot; snapshotHash: string; requestedByType: string; createdAt: string; expiresAt: string | null } | null;
  history: ChangeRow[];
}

const STATUS: Record<ChangeRow['status'], [string, 'neutral' | 'info' | 'success' | 'warning' | 'error']> = {
  queued: ['Wird übertragen', 'info'],
  applying: ['Wird übertragen', 'info'],
  applied: ['Übernommen', 'success'],
  partially_applied: ['Teilweise übertragen', 'warning'],
  failed: ['Fehlgeschlagen', 'error'],
};

/** „80“, „80,5“ oder „1.234,56“ → Cent; leer → null */
function toCents(v: string): number | null {
  const t = v.trim().replace(/\s|€/g, '');
  if (!t) return null;
  const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}
const euros = (cents: number | null | undefined) => (cents ? (cents / 100).toFixed(2).replace('.', ',') : '');
const money = (cents: number | null | undefined) => (cents === null || cents === undefined ? '–' : formatCurrencyCents(cents));
const date = (d: string | null) => (d ? formatDateDe(d) : 'offen');

function Diff({ label, before, after }: { label: string; before: string; after: string }) {
  const changed = before !== after;
  return (
    <tr>
      <th scope="row">{label}</th>
      <td className={changed ? 'diff-old' : undefined}>{before}</td>
      <td aria-hidden>{changed ? <ArrowRight size={14} /> : null}</td>
      <td className={changed ? 'diff-new' : undefined}>{changed ? after : 'unverändert'}</td>
    </tr>
  );
}

export function CampaignChangePanel({ d }: { d: WorkspaceData }) {
  const c = d.campaign;
  const { role } = useSession();
  const canWrite = Boolean(role && roleHas(role, 'campaign:write'));
  const canPublish = Boolean(role && roleHas(role, 'campaign:publish'));
  const q = useQuery({
    queryKey: ['campaign-changes', c.id],
    queryFn: () => apiGet<Overview>(`/api/campaigns/${c.id}/changes`),
    refetchInterval: (query) => (query.state.data?.history.some((h) => h.status === 'queued' || h.status === 'applying') ? 2500 : false),
  });
  const inv = [['campaign-changes', c.id], ['campaign', c.id]];
  const propose = useActionMutation('campaign.proposeChange', { invalidate: inv });
  const approve = useActionMutation('campaign.approveChange', { invalidate: inv });
  const reject = useActionMutation('campaign.rejectChange', { invalidate: inv });
  const retry = useActionMutation('campaign.retryChange', { invalidate: inv });
  const [amount, setAmount] = useState(euros(c.budgetAmountCents));
  const [split, setSplit] = useState<Partial<Record<Platform, string>>>(Object.fromEntries(c.platforms.map((p) => [p, euros(c.budgetSplit[p])])));
  const [endDate, setEndDate] = useState(c.endDate ?? '');
  const [limit, setLimit] = useState(euros(c.hardSpendLimitCents));
  const per = c.budgetType === 'daily' ? 'pro Tag' : 'gesamt';

  const amountCents = toCents(amount);
  const splitCents = Object.fromEntries(c.platforms.map((p) => [p, toCents(split[p] ?? '')])) as Record<Platform, number | null>;
  const multi = c.platforms.length > 1;
  const splitSum = c.platforms.reduce((s, p) => s + (splitCents[p] ?? 0), 0);
  const limitCents = toCents(limit);
  const invalidAmount = amountCents === null || Number.isNaN(amountCents) || amountCents < 100;
  const invalidSplit = multi && (c.platforms.some((p) => Number.isNaN(splitCents[p] ?? 0)) || splitSum !== amountCents);
  const invalidLimit = Number.isNaN(limitCents ?? 0) || (limitCents !== null && limitCents < 100);

  const submit = () =>
    propose.mutate({
      campaignId: c.id,
      amountCents,
      ...(multi ? { split: Object.fromEntries(c.platforms.map((p) => [p, splitCents[p] ?? 0])) } : {}),
      endDate: endDate || null,
      hardSpendLimitCents: limitCents,
    });

  if (q.isLoading) return <Skeleton height={220} />;
  if (q.isError || !q.data) return <ErrorState message="Änderungen konnten nicht geladen werden." onRetry={() => void q.refetch()} />;
  const p = q.data.pending;

  return (
    <Card>
      <h2 className="card__title">Budget & Laufzeit ändern</h2>
      <p className="muted small" style={{ maxWidth: 860, margin: '4px 0 12px' }}>
        Bei einer gestarteten Kampagne wird nichts direkt geändert: Du erstellst einen Änderungsvorschlag mit alten und neuen Werten, Kosten und Risiken. Erst nach der Freigabe wird er an die Werbeplattformen übertragen und nach deren Bestätigung in OKUN übernommen. Die Budgetart ({per}) bleibt nach dem Start fest.
      </p>

      {p ? (
        <div className="stack change-proposal" style={{ gap: 12 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Badge tone="warning" dot>
              Freigabe ausstehend
            </Badge>
            {p.requestedByType === 'ai' ? <Badge tone="info">von Growth AI vorbereitet</Badge> : null}
            <span className="muted small">
              erstellt {formatDateTimeDe(p.createdAt)}
              {p.expiresAt ? ` · gültig bis ${formatDateTimeDe(p.expiresAt)}` : ''}
            </span>
          </div>
          <div className="table-wrap">
            <table className="table change-diff">
              <thead>
                <tr>
                  <th scope="col">Wert</th>
                  <th scope="col">Bisher</th>
                  <th scope="col">
                    <span className="sr-only">wird zu</span>
                  </th>
                  <th scope="col">Neu</th>
                </tr>
              </thead>
              <tbody>
                <Diff label={`Budget ${per}`} before={money(p.snapshot.before.amountCents)} after={money(p.snapshot.after.amountCents)} />
                {p.snapshot.platforms.map((x) => (
                  <Diff key={x.platform} label={`${PLATFORM_NAME[x.platform]}${x.published ? '' : ' (Entwurf)'}`} before={money(x.beforeCents)} after={money(x.afterCents)} />
                ))}
                <Diff label="Enddatum" before={date(p.snapshot.before.endDate)} after={date(p.snapshot.after.endDate)} />
                <Diff label="Ausgabenobergrenze" before={p.snapshot.before.hardSpendLimitCents ? money(p.snapshot.before.hardSpendLimitCents) : 'keine'} after={p.snapshot.after.hardSpendLimitCents ? money(p.snapshot.after.hardSpendLimitCents) : 'keine'} />
              </tbody>
            </table>
          </div>
          <p className="small" style={{ margin: 0 }}>
            <strong>{p.snapshot.costs.label}:</strong> {money(p.snapshot.costs.beforeCents)} → {money(p.snapshot.costs.afterCents)}
            {p.snapshot.costs.monthlyAfterCents !== null ? ` (rechnerisch etwa ${money(p.snapshot.costs.monthlyBeforeCents)} → ${money(p.snapshot.costs.monthlyAfterCents)} im Monat)` : ''}. Werbekosten zahlst du direkt an die Plattformen – getrennt von deinem OKUN-Tarif.
          </p>
          <Notice tone={p.snapshot.sandbox ? 'info' : 'warning'} title="Risiken und Hinweise">
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {p.snapshot.risks.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </Notice>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {canPublish ? (
              <Button variant="primary" icon={<Send size={16} />} loading={approve.isPending} onClick={() => approve.mutate({ approvalId: p.id, snapshotHash: p.snapshotHash, confirm: true })}>
                Freigeben und übertragen
              </Button>
            ) : (
              <span className="muted small">Freigeben dürfen Personen mit dem Recht zum Veröffentlichen.</span>
            )}
            {canWrite ? (
              <Button variant="ghost" icon={<X size={16} />} loading={reject.isPending} onClick={() => reject.mutate({ approvalId: p.id })}>
                Verwerfen
              </Button>
            ) : null}
          </div>
        </div>
      ) : canWrite ? (
        <div className="stack" style={{ gap: 12 }}>
          <div className="grid grid--4">
            <Field label={`Budget ${per} (€)`} error={amount && invalidAmount ? 'Mindestens 1,00 €' : null}>
              {(fp) => <Input {...fp} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}
            </Field>
            {multi
              ? c.platforms.map((pl) => (
                  <Field key={pl} label={`davon ${PLATFORM_NAME[pl]} (€)`}>
                    {(fp) => <Input {...fp} inputMode="decimal" value={split[pl] ?? ''} onChange={(e) => setSplit((s) => ({ ...s, [pl]: e.target.value }))} />}
                  </Field>
                ))
              : null}
            <Field label="Enddatum" hint="Leer lassen für eine Laufzeit ohne Ende.">
              {(fp) => <Input {...fp} type="date" value={endDate} min={c.startDate ?? undefined} onChange={(e) => setEndDate(e.target.value)} />}
            </Field>
            <Field label="Ausgabenobergrenze gesamt (€)" hint="Optional – zusätzliche Sicherung." error={invalidLimit ? 'Mindestens 1,00 € oder leer' : null}>
              {(fp) => <Input {...fp} inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />}
            </Field>
          </div>
          {invalidSplit && !invalidAmount ? <p className="text-warning small" style={{ margin: 0 }}>Die Verteilung ergibt {money(splitSum)} – sie muss dem Budget von {money(amountCents)} entsprechen.</p> : null}
          <div>
            <Button variant="primary" loading={propose.isPending} disabled={invalidAmount || invalidSplit || invalidLimit} onClick={submit}>
              Änderungsvorschlag erstellen
            </Button>
          </div>
        </div>
      ) : (
        <p className="muted small">Änderungen vorschlagen dürfen Personen mit Bearbeitungsrecht für Kampagnen.</p>
      )}

      {q.data.history.length ? (
        <>
          <h3 style={{ fontSize: 15, margin: '18px 0 8px' }}>Verlauf</h3>
          <ul className="list small">
            {q.data.history.map((h) => {
              const [label, tone] = STATUS[h.status];
              const failed = Object.values(h.results).filter((r) => r?.status === 'failed');
              return (
                <li key={h.id} className="list__item">
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'space-between' }}>
                    <span>
                      <Badge tone={tone} dot={h.status === 'queued' || h.status === 'applying'}>
                        {label}
                      </Badge>{' '}
                      {formatDateTimeDe(h.createdAt)} · Budget {money(h.before.amountCents)} → {money(h.after.amountCents)}
                      {h.before.endDate !== h.after.endDate ? ` · Enddatum ${date(h.before.endDate)} → ${date(h.after.endDate)}` : ''}
                    </span>
                    {failed.length && canPublish && h.id === q.data.history[0]?.id ? (
                      <Button size="sm" icon={<RotateCcw size={14} />} loading={retry.isPending} onClick={() => retry.mutate({ changeId: h.id })}>
                        Erneut übertragen
                      </Button>
                    ) : null}
                  </div>
                  <span className="muted" style={{ display: 'block', marginTop: 4 }}>
                    {(Object.entries(h.results) as [Platform, NonNullable<ChangeRow['results'][Platform]>][]).map(([pl, r]) => (
                      <span key={pl} style={{ marginRight: 12 }}>
                        {r.status === 'applied' ? <CheckCircle2 size={12} aria-hidden /> : null} {PLATFORM_NAME[pl]}: {r.status === 'applied' ? (r.mode === 'internal' ? 'in OKUN übernommen (noch nicht veröffentlicht)' : r.mode === 'sandbox' ? 'übertragen (Testmodus)' : 'von der Plattform bestätigt') : r.status === 'failed' ? (r.error ?? 'fehlgeschlagen') : 'ausstehend'}
                      </span>
                    ))}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </Card>
  );
}

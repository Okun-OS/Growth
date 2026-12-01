/**
 * Anzeigenmanager (C12, P09–P34): Plattformstatus, Startprüfung, Anzeigenentwürfe, Leadformular,
 * Freigabeübersicht und Veröffentlichung. Ein Klick erzeugt getrennte Aufträge je Plattform; aktiv
 * erst nach Plattformbestätigung. Im Testmodus wird nichts veröffentlicht.
 */
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleDashed, Copy, Pause, Pencil, Play, Plus, RefreshCw, Rocket, Sparkles, Trash2, XCircle } from 'lucide-react';
import { formatCurrencyCents, formatDateDe, formatDateTimeDe, PLATFORM_STATUS_LABEL, type Platform } from '@okun/shared';
import { apiGet } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { useSession } from '../../../app/session';
import { Badge, Button, Card, ErrorState, Modal, Notice, SandboxBadge, Skeleton } from '../../../components/ui';
import type { WorkspaceData } from './types';
import { AdEditor } from './ads/AdEditor';
import { NativeFormEditor } from './ads/NativeFormEditor';
import { FormsSection } from './FormsSection';
import { PagesSection } from './PagesSection';
import { NAME, retargetingLine, type AdRow, type PublishingData, type Snapshot } from './ads/types';

const STEP_LABEL: Record<string, string> = {
  campaign: 'Kampagne',
  adset: 'Anzeigengruppe',
  ad_group: 'Anzeigengruppe',
  lead_form: 'Leadformular',
  activate: 'Aktivierung',
  audience: 'Retargeting-Zielgruppe',
  adset_rt: 'Retargeting-Anzeigengruppe',
  ad_rt: 'Retargeting-Anzeige',
};
function stepLabel(key: string) {
  const base = key.split(':')[0]!;
  return STEP_LABEL[base] ?? (base === 'image_asset' ? 'Bild' : base === 'creative' ? 'Creative' : base === 'ad' ? 'Anzeige' : base === 'keywords' ? 'Keywords' : base);
}

export function AdsTab({ d }: { d: WorkspaceData }) {
  const id = d.campaign.id;
  const { role } = useSession();
  const canPublish = role === 'owner' || role === 'admin' || role === 'marketing';
  const q = useQuery({ queryKey: ['publishing', id], queryFn: () => apiGet<PublishingData>(`/api/campaigns/${id}/publishing`), refetchInterval: (query) => (query.state.data?.jobs.some((j) => ['queued', 'submitting', 'reconciling'].includes(j.status)) || query.state.data?.platformRows.some((r) => ['submitting', 'in_review'].includes(r.status)) ? 4000 : false) });
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<{ ad: AdRow | null; platform: Platform } | null>(null);
  const inv = { invalidate: [['publishing', id], ['campaign', id]] };
  const derive = useActionMutation('ad.deriveFromStrategy', inv);
  const duplicate = useActionMutation('ad.duplicate', inv);
  const archive = useActionMutation('ad.archive', inv);
  const p = q.data;
  const openAdId = params.get('ad');
  const openAd = p?.ads.find((a) => a.id === openAdId) ?? null;

  if (q.isLoading) return <Skeleton height={400} />;
  if (q.isError || !p) return <ErrorState message="Der Anzeigenmanager konnte nicht geladen werden." onRetry={() => void q.refetch()} />;
  const nativeUsed = d.campaign.platforms.some((pl) => ['meta_instant_form', 'google_lead_form'].includes(d.campaign.conversionPaths[pl]?.path ?? ''));
  const visibleAds = p.ads.filter((a) => a.status !== 'archived');

  return (
    <div className="stack" style={{ gap: 18 }}>
      <StatusSection d={d} p={p} canPublish={canPublish} />

      <Card>
        <div className="card__header">
          <h2 className="card__title">Anzeigen</h2>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Button size="sm" icon={<Sparkles size={14} />} loading={derive.isPending} onClick={() => derive.mutate({ campaignId: id })}>
              Aus Strategie ableiten
            </Button>
            {d.campaign.platforms.map((pl) => (
              <Button key={pl} size="sm" icon={<Plus size={14} />} onClick={() => setEditing({ ad: null, platform: pl })}>
                {NAME[pl]}-Anzeige
              </Button>
            ))}
          </div>
        </div>
        {visibleAds.length === 0 ? <p className="muted">Noch keine Anzeigenentwürfe. Leite sie aus der übernommenen Strategie ab oder lege sie manuell an.</p> : null}
        <div className="grid grid--2">
          {visibleAds.map((a) => {
            const blockers = a.issues.filter((i) => i.severity === 'blocker');
            const pendingChange = a.publishedRevision !== null && a.publishedRevision !== a.revision;
            return (
              <article key={a.id} className="card ad-card" style={{ background: 'var(--surface-2)' }}>
                <div className="row row--between">
                  <strong>{a.name}</strong>
                  <Badge tone={a.status === 'active' ? 'success' : a.status === 'rejected' || a.status === 'error' ? 'error' : a.status === 'in_review' || a.status === 'submitting' ? 'warning' : 'neutral'}>
                    {a.status in PLATFORM_STATUS_LABEL ? PLATFORM_STATUS_LABEL[a.status as keyof typeof PLATFORM_STATUS_LABEL] : a.status}
                  </Badge>
                </div>
                <span className="muted small">
                  {NAME[a.platform]} · {a.format === 'google_rsa' ? 'Responsive Suchanzeige' : a.format === 'meta_single_image' ? 'Einzelbild' : a.format} · Version {a.revision}
                  {a.publishedRevision ? ` (veröffentlicht: ${a.publishedRevision})` : ''}
                </span>
                <p className="small">{a.platform === 'meta' ? a.content.primaryText || '–' : a.content.headlines.slice(0, 3).join(' | ') || '–'}</p>
                {a.reviewStatus ? <Notice tone="warning">{a.reviewStatus}</Notice> : null}
                {pendingChange ? <span className="small" style={{ color: 'var(--warning)' }}>Geänderte Version – wird mit der nächsten Freigabe übertragen</span> : null}
                {blockers.length ? (
                  <span className="small" style={{ color: 'var(--warning)' }}>
                    <AlertTriangle size={14} aria-hidden /> {blockers.length} offene Punkte: {blockers[0]!.message}
                  </span>
                ) : (
                  <span className="small" style={{ color: '#4ade80' }}>
                    <CheckCircle2 size={14} aria-hidden /> Formal bereit
                  </span>
                )}
                <div className="row" style={{ marginTop: 6 }}>
                  <Button size="sm" icon={<Pencil size={14} />} onClick={() => setEditing({ ad: a, platform: a.platform })}>
                    Bearbeiten
                  </Button>
                  <Button size="sm" variant="ghost" icon={<Copy size={14} />} onClick={() => duplicate.mutate({ adId: a.id })}>
                    Duplizieren
                  </Button>
                  {!['active', 'in_review', 'submitting'].includes(a.status) ? (
                    <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => archive.mutate({ adId: a.id })}>
                      Archivieren
                    </Button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      </Card>

      {nativeUsed ? <NativeFormEditor key={p.nativeForm?.revision ?? 0} campaignId={id} form={p.nativeForm} /> : null}

      <div id="formulare">
        <FormsSection d={d} canEdit={canPublish} />
      </div>
      <PagesSection d={d} canEdit={canPublish} />

      <PreflightSection d={d} p={p} canPublish={canPublish} />

      {editing || openAd ? (
        <AdEditor
          key={(editing?.ad ?? openAd)?.id ?? `new-${editing?.platform}`}
          ad={editing?.ad ?? openAd}
          platform={(editing?.platform ?? openAd?.platform) as 'meta' | 'google'}
          campaignId={id}
          companyName=""
          onClose={() => {
            setEditing(null);
            if (openAdId) setParams((prev) => { const n = new URLSearchParams(prev); n.delete('ad'); return n; }, { replace: true });
          }}
        />
      ) : null}
    </div>
  );
}

/** P30/P31/C03: Status je Plattform, Aufträge mit Schritten, Wiederholen, Pausieren/Fortsetzen. */
function StatusSection({ d, p, canPublish }: { d: WorkspaceData; p: PublishingData; canPublish: boolean }) {
  const id = d.campaign.id;
  const inv = { invalidate: [['publishing', id], ['campaign', id], ['campaigns']] };
  const retry = useActionMutation('publishing.retry', inv);
  const delivery = useActionMutation('campaign.setDelivery', inv);
  const sync = useActionMutation('campaign.syncStatus', inv);
  if (!p.latestRequest && !p.platformRows.some((r) => r.externalCampaignId)) return null;
  return (
    <Card glow>
      <div className="card__header">
        <h2 className="card__title">Veröffentlichungsstatus</h2>
        <Button size="sm" icon={<RefreshCw size={14} />} loading={sync.isPending} onClick={() => sync.mutate({ campaignId: id })}>
          Status abgleichen
        </Button>
      </div>
      <div className="grid grid--2">
        {p.platformRows.map((r) => {
          const job = p.jobs.find((j) => j.platform === r.platform);
          return (
            <div key={r.id} className="card" style={{ background: 'var(--surface-2)' }}>
              <div className="row row--between">
                <strong>{NAME[r.platform]} Ads</strong>
                <span className="row" style={{ gap: 6 }}>
                  {job?.mode === 'sandbox' ? <SandboxBadge /> : null}
                  <Badge tone={r.status === 'active' ? 'success' : r.status === 'error' || r.status === 'rejected' ? 'error' : r.status === 'paused' ? 'warning' : 'neutral'} dot>
                    {PLATFORM_STATUS_LABEL[r.status]}
                  </Badge>
                </span>
              </div>
              {r.statusDetail ? <p className="small" style={{ marginTop: 6 }}>{r.statusDetail}</p> : null}
              {r.lastError ? (
                <p className="small" style={{ color: '#f87171' }}>
                  <XCircle size={14} aria-hidden /> {r.lastError.message}
                </p>
              ) : null}
              <p className="muted small">
                {r.statusConfirmedAt ? `Von ${NAME[r.platform]} bestätigt: ${formatDateTimeDe(r.statusConfirmedAt)}` : 'Noch keine Bestätigung der Plattform'}
                {r.budgetCents ? ` · Budget ${formatCurrencyCents(r.budgetCents)} ${d.campaign.budgetType === 'daily' ? 'pro Tag' : 'gesamt'}` : ''}
              </p>
              {job ? (
                <ol className="steps-mini" aria-label={`Schritte ${NAME[r.platform]}`}>
                  {job.steps.map((s) => (
                    <li key={s.key} data-status={s.status} title={s.error ?? s.externalId ?? ''}>
                      {s.status === 'done' ? <CheckCircle2 size={12} aria-hidden /> : s.status === 'failed' ? <XCircle size={12} aria-hidden /> : <CircleDashed size={12} aria-hidden />} {stepLabel(s.key)}
                    </li>
                  ))}
                </ol>
              ) : null}
              {canPublish ? (
                <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
                  {job && ['error', 'blocked'].includes(job.status) ? (
                    <Button size="sm" variant="primary" icon={<RefreshCw size={14} />} loading={retry.isPending} onClick={() => retry.mutate({ publishJobId: job.id })}>
                      {NAME[r.platform]} erneut versuchen
                    </Button>
                  ) : null}
                  {['active', 'in_review'].includes(r.status) ? (
                    <Button size="sm" icon={<Pause size={14} />} loading={delivery.isPending} onClick={() => delivery.mutate({ campaignId: id, platform: r.platform, state: 'paused' })}>
                      Pausieren
                    </Button>
                  ) : null}
                  {r.status === 'paused' ? (
                    <Button size="sm" icon={<Play size={14} />} loading={delivery.isPending} onClick={() => delivery.mutate({ campaignId: id, platform: r.platform, state: 'active' })}>
                      Fortsetzen
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <p className="muted small" style={{ marginTop: 10 }}>
        Eine Übermittlung ist keine garantierte Auslieferung: Plattformprüfung, Kontobeschränkungen und Budget entscheiden die Plattformen. Bereits erfolgreich angelegte Objekte werden bei Wiederholungen nicht doppelt erstellt.
      </p>
    </Card>
  );
}

/** P25/P28/P29: Startprüfung, Freigabeübersicht und Veröffentlichen. */
function PreflightSection({ d, p, canPublish }: { d: WorkspaceData; p: PublishingData; canPublish: boolean }) {
  const id = d.campaign.id;
  const readyPlatforms = p.preflight.platforms.filter((x) => x.ready).map((x) => x.platform);
  const [selected, setSelected] = useState<Platform[] | null>(null);
  const chosen = selected ?? readyPlatforms;
  const [confirm, setConfirm] = useState(false);
  const inv = { invalidate: [['publishing', id], ['campaign', id], ['campaigns']] };
  const request = useActionMutation<{ campaignId: string; platforms: Platform[] }>('campaign.requestPublish', { ...inv, successToast: false });
  const publish = useActionMutation('campaign.publish', { ...inv, onSuccess: () => setConfirm(false) });
  const approval = p.pendingApproval;
  const anyBlocker = p.preflight.campaignIssues.some((i) => i.severity === 'blocker');
  const snapshot = approval?.snapshot as Snapshot | undefined;
  const sandbox = useMemo(() => snapshot?.platforms.some((x) => x.mode === 'sandbox') ?? false, [snapshot]);

  return (
    <Card accent>
      <h2 className="card__title" style={{ color: 'var(--brand)' }}>
        <Rocket size={20} aria-hidden /> Startprüfung & Freigabe
      </h2>
      {p.preflight.campaignIssues.length ? (
        <ul className="issue-list">
          {p.preflight.campaignIssues.map((i) => (
            <li key={i.code + i.message} data-severity={i.severity}>
              {i.severity === 'blocker' ? <XCircle size={16} aria-hidden /> : <AlertTriangle size={16} aria-hidden />}
              <span style={{ flex: 1 }}>{i.message}</span>
              {i.fixPath ? (
                <Link to={i.fixPath} className="small">
                  Beheben
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="grid grid--2" style={{ marginTop: 12 }}>
        {p.preflight.platforms.map((pl) => (
          <div key={pl.platform} className="card" style={{ background: 'var(--surface-2)' }}>
            <div className="row row--between">
              <label className="check">
                <input
                  type="checkbox"
                  disabled={!pl.ready}
                  checked={chosen.includes(pl.platform)}
                  onChange={(e) => setSelected(e.target.checked ? [...new Set([...chosen, pl.platform])] : chosen.filter((x) => x !== pl.platform))}
                />
                <strong>{NAME[pl.platform]}</strong>
              </label>
              {pl.ready ? <Badge tone="success">Bereit</Badge> : <Badge tone="warning">Nicht bereit</Badge>}
            </div>
            <p className="small" style={{ marginTop: 6 }}>
              Konto: {pl.account ? `${pl.account.name}` : 'nicht verbunden'} {pl.mode === 'sandbox' ? <SandboxBadge label="Testverbindung" /> : null}
            </p>
            <p className="small">
              Budget: {pl.budgetCents ? `${formatCurrencyCents(pl.budgetCents)} ${d.campaign.budgetType === 'daily' ? 'pro Tag' : 'gesamt'}` : '–'} · Anzeigen: {pl.ads.length}
            </p>
            {retargetingLine(pl.retargeting, d.campaign.budgetType === 'daily' ? 'pro Tag' : 'gesamt') ? <p className="small">{retargetingLine(pl.retargeting, d.campaign.budgetType === 'daily' ? 'pro Tag' : 'gesamt')}</p> : null}
            <ul className="issue-list">
              {pl.issues.map((i) => (
                <li key={i.code + i.message} data-severity={i.severity}>
                  {i.severity === 'blocker' ? <XCircle size={14} aria-hidden /> : <AlertTriangle size={14} aria-hidden />}
                  <span style={{ flex: 1 }}>{i.message}</span>
                  {i.fixPath ? (
                    <Link to={i.fixPath} className="small">
                      Beheben
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      {!canPublish ? (
        <div style={{ marginTop: 12 }}>
          <Notice tone="info">Veröffentlichen dürfen Inhaber:innen, Admins und Marketing.</Notice>
        </div>
      ) : approval ? (
        <div className="stack" style={{ marginTop: 14 }}>
          <Notice tone={sandbox ? 'sandbox' : 'info'} title={`Freigabeübersicht${approval.requestedByType === 'ai' ? ' (von Growth AI vorbereitet)' : ''}`}>
            {snapshot?.platforms.map((x) => (
              <span key={x.platform} style={{ display: 'block' }}>
                {NAME[x.platform]}: {x.ads.length} Anzeige(n), Budget {x.budgetCents ? formatCurrencyCents(x.budgetCents) : '–'} {snapshot.budgetType === 'daily' ? 'pro Tag' : 'gesamt'}
                {x.mode === 'sandbox' ? ' – Testverbindung, keine echte Veröffentlichung' : ''}
                {retargetingLine(x.retargeting, snapshot.budgetType === 'daily' ? 'pro Tag' : 'gesamt') ? <span style={{ display: 'block' }}>{retargetingLine(x.retargeting, snapshot.budgetType === 'daily' ? 'pro Tag' : 'gesamt')}</span> : null}
              </span>
            ))}
            <span style={{ display: 'block', marginTop: 6 }}>
              Laufzeit: {snapshot?.startDate ? formatDateDe(snapshot.startDate) : '–'} bis {snapshot?.endDate ? formatDateDe(snapshot.endDate) : 'offen'}
              {snapshot?.hardSpendLimitCents ? ` · Harte Ausgabengrenze ${formatCurrencyCents(snapshot.hardSpendLimitCents)}` : ''}
            </span>
            <span style={{ display: 'block' }}>
              Softwaregebühr laut Tarif ({snapshot?.tariff === 'performance' ? '50 € je abrechenbarem Lead' : '199 € pro Monat'}) – getrennt vom Werbebudget, das die Plattformen direkt abrechnen.
            </span>
          </Notice>
          <div className="row">
            <Button variant="primary" size="lg" icon={<Rocket size={18} />} onClick={() => setConfirm(true)}>
              Jetzt veröffentlichen
            </Button>
            <Button variant="ghost" loading={request.isPending} onClick={() => request.mutate({ campaignId: id, platforms: chosen })} disabled={!chosen.length || anyBlocker}>
              Übersicht neu erstellen
            </Button>
          </div>
        </div>
      ) : (
        <div className="row" style={{ marginTop: 14 }}>
          <Button variant="primary" icon={<CheckCircle2 size={16} />} loading={request.isPending} disabled={!chosen.length || anyBlocker} onClick={() => request.mutate({ campaignId: id, platforms: chosen })}>
            Freigabeübersicht erstellen
          </Button>
          {!chosen.length ? <span className="muted small">Keine Plattform ist bereit – siehe offene Punkte.</span> : null}
        </div>
      )}

      <Modal
        open={confirm && Boolean(approval)}
        onClose={() => setConfirm(false)}
        title="Veröffentlichung freigeben?"
        footer={
          <>
            <Button onClick={() => setConfirm(false)}>Abbrechen</Button>
            <Button variant="primary" loading={publish.isPending} onClick={() => approval && publish.mutate({ approvalId: approval.id, snapshotHash: approval.snapshotHash, confirm: true })}>
              Verbindlich freigeben
            </Button>
          </>
        }
      >
        <p>
          {sandbox
            ? 'Testmodus: Die Übermittlung wird simuliert. Es entstehen keine Kosten und nichts wird veröffentlicht.'
            : 'Die Anzeigen werden an die gewählten Plattformen übermittelt. Nach der Plattformprüfung kann Werbebudget ausgegeben werden.'}
        </p>
        <p className="muted small" style={{ marginTop: 8 }}>
          Die Freigabe gilt nur für die geprüfte Fassung. Ändert sich der Entwurf, muss erneut geprüft werden.
        </p>
      </Modal>
    </Card>
  );
}

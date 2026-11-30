/**
 * Versionsverlauf mit Änderungen je Stand und Wiederherstellung (U37). Wiederherstellen legt eine neue Version
 * an – der aktuelle Stand bleibt im Verlauf erhalten.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { History, RotateCcw } from 'lucide-react';
import { formatDateTimeDe, type FieldChange } from '@okun/shared';
import { apiGet } from '../app/api';
import { useActionMutation } from '../app/hooks';
import { Badge, Button, EmptyState, ErrorState, Modal, Notice, Panel, Skeleton } from './ui';

export interface HistoryEntry {
  version: number;
  isCurrent: boolean;
  changedAt: string | null;
  changedBy: string | null;
  changedByType: string | null;
  changes: FieldChange[];
}

const clip = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s || '–');

function ChangeView({ c }: { c: FieldChange }) {
  if (c.kind === 'text') {
    return (
      <li>
        <strong>{c.label}:</strong>{' '}
        {!c.before ? (
          <>
            <span className="diff-new">{clip(c.after)}</span> <span className="muted">(neu)</span>
          </>
        ) : !c.after ? (
          <>
            <span className="diff-old">{clip(c.before)}</span> <span className="muted">(entfernt)</span>
          </>
        ) : (
          <>
            <span className="diff-old">{clip(c.before)}</span> → <span className="diff-new">{clip(c.after)}</span>
          </>
        )}
      </li>
    );
  }
  return (
    <li>
      <strong>{c.label}:</strong>{' '}
      {c.added.map((a) => (
        <span key={`+${a}`} className="diff-new">
          + {clip(a, 80)}{' '}
        </span>
      ))}
      {c.removed.map((r) => (
        <span key={`-${r}`} className="diff-old">
          − {clip(r, 80)}{' '}
        </span>
      ))}
    </li>
  );
}

export function VersionHistoryPanel({
  open,
  onClose,
  title,
  queryKey,
  url,
  restoreAction,
  restoreInput,
  invalidate,
  canWrite,
  notice,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  queryKey: unknown[];
  url: string;
  restoreAction: string;
  restoreInput: (version: number) => Record<string, unknown>;
  invalidate: string[][];
  canWrite: boolean;
  notice?: (data: { campaignsUsingOffer?: number }) => string | null;
}) {
  const q = useQuery({ queryKey, queryFn: () => apiGet<{ currentVersion: number; campaignsUsingOffer?: number; entries: HistoryEntry[] }>(url), enabled: open });
  const [confirm, setConfirm] = useState<number | null>(null);
  const restore = useActionMutation(restoreAction, { invalidate: [...invalidate, queryKey as string[]], onSuccess: () => setConfirm(null) });
  const hint = q.data && notice ? notice(q.data) : null;
  return (
    <Panel open={open} onClose={onClose} title={title} subtitle={q.data ? `Aktuell Version ${q.data.currentVersion}` : undefined}>
      {q.isLoading ? <Skeleton height={240} /> : null}
      {q.isError ? <ErrorState message="Der Verlauf konnte nicht geladen werden." onRetry={() => void q.refetch()} /> : null}
      {q.data ? (
        <div className="stack" style={{ gap: 12 }}>
          {hint ? <Notice tone="info">{hint}</Notice> : null}
          {q.data.entries.length <= 1 ? <EmptyState icon={<History size={26} />} title="Noch keine früheren Versionen" text="Jede Änderung legt automatisch eine neue Version an." /> : null}
          <ol className="version-list">
            {q.data.entries.map((e) => (
              <li key={e.version} data-current={e.isCurrent}>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <span className="row" style={{ gap: 8 }}>
                    <strong>Version {e.version}</strong>
                    {e.isCurrent ? <Badge tone="orange">Aktuell</Badge> : null}
                    {e.changedByType === 'ai' ? <Badge tone="info">Growth AI</Badge> : null}
                  </span>
                  {!e.isCurrent && canWrite ? (
                    <Button size="sm" icon={<RotateCcw size={14} />} onClick={() => setConfirm(e.version)}>
                      Diesen Stand wiederherstellen
                    </Button>
                  ) : null}
                </div>
                <p className="muted small" style={{ margin: '2px 0 6px' }}>
                  {e.changedAt ? `Geändert am ${formatDateTimeDe(e.changedAt)}${e.changedBy ? ` von ${e.changedBy}` : ''}` : 'Ursprünglicher Stand'}
                </p>
                {e.changes.length ? (
                  <ul className="version-changes small">
                    {e.changes.map((c) => (
                      <ChangeView key={c.key} c={c} />
                    ))}
                  </ul>
                ) : (
                  <p className="muted small" style={{ margin: 0 }}>
                    Keine inhaltlichen Änderungen (z. B. nur Bestätigung oder Status).
                  </p>
                )}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <Modal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={`Version ${confirm ?? ''} wiederherstellen?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Abbrechen
            </Button>
            <Button variant="primary" loading={restore.isPending} onClick={() => confirm !== null && restore.mutate(restoreInput(confirm))}>
              Wiederherstellen
            </Button>
          </>
        }
      >
        <p>Der Inhalt dieses Stands wird als neue Version übernommen. Der aktuelle Stand bleibt im Verlauf erhalten und lässt sich ebenfalls wiederherstellen.</p>
      </Modal>
    </Panel>
  );
}

/**
 * Komplettexport der Unternehmensdaten (SA39, U39): Export anfordern, Fortschritt verfolgen und die ZIP-Datei
 * innerhalb des Download-Fensters herunterladen. Jeder Download wird protokolliert.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Archive, Download } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { Badge, Button, Card, EmptyState, ErrorState, Modal, Notice, Skeleton, Toggle, type Tone } from '../../components/ui';

interface ExportRow {
  id: string;
  status: 'queued' | 'running' | 'ready' | 'failed';
  includeFiles: boolean;
  sizeBytes: number | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  expiresAt: string | null;
  downloadCount: number;
  lastDownloadedAt: string | null;
  requestedBy: string | null;
  expired: boolean;
  tables: number | null;
  rows: number | null;
  files: { included: number; skipped: number; bytes: number } | null;
}

const STATUS: Record<ExportRow['status'], [string, Tone]> = {
  queued: ['Wartet auf Start', 'neutral'],
  running: ['Wird erstellt', 'info'],
  ready: ['Bereit', 'success'],
  failed: ['Fehlgeschlagen', 'error'],
};

const sizeText = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1).replace('.', ',')} MB`);
const num = (n: number) => n.toLocaleString('de-DE');

export function TenantExportCard() {
  const q = useQuery({
    queryKey: ['tenant-exports'],
    queryFn: () => apiGet<ExportRow[]>('/api/privacy/exports'),
    refetchInterval: (query) => (query.state.data?.some((e) => e.status === 'queued' || e.status === 'running') ? 3000 : false),
  });
  const [open, setOpen] = useState(false);
  const [includeFiles, setIncludeFiles] = useState(true);
  const request = useActionMutation<{ includeFiles: boolean }>('privacy.requestTenantExport', { invalidate: [['tenant-exports']], onSuccess: () => setOpen(false) });
  const busy = q.data?.some((e) => e.status === 'queued' || e.status === 'running') ?? false;

  return (
    <Card>
      <div className="row row--between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <h2 className="card__title" style={{ margin: 0 }}>
          <Archive size={20} aria-hidden /> Komplettexport deiner Unternehmensdaten
        </h2>
        <Button variant="primary" icon={<Archive size={16} />} disabled={busy} onClick={() => setOpen(true)}>
          {busy ? 'Export läuft …' : 'Export anfordern'}
        </Button>
      </div>
      <p className="muted small" style={{ maxWidth: 860, marginTop: 10 }}>
        Alle Daten deines Unternehmens in OKUN als ZIP-Datei: Unternehmensprofil, Angebote, Kampagnen, Anzeigen, Creatives, Formulare, Landingpages, Leads mit Verlauf, WhatsApp-Gespräche, Abrechnung und Protokolle – maschinenlesbar als JSON, auf Wunsch mit allen Dateien. Zugangsdaten und Geheimnisse sind nie enthalten.
      </p>
      {q.isError ? <ErrorState message="Die Exporte konnten nicht geladen werden." onRetry={() => void q.refetch()} /> : null}
      {q.isLoading ? <Skeleton height={80} /> : null}
      {q.data && !q.data.length ? <EmptyState icon={<Archive size={26} />} title="Noch kein Export angefordert" text="Die Datei wird im Hintergrund erstellt – du wirst benachrichtigt, sobald sie bereitsteht." /> : null}
      {q.data?.length ? (
        <ul className="export-list">
          {q.data.map((e) => {
            const [label, tone] = e.status === 'ready' && e.expired ? (['Abgelaufen', 'neutral'] as [string, Tone]) : STATUS[e.status];
            return (
              <li key={e.id} className="export-item">
                <div className="export-item__main">
                  <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <strong>{formatDateTimeDe(e.createdAt)}</strong>
                    <Badge tone={tone} dot={e.status === 'running'}>
                      {label}
                    </Badge>
                  </span>
                  <span className="muted small">
                    Angefordert von {e.requestedBy || '–'} · {e.includeFiles ? 'mit Dateien' : 'ohne Dateien'}
                  </span>
                  {e.status === 'ready' && e.tables !== null ? (
                    <span className="small">
                      {num(e.tables)} Bereiche · {num(e.rows ?? 0)} Datensätze
                      {e.files ? ` · ${num(e.files.included)} Dateien` : ''}
                      {e.sizeBytes ? ` · ${sizeText(e.sizeBytes)}` : ''}
                    </span>
                  ) : null}
                  {e.files?.skipped ? <span className="text-warning small">{num(e.files.skipped)} Datei(en) wegen des Größenlimits nur aufgelistet</span> : null}
                  {e.status === 'failed' && e.error ? <span className="text-error small">{e.error}</span> : null}
                </div>
                {e.status === 'ready' ? (
                  <div className="export-item__action">
                    {!e.expired ? (
                      <>
                        <a className="btn btn--sm btn--ghost" href={`/api/privacy/exports/${e.id}/download`} download>
                          <Download size={16} aria-hidden /> Herunterladen
                        </a>
                        <span className="muted small">
                          bis {e.expiresAt ? formatDateTimeDe(e.expiresAt) : '–'}
                          {e.downloadCount ? ` · ${e.downloadCount}× heruntergeladen` : ''}
                        </span>
                      </>
                    ) : (
                      <span className="muted small">Datei nach Ablauf gelöscht</span>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Komplettexport anfordern?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Abbrechen
            </Button>
            <Button variant="primary" loading={request.isPending} onClick={() => request.mutate({ includeFiles })}>
              Export anfordern
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          <Notice tone="warning" title="Enthält personenbezogene Daten">
            Die Datei enthält Kontaktdaten, Nachrichten und Notizen deiner Leads sowie Angaben zu deinem Team. Bewahre sie geschützt auf und lösche sie, sobald du sie nicht mehr brauchst.
          </Notice>
          <div className="row" style={{ gap: 12 }}>
            <Toggle checked={includeFiles} onChange={setIncludeFiles} label="Dateien einschließen" />
            <span className="small" style={{ flex: 1, minWidth: 0 }}>
              Dateien einschließen (Logos, Bilder, Creatives, Dokumente, Lead-Anhänge)
            </span>
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            Die Erstellung läuft im Hintergrund. Danach steht die Datei einige Tage zum Download bereit und wird anschließend automatisch gelöscht. Jeder Download wird protokolliert.
          </p>
        </div>
      </Modal>
    </Card>
  );
}

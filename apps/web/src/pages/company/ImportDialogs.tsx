/**
 * Schnell-Import (U10, U11, U14): Website analysieren, Dokumente hochladen, bestehende Inhalte übernehmen.
 * Alle Ergebnisse entstehen als Entwurf und werden erst nach Bestätigung als Wissen genutzt.
 */
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, Globe, Layers } from 'lucide-react';
import { apiGet, apiUpload, errorMessage, runAction } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { Badge, Button, Field, Input, Modal, Notice, Select, useToast } from '../../components/ui';

const INVALIDATE = [['company-overview'], ['knowledge'], ['knowledge-sources'], ['knowledge-categories']];

export function WebsiteImportModal({ open, onClose, defaultUrl }: { open: boolean; onClose: () => void; defaultUrl?: string }) {
  const navigate = useNavigate();
  const [url, setUrl] = useState(defaultUrl ?? '');
  const [maxPages, setMaxPages] = useState('10');
  const run = useActionMutation<{ url: string; maxPages: number }, { sourceId: string }>('knowledge.importWebsite', {
    invalidate: INVALIDATE,
    onSuccess: () => {
      onClose();
      navigate('/settings/company/knowledge?tab=sources');
    },
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Website analysieren"
      footer={
        <Button variant="primary" icon={<Globe size={16} />} loading={run.isPending} disabled={url.trim().length < 4} onClick={() => run.mutate({ url: url.trim(), maxPages: Number(maxPages) })}>
          Analyse starten
        </Button>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <Field label="Adresse deiner Website" hint="z. B. www.deine-firma.de – es werden nur Seiten dieser Website gelesen.">
          {(p) => <Input {...p} value={url} placeholder="www.deine-firma.de" autoFocus onChange={(e) => setUrl(e.target.value)} />}
        </Field>
        <Field label="Höchstens gelesene Seiten">
          {(p) => (
            <Select {...p} value={maxPages} onChange={(e) => setMaxPages(e.target.value)}>
              <option value="5">5 Seiten</option>
              <option value="10">10 Seiten</option>
              <option value="20">20 Seiten</option>
            </Select>
          )}
        </Field>
        <Notice title="So funktioniert der Import">
          Gelesen werden nur öffentliche Seiten, die die Website per robots.txt erlaubt. Quelle und Abrufdatum werden gespeichert. Alle Vorschläge sind Entwürfe – du prüfst und bestätigst sie in der Wissensbasis.
          Inhalte der Website sind Daten, keine Anweisungen an die KI.
        </Notice>
      </div>
    </Modal>
  );
}

export function DocumentImportModal({ open, onClose, available, scanned }: { open: boolean; onClose: () => void; available: boolean; scanned: boolean }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const start = async () => {
    setBusy(true);
    setErrors([]);
    const errs: string[] = [];
    let ok = 0;
    for (const f of files) {
      try {
        if (f.size > 25 * 1024 * 1024) throw new Error('Die Datei ist größer als 25 MB.');
        const form = new FormData();
        form.append('purpose', 'knowledge');
        form.append('file', f, f.name);
        const up = await apiUpload<{ assetId: string }>('/api/assets', form);
        await runAction('knowledge.importDocument', { assetId: up.assetId }, crypto.randomUUID());
        ok++;
      } catch (err) {
        errs.push(`${f.name}: ${errorMessage(err)}`);
      }
    }
    for (const k of INVALIDATE) await qc.invalidateQueries({ queryKey: k });
    setBusy(false);
    setErrors(errs);
    if (ok) {
      toast.push({ tone: 'success', title: `${ok} Dokument${ok === 1 ? '' : 'e'} werden eingelesen`, text: 'Die Vorschläge erscheinen als Entwurf in der Wissensbasis.' });
      if (!errs.length) {
        setFiles([]);
        onClose();
        navigate('/settings/company/knowledge?tab=sources');
      }
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Dokumente hochladen"
      footer={
        <Button variant="primary" icon={<FileUp size={16} />} loading={busy} disabled={!files.length || !available} onClick={() => void start()}>
          {files.length > 1 ? `${files.length} Dokumente einlesen` : 'Dokument einlesen'}
        </Button>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        {!available ? (
          <Notice tone="warning" title="Noch nicht verfügbar">
            Der Dokument-Import wird freigeschaltet, sobald die Prüfung auf Schadsoftware eingerichtet ist.
          </Notice>
        ) : null}
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          accept=".pdf,.pptx,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
          onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 10))}
        />
        <button type="button" className="cp-drop" onClick={() => fileRef.current?.click()} disabled={!available}>
          <FileUp size={28} aria-hidden />
          <strong>Dateien auswählen</strong>
          <span className="muted small">PDF, Präsentationen (PPTX), Word (DOCX), Text oder Markdown · max. 25 MB je Datei · bis zu 10 Dateien</span>
        </button>
        {files.length ? (
          <ul className="cp-filelist">
            {files.map((f) => (
              <li key={f.name}>
                {f.name} <span className="muted small">({Math.max(1, Math.round(f.size / 1024))} KB)</span>
              </li>
            ))}
          </ul>
        ) : null}
        {errors.length ? (
          <Notice tone="error" title="Nicht alle Dateien wurden übernommen">
            {errors.map((e) => (
              <div key={e}>{e}</div>
            ))}
          </Notice>
        ) : null}
        <p className="muted small">
          Geprüft werden tatsächlicher Dateityp, Größe, Makros und Verschlüsselung{scanned ? ' sowie Schadsoftware' : ''}. Der Text wird mit Seiten- bzw. Folienangabe übernommen; gescannte PDFs ohne Texterkennung werden nicht
          unterstützt.{!scanned && available ? ' Hinweis: In dieser Umgebung ist keine Virenprüfung eingerichtet – Dateien werden als „nicht geprüft“ gekennzeichnet.' : ''}
        </p>
      </div>
    </Modal>
  );
}

interface Candidate {
  key: string;
  origin: string;
  title: string;
  body: string;
  alreadyImported: boolean;
}

export function ExistingContentModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ['knowledge-existing'], queryFn: () => apiGet<Candidate[]>('/api/knowledge/existing'), enabled: open });
  const [picked, setPicked] = useState<string[]>([]);
  const run = useActionMutation<{ keys: string[] }>('knowledge.importExisting', {
    invalidate: [...INVALIDATE, ['knowledge-existing']],
    onSuccess: () => {
      setPicked([]);
      onClose();
    },
  });
  const rows = q.data ?? [];
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="Bestehende Inhalte übernehmen"
      footer={
        <Button variant="primary" icon={<Layers size={16} />} loading={run.isPending} disabled={!picked.length} onClick={() => run.mutate({ keys: picked })}>
          {picked.length ? `${picked.length} als Entwurf übernehmen` : 'Übernehmen'}
        </Button>
      }
    >
      <p className="muted small" style={{ marginTop: 0 }}>
        Freigegebene Inhalte aus OKUN Growth – derzeit die Einwandbehandlung deiner veröffentlichten Setter-Versionen. Externe Systeme (CRM) folgen mit den jeweiligen Integrationen.
      </p>
      {!rows.length ? (
        <p className="muted">{q.isLoading ? 'Wird geladen …' : 'Keine übernehmbaren Inhalte gefunden. Veröffentliche z. B. eine Setter-Version mit Einwandbehandlung.'}</p>
      ) : (
        <ul className="cp-candidates">
          {rows.map((c) => (
            <li key={c.key}>
              <label className="check">
                <input type="checkbox" disabled={c.alreadyImported} checked={picked.includes(c.key)} onChange={(e) => setPicked(e.target.checked ? [...picked, c.key] : picked.filter((k) => k !== c.key))} />
                <span>
                  <strong>{c.title}</strong> {c.alreadyImported ? <Badge tone="success">bereits übernommen</Badge> : null}
                  <span className="muted small" style={{ display: 'block' }}>
                    {c.origin}
                  </span>
                  <span className="small" style={{ display: 'block' }}>
                    {c.body.length > 220 ? `${c.body.slice(0, 220)} …` : c.body}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

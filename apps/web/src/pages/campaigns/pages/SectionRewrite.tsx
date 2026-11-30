/**
 * KI-Bearbeitung eines Abschnitts (L24): Vorgabe wählen, optional einzelne Texte auswählen, Vorschlag mit alt/neu je
 * Feld prüfen und gezielt übernehmen. Übernommen wird nur in diesem Abschnitt; der vorherige Stand wird als Version
 * gesichert. Kundenstimmen werden nicht umformuliert.
 */
import { useState } from 'react';
import { Sparkles, Wand2 } from 'lucide-react';
import { REWRITABLE_SECTION_KINDS, rewritableTexts, type PageSection } from '@okun/shared';
import { errorMessage, newIdempotencyKey, runAction } from '../../../app/api';
import { Badge, Button, Field, Modal, Notice, Textarea, useToast } from '../../../components/ui';
import type { PageEditorApi } from './PageBuilderPage';

interface Proposal {
  sectionLabel: string;
  baseRevision: number;
  isSandbox: boolean;
  note: string;
  changes: { path: string; label: string; before: string; after: string }[];
}

const PRESETS = ['Kürzer und direkter', 'Nutzen stärker betonen', 'Einfacher formulieren', 'Förmlicher (Sie-Ansprache)', 'Lockerer und persönlicher'];

export function SectionRewrite({ api, section }: { api: PageEditorApi; section: PageSection }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState(PRESETS[0]!);
  const [paths, setPaths] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [accepted, setAccepted] = useState<string[]>([]);
  if (!api.canEdit) return null;
  if (!REWRITABLE_SECTION_KINDS.includes(section.kind)) {
    return section.kind === 'testimonials' ? <p className="muted small">Kundenstimmen sind echte Zitate und werden nicht von der KI umformuliert.</p> : null;
  }
  const texts = rewritableTexts(section);
  if (!texts.length) return null;

  const close = () => {
    setOpen(false);
    setProposal(null);
    setAccepted([]);
  };
  const ask = async () => {
    setBusy(true);
    try {
      await api.flush();
      const r = await runAction<Proposal>('page.rewriteSection', { pageId: api.detail.page.id, sectionId: section.id, instruction, ...(paths.length ? { paths } : {}) }, newIdempotencyKey());
      setProposal(r.data);
      setAccepted(r.data.changes.map((c) => c.path));
      if (!r.data.changes.length) toast.push({ tone: 'info', title: 'Keine Änderungsvorschläge' });
    } catch (err) {
      toast.push({ tone: 'error', title: 'Kein Vorschlag erstellt', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!proposal) return;
    setBusy(true);
    try {
      const changes = proposal.changes.filter((c) => accepted.includes(c.path)).map((c) => ({ path: c.path, text: c.after }));
      const r = await runAction('page.applySectionRewrite', { pageId: api.detail.page.id, sectionId: section.id, baseRevision: proposal.baseRevision, changes }, newIdempotencyKey());
      toast.push({ tone: 'success', title: r.summary });
      close();
      api.reload();
    } catch (err) {
      toast.push({ tone: 'error', title: 'Nicht übernommen', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button size="sm" icon={<Wand2 size={14} />} onClick={() => setOpen(true)}>
        Mit KI umformulieren
      </Button>
      <Modal
        open={open}
        onClose={close}
        wide
        title={proposal ? `Vorschlag für „${proposal.sectionLabel}“` : 'Abschnitt mit KI umformulieren'}
        footer={
          proposal ? (
            <>
              <Button variant="ghost" onClick={() => setProposal(null)}>
                Neue Vorgabe
              </Button>
              <Button variant="primary" loading={busy} disabled={!accepted.length} onClick={() => void apply()}>
                {accepted.length} Änderung(en) übernehmen
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={close}>
                Abbrechen
              </Button>
              <Button variant="primary" icon={<Sparkles size={16} />} loading={busy} disabled={instruction.trim().length < 3} onClick={() => void ask()}>
                Vorschlag erstellen
              </Button>
            </>
          )
        }
      >
        {!proposal ? (
          <div className="stack" style={{ gap: 12 }}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {PRESETS.map((p) => (
                <button key={p} type="button" className="chip" aria-pressed={instruction === p} onClick={() => setInstruction(p)}>
                  {p}
                </button>
              ))}
            </div>
            <Field label="Vorgabe" hint="Zum Beispiel: „Nenne den kostenlosen Vor-Ort-Termin früher“.">
              {(fp) => <Textarea {...fp} rows={2} maxLength={500} value={instruction} onChange={(e) => setInstruction(e.target.value)} />}
            </Field>
            <fieldset className="rewrite-fields">
              <legend className="field__label">Welche Texte? (ohne Auswahl: alle in diesem Abschnitt)</legend>
              {texts.map((t) => (
                <label key={t.path} className="check">
                  <input type="checkbox" checked={paths.includes(t.path)} onChange={(e) => setPaths((ps) => (e.target.checked ? [...ps, t.path] : ps.filter((x) => x !== t.path)))} />
                  <span>
                    <strong>{t.label}:</strong> <span className="muted">{t.text.length > 80 ? `${t.text.slice(0, 80)} …` : t.text}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <p className="muted small" style={{ margin: 0 }}>
              Die KI ändert nur Texte dieses Abschnitts, erfindet keine Fakten oder Kundenstimmen und übernimmt nichts ohne deine Prüfung.
            </p>
          </div>
        ) : (
          <div className="stack" style={{ gap: 12 }}>
            {proposal.isSandbox ? <Notice tone="info" title="Testmodus">{proposal.note || 'Ohne verbundenes Sprachmodell wird nicht umformuliert.'}</Notice> : proposal.note ? <p className="muted small">{proposal.note}</p> : null}
            {!proposal.changes.length ? <p>Keine Änderungsvorschläge für diese Vorgabe.</p> : null}
            <ul className="rewrite-changes">
              {proposal.changes.map((c) => (
                <li key={c.path}>
                  <label className="check">
                    <input type="checkbox" checked={accepted.includes(c.path)} onChange={(e) => setAccepted((a) => (e.target.checked ? [...a, c.path] : a.filter((x) => x !== c.path)))} />
                    <strong>{c.label}</strong>
                    {proposal.isSandbox ? <Badge tone="neutral">Testmodus</Badge> : null}
                  </label>
                  <p className="diff-old small" style={{ margin: '4px 0 0' }}>
                    {c.before}
                  </p>
                  <p className="diff-new small" style={{ margin: '2px 0 0' }}>
                    {c.after}
                  </p>
                </li>
              ))}
            </ul>
            <p className="muted small" style={{ margin: 0 }}>
              Beim Übernehmen wird der aktuelle Stand als Version gesichert. Andere Abschnitte bleiben unverändert.
            </p>
          </div>
        )}
      </Modal>
    </>
  );
}

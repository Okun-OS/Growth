/**
 * Natives Leadformular (P22): Meta-Sofortformular bzw. Google-Lead-Formular-Asset. Kontaktfelder,
 * bis zu drei Qualifizierungsfragen und Datenschutz-URL. Wird mit der Kampagne veröffentlicht.
 */
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useActionMutation } from '../../../../app/hooks';
import { Badge, Button, Card, Field, Input } from '../../../../components/ui';
import type { PublishingData } from './types';

const FIELDS = [
  { key: 'full_name', label: 'Vollständiger Name' },
  { key: 'email', label: 'E-Mail' },
  { key: 'phone', label: 'Telefon' },
  { key: 'company', label: 'Unternehmen' },
  { key: 'job_title', label: 'Position' },
  { key: 'city', label: 'Ort' },
] as const;

export function NativeFormEditor({ campaignId, form }: { campaignId: string; form: PublishingData['nativeForm'] }) {
  const intro = form?.draft.steps.find((s) => s.kind === 'intro');
  const contact = form?.draft.steps.find((s) => s.kind === 'contact');
  const qs = form?.draft.steps.find((s) => s.kind === 'questions')?.questions ?? [];
  const [headline, setHeadline] = useState(intro?.title ?? 'Kostenloses Erstgespräch anfragen');
  const [introText, setIntroText] = useState(intro?.description ?? '');
  const [fields, setFields] = useState<string[]>(contact?.questions.map((q) => q.contactField ?? q.id) ?? ['full_name', 'email', 'phone']);
  const [questions, setQuestions] = useState<{ label: string; options: string }[]>(qs.map((q) => ({ label: q.label, options: q.options.map((o) => o.label).join(', ') })));
  const [privacyUrl, setPrivacyUrl] = useState(form?.draft.settings.privacyUrl ?? '');
  const [thankYou, setThankYou] = useState(form?.draft.endings[0]?.title ?? 'Danke! Wir melden uns in Kürze.');
  const save = useActionMutation('form.saveNative', { invalidate: [['publishing', campaignId]] });
  return (
    <Card id="leadformular">
      <div className="card__header">
        <h2 className="card__title">Leadformular für Meta/Google</h2>
        {form ? <Badge tone={form.status === 'ready' ? 'success' : 'neutral'}>{form.status === 'ready' ? `Veröffentlicht (Version ${form.revision})` : `Entwurf (Version ${form.revision})`}</Badge> : <Badge tone="warning">Noch nicht eingerichtet</Badge>}
      </div>
      <div className="grid grid--2">
        <Field label="Überschrift">{(p) => <Input {...p} value={headline} maxLength={60} onChange={(e) => setHeadline(e.target.value)} />}</Field>
        <Field label="Datenschutz-URL *" hint="Pflicht für native Leadformulare (https).">
          {(p) => <Input {...p} type="url" value={privacyUrl} onChange={(e) => setPrivacyUrl(e.target.value)} placeholder="https://www.beispiel.de/datenschutz" />}
        </Field>
      </div>
      <Field label="Einleitung (optional)">{(p) => <Input {...p} value={introText} maxLength={300} onChange={(e) => setIntroText(e.target.value)} />}</Field>
      <fieldset style={{ border: 0, padding: 0, marginTop: 10 }}>
        <legend style={{ fontWeight: 600, marginBottom: 6 }}>Kontaktfelder (mindestens E-Mail oder Telefon)</legend>
        <div className="row" style={{ flexWrap: 'wrap', gap: 14 }}>
          {FIELDS.map((f) => (
            <label key={f.key} className="check">
              <input type="checkbox" checked={fields.includes(f.key)} onChange={(e) => setFields(e.target.checked ? [...fields, f.key] : fields.filter((x) => x !== f.key))} />
              <span>{f.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="stack" style={{ border: 0, padding: 0, marginTop: 12, gap: 8 }}>
        <legend style={{ fontWeight: 600 }}>Qualifizierungsfragen (max. 3)</legend>
        {questions.map((q, i) => (
          <div key={i} className="grid grid--2" style={{ alignItems: 'end' }}>
            <Field label={`Frage ${i + 1}`}>{(p) => <Input {...p} value={q.label} maxLength={120} onChange={(e) => setQuestions(questions.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />}</Field>
            <div className="row">
              <Field label="Antwortoptionen (Komma-getrennt, leer = Freitext)">{(p) => <Input {...p} value={q.options} onChange={(e) => setQuestions(questions.map((x, j) => (j === i ? { ...x, options: e.target.value } : x)))} />}</Field>
              <button type="button" className="icon-btn" aria-label={`Frage ${i + 1} entfernen`} onClick={() => setQuestions(questions.filter((_, j) => j !== i))}>
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
        {questions.length < 3 ? (
          <div>
            <Button size="sm" icon={<Plus size={14} />} onClick={() => setQuestions([...questions, { label: '', options: '' }])}>
              Frage hinzufügen
            </Button>
          </div>
        ) : null}
      </fieldset>
      <Field label="Dankestext">{(p) => <Input {...p} value={thankYou} maxLength={200} onChange={(e) => setThankYou(e.target.value)} />}</Field>
      <div style={{ marginTop: 12 }}>
        <Button
          variant="primary"
          loading={save.isPending}
          disabled={headline.trim().length < 2 || !/^https:\/\/\S+\.\S+/.test(privacyUrl) || (!fields.includes('email') && !fields.includes('phone'))}
          onClick={() =>
            save.mutate({
              campaignId,
              headline,
              intro: introText,
              contactFields: fields,
              questions: questions.filter((q) => q.label.trim().length >= 2).map((q) => ({ label: q.label.trim(), options: q.options.split(',').map((o) => o.trim()).filter(Boolean).slice(0, 6) })),
              privacyUrl,
              thankYou,
            })
          }
        >
          Leadformular speichern
        </Button>
      </div>
    </Card>
  );
}

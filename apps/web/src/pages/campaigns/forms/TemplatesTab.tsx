/**
 * Vorlagen (F11): Startvorlagen nach Ziel und Branche, eigene Vorlagen speichern, als neues Formular nutzen.
 * Eine Vorlage ersetzt den Entwurf nur nach Bestätigung (rückgängig machbar).
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { FileStack, Plus, Trash2 } from 'lucide-react';
import { formatDateDe } from '@okun/shared';
import { useActionMutation } from '../../../app/hooks';
import { Button, Field, Input } from '../../../components/ui';
import type { EditorApi } from './FormBuilderPage';
import { STARTER_TEMPLATES } from './model';

export function TemplatesTab({ api }: { api: EditorApi }) {
  const navigate = useNavigate();
  const { detail } = api;
  const [name, setName] = useState(api.name);
  const [goal, setGoal] = useState('');
  const [industry, setIndustry] = useState('');
  const inv = { invalidate: [['form', detail.form.id]] };
  const save = useActionMutation('form.saveAsTemplate', inv);
  const del = useActionMutation('form.deleteTemplate', inv);
  const create = useActionMutation<unknown, { formId: string }>('form.create', { invalidate: [['forms', api.campaignId]], onSuccess: (r) => navigate(`/campaigns/${api.campaignId}/forms/${r.data.formId}`) });

  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="card">
        <h2 className="card__title">
          <FileStack size={20} className="accent" aria-hidden /> Startvorlagen
        </h2>
        <p className="muted small">Bewährte Grundgerüste – Texte, Fragen und Punkte passt du danach an dein Angebot an. Die Vorlage ersetzt den aktuellen Entwurf (mit „Rückgängig“ umkehrbar); Design und Datenschutz bleiben erhalten.</p>
        <div className="grid grid--3" style={{ marginTop: 12 }}>
          {STARTER_TEMPLATES.map((t) => (
            <article key={t.id} className="card" style={{ background: 'var(--surface-2)' }}>
              <strong>{t.name}</strong>
              <span className="muted small">
                {t.goal} · {t.industry}
              </span>
              <p className="small" style={{ margin: '8px 0' }}>
                {t.description}
              </p>
              <Button size="sm" disabled={!api.canEdit} onClick={() => {
                if (!window.confirm(`Den aktuellen Entwurf durch „${t.name}“ ersetzen? Du kannst das mit „Rückgängig“ zurücknehmen.`)) return;
                const def = t.build(api.def);
                api.update({ def, type: def.steps.some((s) => s.kind === 'questions') ? (api.type === 'appointment' ? 'appointment' : 'quiz') : api.type });
                api.select(0);
              }}>
                Vorlage anwenden
              </Button>
            </article>
          ))}
        </div>
      </section>

      <section className="card">
        <h2 className="card__title">Eigene Vorlagen</h2>
        {detail.templates.length ? (
          <ul className="list" style={{ marginTop: 8 }}>
            {detail.templates.map((t) => (
              <li key={t.id} className="list__item row row--between" style={{ gap: 10, flexWrap: 'wrap' }}>
                <span>
                  <strong>{t.name}</strong>
                  <span className="muted small">
                    {' '}
                    · {[t.goal, t.industry].filter(Boolean).join(' · ') || 'ohne Zuordnung'} · {formatDateDe(t.createdAt)}
                  </span>
                </span>
                <span className="row" style={{ gap: 6 }}>
                  <Button size="sm" icon={<Plus size={14} />} disabled={!api.canEdit} loading={create.isPending} onClick={() => create.mutate({ campaignId: api.campaignId, type: api.type, name: t.name, templateId: t.id })}>
                    Als neues Formular
                  </Button>
                  <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} disabled={!api.canEdit} onClick={() => window.confirm(`Vorlage „${t.name}“ löschen?`) && del.mutate({ templateId: t.id })}>
                    Löschen
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Noch keine eigenen Vorlagen.</p>
        )}
        <form
          className="grid grid--3"
          style={{ marginTop: 14, alignItems: 'end' }}
          onSubmit={(e) => {
            e.preventDefault();
            void api.flush().then(() => save.mutate({ formId: detail.form.id, name, goal, industry }));
          }}
        >
          <Field label="Name der Vorlage">{(p) => <Input {...p} value={name} required minLength={2} maxLength={120} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="Ziel (optional)">{(p) => <Input {...p} value={goal} maxLength={120} placeholder="z. B. Termine" onChange={(e) => setGoal(e.target.value)} />}</Field>
          <Field label="Branche (optional)">{(p) => <Input {...p} value={industry} maxLength={120} placeholder="z. B. IT-Dienstleistung" onChange={(e) => setIndustry(e.target.value)} />}</Field>
          <div>
            <Button type="submit" variant="primary" disabled={!api.canEdit} loading={save.isPending}>
              Aktuellen Entwurf als Vorlage speichern
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}

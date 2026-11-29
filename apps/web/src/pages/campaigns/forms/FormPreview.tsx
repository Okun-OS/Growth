/**
 * Live-Vorschau (F26): derselbe Renderer wie das öffentliche Formular, im Vorschaumodus (nichts wird gesendet).
 * Änderungen gehen per postMessage an das eingebettete Formular; Rückmeldungen (aktueller Schritt) nur vom
 * eigenen Ursprung.
 */
import { useEffect, useRef, useState } from 'react';
import { Monitor, RotateCcw, Smartphone } from 'lucide-react';
import type { FormDefinition } from '@okun/shared';

export function FormPreview({ formId, def, stepId, title }: { formId: string; def: FormDefinition; stepId: string | null; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [device, setDevice] = useState<'mobile' | 'desktop'>('mobile');
  const post = (msg: unknown) => ref.current?.contentWindow?.postMessage(msg, window.location.origin);

  useEffect(() => {
    if (!ready) return;
    const t = window.setTimeout(() => post({ type: 'okun-form:preview-update', definition: def }), 120);
    return () => window.clearTimeout(t);
  }, [def, ready]);

  useEffect(() => {
    if (ready && stepId) post({ type: 'okun-form:preview-goto', stepId });
  }, [stepId, ready]);

  return (
    <section className="card fb-preview" aria-label="Vorschau">
      <div className="fb-preview__head">
        <h2 className="card__title">Vorschau – {title}</h2>
        <div className="row" style={{ gap: 6 }}>
          <button type="button" className="icon-btn" aria-label="Vorschau neu starten" title="Neu starten" onClick={() => post({ type: 'okun-form:preview-reset' })}>
            <RotateCcw size={16} />
          </button>
          <div className="segmented segmented--sm" role="group" aria-label="Gerät">
            <button type="button" className="segmented__item" aria-pressed={device === 'desktop'} aria-label="Desktop" onClick={() => setDevice('desktop')}>
              <Monitor size={16} />
            </button>
            <button type="button" className="segmented__item" aria-pressed={device === 'mobile'} aria-label="Mobil" onClick={() => setDevice('mobile')}>
              <Smartphone size={16} />
            </button>
          </div>
        </div>
      </div>
      <div className={`fb-device fb-device--${device}`}>
        <iframe
          ref={ref}
          src={`/api/forms/${formId}/preview-frame`}
          title="Vorschau des Formulars"
          onLoad={() => {
            setReady(true);
            post({ type: 'okun-form:preview-update', definition: def });
            if (stepId) post({ type: 'okun-form:preview-goto', stepId });
          }}
        />
      </div>
      <p className="muted small" style={{ marginTop: 10 }}>
        Simulation mit deinem Entwurf: Regeln und Score werden durchgerechnet, es wird nichts gesendet.
      </p>
    </section>
  );
}

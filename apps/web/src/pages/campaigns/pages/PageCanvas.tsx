/**
 * Editor-Leinwand (L02, L17, L18): derselbe Renderer wie die Live-Seite, in einem sandboxed iframe ohne
 * Skriptausführung. Der Editor setzt Inhalte per DOM und reagiert auf Klicks (Abschnitt wählen).
 * Breite folgt dem gewählten Gerät, damit die echten Breakpoints greifen.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { renderPageBody, renderPageCss } from '@okun/renderer/page-render';
import { SECTION_LABEL, type PageDocument } from '@okun/shared';

const SHELL = '<!doctype html><html lang="de" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style id="okun-css"></style></head><body><div id="okun-root"></div></body></html>';

export function PageCanvas({ doc, device, selectedId, onSelect, formNames, company }: { doc: PageDocument; device: 'desktop' | 'mobile'; selectedId: string | null; onSelect: (id: string) => void; formNames: Record<string, string>; company: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const html = useMemo(() => renderPageBody(doc, { mode: 'editor', assetUrl: (id) => `/api/assets/${id}`, formNames, companyName: company }), [doc, formNames, company]);
  const css = useMemo(() => renderPageCss(doc, 'editor'), [doc]);

  useEffect(() => {
    const d = ref.current?.contentDocument;
    if (!ready || !d) return;
    d.documentElement.dataset.theme = doc.theme.background === 'dark' ? 'dark' : 'light';
    const style = d.getElementById('okun-css');
    if (style && style.textContent !== css) style.textContent = css;
    const root = d.getElementById('okun-root');
    if (root) root.innerHTML = html; // vom Renderer maskiert; Skripte sind im sandboxed iframe ohnehin deaktiviert
    markSelection(d, selectedId);
  }, [ready, html, css, doc.theme.background, selectedId]);

  useEffect(() => {
    const d = ref.current?.contentDocument;
    if (!ready || !d || !selectedId) return;
    d.querySelector(`[data-section-id="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [ready, selectedId]);

  return (
    <div className={`pb-canvas pb-canvas--${device}`}>
      <iframe
        ref={ref}
        sandbox="allow-same-origin"
        srcDoc={SHELL}
        title="Seite bearbeiten – Abschnitt anklicken zum Auswählen"
        onLoad={() => {
          const d = ref.current?.contentDocument;
          if (!d) return;
          d.addEventListener('click', (e) => {
            e.preventDefault();
            const el = (e.target as Element | null)?.closest('[data-section-id]');
            const id = el?.getAttribute('data-section-id');
            if (id) onSelectRef.current(id);
          });
          setReady(true);
        }}
      />
    </div>
  );
}

function markSelection(d: Document, selectedId: string | null) {
  d.querySelectorAll('[data-section-id]').forEach((el) => {
    const on = el.getAttribute('data-section-id') === selectedId;
    el.classList.toggle('is-selected', on);
    const kind = el.getAttribute('data-kind') as keyof typeof SECTION_LABEL | null;
    if (kind) el.setAttribute('data-label', SECTION_LABEL[kind] ?? kind);
  });
}

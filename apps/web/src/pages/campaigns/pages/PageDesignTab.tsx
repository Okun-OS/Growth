/**
 * Design & Branding der Seite (L10, L21): Markenprofil übernehmen, Primärfarbe (mit Kontrastprüfung),
 * Hell/Dunkel, Rundungen, Logo. Globale Tokens gelten für alle Abschnitte.
 */
import { Palette, Wand2 } from 'lucide-react';
import { Button, Field, Input, Notice, Segmented } from '../../../components/ui';
import { AssetPicker } from '../forms/AssetPicker';
import type { PageEditorApi } from './PageBuilderPage';

function contrast(hex: string) {
  const ch = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
  return Math.max(1.05 / (l + 0.05), (l + 0.05) / 0.05);
}

export function PageDesignTab({ api }: { api: PageEditorApi }) {
  const theme = api.snap.doc.theme;
  const set = (patch: Partial<typeof theme>, key?: string) =>
    api.update((s) => {
      const d = structuredClone(s.doc);
      d.theme = { ...d.theme, ...patch };
      if (!d.theme.logoAssetId) delete d.theme.logoAssetId;
      return { ...s, doc: d };
    }, key);
  const valid = /^#[0-9a-fA-F]{6}$/.test(theme.primaryColor);
  const ratio = valid ? contrast(theme.primaryColor) : null;
  const usable = api.detail.brand.logos.filter((l) => l.usable);
  return (
    <section className="card stack" style={{ gap: 14 }}>
      <div className="card__header">
        <h2 className="card__title">
          <Palette size={20} className="accent" aria-hidden /> Design & Branding
        </h2>
        <Button size="sm" icon={<Wand2 size={14} />} disabled={!api.canEdit || (!api.detail.brand.primaryColor && !usable.length)} onClick={() => set({ ...(api.detail.brand.primaryColor ? { primaryColor: api.detail.brand.primaryColor.toUpperCase() } : {}), ...(usable[0] ? { logoAssetId: usable[0].id } : {}) })}>
          Markenprofil übernehmen
        </Button>
      </div>
      {!api.detail.brand.primaryColor && !usable.length ? <Notice tone="info">Noch kein Markenprofil mit Farben/Logo hinterlegt (Profilmenü → Unternehmensprofil). Du kannst die Werte hier direkt festlegen.</Notice> : null}
      <div className="field">
        <span className="field__label">Darstellung</span>
        <Segmented label="Darstellung" value={theme.background} options={[{ value: 'light', label: 'Hell' }, { value: 'dark', label: 'Dunkel' }]} onChange={(v) => api.canEdit && set({ background: v })} />
      </div>
      <Field label="Primärfarbe (Buttons, Hervorhebungen)" hint={ratio ? `Kontrast der Button-Schrift: ${ratio.toFixed(1)} : 1 ${ratio >= 4.5 ? '(gut lesbar)' : '(zu gering – andere Farbe wählen)'}` : 'Format #RRGGBB'} error={valid ? null : 'Bitte eine Farbe im Format #RRGGBB angeben.'}>
        {(p) => (
          <div className="row" style={{ gap: 8 }}>
            <input type="color" aria-label="Farbwähler" value={valid ? theme.primaryColor : '#FF7900'} disabled={!api.canEdit} onChange={(e) => set({ primaryColor: e.target.value.toUpperCase() }, 'color')} style={{ width: 52, height: 44, border: 0, background: 'none', padding: 0 }} />
            <Input {...p} value={theme.primaryColor} maxLength={7} disabled={!api.canEdit} onChange={(e) => set({ primaryColor: e.target.value.trim() }, 'color')} style={{ maxWidth: 140 }} />
          </div>
        )}
      </Field>
      <Field label={`Rundungen (${theme.radius} px)`}>
        {(p) => <input {...p} type="range" min={0} max={28} step={2} value={theme.radius} disabled={!api.canEdit} onChange={(e) => set({ radius: Number(e.target.value) }, 'radius')} style={{ maxWidth: 320 }} />}
      </Field>
      <AssetPicker label="Logo (Kopfzeile)" value={theme.logoAssetId ?? null} campaignId={api.detail.page.campaignId} purpose="brand" suggestions={usable.map((l, i) => ({ id: l.id, label: `Logo ${i + 1} aus dem Markenprofil` }))} disabled={!api.canEdit} onChange={(id) => set({ logoAssetId: id ?? undefined })} />
      <p className="muted small">Schrift: Inter bzw. Systemschrift (schnell, ohne externe Schriftquellen). Abstände und Raster sind für Lesbarkeit und mobile Darstellung abgestimmt.</p>
    </section>
  );
}

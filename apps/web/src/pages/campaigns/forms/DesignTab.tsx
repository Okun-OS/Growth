/**
 * Design & Branding (F13, F25): Theme, Primärfarbe, Logo, Hintergrund – Brand übernehmen. Eigene Webformulare
 * sind vollständig responsive; Textfarbe auf der Primärfarbe wird automatisch kontraststark gewählt.
 */
import { useQuery } from '@tanstack/react-query';
import { Palette, Wand2 } from 'lucide-react';
import { apiGet } from '../../../app/api';
import { Button, Field, Input, Notice, Segmented } from '../../../components/ui';
import type { EditorApi } from './FormBuilderPage';
import { AssetPicker } from './AssetPicker';

interface Brand {
  colors: { name: string; hex: string; role: string }[];
  logoAssetIds: string[];
}

function contrast(hex: string) {
  const ch = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
  return Math.max(1.05 / (l + 0.05), (l + 0.05) / 0.05);
}

export function DesignTab({ api }: { api: EditorApi }) {
  const { def } = api;
  const brand = useQuery({ queryKey: ['brand'], queryFn: () => apiGet<Brand | null>('/api/brand') });
  const set = (patch: Partial<typeof def.design>, key?: string) => {
    const next = structuredClone(def);
    next.design = { ...next.design, ...patch };
    for (const k of ['logoAssetId', 'backgroundAssetId'] as const) if (!next.design[k]) delete next.design[k];
    api.commit(next, key);
  };
  const validHex = /^#[0-9a-fA-F]{6}$/.test(def.design.primaryColor);
  const ratio = validHex ? contrast(def.design.primaryColor) : null;
  const brandPrimary = brand.data?.colors.find((c) => c.role === 'primary')?.hex;
  const usableLogos = api.detail.brandLogos.filter((l) => l.usable);
  const logoSuggestions = usableLogos.map((l, i) => ({ id: l.id, label: `Logo ${i + 1} aus dem Markenprofil` }));
  const svgOnly = api.detail.brandLogos.length > 0 && usableLogos.length === 0;

  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="card">
        <div className="card__header">
          <h2 className="card__title">
            <Palette size={20} className="accent" aria-hidden /> Design & Branding
          </h2>
          <Button
            size="sm"
            icon={<Wand2 size={14} />}
            disabled={!api.canEdit || !brand.data}
            onClick={() => set({ ...(brandPrimary ? { primaryColor: brandPrimary.toUpperCase() } : {}), ...(usableLogos[0] ? { logoAssetId: usableLogos[0].id } : {}) })}
          >
            Brand übernehmen
          </Button>
        </div>
        {!brand.data && !brand.isLoading ? <Notice tone="info">Noch kein Markenprofil hinterlegt (Profilmenü → Unternehmensprofil → Marke). Du kannst Farben und Logo auch direkt hier festlegen.</Notice> : null}
        <div className="stack" style={{ gap: 14, marginTop: 8 }}>
          <div className="field">
            <span className="field__label">Darstellung</span>
            <Segmented label="Darstellung" value={def.design.theme} options={[{ value: 'light', label: 'Hell' }, { value: 'dark', label: 'Dunkel' }]} onChange={(v) => api.canEdit && set({ theme: v })} />
          </div>
          <Field label="Primärfarbe (Buttons, Auswahl, Fortschritt)" hint={ratio ? `Kontrast der Button-Schrift: ${ratio.toFixed(1)} : 1 ${ratio >= 4.5 ? '(gut lesbar)' : '(zu gering – bitte dunklere oder hellere Farbe wählen)'}` : 'Format: #RRGGBB'} error={validHex ? null : 'Bitte eine Farbe im Format #RRGGBB angeben.'}>
            {(p) => (
              <div className="row" style={{ gap: 8 }}>
                <input type="color" aria-label="Farbwähler" value={validHex ? def.design.primaryColor : '#FF7900'} disabled={!api.canEdit} onChange={(e) => set({ primaryColor: e.target.value.toUpperCase() }, 'color')} style={{ width: 52, height: 44, border: 0, background: 'none', padding: 0 }} />
                <Input {...p} value={def.design.primaryColor} maxLength={7} disabled={!api.canEdit} onChange={(e) => set({ primaryColor: e.target.value.trim() }, 'color')} style={{ maxWidth: 140 }} />
              </div>
            )}
          </Field>
          <div className="grid grid--2" style={{ gap: 16 }}>
            <AssetPicker label="Logo" value={def.design.logoAssetId ?? null} campaignId={api.campaignId} purpose="brand" suggestions={logoSuggestions} disabled={!api.canEdit} onChange={(id) => set({ logoAssetId: id ?? undefined })} />
            <AssetPicker label="Hintergrundbild (optional)" value={def.design.backgroundAssetId ?? null} campaignId={api.campaignId} disabled={!api.canEdit} onChange={(id) => set({ backgroundAssetId: id ?? undefined })} />
          </div>
          {svgOnly ? <Notice tone="info">Dein Markenprofil enthält nur SVG-Logos. Für Formulare bitte das Logo zusätzlich als PNG hochladen.</Notice> : null}
          <p className="muted small">Schrift: Inter bzw. Systemschrift des Geräts (schnell, ohne externe Schriftquellen). Bilder nur als PNG, JPG oder WebP; SVG-Logos werden aus Sicherheitsgründen nicht im öffentlichen Formular verwendet.</p>
        </div>
      </section>
    </div>
  );
}

/**
 * Bildauswahl für Formulare: Upload (PNG/JPG/WebP) oder Vorschlag (z. B. Logos aus dem Markenprofil).
 * SVG wird in öffentlichen Formularen nicht ausgeliefert und daher nicht angeboten.
 */
import { useId, useRef, useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { apiUpload, errorMessage } from '../../../app/api';
import { Button, useToast } from '../../../components/ui';

export function AssetPicker({
  label,
  value,
  onChange,
  campaignId,
  suggestions = [],
  purpose = 'background',
  disabled,
  compact,
}: {
  label: string;
  value: string | null;
  onChange: (assetId: string | null) => void;
  campaignId: string;
  suggestions?: { id: string; label: string }[];
  purpose?: 'background' | 'brand';
  disabled?: boolean;
  compact?: boolean;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const upload = async (file: File) => {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      toast.push({ tone: 'error', title: 'Dateiformat nicht unterstützt', text: 'Bitte PNG, JPG oder WebP verwenden.' });
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      toast.push({ tone: 'error', title: 'Datei zu groß', text: 'Bitte ein Bild bis 8 MB wählen.' });
      return;
    }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('purpose', purpose);
      fd.append('campaignId', campaignId);
      fd.append('file', file);
      const r = await apiUpload<{ assetId: string }>('/api/assets', fd);
      onChange(r.assetId);
    } catch (err) {
      toast.push({ tone: 'error', title: 'Upload fehlgeschlagen', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`fb-asset ${compact ? 'fb-asset--compact' : ''}`}>
      <span className="field__label" id={id}>
        {label}
      </span>
      <div className="fb-asset__box">
        {value ? <img src={`/api/assets/${value}`} alt="" className="fb-asset__img" /> : <span className="fb-asset__empty">Kein Bild</span>}
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden aria-labelledby={id} onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void upload(f);
        }} />
        <Button size="sm" icon={<ImagePlus size={14} />} loading={busy} disabled={disabled} onClick={() => input.current?.click()}>
          {value ? 'Ersetzen' : 'Hochladen'}
        </Button>
        {value ? (
          <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} disabled={disabled} onClick={() => onChange(null)}>
            Entfernen
          </Button>
        ) : null}
      </div>
      {suggestions.length ? (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {suggestions.map((s) => (
            <button key={s.id} type="button" className="pick-thumb" aria-pressed={value === s.id} title={s.label} aria-label={`${s.label} verwenden`} disabled={disabled} onClick={() => onChange(s.id)}>
              <img src={`/api/assets/${s.id}`} alt="" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

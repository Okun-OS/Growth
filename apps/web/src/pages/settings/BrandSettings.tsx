/**
 * Markenidentität (O22, S37/U25): Logo, Farben, Schriften, Tonalität, Designregeln. Bestätigte Werte
 * gelten für Creative Studio, Formulare und Landingpages; Vorschläge bleiben Entwurf.
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, Plus, Trash2 } from 'lucide-react';
import { apiGet, apiUpload, errorMessage } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, Field, Input, Notice, Skeleton, Textarea } from '../../components/ui';

type Role = 'primary' | 'secondary' | 'accent' | 'background' | 'text';
interface Brand {
  colors: { name: string; hex: string; role: Role }[];
  fonts: { family: string; role: 'heading' | 'body'; licensed: boolean }[];
  logoAssetIds: string[];
  tone: string;
  rules: { id: string; text: string; binding: boolean }[];
  status: 'draft' | 'confirmed';
  version: number;
}

const ROLE_LABEL: Record<Role, string> = { primary: 'Primärfarbe', secondary: 'Sekundärfarbe', accent: 'Akzent', background: 'Hintergrund', text: 'Text' };
const EMPTY: Brand = { colors: [], fonts: [], logoAssetIds: [], tone: '', rules: [], status: 'draft', version: 0 };

export default function BrandSettings() {
  const { role } = useSession();
  const canWrite = role === 'owner' || role === 'admin';
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['brand'], queryFn: () => apiGet<Brand | null>('/api/brand') });
  const [b, setB] = useState<Brand>(EMPTY);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const save = useActionMutation('brand.update', { invalidate: [['brand'], ['onboarding']] });
  useEffect(() => {
    if (q.isSuccess) setB(q.data ?? EMPTY);
  }, [q.isSuccess, q.data]);
  if (q.isLoading) return <Skeleton height={400} />;

  const payload = (confirm: boolean) => ({ colors: b.colors, fonts: b.fonts, tone: b.tone, logoAssetIds: b.logoAssetIds, rules: b.rules.filter((r) => r.text.trim().length >= 2), confirm });

  return (
    <div className="stack" style={{ gap: 16 }}>
      <Card>
        <div className="row row--between">
          <span>
            Status: {b.status === 'confirmed' ? <Badge tone="success">Bestätigt – gilt für alle Module</Badge> : <Badge tone="warning">Entwurf</Badge>}
          </span>
          {b.version ? <span className="muted small">Version {b.version}</span> : null}
        </div>
        {!canWrite ? (
          <div style={{ marginTop: 10 }}>
            <Notice tone="info">Das globale Markenprofil pflegen Inhaber:innen und Admins.</Notice>
          </div>
        ) : null}
      </Card>

      <Card>
        <h2 className="card__title">Logos</h2>
        <div className="row" style={{ flexWrap: 'wrap', gap: 12, marginTop: 10 }}>
          {b.logoAssetIds.map((id) => (
            <div key={id} className="logo-tile">
              <img src={`/api/assets/${id}`} alt="Logo" />
              {canWrite ? (
                <button type="button" className="icon-btn" aria-label="Logo entfernen" onClick={() => setB({ ...b, logoAssetIds: b.logoAssetIds.filter((x) => x !== id) })}>
                  <Trash2 size={14} />
                </button>
              ) : null}
            </div>
          ))}
          {canWrite && b.logoAssetIds.length < 6 ? (
            <label className="dropzone" style={{ minHeight: 110, width: 160 }}>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  setUploading(true);
                  setUploadError(null);
                  try {
                    const form = new FormData();
                    form.append('purpose', 'brand');
                    form.append('file', f);
                    const r = await apiUpload<{ assetId: string }>('/api/assets', form);
                    setB((prev) => ({ ...prev, logoAssetIds: [...prev.logoAssetIds, r.assetId] }));
                    void qc.invalidateQueries({ queryKey: ['assets'] });
                  } catch (err) {
                    setUploadError(errorMessage(err));
                  } finally {
                    setUploading(false);
                  }
                }}
              />
              <span>
                <ImagePlus size={20} aria-hidden /> {uploading ? 'Lädt hoch …' : 'Logo hochladen (PNG, JPG, WebP)'}
              </span>
            </label>
          ) : null}
        </div>
        {uploadError ? <Notice tone="error">{uploadError}</Notice> : null}
        <p className="muted small" style={{ marginTop: 8 }}>
          SVG-Dateien werden aus Sicherheitsgründen nicht angenommen. Originale bleiben unverändert erhalten.
        </p>
      </Card>

      <Card>
        <h2 className="card__title">Farben</h2>
        <div className="stack" style={{ gap: 8, marginTop: 10 }}>
          {b.colors.map((c, i) => (
            <div key={i} className="row" style={{ flexWrap: 'wrap' }}>
              <input type="color" aria-label={`Farbe ${c.name || i + 1}`} value={/^#[0-9a-f]{6}$/i.test(c.hex) ? c.hex : '#000000'} disabled={!canWrite} onChange={(e) => setB({ ...b, colors: b.colors.map((x, j) => (j === i ? { ...x, hex: e.target.value } : x)) })} />
              <Input aria-label="Hex-Wert" value={c.hex} maxLength={7} style={{ width: 110 }} readOnly={!canWrite} onChange={(e) => setB({ ...b, colors: b.colors.map((x, j) => (j === i ? { ...x, hex: e.target.value } : x)) })} />
              <Input aria-label="Name" placeholder="Name" value={c.name} maxLength={60} style={{ width: 180 }} readOnly={!canWrite} onChange={(e) => setB({ ...b, colors: b.colors.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
              <select aria-label="Verwendung" className="select select--auto" value={c.role} disabled={!canWrite} onChange={(e) => setB({ ...b, colors: b.colors.map((x, j) => (j === i ? { ...x, role: e.target.value as Role } : x)) })}>
                {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
              {canWrite ? (
                <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setB({ ...b, colors: b.colors.filter((_, j) => j !== i) })}>
                  Entfernen
                </Button>
              ) : null}
            </div>
          ))}
          {canWrite && b.colors.length < 12 ? (
            <div>
              <Button size="sm" icon={<Plus size={14} />} onClick={() => setB({ ...b, colors: [...b.colors, { name: '', hex: '#ff7900', role: b.colors.length ? 'secondary' : 'primary' }] })}>
                Farbe hinzufügen
              </Button>
            </div>
          ) : null}
        </div>
      </Card>

      <Card>
        <h2 className="card__title">Schriften & Tonalität</h2>
        <div className="grid grid--2" style={{ marginTop: 10 }}>
          {(['heading', 'body'] as const).map((r) => {
            const f = b.fonts.find((x) => x.role === r);
            return (
              <Field key={r} label={r === 'heading' ? 'Überschriften-Schrift' : 'Fließtext-Schrift'} hint="Nur Schriften mit gültiger Lizenz für Web und Werbung.">
                {(p) => (
                  <Input
                    {...p}
                    value={f?.family ?? ''}
                    readOnly={!canWrite}
                    maxLength={80}
                    onChange={(e) => {
                      const rest = b.fonts.filter((x) => x.role !== r);
                      setB({ ...b, fonts: e.target.value ? [...rest, { family: e.target.value, role: r, licensed: f?.licensed ?? false }] : rest });
                    }}
                  />
                )}
              </Field>
            );
          })}
        </div>
        <div style={{ marginTop: 12 }}>
          <Field label="Tonalität" hint="z. B. „Klar, kompetent, per Du, keine Superlative“">
            {(p) => <Textarea {...p} rows={3} maxLength={2000} readOnly={!canWrite} value={b.tone} onChange={(e) => setB({ ...b, tone: e.target.value })} />}
          </Field>
        </div>
      </Card>

      <Card>
        <h2 className="card__title">Designregeln</h2>
        <div className="stack" style={{ gap: 8, marginTop: 10 }}>
          {b.rules.map((r, i) => (
            <div key={r.id || i} className="row" style={{ flexWrap: 'wrap' }}>
              <Input aria-label="Regel" value={r.text} maxLength={300} readOnly={!canWrite} style={{ flex: '1 1 300px' }} onChange={(e) => setB({ ...b, rules: b.rules.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
              <label className="check">
                <input type="checkbox" checked={r.binding} disabled={!canWrite} onChange={(e) => setB({ ...b, rules: b.rules.map((x, j) => (j === i ? { ...x, binding: e.target.checked } : x)) })} />
                <span>Verbindlich</span>
              </label>
              {canWrite ? (
                <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setB({ ...b, rules: b.rules.filter((_, j) => j !== i) })}>
                  Entfernen
                </Button>
              ) : null}
            </div>
          ))}
          {canWrite ? (
            <div>
              <Button size="sm" icon={<Plus size={14} />} onClick={() => setB({ ...b, rules: [...b.rules, { id: '', text: '', binding: false }] })}>
                Regel hinzufügen
              </Button>
            </div>
          ) : null}
        </div>
      </Card>

      {canWrite ? (
        <div className="row save-bar">
          <Button loading={save.isPending} onClick={() => save.mutate(payload(false))}>
            Als Entwurf speichern
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate(payload(true))}>
            Speichern und bestätigen
          </Button>
        </div>
      ) : null}
    </div>
  );
}

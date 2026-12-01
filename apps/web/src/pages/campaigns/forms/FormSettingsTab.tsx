/**
 * Einstellungen (F14, F29–F31): Name, Sprache, Zuständigkeit, Datenschutz/Einwilligungen, Veröffentlichung,
 * Einbettung, Testeinreichung, Nutzung als Anzeigenziel und Versionen.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, ExternalLink, History, Link2, Target } from 'lucide-react';
import { DEFAULT_AD_CONSENT_TEXT, formatDateTimeDe, type Platform } from '@okun/shared';
import { apiGet } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { Badge, Button, Field, Input, Notice, Select, Textarea, Toggle, useToast } from '../../../components/ui';
import type { EditorApi } from './FormBuilderPage';

const PLATFORM_NAME: Record<Platform, string> = { meta: 'Meta', google: 'Google' };

export function FormSettingsTab({ api }: { api: EditorApi }) {
  const { def, detail } = api;
  const toast = useToast();
  const team = useQuery({ queryKey: ['team'], queryFn: () => apiGet<{ userId: string; displayName: string | null; email: string; status: string }[]>('/api/team') });
  const setSettings = (patch: Partial<typeof def.settings>, key?: string) => {
    const next = structuredClone(def);
    next.settings = { ...next.settings, ...patch };
    if (!next.settings.ownerUserId) delete next.settings.ownerUserId;
    api.commit(next, key);
  };
  const inv = { invalidate: [['form', detail.form.id], ['campaign', api.campaignId], ['publishing', api.campaignId]] };
  const restore = useActionMutation('form.restoreVersion', { ...inv, onSuccess: () => api.reload() });
  const useAsTarget = useActionMutation('form.useAsDestination', inv);
  const [targets, setTargets] = useState<Platform[]>(detail.campaign?.platforms.filter((p) => !detail.usedBy.includes(p)) ?? []);
  const live = detail.live;
  const testUrl = live ? `${live.url}?okun_test=${encodeURIComponent(detail.testToken)}` : null;
  const embedId = `okun-form-${detail.form.id.slice(0, 8)}`;
  const embed = live
    ? `<iframe id="${embedId}" src="${live.url}?embed=1" title="${api.name.replace(/"/g, '&quot;')}" style="width:100%;border:0;min-height:640px" loading="lazy"></iframe>\n<script>window.addEventListener("message",function(e){if(e.origin!=="${new URL(live.url).origin}"||!e.data||e.data.type!=="okun-form:height"||e.data.formId!=="${detail.form.id}")return;document.getElementById("${embedId}").style.height=e.data.height+"px";});</script>`
    : '';
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.push({ tone: 'success', title: `${what} kopiert` });
    } catch {
      toast.push({ tone: 'error', title: 'Kopieren nicht möglich', text: 'Bitte manuell markieren und kopieren.' });
    }
  };

  return (
    <div className="grid grid--2 fb-settings" style={{ gap: 16, alignItems: 'start' }}>
      <section className="card stack" style={{ gap: 12 }}>
        <h2 className="card__title">Allgemein</h2>
        <Field label="Name (intern)">{(p) => <Input {...p} value={api.name} maxLength={120} disabled={!api.canEdit} onChange={(e) => api.update({ name: e.target.value }, 'name')} />}</Field>
        <Field label="Sprache" hint="Weitere Sprachen folgen; Texte des Formulars bestimmst du selbst.">
          {(p) => (
            <Select {...p} value={def.settings.language} disabled>
              <option value="de">Deutsch</option>
            </Select>
          )}
        </Field>
        <Field label="Zuständig für eingehende Leads" hint="Benachrichtigungen und Zuweisung im Lead Center.">
          {(p) => (
            <Select {...p} value={def.settings.ownerUserId ?? ''} disabled={!api.canEdit} onChange={(e) => setSettings({ ownerUserId: e.target.value || undefined })}>
              <option value="">Keine feste Zuständigkeit</option>
              {(team.data ?? []).filter((m) => m.status === 'active').map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName || m.email}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </section>

      <section className="card stack" style={{ gap: 12 }}>
        <h2 className="card__title">Datenschutz & Einwilligungen</h2>
        <Field label="Datenschutz-URL (https, Pflicht)" error={def.settings.privacyUrl && !/^https:\/\/[^\s/]+\.[^\s]+/.test(def.settings.privacyUrl) ? 'Bitte eine vollständige https-Adresse angeben.' : null}>
          {(p) => <Input {...p} type="url" placeholder="https://www.deine-website.de/datenschutz" value={def.settings.privacyUrl} maxLength={500} disabled={!api.canEdit} onChange={(e) => setSettings({ privacyUrl: e.target.value.trim() }, 'privacy')} />}
        </Field>
        <Field label="Hinweis zur Datenverarbeitung (Pflicht-Häkchen im Kontaktschritt)">{(p) => <Textarea {...p} rows={3} value={def.settings.consentText} maxLength={600} disabled={!api.canEdit} onChange={(e) => setSettings({ consentText: e.target.value }, 'consent')} />}</Field>
        <label className="row" style={{ gap: 10 }}>
          <Toggle checked={def.settings.whatsappOptInEnabled} label="WhatsApp-Opt-in anbieten" disabled={!api.canEdit} onChange={(v) => setSettings({ whatsappOptInEnabled: v })} />
          <span>Separates, freiwilliges WhatsApp-Opt-in anbieten (Voraussetzung für den KI-WhatsApp-Setter)</span>
        </label>
        {def.settings.whatsappOptInEnabled ? (
          <Field label="Text des WhatsApp-Opt-ins">{(p) => <Textarea {...p} rows={2} value={def.settings.whatsappOptInText} maxLength={400} disabled={!api.canEdit} onChange={(e) => setSettings({ whatsappOptInText: e.target.value }, 'wa')} />}</Field>
        ) : null}
        <label className="row" style={{ gap: 10 }}>
          <Toggle
            checked={Boolean(def.settings.adConsentEnabled)}
            label="Werbe-Einwilligung anbieten"
            disabled={!api.canEdit}
            onChange={(v) => setSettings({ adConsentEnabled: v, ...(v && !def.settings.adConsentText ? { adConsentText: DEFAULT_AD_CONSENT_TEXT } : {}) })}
          />
          <span>Separate, freiwillige Werbe-Einwilligung anbieten (Voraussetzung für Kundenlisten bei Meta)</span>
        </label>
        {def.settings.adConsentEnabled ? (
          <Field label="Text der Werbe-Einwilligung" hint="Vorschlag von OKUN – bitte rechtlich prüfen. Nicht vorausgewählt, keine Voraussetzung für die Anfrage.">
            {(p) => <Textarea {...p} rows={3} value={def.settings.adConsentText ?? ''} maxLength={600} disabled={!api.canEdit} onChange={(e) => setSettings({ adConsentText: e.target.value }, 'ads')} />}
          </Field>
        ) : null}
        <p className="muted small">Gespeichert werden je Eintragung: Formularversion, Zeitpunkt und Text der Einwilligung. Keine Fragen zu Gesundheit, Religion, Herkunft oder anderen besonders schützenswerten Daten.</p>
      </section>

      <section className="card stack" style={{ gap: 12 }}>
        <h2 className="card__title">
          <Link2 size={18} className="accent" aria-hidden /> Veröffentlichung & Einbettung
        </h2>
        {live ? (
          <>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Badge tone="success" dot>
                Live · Version {detail.form.latestVersionNo}
              </Badge>
              <span className="muted small">seit {formatDateTimeDe(live.since)}</span>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <Input readOnly value={live.url} aria-label="Öffentliche Adresse" onFocus={(e) => e.target.select()} />
              <Button size="sm" icon={<Copy size={14} />} onClick={() => void copy(live.url, 'Adresse')}>
                Kopieren
              </Button>
            </div>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <a className="btn btn--outline btn--sm" href={live.url} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={14} aria-hidden /> Live ansehen
              </a>
              <a className="btn btn--outline btn--sm" href={testUrl!} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={14} aria-hidden /> Testeinreichung öffnen
              </a>
            </div>
            <p className="muted small">Testeinreichungen erscheinen als Testlead im Lead Center und werden nie abgerechnet.</p>
            <Field label="Einbettungscode für deine Website">
              {(p) => <Textarea {...p} readOnly rows={4} value={embed} onFocus={(e) => e.target.select()} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }} />}
            </Field>
            <div>
              <Button size="sm" icon={<Copy size={14} />} onClick={() => void copy(embed, 'Einbettungscode')}>
                Code kopieren
              </Button>
            </div>
          </>
        ) : (
          <Notice tone="info">Noch nicht veröffentlicht. Nach der Veröffentlichung erhältst du hier die öffentliche Adresse, einen Testlink und den Einbettungscode.</Notice>
        )}
      </section>

      <section className="card stack" style={{ gap: 12 }}>
        <h2 className="card__title">
          <Target size={18} className="accent" aria-hidden /> Als Anzeigenziel verwenden
        </h2>
        {detail.usedBy.length ? <p>Aktuell Ziel für: {detail.usedBy.map((p) => PLATFORM_NAME[p]).join(', ')}</p> : <p className="muted">Noch keiner Plattform als Conversion-Ziel zugeordnet.</p>}
        {detail.campaign?.platforms.length ? (
          <>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              {detail.campaign.platforms.map((p) => (
                <label key={p} className="row" style={{ gap: 6 }}>
                  <input type="checkbox" checked={targets.includes(p)} onChange={(e) => setTargets((t) => (e.target.checked ? [...t, p] : t.filter((x) => x !== p)))} /> {PLATFORM_NAME[p]}
                </label>
              ))}
            </div>
            <div>
              <Button size="sm" variant="outline" disabled={!api.canEdit || !live || !targets.length} loading={useAsTarget.isPending} onClick={() => useAsTarget.mutate({ formId: detail.form.id, platforms: targets })}>
                Für Anzeigen verwenden
              </Button>
            </div>
            <p className="muted small">Setzt den Conversion-Weg und die Ziel-URL der Anzeigen dieser Plattformen. Bereits veröffentlichte Anzeigen werden erst nach deiner Freigabe im Anzeigenmanager umgestellt.</p>
          </>
        ) : (
          <p className="muted small">Wähle zuerst Plattformen für die Kampagne aus.</p>
        )}
      </section>

      <section className="card stack" style={{ gap: 10, gridColumn: '1 / -1' }}>
        <h2 className="card__title">
          <History size={18} className="accent" aria-hidden /> Versionen
        </h2>
        {detail.versions.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Veröffentlicht</th>
                  <th>Hinweis</th>
                  <th aria-label="Aktion" />
                </tr>
              </thead>
              <tbody>
                {detail.versions.map((v) => (
                  <tr key={v.id}>
                    <td>
                      {v.versionNo} {live?.versionId === v.id ? <Badge tone="success">live</Badge> : null}
                    </td>
                    <td>{formatDateTimeDe(v.createdAt)}</td>
                    <td className="muted small">{v.note}</td>
                    <td>
                      <Button size="sm" variant="ghost" disabled={!api.canEdit} loading={restore.isPending} onClick={() => {
                        if (window.confirm(`Version ${v.versionNo} in den Entwurf übernehmen? Der aktuelle Entwurf wird ersetzt (die Live-Version bleibt unverändert).`)) void api.flush().then(() => restore.mutate({ formId: detail.form.id, versionId: v.id }));
                      }}>
                        In Entwurf übernehmen
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">Noch keine veröffentlichte Version. Jede Veröffentlichung erzeugt eine neue Version; Leads behalten ihre Version.</p>
        )}
      </section>
    </div>
  );
}

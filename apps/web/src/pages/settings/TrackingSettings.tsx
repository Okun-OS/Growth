/**
 * Tracking & Einwilligung (L04, L33, I22, API02): Meta-Pixel mit Conversions API und Google-Tag für OKUN-Landingpages
 * und -Formulare. Besucher sehen einen Einwilligungsbanner; ohne Einwilligung wird nichts geladen oder übertragen.
 * Der Conversions-API-Schlüssel ist nur schreibbar (verschlüsselt gespeichert, nie wieder angezeigt).
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDateTimeDe, roleHas } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, CardHeader, ErrorState, Field, Input, Notice, Skeleton, Toggle } from '../../components/ui';

interface TrackingView {
  enabled: boolean;
  metaPixelId: string | null;
  hasCapiToken: boolean;
  metaTestEventCode: string | null;
  googleTagId: string | null;
  googleAdsSendTo: string | null;
  consentVersion: number;
  lastCapiAt: string | null;
  lastCapiError: { message: string; at: string } | null;
  updatedAt: string | null;
}

interface CustomerListsView {
  eligibleContacts: number;
  lists: { id: string; platform: 'meta' | 'google'; mode: 'live' | 'sandbox'; name: string; status: 'active' | 'error' | 'disabled'; excludeFromAds: boolean; memberCount: number; lastSyncAt: string | null; lastError: { message: string; at: string } | null; hasAudience: boolean }[];
}

/** Kundenlisten (Retargeting Stufe 3): nur Leads mit ausdrücklicher Werbe-Einwilligung, gehasht übertragen */
function CustomerListsCard({ canEdit }: { canEdit: boolean }) {
  const q = useQuery({ queryKey: ['customer-lists'], queryFn: () => apiGet<CustomerListsView>('/api/customer-lists') });
  const inv = { invalidate: [['customer-lists']] };
  const enable = useActionMutation('customerList.enable', inv);
  const update = useActionMutation('customerList.update', inv);
  const sync = useActionMutation('customerList.syncNow', inv);
  const drop = useActionMutation('customerList.disable', inv);
  if (q.isLoading) return <Skeleton height={160} />;
  if (q.isError || !q.data) return <ErrorState message="Die Kundenlisten konnten nicht geladen werden." onRetry={() => q.refetch()} />;
  const meta = q.data.lists.find((l) => l.platform === 'meta' && l.status !== 'disabled');
  return (
    <Card>
      <CardHeader title="Kundenlisten (nur mit Werbe-Einwilligung)" subtitle="Leads, die im Formular ausdrücklich in Werbung eingewilligt haben, als Liste bei Meta – z. B. um sie von Neukunden-Anzeigen auszunehmen." />
      <div className="stack" style={{ gap: 12, marginTop: 8 }}>
        <Notice tone="info">
          Übertragen werden nur gehashte E-Mail-Adressen und Telefonnummern von Leads mit Werbe-Einwilligung (im Formular unter Einstellungen → „Werbe-Einwilligung anbieten“). Widerrufe und Löschungen entfernen die Person beim nächsten Abgleich (stündlich). Aktuell erfüllen {q.data.eligibleContacts} Kontakt(e) die Voraussetzungen.
        </Notice>
        {meta ? (
          <div className="card" style={{ background: 'var(--surface-2)' }}>
            <div className="row row--between" style={{ flexWrap: 'wrap', gap: 8 }}>
              <strong>Meta · {meta.name}</strong>
              <span className="row" style={{ gap: 6 }}>
                {meta.mode === 'sandbox' ? <Badge tone="warning">Testmodus – keine echte Übertragung</Badge> : null}
                <Badge tone={meta.status === 'active' ? 'success' : 'error'}>{meta.status === 'active' ? 'Aktiv' : 'Fehler'}</Badge>
              </span>
            </div>
            <p className="small" style={{ margin: '6px 0' }}>
              {meta.memberCount} Person(en) auf der Liste{meta.lastSyncAt ? ` · zuletzt abgeglichen ${formatDateTimeDe(meta.lastSyncAt)}` : ' · Abgleich läuft'}
            </p>
            {meta.lastError ? <p className="small muted">{meta.lastError.message}</p> : null}
            <div className="row" style={{ gap: 10, alignItems: 'center' }}>
              <Toggle label="Leads der Liste von neuen Anzeigengruppen ausschließen" checked={meta.excludeFromAds} disabled={!canEdit} onChange={(v) => update.mutate({ listId: meta.id, excludeFromAds: v })} />
              <span className="small">Leads der Liste von neuen Meta-Anzeigengruppen ausschließen</span>
            </div>
            {canEdit ? (
              <div className="row" style={{ gap: 8, marginTop: 10 }}>
                <Button size="sm" loading={sync.isPending} onClick={() => sync.mutate({})}>
                  Jetzt abgleichen
                </Button>
                <Button size="sm" variant="ghost" loading={drop.isPending} onClick={() => drop.mutate({ listId: meta.id, confirm: true })}>
                  Liste löschen
                </Button>
              </div>
            ) : null}
          </div>
        ) : canEdit ? (
          <div>
            <Button variant="primary" loading={enable.isPending} onClick={() => enable.mutate({ platform: 'meta', excludeFromAds: true })}>
              Kundenliste bei Meta einrichten
            </Button>
          </div>
        ) : null}
        <p className="small muted" style={{ margin: 0 }}>
          Google (Customer Match) folgt: Dafür braucht OKUN eine zusätzliche Google-Berechtigung (Data Manager API) und das Google-Ads-Konto muss für Kundenlisten zugelassen sein.
        </p>
      </div>
    </Card>
  );
}

export default function TrackingSettings() {
  const { role } = useSession();
  const canEdit = Boolean(role && roleHas(role, 'integration:manage'));
  const q = useQuery({ queryKey: ['tracking-settings'], queryFn: () => apiGet<TrackingView>('/api/tracking/settings') });
  const save = useActionMutation('tracking.save', { invalidate: [['tracking-settings']] });
  const [form, setForm] = useState({ enabled: false, metaPixelId: '', metaTestEventCode: '', googleTagId: '', googleAdsSendTo: '' });
  const [token, setToken] = useState('');
  useEffect(() => {
    if (q.data) setForm({ enabled: q.data.enabled, metaPixelId: q.data.metaPixelId ?? '', metaTestEventCode: q.data.metaTestEventCode ?? '', googleTagId: q.data.googleTagId ?? '', googleAdsSendTo: q.data.googleAdsSendTo ?? '' });
  }, [q.data]);
  if (q.isLoading) return <Skeleton height={320} />;
  if (q.isError || !q.data) return <ErrorState message="Die Tracking-Einstellungen konnten nicht geladen werden." onRetry={() => q.refetch()} />;
  const d = q.data;
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  const submit = (extra: { metaCapiToken?: string | null } = {}) =>
    save.mutate(
      {
        enabled: form.enabled,
        metaPixelId: form.metaPixelId.trim() || null,
        metaTestEventCode: form.metaTestEventCode.trim() || null,
        googleTagId: form.googleTagId.trim() || null,
        googleAdsSendTo: form.googleAdsSendTo.trim() || null,
        ...(token.trim() ? { metaCapiToken: token.trim() } : {}),
        ...extra,
      },
      { onSuccess: () => setToken('') },
    );

  return (
    <div className="stack" style={{ gap: 16 }}>
      <Card>
        <CardHeader
          title="Tracking auf OKUN-Seiten und -Formularen"
          subtitle="Misst Anfragen für Meta und Google und ermöglicht Retargeting von Website-Besuchern – nur mit Einwilligung der Besucher."
          actions={d.enabled ? <Badge tone="success">Aktiv</Badge> : <Badge tone="neutral">Aus</Badge>}
        />
        <div className="stack" style={{ gap: 14, marginTop: 8 }}>
          <div className="row" style={{ gap: 10, alignItems: 'center' }}>
            <Toggle label="Tracking einschalten" checked={form.enabled} disabled={!canEdit} onChange={(v) => set({ enabled: v })} />
            <span>Tracking einschalten</span>
          </div>
          <Notice tone="info">
            Besucher sehen einen Einwilligungsbanner mit gleichwertigen Buttons „Alle akzeptieren“ und „Nur notwendige“. Pixel und Google-Tag werden erst nach Zustimmung geladen; die Conversions API sendet eine Anfrage nur mit Marketing-Einwilligung – Kontaktdaten gehasht, mit derselben Ereignis-ID wie der Pixel. Ergänze deine Datenschutzerklärung um die eingesetzten Dienste: Verantwortlich für die Datenverarbeitung bist du, OKUN verarbeitet in deinem Auftrag.
          </Notice>

          <h3 style={{ fontSize: 16, margin: '6px 0 0' }}>Meta</h3>
          <div className="grid grid--2">
            <Field label="Pixel-ID (Datensatz-ID)" hint="Events Manager → Datenquellen → dein Pixel">
              {(p) => <Input {...p} inputMode="numeric" disabled={!canEdit} value={form.metaPixelId} onChange={(e) => set({ metaPixelId: e.target.value.replace(/\s/g, '') })} placeholder="z. B. 123456789012345" />}
            </Field>
            <Field label="Conversions-API-Schlüssel" hint={d.hasCapiToken ? 'Hinterlegt – zum Ersetzen neuen Schlüssel eingeben.' : 'Events Manager → Einstellungen → Conversions API → Zugriffsschlüssel generieren'}>
              {(p) => <Input {...p} type="password" autoComplete="off" disabled={!canEdit || !form.metaPixelId} value={token} onChange={(e) => setToken(e.target.value)} placeholder={d.hasCapiToken ? '••••••••••••' : 'Schlüssel einfügen'} />}
            </Field>
            <Field label="Test-Code (optional)" hint="Ereignisse erscheinen dann nur unter „Test-Ereignisse“ – nach dem Test entfernen.">
              {(p) => <Input {...p} disabled={!canEdit || !form.metaPixelId} value={form.metaTestEventCode} onChange={(e) => set({ metaTestEventCode: e.target.value.toUpperCase().trim() })} placeholder="TEST12345" />}
            </Field>
            <div className="stack" style={{ gap: 4, justifyContent: 'flex-end' }}>
              {d.hasCapiToken ? (
                <span className="small">
                  Conversions API: {d.lastCapiError ? <Badge tone="error">Fehler</Badge> : d.lastCapiAt ? <Badge tone="success">Zuletzt gesendet {formatDateTimeDe(d.lastCapiAt)}</Badge> : <Badge tone="neutral">Noch keine Anfrage gesendet</Badge>}
                </span>
              ) : null}
              {d.lastCapiError ? <span className="small muted">{d.lastCapiError.message}</span> : null}
              {d.hasCapiToken && canEdit ? (
                <Button size="sm" variant="ghost" onClick={() => submit({ metaCapiToken: null })} disabled={save.isPending}>
                  Schlüssel entfernen
                </Button>
              ) : null}
            </div>
          </div>

          <h3 style={{ fontSize: 16, margin: '6px 0 0' }}>Google</h3>
          <div className="grid grid--2">
            <Field label="Google-Tag-ID" hint="G-… (Google Analytics 4) oder AW-… (Google Ads)">
              {(p) => <Input {...p} disabled={!canEdit} value={form.googleTagId} onChange={(e) => set({ googleTagId: e.target.value.toUpperCase().trim() })} placeholder="G-ABC123DEF4 oder AW-123456789" />}
            </Field>
            <Field label="Google-Ads-Conversion für Anfragen (optional)" hint="Google Ads → Ziele → Conversion → Tag einrichten: send_to-Wert">
              {(p) => <Input {...p} disabled={!canEdit} value={form.googleAdsSendTo} onChange={(e) => set({ googleAdsSendTo: e.target.value.trim() })} placeholder="AW-123456789/AbC-D_efG" />}
            </Field>
          </div>

          <p className="small muted" style={{ margin: 0 }}>
            Gilt für alle veröffentlichten OKUN-Landingpages und -Formulare mit Datenschutz-Link. Ändern sich die eingesetzten Dienste, werden Besucher erneut gefragt (Stand {d.consentVersion}).
          </p>
          {canEdit ? (
            <div>
              <Button variant="primary" loading={save.isPending} onClick={() => submit()}>
                Tracking speichern
              </Button>
            </div>
          ) : (
            <Notice tone="info">Tracking einstellen dürfen Inhaber:innen und Admins.</Notice>
          )}
        </div>
      </Card>
      <CustomerListsCard canEdit={canEdit} />
    </div>
  );
}

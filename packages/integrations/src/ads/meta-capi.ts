/**
 * Meta Conversions API (API02): Anfrage-Ereignis („Lead“) serverseitig an den Meta-Pixel (Datensatz) senden – nur mit
 * Marketing-Einwilligung des Besuchers. Dieselbe Ereignis-ID wie im Browser-Pixel → Meta zählt das Ereignis einmal.
 *
 * - Kontaktdaten werden nach Meta-Vorgaben normalisiert und mit SHA-256 gehasht (E-Mail, Telefon, Name, Ort, PLZ, Land);
 *   IP-Adresse, Browserkennung sowie die Pixel-Cookies _fbp/_fbc gehen ungehasht mit (von Meta so vorgesehen).
 * - Der Zugriffsschlüssel stammt aus dem Events Manager des Kunden (gehört nicht zur OKUN-App) → ohne appsecret_proof.
 */
import { createHash } from 'node:crypto';
import { ExternalServiceError } from '../types.js';

export interface CapiUser {
  email?: string | null;
  phone?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  city?: string | null;
  zip?: string | null;
  country?: string | null;
  externalId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  fbp?: string | null;
  fbc?: string | null;
}

export interface CapiEvent {
  eventName: 'Lead';
  eventTime: number;
  eventId: string;
  eventSourceUrl: string | null;
  user: CapiUser;
}

const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');

/** Normalisierung laut Meta: E-Mail klein/getrimmt, Telefon nur Ziffern mit Ländervorwahl, Namen klein ohne Satzzeichen */
export function capiUserData(u: CapiUser): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const email = u.email?.trim().toLowerCase();
  if (email && email.includes('@')) out.em = [sha(email)];
  const phone = u.phone?.replace(/[^\d]/g, '').replace(/^00/, '');
  if (phone && phone.length >= 7) out.ph = [sha(phone)];
  const name = (v: string | null | undefined) => v?.normalize('NFC').trim().toLowerCase().replace(/[\s'’.,-]+/g, '') || null;
  const fn = name(u.firstName);
  if (fn) out.fn = [sha(fn)];
  const ln = name(u.lastName);
  if (ln) out.ln = [sha(ln)];
  const ct = name(u.city);
  if (ct) out.ct = [sha(ct)];
  const zp = u.zip?.trim().toLowerCase().replace(/[\s-]/g, '');
  if (zp) out.zp = [sha(zp)];
  const country = u.country?.trim().toLowerCase();
  if (country && /^[a-z]{2}$/.test(country)) out.country = [sha(country)];
  if (u.externalId) out.external_id = [sha(u.externalId)];
  if (u.ip) out.client_ip_address = u.ip;
  if (u.userAgent) out.client_user_agent = u.userAgent.slice(0, 500);
  if (u.fbp) out.fbp = u.fbp;
  if (u.fbc) out.fbc = u.fbc;
  return out;
}

export class MetaConversionsApi {
  constructor(private readonly o: { graphVersion: string; graphBase?: string; timeoutMs?: number }) {}

  async send(pixelId: string, accessToken: string, events: CapiEvent[], testEventCode?: string | null): Promise<{ eventsReceived: number; fbtraceId: string | null }> {
    if (!/^\d{5,20}$/.test(pixelId)) throw new ExternalServiceError('meta', 'capi_pixel', 'Ungültige Pixel-ID.', false);
    const url = `${(this.o.graphBase ?? 'https://graph.facebook.com').replace(/\/$/, '')}/${this.o.graphVersion}/${pixelId}/events`;
    const body = {
      data: events.map((e) => ({
        event_name: e.eventName,
        event_time: e.eventTime,
        event_id: e.eventId,
        action_source: 'website',
        ...(e.eventSourceUrl ? { event_source_url: e.eventSourceUrl } : {}),
        user_data: capiUserData(e.user),
        custom_data: { lead_event_source: 'OKUN Growth' },
      })),
      ...(testEventCode ? { test_event_code: testEventCode } : {}),
      access_token: accessToken,
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.o.timeoutMs ?? 20_000);
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
    } catch (err) {
      throw new ExternalServiceError('meta', 'network', (err as Error).name === 'AbortError' ? 'Zeitüberschreitung bei der Conversions API' : 'Conversions API nicht erreichbar', true);
    } finally {
      clearTimeout(timer);
    }
    const data = (await res.json().catch(() => ({}))) as { events_received?: number; fbtrace_id?: string; error?: { code?: number; message?: string; is_transient?: boolean } };
    if (!res.ok || data.error) {
      const code = data.error?.code;
      const retryable = res.status >= 500 || res.status === 429 || Boolean(data.error?.is_transient);
      const msg = code === 190 ? 'Der Zugriffsschlüssel der Conversions API ist ungültig oder abgelaufen – bitte im Events Manager neu erzeugen und in OKUN hinterlegen.' : `Conversions API: ${data.error?.message ?? `HTTP ${res.status}`}`;
      throw new ExternalServiceError('meta', code === 190 ? 'token_invalid' : `capi_${code ?? res.status}`, msg.slice(0, 500), retryable, false, res.status);
    }
    return { eventsReceived: data.events_received ?? 0, fbtraceId: data.fbtrace_id ?? null };
  }
}

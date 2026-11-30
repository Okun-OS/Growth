/**
 * WhatsApp Embedded Signup (Tech Provider): Code aus dem Anmeldefenster gegen den Business-Zugriffsschlüssel tauschen,
 * freigegebene WhatsApp-Business-Konten (WABA) und Rufnummern ermitteln, die App am WABA für Webhooks abonnieren und die
 * Rufnummer für die Cloud API registrieren. Die vom Browser gemeldeten Kennungen werden gegen die Freigaben des Tokens
 * geprüft (granular_scopes) – fremde Konten lassen sich nicht unterschieben.
 */
import { randomInt } from 'node:crypto';
import { ExternalServiceError } from '../types.js';
import type { MetaGraph } from '../ads/meta-graph.js';

export interface WaPhoneNumber {
  id: string;
  display: string;
  verifiedName: string;
  quality: string | null;
  status: string | null;
  nameStatus: string | null;
  wabaId: string;
}

export interface WaBusinessAccount {
  id: string;
  name: string;
  currency: string | null;
  reviewStatus: string | null;
  verification: string | null;
}

export interface WaSignupResult {
  accessToken: string;
  tokenType: string | null;
  scopes: string[];
  waba: WaBusinessAccount;
  phones: WaPhoneNumber[];
  phone: WaPhoneNumber | null;
  /** Für die Registrierung gesetzte Zwei-Schritt-PIN (verschlüsselt ablegen) */
  pin: string | null;
  warnings: string[];
}

export const WHATSAPP_REQUIRED_SCOPES = ['whatsapp_business_management', 'whatsapp_business_messaging'];

/** Sechsstellige PIN für die Zwei-Schritt-Verifizierung der Rufnummer */
export function newRegistrationPin(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export class WhatsAppSignup {
  constructor(private readonly graph: MetaGraph) {}

  /** Code aus FB.login (Embedded Signup) tauschen – ohne redirect_uri, gültig 5 Minuten */
  async exchangeCode(code: string): Promise<{ accessToken: string; tokenType: string | null }> {
    const r = await this.graph.get<{ access_token?: string; token_type?: string }>('oauth/access_token', null, {
      client_id: this.graph.o.appId,
      client_secret: this.graph.o.appSecret,
      code,
    });
    if (!r.access_token) throw new ExternalServiceError('meta', 'token_missing', 'Meta hat keinen Zugriffsschlüssel geliefert.', false);
    return { accessToken: r.access_token, tokenType: r.token_type ?? null };
  }

  /** Freigegebene WABAs laut Token (granular_scopes) */
  async grantedAccounts(token: string): Promise<{ scopes: string[]; wabaIds: string[] }> {
    const r = await this.graph.get<{ data?: { is_valid?: boolean; scopes?: string[]; granular_scopes?: { scope: string; target_ids?: string[] }[] } }>('debug_token', null, {
      input_token: token,
      access_token: `${this.graph.o.appId}|${this.graph.o.appSecret}`,
    });
    const d = r.data ?? {};
    if (!d.is_valid) throw new ExternalServiceError('meta', 'token_invalid', 'Der Zugriffsschlüssel aus der WhatsApp-Anmeldung ist ungültig.', false);
    const scopes = d.scopes ?? [];
    const missing = WHATSAPP_REQUIRED_SCOPES.filter((s) => !scopes.includes(s));
    if (missing.length) throw new ExternalServiceError('meta', 'permission', `Fehlende Berechtigungen: ${missing.join(', ')}. Bitte die WhatsApp-Anmeldung erneut durchlaufen.`, false);
    const ids = new Set<string>();
    for (const g of d.granular_scopes ?? []) if (g.scope === 'whatsapp_business_management') for (const id of g.target_ids ?? []) ids.add(id);
    return { scopes, wabaIds: [...ids] };
  }

  async account(token: string, wabaId: string): Promise<WaBusinessAccount> {
    const r = await this.graph.get<{ id: string; name?: string; currency?: string; account_review_status?: string; business_verification_status?: string }>(wabaId, token, {
      fields: 'id,name,currency,account_review_status,business_verification_status',
    });
    return { id: r.id, name: r.name || 'WhatsApp-Business-Konto', currency: r.currency ?? null, reviewStatus: r.account_review_status ?? null, verification: r.business_verification_status ?? null };
  }

  async phoneNumbers(token: string, wabaId: string): Promise<WaPhoneNumber[]> {
    const rows = await this.graph.list<{ id: string; display_phone_number?: string; verified_name?: string; quality_rating?: string; status?: string; name_status?: string }>(`${wabaId}/phone_numbers`, token, {
      fields: 'id,display_phone_number,verified_name,quality_rating,status,name_status,code_verification_status',
    });
    return rows.map((p) => ({ id: p.id, display: p.display_phone_number ?? p.id, verifiedName: p.verified_name ?? '', quality: p.quality_rating ?? null, status: p.status ?? null, nameStatus: p.name_status ?? null, wabaId }));
  }

  /** App für Webhooks (Nachrichten, Zustellstatus, Vorlagenstatus) am WABA abonnieren */
  async subscribe(token: string, wabaId: string) {
    await this.graph.post(`${wabaId}/subscribed_apps`, token);
  }

  async unsubscribe(token: string, wabaId: string) {
    await this.graph.delete(`${wabaId}/subscribed_apps`, token);
  }

  /** Rufnummer für die Cloud API registrieren (setzt die Zwei-Schritt-PIN) */
  async register(token: string, phoneNumberId: string, pin: string) {
    await this.graph.post(`${phoneNumberId}/register`, token, { messaging_product: 'whatsapp', pin });
  }

  /**
   * Gesamter Ablauf nach dem Anmeldefenster. `hint` sind die Kennungen aus dem Browser (Sitzungsinfo); sie müssen
   * zu den Freigaben des Tokens passen. Die Registrierung ist für neue Nummern nötig; schlägt sie fehl (z. B. bereits
   * mit anderer PIN registriert), bleibt die Verbindung bestehen und es gibt einen Hinweis.
   */
  async complete(code: string, hint: { wabaId?: string | null; phoneNumberId?: string | null }): Promise<WaSignupResult> {
    const { accessToken, tokenType } = await this.exchangeCode(code);
    const granted = await this.grantedAccounts(accessToken);
    if (!granted.wabaIds.length) throw new ExternalServiceError('meta', 'no_waba', 'In der Anmeldung wurde kein WhatsApp-Business-Konto freigegeben.', false);
    if (hint.wabaId && !granted.wabaIds.includes(hint.wabaId)) throw new ExternalServiceError('meta', 'waba_mismatch', 'Das gemeldete WhatsApp-Business-Konto gehört nicht zu dieser Anmeldung.', false);
    const wabaId = hint.wabaId ?? granted.wabaIds[0]!;
    const waba = await this.account(accessToken, wabaId);
    const phones = await this.phoneNumbers(accessToken, wabaId);
    if (hint.phoneNumberId && !phones.some((p) => p.id === hint.phoneNumberId)) throw new ExternalServiceError('meta', 'phone_mismatch', 'Die gemeldete Rufnummer gehört nicht zu diesem WhatsApp-Business-Konto.', false);
    const phone = phones.find((p) => p.id === hint.phoneNumberId) ?? phones[0] ?? null;
    const warnings: string[] = [];
    await this.subscribe(accessToken, wabaId);
    let pin: string | null = null;
    if (!phone) {
      warnings.push('Im WhatsApp-Business-Konto ist noch keine Rufnummer – bitte im WhatsApp Manager hinzufügen und die Verbindung erneut herstellen.');
    } else if (phone.status !== 'CONNECTED') {
      pin = newRegistrationPin();
      try {
        await this.register(accessToken, phone.id, pin);
        phone.status = 'CONNECTED';
      } catch (err) {
        pin = null;
        const msg = err instanceof ExternalServiceError ? err.message : 'unbekannter Fehler';
        warnings.push(`Die Rufnummer ${phone.display} konnte nicht für die Cloud API registriert werden (${msg}). Ist sie bereits mit einer PIN geschützt, bitte im WhatsApp Manager prüfen.`);
      }
    }
    if (waba.verification && waba.verification !== 'verified') warnings.push('Das Unternehmen ist bei Meta noch nicht verifiziert – bis dahin gelten niedrige Versandgrenzen.');
    return { accessToken, tokenType, scopes: granted.scopes, waba, phones, phone, pin, warnings };
  }
}

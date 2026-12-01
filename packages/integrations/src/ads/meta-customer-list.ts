/**
 * Kundenliste bei Meta (Custom Audience aus Kundendaten, Stufe 3 Retargeting): nur Personen mit ausdrücklicher
 * Werbe-Einwilligung. Übertragen werden ausschließlich SHA-256-Hashes von E-Mail und Telefon (Meta-Normalisierung);
 * Widerruf bzw. Löschung entfernt die Person wieder aus der Liste.
 */
import { createHash } from 'node:crypto';
import type { MetaGraph } from './meta-graph.js';

export interface CustomerListMember {
  email: string | null;
  phone: string | null;
}

const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');

/** Meta: E-Mail klein und getrimmt; Telefon nur Ziffern mit Ländervorwahl (ohne +, ohne führende 00) */
export function metaMemberHashes(email: string | null | undefined, phoneE164: string | null | undefined): CustomerListMember {
  const e = email?.trim().toLowerCase();
  const p = phoneE164?.replace(/[^\d]/g, '').replace(/^00/, '');
  return { email: e && e.includes('@') ? sha(e) : null, phone: p && p.length >= 7 ? sha(p) : null };
}

export interface CustomerListProvider {
  readonly mode: 'live' | 'sandbox';
  create(token: string | null, adAccountId: string, name: string): Promise<{ id: string }>;
  add(token: string | null, listId: string, members: CustomerListMember[]): Promise<{ received: number; invalid: number }>;
  remove(token: string | null, listId: string, members: CustomerListMember[]): Promise<{ received: number }>;
  drop(token: string | null, listId: string): Promise<void>;
}

const BATCH = 5000;

export class MetaCustomerLists implements CustomerListProvider {
  readonly mode = 'live' as const;
  constructor(private readonly graph: MetaGraph) {}

  private act(id: string) {
    return id.startsWith('act_') ? id : `act_${id}`;
  }

  async create(token: string | null, adAccountId: string, name: string) {
    const r = await this.graph.post<{ id: string }>(`${this.act(adAccountId)}/customaudiences`, token!, {
      name: name.slice(0, 200),
      description: 'Von OKUN Growth gepflegt: nur Leads mit ausdrücklicher Werbe-Einwilligung (Widerrufe werden entfernt).',
      subtype: 'CUSTOM',
      customer_file_source: 'USER_PROVIDED_ONLY',
    });
    return { id: r.id };
  }

  private payload(members: CustomerListMember[]) {
    return { schema: ['EMAIL', 'PHONE'], data: members.map((m) => [m.email ?? '', m.phone ?? '']) };
  }

  async add(token: string | null, listId: string, members: CustomerListMember[]) {
    let received = 0;
    let invalid = 0;
    for (let i = 0; i < members.length; i += BATCH) {
      const r = await this.graph.post<{ num_received?: number; num_invalid_entries?: number }>(`${listId}/users`, token!, { payload: this.payload(members.slice(i, i + BATCH)) }, { timeoutMs: 120_000 });
      received += r.num_received ?? 0;
      invalid += r.num_invalid_entries ?? 0;
    }
    return { received, invalid };
  }

  async remove(token: string | null, listId: string, members: CustomerListMember[]) {
    let received = 0;
    for (let i = 0; i < members.length; i += BATCH) {
      const r = await this.graph.delete<{ num_received?: number }>(`${listId}/users`, token!, { payload: this.payload(members.slice(i, i + BATCH)) }, { formBody: true });
      received += r.num_received ?? 0;
    }
    return { received };
  }

  async drop(token: string | null, listId: string) {
    await this.graph.delete(listId, token!);
  }
}

/** Testmodus: Liste nur im Speicher – keine Übertragung, keine echte Zielgruppe */
export class SandboxCustomerLists implements CustomerListProvider {
  readonly mode = 'sandbox' as const;
  readonly lists = new Map<string, Set<string>>();

  async create(_token: string | null, _adAccountId: string, _name: string) {
    const id = `sbx_list_${Math.random().toString(36).slice(2, 10)}`;
    this.lists.set(id, new Set());
    return { id };
  }

  async add(_token: string | null, listId: string, members: CustomerListMember[]) {
    const l = this.lists.get(listId) ?? new Set<string>();
    for (const m of members) l.add(`${m.email ?? ''}|${m.phone ?? ''}`);
    this.lists.set(listId, l);
    return { received: members.length, invalid: 0 };
  }

  async remove(_token: string | null, listId: string, members: CustomerListMember[]) {
    const l = this.lists.get(listId);
    for (const m of members) l?.delete(`${m.email ?? ''}|${m.phone ?? ''}`);
    return { received: members.length };
  }

  async drop(_token: string | null, listId: string) {
    this.lists.delete(listId);
  }
}

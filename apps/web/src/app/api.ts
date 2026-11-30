/**
 * API-Client der Web-App. Alle schreibenden Vorgänge laufen über /api/actions/:name –
 * dieselbe Schnittstelle, die Growth AI nutzt. Jeder Aufruf erhält einen Idempotenzschlüssel.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: unknown = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get reason(): string | undefined {
    const d = this.details as { reason?: string } | null;
    return d?.reason;
  }
}

export interface ActionResult<T = unknown> {
  executionId: string | null;
  action: string;
  title: string;
  replayed: boolean;
  data: T;
  summary: string;
  object?: { type: string; id: string; linkPath?: string };
  /** Einmalig angezeigte Geheimnisse (z. B. API-Schlüssel) – werden nicht gespeichert */
  ephemeral?: Record<string, string>;
}

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'unknown', err?.message ?? `Anfrage fehlgeschlagen (${res.status}).`, err?.details ?? null);
  }
  return body as T;
}

export async function apiGet<T>(path: string, params?: Record<string, string | number | boolean | null | undefined>): Promise<T> {
  const qs = params
    ? '?' +
      new URLSearchParams(
        Object.entries(params)
          .filter(([, v]) => v !== undefined && v !== null && v !== '')
          .map(([k, v]) => [k, String(v)]),
      ).toString()
    : '';
  let res: Response;
  try {
    res = await fetch(`${path}${qs === '?' ? '' : qs}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
  } catch {
    throw new ApiError(0, 'network', 'Keine Verbindung zum Server. Bitte prüfe deine Internetverbindung.');
  }
  return parse<T>(res);
}

export async function apiPost<T>(path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-OKUN-Request': '1', ...headers },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network', 'Keine Verbindung zum Server. Bitte prüfe deine Internetverbindung.');
  }
  return parse<T>(res);
}

export async function apiUpload<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'X-OKUN-Request': '1' }, body: form });
  return parse<T>(res);
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

/** Führt eine Aktion aus. Gleicher Schlüssel = garantiert keine doppelte Ausführung (z. B. Doppelklick). */
export function runAction<T = unknown>(name: string, input: unknown, idempotencyKey: string = newIdempotencyKey()): Promise<ActionResult<T>> {
  return apiPost<ActionResult<T>>(`/api/actions/${encodeURIComponent(name)}`, input, { 'Idempotency-Key': idempotencyKey });
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Unbekannter Fehler';
}

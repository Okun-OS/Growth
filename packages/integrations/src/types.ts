/** Gemeinsame Typen aller Adapter. */
export type AdapterMode = 'live' | 'sandbox';

/**
 * Fehler eines externen Dienstes. `retryable` steuert die Wiederholung im Worker;
 * `ambiguous` bedeutet: Ergebnis unklar (z. B. Timeout nach dem Senden) → vor Retry abgleichen (P31).
 */
export class ExternalServiceError extends Error {
  constructor(
    readonly provider: string,
    readonly code: string,
    message: string,
    readonly retryable: boolean,
    readonly ambiguous = false,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'ExternalServiceError';
  }
}

/** Kennzeichnung für alle Ergebnisse aus Testadaptern – darf nie als Produktiverfolg erscheinen. */
export const SANDBOX_NOTICE = 'Testmodus: simulierte Antwort ohne echte externe Übermittlung.';

export async function fetchJson<T>(
  provider: string,
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 30_000);
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    const aborted = (err as Error).name === 'AbortError';
    throw new ExternalServiceError(provider, aborted ? 'timeout' : 'network', aborted ? 'Zeitüberschreitung' : 'Netzwerkfehler', true, aborted);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const retryable = res.status === 429 || res.status >= 500;
    const msg = typeof body === 'object' && body !== null ? JSON.stringify(body).slice(0, 500) : String(body).slice(0, 500);
    throw new ExternalServiceError(provider, `http_${res.status}`, msg, retryable, false, res.status);
  }
  return body as T;
}

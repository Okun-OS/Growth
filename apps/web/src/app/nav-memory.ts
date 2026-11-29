/** Merkt sich die letzte Kampagnenliste (Suche, Filter, Sortierung) für „Alle Kampagnen“ (C01). */
export const LIST_URL_KEY = 'okun.campaigns.listUrl';

export function rememberListUrl(url: string) {
  try {
    sessionStorage.setItem(LIST_URL_KEY, url);
  } catch {
    /* Speicher nicht verfügbar – Rücksprung ohne Filter */
  }
}

export function lastListUrl(): string {
  try {
    return sessionStorage.getItem(LIST_URL_KEY) ?? '/campaigns';
  } catch {
    return '/campaigns';
  }
}

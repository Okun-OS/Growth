/**
 * Erweiterungspunkt: Module, die später geladen werden (Creatives, Formulare, Landingpages, Setter,
 * Integrationen, Publishing, Optimierung), registrieren ihre Aktionen hier, ohne zirkuläre Importe.
 */
import type { AnyAction } from './framework.js';

const providers: (() => AnyAction[])[] = [];

export function registerActionProvider(p: () => AnyAction[]) {
  providers.push(p);
}

export function extraActions(): AnyAction[] {
  return providers.flatMap((p) => p());
}

/**
 * Zentrales Aktionsregister. Jede Domäne registriert hier ihre Aktionen; UI-Routen und
 * Growth AI greifen ausschließlich über dieses Register auf Schreiboperationen zu.
 */
import { ActionRegistry } from './framework.js';

export function buildRegistry(): ActionRegistry {
  const registry = new ActionRegistry();
  return registry;
}

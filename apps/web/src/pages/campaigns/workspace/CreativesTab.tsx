/**
 * Creatives (C11) – kampagnenbezogenes Creative Studio. Wird im Modul „Creative Studio“ umgesetzt;
 * bis dahin ehrlicher Zwischenstand ohne simulierte Generierung.
 */
import { Notice } from '../../../components/ui';
import type { WorkspaceData } from './types';

export function CreativesTab({ d }: { d: WorkspaceData }) {
  return (
    <Notice tone="info" title="Creative Studio in Umsetzung">
      Das Creative Studio für „{d.campaign.name}“ (Generieren, Bearbeiten, Varianten, Freigabe) ist in diesem Entwicklungsstand noch nicht verfügbar. Es werden keine Platzhalter-Creatives als fertige Ergebnisse angezeigt.
    </Notice>
  );
}

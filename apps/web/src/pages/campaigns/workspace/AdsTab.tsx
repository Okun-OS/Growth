/**
 * Anzeigen (C12) – Anzeigenmanager und Publishing. Wird im Modul „Publishing“ umgesetzt;
 * bis dahin ehrlicher Zwischenstand: Startprüfung sichtbar, keine Veröffentlichung möglich.
 */
import { Notice } from '../../../components/ui';
import type { WorkspaceData } from './types';

export function AdsTab({ d }: { d: WorkspaceData }) {
  const blockers = d.evaluation.issues.filter((i) => i.severity === 'blocker');
  return (
    <div className="stack">
      <Notice tone="info" title="Anzeigenmanager in Umsetzung">
        Veröffentlichung, Statusabgleich und Pausieren über Meta und Google sind in diesem Entwicklungsstand noch nicht verfügbar. Es wird kein Live-Status vorgetäuscht und kein Budget ausgegeben.
      </Notice>
      {blockers.length ? (
        <Notice tone="warning" title="Startprüfung: offene Punkte">
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {blockers.map((b) => (
              <li key={b.message}>{b.message}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
    </div>
  );
}

/**
 * Kennzeichnung der gehosteten Testumgebung (APP_STAGE=staging): auf jeder Seite sichtbar, damit Testergebnisse nie
 * für echte gehalten werden (SA31).
 */
import { useQuery } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import { apiGet } from '../app/api';

export interface EnvironmentInfo {
  stage: 'development' | 'staging' | 'production';
  /** outbox = E-Mails werden nicht versendet, sondern im Postausgang abgelegt */
  emailDelivery: 'email' | 'outbox';
  /** Bei der Registrierung protokollierte Fassungen der Rechtstexte */
  legalVersions: { agb: string; datenschutz: string };
}

export function useEnvironment() {
  return useQuery({ queryKey: ['environment'], queryFn: () => apiGet<EnvironmentInfo>('/api/environment'), staleTime: Infinity, retry: false });
}

export function EnvironmentBanner() {
  const q = useEnvironment();
  if (q.data?.stage !== 'staging') return null;
  return (
    <div className="env-banner" role="status">
      <FlaskConical size={14} aria-hidden /> Testumgebung – keine echten Zahlungen, Veröffentlichungen oder Nachrichten.
    </div>
  );
}

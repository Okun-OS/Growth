/**
 * Leads der Kampagne (C13): dieselben Daten wie im globalen Lead Center, auf die Kampagnen-ID gefiltert.
 * Zeitraum = Workspace-Zeitraum (C04), Klick auf einen Diagrammtag filtert auf diesen Tag.
 */
import { FlaskConical } from 'lucide-react';
import { useActionMutation } from '../../../app/hooks';
import { Button } from '../../../components/ui';
import { LeadList } from '../../../components/leads/LeadList';
import type { WorkspaceData } from './types';

export function CampaignLeadsTab({ d }: { d: WorkspaceData }) {
  const testLead = useActionMutation('lead.createTestLead', { invalidate: [['leads'], ['campaign', d.campaign.id]] });
  return (
    <div className="stack">
      <div className="row row--between" style={{ flexWrap: 'wrap' }}>
        <p className="muted small">
          Zeitraum laut Auswahl oben ({d.period.current.from} – {d.period.current.to}). Testleads sind standardmäßig ausgeblendet.
        </p>
        <Button size="sm" icon={<FlaskConical size={16} />} loading={testLead.isPending} onClick={() => testLead.mutate({ campaignId: d.campaign.id, withWhatsappOptIn: false })}>
          Testlead erzeugen
        </Button>
      </div>
      <LeadList fixedCampaignId={d.campaign.id} defaultRange={d.period.current} />
    </div>
  );
}

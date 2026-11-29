/**
 * Leads der Kampagne (C13): dieselben Daten wie im globalen Lead Center, auf die Kampagnen-ID gefiltert.
 * Zeitraum = Workspace-Zeitraum (C04), Klick auf einen Diagrammtag filtert auf diesen Tag.
 * Testmodus: Testlead bzw. simulierter Plattform-Lead (nur bei Testveröffentlichung) – nie abrechenbar.
 */
import { FlaskConical } from 'lucide-react';
import { useActionMutation } from '../../../app/hooks';
import { Button } from '../../../components/ui';
import { LeadList } from '../../../components/leads/LeadList';
import { PLATFORM_NAME, type WorkspaceData } from './types';

export function CampaignLeadsTab({ d }: { d: WorkspaceData }) {
  const inv = { invalidate: [['leads'], ['campaign', d.campaign.id]] };
  const testLead = useActionMutation('lead.createTestLead', inv);
  const simulate = useActionMutation<{ campaignId: string; platform: 'meta' | 'google' }>('lead.simulatePlatformLead', inv);
  // Simulation nur für über Testverbindungen veröffentlichte Plattformen
  const sandboxPublished = d.platforms.filter((p) => p.mode === 'sandbox' && p.status !== 'draft');
  return (
    <div className="stack">
      <div className="row row--between" style={{ flexWrap: 'wrap', gap: 10 }}>
        <p className="muted small">
          Zeitraum laut Auswahl oben ({d.period.current.from} – {d.period.current.to}). Testleads sind standardmäßig ausgeblendet.
        </p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {sandboxPublished.map((p) => (
            <Button key={p.platform} size="sm" variant="outline" icon={<FlaskConical size={16} />} loading={simulate.isPending && simulate.variables?.platform === p.platform} onClick={() => simulate.mutate({ campaignId: d.campaign.id, platform: p.platform })} title="Testmodus: Lead über die simulierte Plattformschnittstelle (Zuordnung, CRM, Benachrichtigung) – nie abrechenbar">
              {PLATFORM_NAME[p.platform]}-Lead simulieren
            </Button>
          ))}
          <Button size="sm" icon={<FlaskConical size={16} />} loading={testLead.isPending} onClick={() => testLead.mutate({ campaignId: d.campaign.id, withWhatsappOptIn: false })}>
            Testlead erzeugen
          </Button>
        </div>
      </div>
      <LeadList fixedCampaignId={d.campaign.id} defaultRange={d.period.current} />
    </div>
  );
}

/**
 * E01 Einstieg und Moduswahl: Gemeinsam mit Growth AI oder Schritt für Schritt – beide nutzen
 * denselben persistierten Entwurf; Wechsel jederzeit möglich.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowLeft, ListChecks, Sparkles, X } from 'lucide-react';
import { runAction, errorMessage } from '../../app/api';
import { Card, Notice } from '../../components/ui';
import { startConversation } from '../ai/startConversation';

export default function CampaignCreatePage() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<'ai' | 'assistant' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = async (mode: 'ai' | 'assistant') => {
    setBusy(mode);
    setError(null);
    try {
      const res = await runAction<{ campaignId: string }>('campaign.createDraft', { creationMode: mode, name: 'Neue Kampagne' });
      if (mode === 'assistant') navigate(`/campaigns/${res.data.campaignId}/setup`, { replace: true });
      else {
        const id = await startConversation({ contextType: 'campaign_creation', contextId: res.data.campaignId, message: '' });
        navigate(`/ai/${id}`, { replace: true });
      }
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
    }
  };

  return (
    <div className="page" style={{ maxWidth: 980 }}>
      <div className="row row--between" style={{ margin: '8px 0 20px' }}>
        <button type="button" className="btn btn--ghost" onClick={() => navigate(-1)}>
          <ArrowLeft size={18} aria-hidden /> Zurück
        </button>
        <strong>Neue Kampagne</strong>
        <button type="button" className="btn btn--ghost" onClick={() => navigate('/campaigns')}>
          Schließen <X size={18} aria-hidden />
        </button>
      </div>
      <Card glow style={{ padding: 32 }}>
        <h1 style={{ fontSize: 34 }}>Dein nächstes Wachstumsprojekt.</h1>
        <p className="muted" style={{ margin: '6px 0 24px', fontSize: 16 }}>
          Wie möchtest du deine Kampagne erstellen?
        </p>
        <div className="grid grid--2">
          <button type="button" className="choice" style={{ padding: 22 }} onClick={() => void start('ai')} disabled={Boolean(busy)} aria-busy={busy === 'ai'}>
            <Sparkles size={28} color="var(--brand)" aria-hidden />
            <span>
              <span className="choice__title" style={{ fontSize: 18 }}>
                Gemeinsam mit Growth AI
              </span>
              <span className="choice__text" style={{ display: 'block' }}>
                Sprechen oder schreiben · KI arbeitet direkt im Entwurf
              </span>
            </span>
          </button>
          <button type="button" className="choice" style={{ padding: 22 }} onClick={() => void start('assistant')} disabled={Boolean(busy)} aria-busy={busy === 'assistant'}>
            <ListChecks size={28} color="var(--brand)" aria-hidden />
            <span>
              <span className="choice__title" style={{ fontSize: 18 }}>
                Schritt für Schritt
              </span>
              <span className="choice__text" style={{ display: 'block' }}>
                Geführter Assistent · KI-Unterstützung jederzeit verfügbar
              </span>
            </span>
          </button>
        </div>
        {error ? (
          <div style={{ marginTop: 16 }}>
            <Notice tone="error">{error}</Notice>
          </div>
        ) : null}
        <p className="muted small" style={{ marginTop: 20 }}>
          Es wird sofort ein Entwurf angelegt und laufend gespeichert. Veröffentlicht wird erst nach deiner ausdrücklichen Freigabe – keine Werbeausgaben ohne Freigabe.
        </p>
      </Card>
    </div>
  );
}

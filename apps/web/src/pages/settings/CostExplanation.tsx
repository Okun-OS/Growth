/**
 * Kosten verständlich erklärt (B12): Aussagen werden deterministisch aus Verträgen, Leadnachweisen und Reklamationen
 * des gewählten Monats gebildet – ohne Schätzung. „Growth AI fragen“ öffnet ein Gespräch im Abrechnungsfokus; die KI
 * erklärt, ändert aber keinen Abrechnungsstatus und reicht keine Reklamation ein.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FlaskConical, Info, MinusCircle, Sparkles } from 'lucide-react';
import { apiGet, errorMessage } from '../../app/api';
import { Button, Skeleton, useToast } from '../../components/ui';
import { startConversation } from '../ai/startConversation';

type Tone = 'info' | 'success' | 'neutral' | 'warning' | 'sandbox';

interface Explanation {
  periodKey: string;
  monthLabel: string;
  current: boolean;
  statements: { key: string; tone: Tone; text: string }[];
}

/** Grundregeln stehen klein unter den Aussagen zum Monat. */
const RULE_KEYS = ['disputes_rule', 'sales', 'ad_spend'];

const ICON: Record<Tone, React.ReactNode> = {
  info: <Info size={16} aria-hidden />,
  success: <CheckCircle2 size={16} aria-hidden />,
  neutral: <MinusCircle size={16} aria-hidden />,
  warning: <AlertTriangle size={16} aria-hidden />,
  sandbox: <FlaskConical size={16} aria-hidden />,
};

export function CostExplanation({ periodKey }: { periodKey: string }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ['billing-explanation', periodKey], queryFn: () => apiGet<Explanation>('/api/billing/explanation', { periodKey }) });
  if (q.isLoading) return <Skeleton height={120} />;
  if (!q.data) return null;
  const e = q.data;
  const main = e.statements.filter((s) => !RULE_KEYS.includes(s.key));
  const rules = e.statements.filter((s) => RULE_KEYS.includes(s.key));
  const ask = async () => {
    setBusy(true);
    try {
      const id = await startConversation({ contextType: 'billing', message: `Erkläre mir meine OKUN-Kosten für ${e.monthLabel}.`, focus: 'billing' });
      navigate(`/ai/${id}`);
    } catch (err) {
      toast.push({ tone: 'error', title: 'Growth AI wurde nicht gestartet', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="cost-explain" aria-labelledby="cost-explain-title">
      <div className="cost-explain__head">
        <h3 id="cost-explain-title" className="cost-explain__title">
          So setzen sich deine Kosten im {e.monthLabel} zusammen
        </h3>
        <Button size="sm" icon={<Sparkles size={14} />} loading={busy} onClick={() => void ask()}>
          Growth AI fragen
        </Button>
      </div>
      <ul className="cost-explain__list">
        {main.map((s) => (
          <li key={s.key} className={`cost-explain__item is-${s.tone}`}>
            {ICON[s.tone]}
            <span>{s.text}</span>
          </li>
        ))}
      </ul>
      <ul className="cost-explain__rules muted small">
        {rules.map((s) => (
          <li key={s.key}>{s.text}</li>
        ))}
      </ul>
    </section>
  );
}

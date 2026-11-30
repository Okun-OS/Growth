/** Bereitschaft des WhatsApp-Setters vor dem Versand (O28) – Onboarding und Freigabe nutzen dieselbe Liste. */
import { Link } from 'react-router';
import { CheckCircle2, Circle } from 'lucide-react';

export interface ReadinessItemView {
  key: string;
  label: string;
  done: boolean;
  required: boolean;
  detail: string;
  linkPath: string;
}

export function ReadinessList({ items, compact }: { items: ReadinessItemView[]; compact?: boolean }) {
  return (
    <ul className={`readiness-list ${compact ? 'readiness-list--compact' : ''}`}>
      {items.map((i) => (
        <li key={i.key} data-done={i.done}>
          {i.done ? <CheckCircle2 size={16} color="#22c55e" aria-hidden /> : <Circle size={16} aria-hidden className="muted" />}
          <span className="readiness-list__text">
            <span>
              {i.label}
              {i.key === 'simulation' ? <span className="muted small"> · empfohlen</span> : null}
              <span className="sr-only">{i.done ? ' – erledigt' : ' – offen'}</span>
            </span>
            <span className="muted small">{i.detail}</span>
          </span>
          {!i.done ? (
            <Link className="link-btn small" to={i.linkPath}>
              Öffnen
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

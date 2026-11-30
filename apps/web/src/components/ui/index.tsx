/**
 * UI-Komponenten auf Basis des Designsystems. Barrierearm: sichtbarer Fokus, semantische Labels,
 * Status nie nur über Farbe, Escape schließt Overlays, Fokus wird zurückgegeben.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, FlaskConical, Info, RefreshCw, X, XCircle } from 'lucide-react';
import { formatChange } from '@okun/shared';

// ---------------------------------------------------------------- Button

type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';

export function Button({
  variant = 'secondary',
  size,
  loading,
  block,
  pill,
  icon,
  children,
  className = '',
  disabled,
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: 'sm' | 'lg'; loading?: boolean; block?: boolean; pill?: boolean; icon?: ReactNode; ref?: Ref<HTMLButtonElement> }) {
  const cls = ['btn', variant !== 'secondary' ? `btn--${variant}` : '', size ? `btn--${size}` : '', block ? 'btn--block' : '', pill ? 'btn--pill' : '', className].filter(Boolean).join(' ');
  return (
    <button {...rest} type={type} className={cls} aria-busy={loading || undefined} disabled={Boolean(loading || disabled)}>
      {loading ? <span className="spinner" aria-hidden /> : icon}
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- Card

export function Card({ children, className = '', glow, accent, interactive, as = 'section', ...rest }: { children: ReactNode; className?: string; glow?: boolean; accent?: boolean; interactive?: boolean; as?: 'section' | 'div' | 'article' } & Record<string, unknown>) {
  const Tag = as;
  const cls = ['card', glow ? 'card--glow' : '', accent ? 'card--accent' : '', interactive ? 'card--interactive' : '', className].filter(Boolean).join(' ');
  return (
    <Tag className={cls} {...rest}>
      {children}
    </Tag>
  );
}

export function CardHeader({ title, icon, subtitle, actions }: { title: ReactNode; icon?: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="card__header">
      <div>
        <h2 className="card__title">
          {icon}
          {title}
        </h2>
        {subtitle ? <p className="card__subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="row">{actions}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Badges

export type Tone = 'success' | 'warning' | 'error' | 'info' | 'neutral' | 'orange';

export function Badge({ tone = 'neutral', children, dot }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={`badge badge--${tone}`}>
      {dot ? <span className="dot" aria-hidden /> : null}
      {children}
    </span>
  );
}

/** Kennzeichnet Ergebnisse aus Testadaptern (keine echte externe Übermittlung / kein echtes Sprachmodell). */
export function SandboxBadge({ label = 'Testmodus', title }: { label?: string; title?: string }) {
  return (
    <span className="sandbox-badge" title={title ?? 'Simulierter Ablauf ohne echte externe Übermittlung bzw. ohne echtes Sprachmodell.'}>
      <FlaskConical size={12} aria-hidden />
      {label}
    </span>
  );
}

export function ChangePill({ value, invert, label }: { value: number | null; invert?: boolean; label?: string }) {
  const text = formatChange(value);
  if (!text || value === null) return null;
  const good = invert ? value < 0 : value > 0;
  const neutral = Math.round(value) === 0;
  return (
    <span className={`change ${neutral ? 'change--neutral' : good ? 'change--good' : 'change--bad'}`} title={label ?? 'Veränderung zum gleich langen Vorzeitraum'}>
      <span aria-hidden>{neutral ? '→' : value > 0 ? '↗' : '↘'}</span>
      <span className="sr-only">{value > 0 ? 'gestiegen um' : value < 0 ? 'gesunken um' : 'unverändert'}</span>
      {text.replace(/^[+−±]/, (s) => (s === '±' ? '' : s))}
    </span>
  );
}

// ---------------------------------------------------------------- Formularfelder

export function Field({ label, hint, error, children, id }: { label: string; hint?: ReactNode; error?: string | null; children: (props: { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) => ReactNode; id?: string }) {
  const auto = useId();
  const fieldId = id ?? auto;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errId = error ? `${fieldId}-err` : undefined;
  return (
    <div className="field">
      <label className="field__label" htmlFor={fieldId}>
        {label}
      </label>
      {children({ id: fieldId, 'aria-invalid': error ? true : undefined, 'aria-describedby': [hintId, errId].filter(Boolean).join(' ') || undefined })}
      {hint ? (
        <span className="field__hint" id={hintId}>
          {hint}
        </span>
      ) : null}
      {error ? (
        <span className="field__error" id={errId} role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input className="input" {...props} />;
}
export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  return <textarea className={className ? `textarea ${className}` : 'textarea'} {...props} />;
}
export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className="select" {...props} />;
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="toggle" disabled={disabled} onClick={() => onChange(!checked)} />;
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className="segmented__item" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Zustände

export function Skeleton({ height = 16, width = '100%', style }: { height?: number | string; width?: number | string; style?: React.CSSProperties }) {
  return <div className="skeleton" style={{ height, width, ...style }} aria-hidden />;
}

export function EmptyState({ icon, title, text, action }: { icon?: ReactNode; title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="state">
      {icon}
      <h3>{title}</h3>
      {text ? <p>{text}</p> : null}
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="state state--error" role="alert">
      <XCircle size={28} aria-hidden />
      <h3>Das hat nicht geklappt</h3>
      <p>{message}</p>
      {onRetry ? (
        <Button size="sm" icon={<RefreshCw size={16} />} onClick={onRetry}>
          Erneut versuchen
        </Button>
      ) : null}
    </div>
  );
}

export function Notice({ tone = 'info', children, title }: { tone?: 'info' | 'warning' | 'error' | 'sandbox'; children: ReactNode; title?: string }) {
  const Icon = tone === 'warning' ? AlertTriangle : tone === 'error' ? XCircle : tone === 'sandbox' ? FlaskConical : Info;
  return (
    <div className={`notice notice--${tone}`} role={tone === 'error' ? 'alert' : 'note'}>
      <Icon size={18} aria-hidden style={{ flex: 'none', marginTop: 1 }} />
      <div>
        {title ? <strong style={{ display: 'block', marginBottom: 2 }}>{title}</strong> : null}
        {children}
      </div>
    </div>
  );
}

export function ProgressBar({ value, label, tone }: { value: number; label: string; tone?: 'success' }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className={`progress ${tone ? `progress--${tone}` : ''}`} role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <span style={{ width: `${v}%` }} />
    </div>
  );
}

// ---------------------------------------------------------------- Overlays

function useOverlay(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const focusables = () => Array.from(node?.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? []).filter((el) => !el.hasAttribute('disabled'));
    (focusables()[0] ?? node)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
      if (e.key === 'Tab' && node) {
        const list = focusables();
        if (!list.length) return;
        const first = list[0]!;
        const last = list[list.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      previous?.focus?.();
    };
  }, [open, onClose]);
  return ref;
}

export function Modal({ open, onClose, title, children, wide, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  const ref = useOverlay(open, onClose);
  const titleId = useId();
  if (!open) return null;
  return createPortal(
    <>
      <div className="backdrop" onClick={onClose} aria-hidden />
      <div ref={ref} className={`modal ${wide ? 'modal--wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="overlay-header">
          <h2 id={titleId} style={{ fontSize: 22 }}>
            {title}
          </h2>
          <button type="button" className="icon-btn" aria-label="Schließen" onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        {children}
        {footer ? <div className="row" style={{ justifyContent: 'flex-end', marginTop: 20 }}>{footer}</div> : null}
      </div>
    </>,
    document.body,
  );
}

/** Temporäres Detailpanel – kontextbezogen, ausblendbar; keine permanente Sidebar. */
export function Panel({ open, onClose, title, children, wide, subtitle }: { open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; children: ReactNode; wide?: boolean }) {
  const ref = useOverlay(open, onClose);
  const titleId = useId();
  if (!open) return null;
  return createPortal(
    <>
      <div className="backdrop" onClick={onClose} aria-hidden />
      <div ref={ref} className={`panel ${wide ? 'panel--wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="overlay-header">
          <div>
            <h2 id={titleId} style={{ fontSize: 22 }}>
              {title}
            </h2>
            {subtitle ? <p className="muted" style={{ marginTop: 4 }}>{subtitle}</p> : null}
          </div>
          <button type="button" className="icon-btn" aria-label="Schließen" onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        {children}
      </div>
    </>,
    document.body,
  );
}

/** Popover mit Klick-außerhalb/Escape-Schließen (Glocke, Profilmenü, Schnellmenüs). */
export function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, ref, toggle: () => setOpen((v) => !v) };
}

// ---------------------------------------------------------------- Toasts

interface ToastItem {
  id: number;
  tone: 'success' | 'error' | 'info';
  title: string;
  text?: string;
}

const ToastCtx = createContext<{ push(t: Omit<ToastItem, 'id'>): void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((t: Omit<ToastItem, 'id'>) => {
    const id = Date.now() + Math.random();
    setItems((list) => [...list, { ...t, id }]);
    setTimeout(() => setItems((list) => list.filter((x) => x.id !== id)), t.tone === 'error' ? 9000 : 5000);
  }, []);
  return (
    <ToastCtx.Provider value={{ push }}>
      {children}
      <div className="toast-stack" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast toast--${t.tone}`}>
            {t.tone === 'success' ? <CheckCircle2 size={20} color="#22C55E" aria-hidden /> : t.tone === 'error' ? <XCircle size={20} color="#EF4444" aria-hidden /> : <Info size={20} aria-hidden />}
            <div>
              <strong>{t.title}</strong>
              {t.text ? <p className="muted" style={{ marginTop: 2, fontSize: 13 }}>{t.text}</p> : null}
            </div>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastCtx);
  if (!ctx) throw new Error('useToast außerhalb des ToastProvider');
  return ctx;
}

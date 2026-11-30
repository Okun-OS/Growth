/**
 * Produkttour beim ersten Login: führt durch Übersicht, Kampagnen und Leads und hebt die jeweiligen Knöpfe und Bereiche
 * hervor (abgedunkelter Hintergrund, orange Umrandung, Erklärkarte). Startet einmal automatisch, ist jederzeit
 * beendbar und über das Profilmenü erneut startbar. Tastatur: Pfeile vor/zurück, Esc beendet.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import { apiPost } from '../../app/api';
import { useSession } from '../../app/session';
import { Button } from '../ui';

export interface TourStep {
  id: string;
  /** Seite, auf der der Schritt spielt (die Tour wechselt selbst dorthin) */
  route?: string;
  /** Wert des Attributs data-tour am hervorgehobenen Element; ohne Ziel erscheint die Karte mittig */
  target?: string;
  title: string;
  body: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: 'welcome',
    route: '/overview',
    title: 'Willkommen bei OKUN Growth',
    body: 'In etwa zwei Minuten zeigen wir dir die wichtigsten Bereiche und Knöpfe. Du kannst die Tour jederzeit beenden und später im Profilmenü erneut starten.',
  },
  { id: 'nav', route: '/overview', target: 'nav', title: 'Drei Bereiche – mehr braucht es nicht', body: 'Übersicht, Kampagnen und Leads. Alles Weitere erreichst du aus diesen Bereichen oder über dein Profilmenü.' },
  {
    id: 'growth-ai',
    route: '/overview',
    target: 'growth-ai',
    title: 'Growth AI',
    body: 'Schreib oder sprich in deinen Worten, was du brauchst – Growth AI bereitet Kampagnen, Texte und Analysen vor. Alles mit Kosten oder Außenwirkung gibst du immer selbst frei.',
  },
  { id: 'quick-actions', route: '/overview', target: 'quick-actions', title: 'Schnellaktionen', body: 'Die häufigsten Startpunkte mit einem Klick: neue Kampagne, Creatives erstellen, Performance verbessern, mehr Termine.' },
  { id: 'kpis', route: '/overview', target: 'kpis', title: 'Dein Wachstum', body: 'Leads, Kosten und Termine aus deinen Kampagnen – nur echte Werte aus den verbundenen Plattformen, keine Schätzungen. Ein Klick öffnet die Details.' },
  { id: 'new-campaign', route: '/campaigns', target: 'new-campaign', title: 'Neue Kampagne starten', body: 'Hier beginnt jede Kampagne: Ziel, Angebot, Zielgruppe, Budget und Plattformen. Growth AI erstellt dir daraus Strategie, Anzeigen und Leadformular.' },
  { id: 'campaign-ai', route: '/campaigns', target: 'campaign-ai', title: 'Kampagnen mit Growth AI', body: 'Bestehende Kampagnen analysieren und verbessern lassen – mit Begründung und erst nach deiner Freigabe.' },
  { id: 'lead-actions', route: '/leads', target: 'lead-actions', title: 'Leads an einem Ort', body: 'Anfragen aus Meta, Google und deinen Formularen kommen automatisch hierher. Du kannst Leads auch selbst anlegen oder importieren.' },
  { id: 'lead-sections', route: '/leads', target: 'lead-sections', title: 'Lead Center', body: 'Pipeline, Termine, WhatsApp-Setter und Auswertungen findest du über diese Bereiche.' },
  { id: 'notifications', target: 'notifications', title: 'Benachrichtigungen', body: 'Neue Leads, Freigaben und Hinweise zu deinen Werbekonten – nichts Wichtiges geht verloren.' },
  {
    id: 'profile',
    target: 'profile-menu',
    title: 'Dein Profilmenü',
    body: 'Einstellungen, Integrationen (hier verbindest du Meta und Google), Abrechnung, Team und Unternehmensprofil. Auch diese Tour startest du hier erneut.',
  },
  { id: 'finish', title: 'Bereit für den Start', body: 'Als Nächstes richtest du dein Unternehmensprofil ein und verbindest deine Werbekonten. Der Einrichtungsfortschritt zeigt dir jederzeit, was noch fehlt.' },
];

const TourContext = createContext<{ start: () => void } | null>(null);
export const useTour = () => useContext(TourContext);

/** Stellt die Tour bereit und startet sie einmal automatisch für Personen, die sie noch nicht gesehen haben */
export function TourProvider({ children }: { children: ReactNode }) {
  const { session, refresh } = useSession();
  const [index, setIndex] = useState<number | null>(null);
  const autoStarted = useRef(false);
  const navigate = useNavigate();

  useEffect(() => {
    if (session && !session.tourCompletedAt && !autoStarted.current) {
      autoStarted.current = true;
      setIndex(0);
    }
  }, [session]);

  const end = useCallback(
    async (then?: string) => {
      setIndex(null);
      try {
        await apiPost('/api/me/tour', { completed: true });
        await refresh();
      } catch {
        // Nicht gespeichert – die Tour erscheint dann beim nächsten Login erneut
      }
      if (then) navigate(then);
    },
    [navigate, refresh],
  );

  return (
    <TourContext.Provider value={{ start: () => setIndex(0) }}>
      {children}
      {index !== null ? <TourOverlay index={index} onIndex={setIndex} onEnd={end} /> : null}
    </TourContext.Provider>
  );
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

function TourOverlay({ index, onIndex, onEnd }: { index: number; onIndex: (i: number) => void; onEnd: (then?: string) => void }) {
  const step = TOUR_STEPS[index]!;
  const total = TOUR_STEPS.length;
  const navigate = useNavigate();
  const location = useLocation();
  const [rect, setRect] = useState<Rect | null>(null);
  const [ready, setReady] = useState(false);
  const primary = useRef<HTMLButtonElement>(null);
  const isLast = index === total - 1;

  // Während der Tour Platz unter dem Seiteninhalt (mobil kann so auch das letzte Element über die Karte scrollen)
  useEffect(() => {
    document.body.classList.add('tour-open');
    return () => document.body.classList.remove('tour-open');
  }, []);

  // Auf die Seite des Schritts wechseln
  useEffect(() => {
    if (step.route && location.pathname !== step.route) navigate(step.route);
  }, [step.route, location.pathname, navigate]);

  // Ziel suchen (Seiten laden asynchron), ins Bild holen und vermessen; Neuberechnung bei Größen-/Scrolländerung
  useLayoutEffect(() => {
    setReady(false);
    setRect(null);
    if (!step.target) {
      setReady(true);
      return;
    }
    let cancelled = false;
    let el: Element | null = null;
    let tries = 0;
    const measure = () => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      setRect(r.width && r.height ? { top: r.top, left: r.left, width: r.width, height: r.height } : null);
    };
    const find = () => {
      if (cancelled) return;
      if (step.route && window.location.pathname !== step.route) {
        window.setTimeout(find, 60);
        return;
      }
      el = document.querySelector(`[data-tour="${step.target}"]`);
      const r = el?.getBoundingClientRect();
      if (el && r && r.width && r.height) {
        el.scrollIntoView({ block: scrollBlock(), inline: 'nearest' });
        measure();
        setReady(true);
        return;
      }
      if (++tries > 50) {
        // Ziel nicht sichtbar (z. B. kleiner Bildschirm) → Karte mittig ohne Hervorhebung
        setReady(true);
        return;
      }
      window.setTimeout(find, 60);
    };
    find();
    const onScroll = () => measure();
    // Größenwechsel (Drehen, Fenster): Ziel erneut ins Bild holen, dann vermessen
    const onResize = () => {
      el?.scrollIntoView({ block: scrollBlock(), inline: 'nearest' });
      measure();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      cancelled = true;
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [step.id, step.target, step.route]);

  // Fokus auf die Hauptaktion; Tastatursteuerung
  useEffect(() => {
    if (ready) primary.current?.focus();
  }, [ready, index]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onEnd();
      } else if (e.key === 'ArrowRight' && !isLast) onIndex(index + 1);
      else if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, isLast, onEnd, onIndex]);

  const pad = 8;
  const spot = rect ? { top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 } : null;
  // Tatsächliche Kartenhöhe messen, damit die Karte nie aus dem Fenster ragt
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardH, setCardH] = useState(260);
  useLayoutEffect(() => {
    const h = cardRef.current?.offsetHeight;
    if (h && Math.abs(h - cardH) > 2) setCardH(h);
  });
  const card = cardPosition(spot, cardH);

  return (
    <div className="tour" role="presentation">
      {spot ? <div className="tour__spot" style={spot} aria-hidden /> : <div className="tour__dim" aria-hidden />}
      <div ref={cardRef} className={`tour__card${spot ? '' : ' tour__card--center'}`} style={card} role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body">
        <div className="tour__head">
          <span className="tour__count" aria-live="polite">
            Schritt {index + 1} von {total}
          </span>
          <button type="button" className="tour__close" aria-label="Tour beenden" onClick={() => onEnd()}>
            <X size={18} aria-hidden />
          </button>
        </div>
        <h2 id="tour-title">{step.title}</h2>
        <p id="tour-body">{step.body}</p>
        <div className="tour__progress" aria-hidden>
          {TOUR_STEPS.map((s, i) => (
            <span key={s.id} className={i <= index ? 'is-done' : ''} />
          ))}
        </div>
        <div className="tour__actions">
          {index > 0 ? (
            <Button size="sm" variant="ghost" icon={<ArrowLeft size={14} />} onClick={() => onIndex(index - 1)}>
              Zurück
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => onEnd()}>
              Tour überspringen
            </Button>
          )}
          {isLast ? (
            <div className="row" style={{ gap: 8 }}>
              <Button size="sm" variant="outline" onClick={() => onEnd()}>
                Fertig
              </Button>
              <Button ref={primary} size="sm" variant="primary" onClick={() => onEnd('/onboarding')}>
                Einrichtung starten
              </Button>
            </div>
          ) : (
            <Button ref={primary} size="sm" variant="primary" onClick={() => onIndex(index + 1)}>
              Weiter <ArrowRight size={14} aria-hidden />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Mobil liegt die Karte unten – Ziel daher oben ins Bild holen (Abstand per scroll-margin-top), sonst mittig */
function scrollBlock(): ScrollLogicalPosition {
  return typeof window !== 'undefined' && window.innerWidth < 640 ? 'start' : 'center';
}

/** Karte unter bzw. über dem hervorgehobenen Element, innerhalb des Fensters (mobil als Leiste unten) */
function cardPosition(spot: Rect | null, height: number): React.CSSProperties | undefined {
  if (!spot || typeof window === 'undefined') return undefined;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (vw < 640) return undefined; // mobil: CSS legt die Karte unten an
  const width = Math.min(380, vw - 32);
  const left = Math.max(16, Math.min(spot.left + spot.width / 2 - width / 2, vw - width - 16));
  const below = spot.top + spot.height + 14;
  if (below + height + 16 <= vh) return { top: below, left, width };
  const above = spot.top - 14 - height;
  if (above >= 16) return { top: above, left, width };
  // Weder darunter noch darüber Platz: neben das Element bzw. an den unteren Rand
  const side = spot.left + spot.width + 14;
  if (side + width + 16 <= vw) return { top: Math.max(16, Math.min(spot.top, vh - height - 16)), left: side, width };
  return { top: Math.max(16, vh - height - 16), left, width };
}

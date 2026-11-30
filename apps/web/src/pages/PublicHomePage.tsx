/**
 * Startseite für nicht angemeldete Besucher (Platzhalter). Die eigentliche Website gestaltet OKUN nach eigenen Vorgaben;
 * bis dahin nur Marke, ehrlicher Hinweis und die Wege zur Anmeldung bzw. Registrierung – keine erfundenen Werbeaussagen.
 */
import { Link } from 'react-router';
import { LogIn, UserPlus } from 'lucide-react';
import { BrandLogo } from '../components/shell/AppShell';

export default function PublicHomePage() {
  return (
    <div className="shell public-home">
      <header className="topbar public-home__bar">
        <Link to="/" className="brand" aria-label="OKUN Growth">
          <BrandLogo />
        </Link>
        <nav aria-label="Konto" className="row" style={{ gap: 8 }}>
          <Link to="/login" className="btn btn--ghost">
            Anmelden
          </Link>
          <Link to="/register" className="btn btn--primary">
            Registrieren
          </Link>
        </nav>
      </header>
      <main id="main" className="public-home__main">
        <h1>OKUN Growth</h1>
        <p className="muted">Unsere Website entsteht gerade. Hier meldest du dich an oder erstellst ein Konto für dein Unternehmen.</p>
        <div className="row public-home__cta">
          <Link to="/login" className="btn btn--primary btn--lg">
            <LogIn size={18} aria-hidden /> Anmelden
          </Link>
          <Link to="/register" className="btn btn--outline btn--lg">
            <UserPlus size={18} aria-hidden /> Konto erstellen
          </Link>
        </div>
      </main>
      <footer className="public-home__foot small muted">
        <Link to="/legal/datenschutz">Datenschutz</Link> · <Link to="/legal/agb">AGB</Link>
      </footer>
    </div>
  );
}

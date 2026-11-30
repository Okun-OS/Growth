# OKUN Growth – The AI Growth Operating System

Multi-Tenant-SaaS von OKUN Systems: Marketingplanung, Werbemittel, Veröffentlichung auf Meta und Google, Tracking, Optimierung, Leadverwaltung und KI-gestütztes Setting bis zur Terminbuchung.

- Produktunterlagen (unverändert): `OKUN_Growth_Development_Package/`
- Architektur: `docs/ARCHITEKTUR.md` · Plan: `docs/IMPLEMENTIERUNGSPLAN.md` · Status je Funktions-ID: `docs/FUNKTIONSMATRIX.md`
- Zugänge: `docs/ZUGAENGE.md` · Offene Freigaben: `docs/OFFENE_PUNKTE.md` · Rollen: `docs/ROLLENMATRIX.md`

## Lokaler Start

Voraussetzungen: Node ≥ 22.12, pnpm 10, PostgreSQL 16 (lokal, mit Superuser `postgres`).

```bash
pnpm install
pnpm db:setup          # legt Rollen okun_owner/okun_app/okun_system und DBs okun_growth, okun_growth_test, okun_growth_e2e an
cp .env.example .env   # Platzhalter durch lokale Werte ersetzen (siehe unten)
pnpm db:reset          # Migrationen + RLS/Rechte
pnpm db:seed           # Modellregister, Zeitpläne, Feature Flags
pnpm dev               # API :4000, Worker, Web :5173
```

Für eine schnelle lokale `.env` genügen: `DATABASE_URL_OWNER/APP/SYSTEM` (siehe `scripts/db-setup.sh`), `ENCRYPTION_KEYS=k1:<32 Byte Base64>`, `URL_SIGNING_SECRET`, `HASH_PEPPER`, `AUTH_PROVIDER=local`, `EMAIL_TRANSPORT=dev_outbox`, `PAYMENTS_PROVIDER=sandbox`, `STORAGE_DRIVER=local`.

Ohne externe Zugänge laufen alle Integrationen im **Testmodus** (klar gekennzeichnet): keine echten E-Mails (Ablage unter <http://localhost:5173/dev/mail>), keine Zahlungen, keine Veröffentlichungen, kein echtes Sprachmodell. Der Produktionsstart mit Entwicklungsadaptern wird verweigert.

## Tests

```bash
pnpm test         # Vitest: Unit/Integration gegen okun_growth_test (inkl. RLS-Negativtests)
pnpm typecheck    # alle Pakete
pnpm test:e2e     # Playwright: setzt okun_growth_e2e zurück, startet API :4100, Worker und Web :5174 selbst
pnpm matrix       # Funktionsmatrix neu erzeugen
```

Die E2E-Tests (`e2e/`) laufen unabhängig von einer laufenden Entwicklungsumgebung (eigene Datenbank und Ports) und
ausschließlich mit Testadaptern: Registrierung und Bestätigung über die Entwicklungs-Outbox, Kampagnenentwurf
Schritt für Schritt, veröffentlichtes OKUN-Formular mit öffentlicher Eintragung und Dublettenerkennung, Lead Center
mit Anhang, Datenauskunft und Löschung, Mandantentrennung im Browser sowie eine Mobilprüfung aller Hauptseiten auf
horizontalen Überlauf. Fehlerbilder landen unter `var/e2e-results/`.

## Hosting (Railway)

Ein Docker-Image (`Dockerfile`) enthält API, Web-App und Worker; die API liefert die gebaute Web-App mit aus.
Einrichtung der Testumgebung, Variablen, Vorbereitung vor dem Deployment und Voraussetzungen für den Livebetrieb:
[`docs/DEPLOY_RAILWAY.md`](docs/DEPLOY_RAILWAY.md).

## Struktur

```
apps/api        Fastify-API (Auth, Aktionen, Lese-Endpunkte, Webhooks, öffentliche Seiten)
apps/web        React-App (Kundenbereich, Superadmin)
apps/worker     Job-Worker (Publishing, Sync, Setter, Abrechnung, Optimierung, E-Mail)
packages/db     Drizzle-Schema, Migrationen, RLS-Setup, Seeds
packages/core   Domänenlogik, Aktionsregister, KI-Gateway, Job-Queue
packages/integrations  Adapter (OpenAI, Anthropic, Stripe, Resend, Meta/WhatsApp, Cloudflare, …) + Testadapter
packages/shared Gemeinsame Typen, Schemas, Formatierung
packages/renderer  Renderer für Landingpages/Formulare
```

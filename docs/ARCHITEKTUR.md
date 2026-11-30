# Architekturentscheidung (ADR-001) – OKUN Growth

Stand: 30.11.2026 · Status: angenommen (technische Entscheidung des Entwicklungsteams; Anbieter gemäß Masterkonzept)

## Kontext

OKUN Growth ist eine Multi-Tenant-SaaS-Plattform, die Marketingplanung, Werbemittel, Veröffentlichung auf Meta und Google, Tracking, Optimierung, Leadverwaltung und KI-gestütztes Setting bis zur Terminbuchung abdeckt (Masterkonzept V0.25, 547 Funktions-IDs). Vorgaben: Supabase (Daten/Auth/Storage), Cloudflare (Hosting/Domains), Stripe, Resend, OpenAI/Anthropic/Vertex AI, Meta/Google/WhatsApp-APIs; strenge Mandantentrennung, typisierte KI-Aktionen, keine Mock-Erfolge, dauerhafte Hintergrundprozesse.

## Entscheidungen

| Thema | Entscheidung | Begründung |
|---|---|---|
| Sprache | TypeScript (Node 22, ESM) für Backend, Worker und Web | Eine Sprache, geteilte Zod-Schemas zwischen UI, API und KI-Tool-Definitionen; offizielle SDKs aller Kernanbieter |
| Repository | pnpm-Monorepo: `apps/{api,web,worker}`, `packages/{shared,db,core,integrations,renderer}` | Klare Grenzen; ein Datenmodell und eine Aktionsschicht für alle Einstiegspunkte |
| Datenbank | PostgreSQL 16, Supabase-kompatibel; Drizzle ORM + SQL-Migrationen | Supabase = Postgres; Drizzle liefert Typsicherheit ohne Laufzeit-Magie |
| Mandantentrennung | `tenant_id` auf allen Mandantentabellen + **Row Level Security (FORCE)**; App-Rolle `okun_app` ohne BYPASSRLS; jede Operation in `withTenant()` mit `SET LOCAL app.tenant_id` | Zweite Verteidigungslinie zusätzlich zur serverseitigen Prüfung; Negativtests belegen die Trennung |
| Privilegierter Zugriff | Systemrolle `okun_system` (BYPASSRLS) nur für Auth, Webhook-Routing, Worker-Fan-out, Superadmin | Minimierte, nachvollziehbare Ausnahmen |
| Auth | API-eigene Fassade mit Server-Sitzungen (httpOnly-Cookie, Hash in DB, widerrufbar); Provider: **Supabase Auth** (Produktion), lokaler Provider (Argon2id) nur für Entwicklung/Test – Produktionsstart mit lokalem Provider wird verweigert | Kernanbieter bleibt Supabase; lokale Entwicklung ohne externe Zugänge möglich |
| API | Fastify 5; CSRF-Schutz über Pflicht-Header `X-OKUN-Request` + Origin-Prüfung; Rate Limits; Helmet | Schlank, gut testbar (`inject`) |
| Aktionsschicht | **Ein Aktionsregister** (`packages/core/src/actions`): Zod-Eingabe, Berechtigung, Wirkungsklasse (`read/internal/cost/external`), Idempotenzschlüssel (`action_executions`), Audit-Hash-Kette. Web nutzt `POST /api/actions/:name`, Growth AI dieselben Aktionen als Tools | Erfüllt D08, E21–E24, S39, F35, L39, P40, LC38, WA37, U38, I36, AI02 ohne parallele Logik |
| KI | KI-Gateway (`core/ai/gateway.ts`): Modellregister + Aufgabenrouting aus DB (Superadmin), Kostenlimit vor Generierung, Verbrauch je Mandant/Kampagne/Aktion/Modell; Adapter: OpenAI (Responses/Images/Audio), Anthropic (Messages, adaptive Thinking, serverseitige Fallbacks), Testadapter | Anbieterzuordnung laut S. 117; Tool-Schleife läuft im eigenen Backend, weil jede Aktion serverseitig Rechte, Freigaben und Kosten prüfen muss und die Schleife anbieterneutral sein soll. Ein anbietergehosteter Agent-Dienst würde diese Prüfungen aus unserem Backend herauslösen |
| Hintergrundjobs | Eigene dauerhafte Queue auf PostgreSQL (`jobs`, Outbox-Muster, `FOR UPDATE SKIP LOCKED`, Backoff, Dead-Letter, Singleton-Schlüssel) + Scheduler (`job_schedules`) | Jobs werden in derselben Transaktion wie die Fachänderung angelegt → keine verlorenen oder doppelten Publishing-/Abrechnungsaufträge; keine zusätzliche Infrastruktur |
| Externe Integrationen | Adapter je Anbieter mit gemeinsamer Schnittstelle; je Verbindung Modus `live`/`sandbox`. Testadapter sind überall als „Testmodus“ gekennzeichnet und können Fehlerszenarien (Teilfehler, Timeout mit unklarem Ergebnis) simulieren | Entwicklung ohne Zugänge möglich, ohne Mock-Erfolge als Produktivfunktion auszugeben |
| Web | React 19 + Vite 7 + React Router 7 + TanStack Query; eigenes CSS-Designsystem auf Basis der Original-Tokens; Inter selbst gehostet (kein Google-Fonts-CDN); Lucide-Icons | Volle Kontrolle über den hochwertigen schwarz-orangen Look; WCAG 2.2 AA als Ziel |
| Landingpages | Strukturiertes JSON-Dokument + eigener Server-Renderer (`packages/renderer`), keine KI-Skripte; stabile URLs, Versionen, Rollback; später auslieferbar über Cloudflare | L01, L32, L40 |
| Speicher | Privater Objektspeicher, nur serverseitig: S3-kompatibel (z. B. Railway Bucket, `STORAGE_DRIVER=s3`) oder Supabase Storage; lokales Dateisystem in Entwicklung; Upload-Prüfung per Magic Bytes | API12/U11/S14 |
| Geheimnisse | `.env` nur lokal; Integrations-Tokens AES-256-GCM verschlüsselt mit Schlüssel-ID (Rotation); Tokens nur als Hash; Log-Redaktion | MASTER_PROMPT §6, I38 |
| Tests | Vitest gegen echte PostgreSQL-Testdatenbank (inkl. RLS), Fastify-`inject` für API, Playwright für E2E und Screenshots | Abnahmeszenarien aus dem PDF reproduzierbar |
| KI-Kontext | Schichtung nach Kontextpriorität (U33): 1. feste System- und Sicherheitsregeln, 2. freigegebenes KI-Profil der Rolle und verbindliche Markenregeln, 3. Aufgabe sowie Angebots-/Kampagnenkontext (`roleSystemPrompt`). Wissen fließt nur bestätigt, gültig, aus nicht archivierten Quellen und ohne offenen Preiswiderspruch ein | Einheitliche Regeln für Setter, Growth AI, Strategie, Creatives, Landingpages und Formulare; Änderungen wirken erst nach Freigabe |
| Ausgehende Anfragen | `safeRequest` (packages/integrations): Prüfung der Zieladresse beim Verbindungsaufbau über eigene DNS-Auflösung (Schutz vor internen Netzen inkl. DNS-Rebinding und Weiterleitungen), Größen- und Zeitlimits, nur Standardports; genutzt für Webhooks und Website-Import | Kundengesteuerte Adressen dürfen keine internen Dienste erreichen |
| Datenschutz & Lebenszyklus | Löschung = Anonymisierung in einer Transaktion (`privacy.ts`): Kontakt, Antworten, Notizen, Dateien, Nachrichteninhalte, Einwilligungsnachweise, Benachrichtigungen, ausstehende Webhook-Nutzdaten, bekannte Werte in Growth-AI-Verläufen. Erhalten bleiben Lead-ID, Zeitpunkte, Quelle, Status, Plattform-Lead-ID (gegen erneuten Import) und der Abrechnungsnachweis. Aktionen kennzeichnen Felder mit Personenbezug (`personalData`); Ausführungsprotokoll und Audit-Log speichern dafür nur `[personenbezogen]`. Fristen legt der Kunde fest; ein täglicher Job wendet sie in Stapeln an. Dateien werden über `purgeAt` vom Bereinigungsjob endgültig aus dem Speicher entfernt | Das Audit-Log ist hash-verkettet und wird nie umgeschrieben – deshalb gelangen Kontaktdaten gar nicht erst hinein (SA38, SA39, LC39) |
| Komplettexport & Kontoschließung | Export (`tenant-export.ts`): Worker liest jede Mandantentabelle mit Mandantenkontext (RLS) per Cursor als JSON in eine ZIP-Datei (fflate), Geheimnis-Spalten per Namensmuster ausgelassen, Dateien bis zur Grenze; befristeter Download mit Audit. Schließung (`tenant-closure.ts`): Antrag durch Owner, Ausführung durch OKUN-Geschäftsführung (Status `cancelled`, Verbindungen/Zugangsdaten getrennt, API-Schlüssel widerrufen), Löschlauf nach Karenzzeit mit Löschreihenfolge aus den Fremdschlüsseln des Katalogs; aufbewahrt werden Rechnungen, Abrechnungsnachweise (Leads/Kontakte anonymisiert), Reklamationsentscheidungen, Tarifverträge, Datenschutzregister, Audit-Log und der Antrag; Nutzer ohne weitere Mitgliedschaft werden anonymisiert | Neue Tabellen werden automatisch erfasst (Export und Löschung lesen den Katalog) – ein Zyklus in den Fremdschlüsseln bricht die Löschung sichtbar ab statt Daten zu verlieren (SA39, U39) |
| Betrieb/Hosting | **Railway** (Entscheidung OKUN, 30.11.2026): ein Docker-Image für API, Web-App und Worker; `OKUN_PROCESS=api\|worker\|all` wählt die Prozesse, die API liefert die gebaute Web-App mit aus (eine Domain, CSP, `index.html` ohne Cache, Assets langlebig). Vor jedem Deployment `cli/deploy.ts`: Datenbankrollen aus einer Admin-Verbindung (`okun_app` ohne BYPASSRLS, `okun_system`), Migrationen, Referenzdaten, erster Superadmin. Betriebsstufen `development`/`staging`/`production` (`APP_STAGE`): Testumgebung gehärtet wie Produktion, aber mit gekennzeichneten Testadaptern, Hinweisleiste, `noindex` und E-Mail-Postausgang nur im Superadmin; Produktion verweigert den Start mit Entwicklungs-Adaptern. Speicher: S3-kompatibel (Railway Bucket) oder Supabase Storage. Client-IP aus dem Header des Hosters (`X-Real-IP`) bzw. nur einer vertrauenswürdigen Proxy-Stufe | Ein Artefakt für alle Prozesse; Migrationen und Rollen reproduzierbar vor dem Umschalten (Healthcheck), keine Entwicklungsrouten in gehosteten Umgebungen. Anleitung: `DEPLOY_RAILWAY.md` |
| SQL-Unterabfragen | Korrelierte Unterabfragen referenzieren äußere Spalten immer über `qcol()` (Tabellenname + Spalte) | Drizzle lässt den Tabellennamen bei Abfragen ohne Join weg; ein unqualifiziertes `"id"` würde sonst auf die innere Tabelle zeigen |

## Datenfluss (vereinfacht)

```
Web (React) ──HTTP──► API (Fastify) ──► Aktionsregister ──► withTenant(tx) ──► PostgreSQL (RLS)
   ▲                     │                    │                                 ▲
   │                     │                    └─ enqueueJob (Outbox, gleiche Tx)─┤
   │                     ├─ Growth AI: KI-Gateway ⇄ OpenAI/Anthropic (Tools = Aktionen)
   │                     └─ Webhooks (Meta, Google, WhatsApp, Stripe) ─► Signaturprüfung ─► Dedupe ─► Aktionen
Worker ◄── jobs (SKIP LOCKED) ──► Publishing, Sync, Setter, Abrechnung, Optimierung, E-Mail
```

## Konsequenzen

- Neue Funktionen werden immer als Aktion (+ Lese-Endpunkt) umgesetzt; UI und Growth AI erhalten sie gleichzeitig.
- Live-Integrationen benötigen Zugänge (siehe `ZUGAENGE.md`); bis dahin laufen Ketten vollständig im Testmodus und sind als solche gekennzeichnet.
- Produktivbetrieb erfordert: Supabase-Projekt (EU) für Auth (und je nach Entscheidung Datenbank/Storage), Resend, Stripe, KI-Zugänge, eigene Domain, Sentry. Hosting von API, Web-App und Worker: Railway (`DEPLOY_RAILWAY.md`).

## Verworfene Alternativen

- **pg-boss / externe Queue:** eigene Outbox-Queue ist transaktional mit den Fachdaten und ohne Zusatzdienst; pg-boss bleibt als Option.
- **Next.js mit Server Actions:** keine klare Trennung zwischen Aktionsschicht und UI; zusätzlicher Worker wäre ohnehin nötig.
- **Eigene Auth statt Supabase:** würde den gewünschten Kernanbieter stillschweigend ersetzen – nur als Entwicklungsprovider zulässig.

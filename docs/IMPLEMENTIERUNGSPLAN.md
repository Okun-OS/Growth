# Implementierungsplan OKUN Growth

Vollständiger Zielumfang laut Masterkonzept V0.25 – phasenweise Umsetzung als vertikale Funktionsketten (Daten, Logik, UI, Integration, Tests). Status je Funktions-ID: `FUNKTIONSMATRIX.md`.

## Etappen und Abhängigkeiten

| Etappe | Inhalt | Abhängig von | Stand |
|---|---|---|---|
| 0 Fundament | Monorepo, Datenmodell aller Module, Migrationen, RLS, Auth/Sitzungen/MFA, Mandanten/Rollen, Aktionsregister mit Idempotenz und Audit, Job-Queue, E-Mail, Adapter-Schnittstellen | – | ✅ |
| 1 Designsystem & Shell | Tokens, Komponenten, Kopfbereich D01–D06, Light/Dark, Auth- und Workspace-Seiten | 0 | ✅ |
| 2 Kernkette | Unternehmensprofil/Angebote → Kampagnenentwurf (Assistent + Growth AI, gemeinsamer Entwurf) → Lead-Eingang mit Dubletten → Abrechnungsnachweis/Tarife → KPIs | 0–1 | ✅ |
| 3 Cockpit & Workspaces | Dashboard D01–D20, Kampagnenübersicht K01–K15, Kampagnen-Workspace C01–C30, Lead Center LC01–LC40 (UI) | 2 | ✅ (Lead-Import/Export-Feinheiten siehe Matrix) |
| 4 Growth AI | Chat-Workspace mit Tool-Aufrufen über das Aktionsregister, Gesprächshistorie, Uploads, Diktat/Transkription, Kontextaufbau, Kostenprotokoll | 2 | ✅ (Live-Modelle nach Zugang; sonst gekennzeichneter Testmodus) |
| 5 Publishing | Anzeigenentwürfe, Freigabe an Snapshot gebunden, Publishing-Jobs je Plattform mit idempotenten Schritten, Teilfehler/Retry/Abgleich, Status-Sync, Pausieren/Fortsetzen; Meta/Google live nach Zugang | 2, Integrationen | ✅ Engine und Anzeigenmanager; Live-Adapter Meta/Google nach App-Review bzw. API-Zugang |
| 6 Conversion | Formular-/Quiz-Builder (Logik, Scoring, Vorschau, native Kompatibilität), Landingpage-Builder (Renderer, Hosting, Versionen, Domains), Funnel-Tracking | 2 | ✅ Formular-/Quiz- und Landingpage-Builder mit Hosting; eigene Domains und A/B-Tests offen |
| 7 Creative Studio | Brief, Generierung (Bild/Text), Editor mit Ebenen und Versionen, Formate, Tests, Übergabe an Anzeigen | 4, 5 | ✅ teilweise (Tests/Performance offen) |
| 8 Setter | Konfiguration, Vorlagen, Opt-in/24-h-Regel, Follow-ups, Übernahme, Kalenderbuchung, Simulation | 2, Integrationen | ✅ Kern, Oberfläche und Abnahmetests WA40; Live-WhatsApp und Kalender-Liveadapter nach Zugang |
| 9 Integrationscenter | OAuth-Verbindungen, Ressourcenauswahl, Sync, Fehler, API-Schlüssel, Webhooks, Feldzuordnung | 0 | ✅ Kern nach Referenz 11: Bibliothek, Zustand je Verbindung, Synchronisierungsläufe, Wartung und Benachrichtigungen, Feldzuordnung, Nutzung je Verbindung, Einstellungen, API & Webhooks; OAuth-Live-Verbindungen nach Zugängen |
| 10 Optimierung | Monitoring, Signale, Empfehlungen mit Datengrundlage, Freigaben, Autopilot-Grenzen, Wirkungskontrolle, Not-Aus | 3, 5 | ✅ Kern: Monitoring, Signale, Empfehlungen mit Datengrundlage, Freigaben, Autopilot-Grenzen, Wirkungskontrolle, Rücknahme, Not-Aus; Budgetverschiebung und automatische Varianten folgen |
| 10b Unternehmensprofil & Wissen | Profil nach Referenz 10, Wissensbasis (Kategorien, Einträge, Versionen, Widersprüche, Pflege), Website-/Dokument-Import, KI-Profile mit Kontextpriorität, Tests und Freigabe | 2, 4 | ✅ Kern und Abnahmetests U40; KI-Extraktion/Antworten live nach Sprachmodell-Zugang, Virenprüfung nach Einrichtung |
| 11 Onboarding | Geführter/selbstständiger Einstieg O01–O40 auf Basis der Module | 2–9 | teilweise |
| 12 Superadmin | Getrennte Staff-Anmeldung mit MFA, Kunden (inkl. Anlage mit Inhaber-Einladung), Umsätze, Lead-Register/Reklamationen, KI-Kosten, Betrieb, Feature Flags, kontrollierter Support-Zugriff (befristet, protokolliert, Schreiben nur nach Freigabe durch zweite Person), Geschäftsentwicklung, Onboarding-Funnel, protokollierte Exporte | alle | ✅ (offen: Changelog/Schnellaktionen SA32, interner Assistent SA36, Kundenkonto-Export/-Löschung und Backups in SA39) |
| 12b Datenschutz & Lebenszyklus | Datenauskunft je Kontakt, zulässige Löschung (Anonymisierung, Abrechnungsnachweis bleibt, Nacharbeit für externe Systeme), vom Kunden festgelegte Aufbewahrungsfristen mit Vorschau und täglichem Lauf, Register, Lead-Anhänge, Protokolle ohne Kontaktdaten | 4, 12 | ✅ Kern; Komplettexport/Kontoschließung und Backups offen |
| 13 Betrieb & Hosting | Ein Docker-Image für API, Web-App und Worker; Railway-Testumgebung: Betriebsstufen, Vorbereitung vor dem Deployment (Rollen, Migrationen, Referenzdaten, erster Superadmin), Healthcheck, S3-Speicher, Client-IP hinter dem Proxy, CSP, Hinweisleiste und E-Mail-Postausgang im Superadmin; Anleitung `DEPLOY_RAILWAY.md` | 0–12 | ✅ Testumgebung vorbereitet und lokal geprüft; Railway-Projekt legt OKUN an; Livebetrieb nach Zugängen (Supabase Auth, Resend, Stripe, Domain) |
| 14 Meta live | Facebook Login for Business (signierter state, System-User-Schlüssel verschlüsselt, Konten/Seiten/Instagram mit Auswahl), Lead-Webhook-Abo je Seite, Marketing API v27.0 (Kampagne, Anzeigengruppe mit DSA und Orten, Sofortformular, Bild, Creative, Anzeige, Aktivierung, Status, Kennzahlen, Budget/Laufzeit), Deautorisierung/Datenlöschung, Business-Integrations-Webhooks, abgelaufene Anmeldung | 8, 10, 13 | ✅ gegen Graph-API-Nachbau getestet; echte Abnahme nach App-Prüfung und Freischaltung je Kunde |
| 15 Google Ads live | OAuth mit Offline-Zugriff (ohne Developer Token), Konten inkl. Verwaltungskonto, Suchkampagne atomar mit Budget/Orten/EU-Angabe, Anzeigengruppe, Keywords, responsive Suchanzeige, Lead-Formular mit Webhook, Status, Kennzahlen, Budget/Laufzeit, Widerruf beim Trennen | 8, 13 | ✅ gegen API-Nachbau getestet; echte Abnahme nach Explorer-Zugang und App-Bestätigung |
| 16 Creative Studio wie im Bild-Chat | Creative-Ideen in der Strategie (Motiv, Texte im Bild, Aufbau); freie Eingabe mit Logo/Marke/Idee/Vorlagenbildern; fertige Werbemotive mit Text und Logo im Bild; Anpassen per Anweisung als neue Version; exakte Werbeformate | 4, 9 | ✅ getestet (Kern, Bildanbieter, E2E Desktop/Smartphone); Bildqualität live durch OKUN zu prüfen |
| 17 KI-Setter nach Vertriebsvorbild | Speed-to-Lead mit Nachtruhe, Hot Leads, Übergabepunkt an den Vertrieb, No-Show-Nachfassen, Reaktivierung von Bestandsleads, Vertriebskennzahlen (Touchpoints, Speed-to-Lead, Setting-/Show-Rate), Wochenbericht | 8 | ✅ getestet (Kern, E2E); echte Zustellung erst mit WhatsApp-Embedded-Signup |

## Querschnitt je Etappe

- Unit-/Integrations-Tests gegen PostgreSQL (inkl. Cross-Tenant-Negativtests), API-Tests, Playwright-E2E.
- Lade-, Leer-, Fehler- und Teilerfolgszustände; responsive Darstellung; visuelle Gegenprüfung mit den Referenzbildern.
- Keine echten Kosten, Nachrichten oder Veröffentlichungen ohne Freigabe; Testadapter gekennzeichnet.
- Funktionsmatrix und Dokumentation werden mit jeder Etappe aktualisiert.

# Zugänge und Freigaben, die OKUN bereitstellen muss

Grundlage: API19–API22, AI04 (S. 120, 125). Keine Schlüssel im Repository; Hinterlegung ausschließlich im Secrets Manager der jeweiligen Umgebung (Dev/Staging/Prod getrennt). Platzhalter siehe `.env.example`.

| # | Zugang / Konto | Zweck im Produkt | Umgebungsvariablen | Status | Hinweise |
|---|---|---|---|---|---|
| 1 | **Supabase** (Organisation, Projekte Dev/Prod in EU-Region) | PostgreSQL, Auth (inkl. Google/Microsoft-Login), Storage | `DATABASE_URL_*`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | fehlt | Rollen `okun_app`/`okun_system` per SQL anlegen (siehe `scripts/db-setup.sh`); AVV/DPA prüfen; Auth-E-Mails per Custom SMTP über Resend |
| 2 | **Resend** (verifizierte Versand-Subdomain, SPF/DKIM/DMARC) | System- und Auth-E-Mails, Bounce/Complaint-Webhooks | `RESEND_API_KEY`, `EMAIL_FROM`, `RESEND_WEBHOOK_SECRET` | fehlt | Getrennte Schlüssel Test/Prod |
| 3 | **Stripe** (Konto, Test- und Live-Schlüssel) | Softwareabrechnung: Subscription 199 €/Monat bzw. Meter 50 €/Lead, SetupIntents/Checkout, Webhooks | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_SUBSCRIPTION`, `STRIPE_PRICE_PERFORMANCE`, `STRIPE_METER_EVENT_NAME` | fehlt | Preise und Meter in Stripe anlegen; Steuerdarstellung offen |
| 4 | **OpenAI** (Organisation, Projektschlüssel, Billing) | Hauptchat (gpt-6.2-sol), Planung (gpt-6.2-astra), Bilder (gpt-image-2.6-*), Transkription (gpt-transcribe), Embeddings | `OPENAI_API_KEY` | fehlt | Datenverwendung/Retention prüfen (developers.openai.com/api/docs/guides/your-data) |
| 5 | **Anthropic** (Workspace, Schlüssel, Billing) | Strategie (claude-opus-5-5), Texte (claude-sonnet-5-5), Setter/Klassifizierung (claude-haiku-5-5) | `ANTHROPIC_API_KEY` | fehlt | Serverseitige Fallbacks bei Ablehnungen aktiviert (Opus/Sonnet) |
| 6 | **Google Cloud** (Projekt, Vertex AI API, Service Account) | KI-Video (Veo 3.1) – Kandidat | `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_REGION`, `GOOGLE_APPLICATION_CREDENTIALS` | fehlt | Feature Flag `video_generation` standardmäßig aus |
| 7 | **Meta Business / Developer** (App „OKUN Growth“, Business-Portfolio, Tech-Provider) | Facebook Login for Business (Konten verbinden), Marketing API (Veröffentlichung, Status, Kennzahlen), Lead Ads (leadgen-Webhooks), Business-Integrations-Webhooks; später WhatsApp Cloud API (Embedded Signup) | `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_VERSION` (v27.0), `META_LOGIN_CONFIG_ID`, `META_WEBHOOK_VERIFY_TOKEN`; später `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID` | App, Konfiguration und Webhooks angelegt; Unternehmensverifizierung, App-Prüfung (Advanced Access) und Live-Modus offen | Einrichtung Schritt für Schritt: `DEPLOY_RAILWAY.md` › „Meta live einrichten“ |
| 8 | **Google Ads** (Cloud-Projekt mit API-Zugang, OAuth-Client, Managerkonto) | Kampagnen, Lead Form Assets, Reporting; Data Manager API für Offline-Conversions | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_ADS_LOGIN_CUSTOMER_ID`, `GOOGLE_LEAD_FORM_WEBHOOK_KEY` | fehlt | Seit 09.09.2026 projektbezogener Zugang (laut Konzept) |
| 9 | **Microsoft Entra** (App-Registrierung) | Login mit Microsoft, Outlook-Kalender (Calendars.ReadWrite delegiert) | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | fehlt | |
| 10 | **Cal.com** (OAuth-Client) | Buchungen/Verfügbarkeiten | `CALCOM_CLIENT_ID`, `CALCOM_CLIENT_SECRET` | fehlt | Calendly später |
| 11 | **HubSpot / Pipedrive** (Developer-Apps) | CRM-Synchronisierung | `HUBSPOT_*`, `PIPEDRIVE_*` | fehlt | |
| 12 | **OKUN CRM** | Eigener API-Vertrag + Testinstanz | `OKUN_CRM_BASE_URL` | fehlt | API-Vertrag muss von OKUN bereitgestellt werden |
| 13 | **Cloudflare** (Zone, API-Token, Cloudflare for SaaS) | Hosting/CDN, Kundendomains (Custom Hostnames), TLS | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_SAAS_FALLBACK_ORIGIN` | fehlt | Domain für Landingpages festlegen (Konzept nutzt Platzhalter) |
| 14 | **Sentry** (optional) | Fehlerüberwachung mit PII-Filter | `SENTRY_DSN` | fehlt | |
| 15 | **Domain & DNS** | App-, API- und Seiten-Domains, Versand-Subdomain | – | fehlt | |
| 16 | **Testwerbekonten** Meta/Google | Abnahmetests T01–T03 ohne echte Ausgaben | – | fehlt | |
| 17 | **Railway** (Projekt mit Umgebung `staging`, später `production`; Postgres, Bucket) | Hosting von API, Web-App und Worker; Datenbank und Speicher der Testumgebung | `DATABASE_URL`, `OKUN_DB_APP_PASSWORD`, `OKUN_DB_SYSTEM_PASSWORD`, `S3_*`, `STAFF_BOOTSTRAP_*` (siehe `DEPLOY_RAILWAY.md`) | fehlt (Entscheidung: Railway) | Projekt legt OKUN an (Konto, Kosten); GitHub-Repository verbinden |

## Vom Entwickler eingerichtet (API20)

- Getrennte Umgebungen über eigene Datenbanken/Projekte und eigene `.env` je Umgebung.
- Rollen nach Minimalprinzip: `okun_owner` (Migrationen), `okun_app` (RLS), `okun_system` (privilegierte Ausnahmen).
- Webhook-Endpunkte: `/api/webhooks/{meta,whatsapp,google-leads,stripe,resend}` (Signaturprüfung, Dedupe).
  - Stripe: `${API_BASE_URL}/api/webhooks/stripe`, Ereignisse `invoice.finalized`, `invoice.paid`, `invoice.payment_failed`, `invoice.voided`, `invoice.marked_uncollectible`, `customer.subscription.updated`, `customer.subscription.deleted`; Signaturgeheimnis → `STRIPE_WEBHOOK_SECRET`.
  - Resend: `${API_BASE_URL}/api/webhooks/resend`, Ereignisse `email.bounced`, `email.complained`; Signaturgeheimnis (`whsec_…`) → `RESEND_WEBHOOK_SECRET`.
  - Meta Lead Ads: Callback-URL `${API_BASE_URL}/api/webhooks/meta` (GET-Verifizierung mit `META_WEBHOOK_VERIFY_TOKEN`, POST mit `X-Hub-Signature-256` über `META_APP_SECRET`); Abo-Feld `leadgen` (Thema „Page“) – die Seiten der Kunden abonniert OKUN beim Verbinden selbst. Lead-Abruf mit dem System-User-Zugriffsschlüssel der Verbindung (`leads_retrieval`).
  - Meta Business-Integration: gleiche Callback-URL, Thema „Application“, Felder `business_integration_uninstall` (Verbindung trennen, Zugangsdaten löschen) und `business_integration_update` (Konten neu einlesen). Zuordnung über das Business-Portfolio der Verbindung.
  - Meta Anmeldung: Weiterleitungs-URI `${API_BASE_URL}/api/integrations/meta_ads/callback`; Deautorisierung `${API_BASE_URL}/api/webhooks/meta/deauthorize`, Datenlöschung `${API_BASE_URL}/api/webhooks/meta/data-deletion` (beide `signed_request`, geprüft mit `META_APP_SECRET`).
  - WhatsApp Cloud API: Callback-URL `${API_BASE_URL}/api/webhooks/whatsapp` (GET-Verifizierung mit `META_WEBHOOK_VERIFY_TOKEN`, POST mit `X-Hub-Signature-256` über `META_APP_SECRET`); Abo-Feld `messages` am WhatsApp-Business-Konto. Zuordnung über die `phone_number_id` der verbundenen Rufnummer (nur Live-Verbindungen). Versand/Vorlagen brauchen `META_APP_ID`, `META_GRAPH_VERSION` und ein Zugriffstoken aus dem Embedded Signup.
  - Google Lead-Formular: Webhook-URL `${API_BASE_URL}/api/webhooks/google-leads/<verbindungs-id>`, `google_key` je Verbindung abgeleitet aus `GOOGLE_LEAD_FORM_WEBHOOK_KEY` (`googleLeadWebhookKey()`); „Testdaten senden“ in Google Ads erzeugt Testleads (nie abrechenbar).
- Öffentliche Formulare und Seiten: `PAGES_BASE_URL` (z. B. eigene Subdomain, die `/p/…` an die API weiterleitet); Formulare unter `/p/f/<formular-id>`, einbettbar per iframe.
- Öffentliche REST-API v1: `${API_BASE_URL}/api/v1` mit `Authorization: Bearer okg_live_…` bzw. `okg_test_…` (Schlüssel unter Einstellungen › API & Webhooks; nur Hash gespeichert). Ausgehende Webhooks signieren mit HMAC-SHA256 über `Zeitstempel + "." + Rohkörper` (`X-OKUN-Timestamp`, `X-OKUN-Signature: v1=…`, `X-OKUN-Delivery`). In Produktion nur HTTPS-Ziele im öffentlichen Netz; `OUTBOUND_PRIVATE_TARGETS=allowed` (gilt für Webhooks und Website-Import) ist nur für Entwicklung/Tests vorgesehen und wird in Produktion ignoriert.
- Schadsoftware-Prüfung für Dokument-Importe: `MALWARE_SCANNER=clamav`, `CLAMAV_HOST`, `CLAMAV_PORT` (clamd über TCP, INSTREAM). Ohne eingerichtete Prüfung ist der Dokument-Import in Produktion gesperrt; in Entwicklung werden Dateien als „nicht geprüft“ gekennzeichnet.
- OAuth-Redirects: `${API_BASE_URL}/api/integrations/{provider}/callback`.
- Schlüsselrotation: `ENCRYPTION_KEYS` mit Schlüssel-IDs; neue Schlüssel vorn eintragen, Altdaten werden beim nächsten Schreiben neu verschlüsselt.

## Superadmin-Zugänge

- Mitarbeiterkonten ausschließlich per CLI: `pnpm staff:create --email <adresse> --name "<Name>" --roles management,finance,support,tech,audit` (Passwort aus `STAFF_PASSWORD` oder einmalig zufällig erzeugt und ausgegeben).
- Anmeldung unter `/admin`; die Zwei-Faktor-Anmeldung (TOTP) wird bei der ersten Anmeldung verpflichtend eingerichtet.
- Gehostet (Railway): Der erste Zugang entsteht bei der Vorbereitung aus `STAFF_BOOTSTRAP_EMAIL`/`STAFF_BOOTSTRAP_PASSWORD` (nur solange es keine Mitarbeitenden gibt). Startpasswort nach der ersten Anmeldung unter „Mein Zugang“ ändern, danach die Variable löschen. Der Passwortwechsel beendet alle anderen Sitzungen.
- Testumgebung: Bestätigungs- und Einladungs-E-Mails liegen im Superadmin unter „E-Mail-Postausgang (Test)“ (Rollen Geschäftsführung, Support, Technik; jede Einsicht protokolliert). Im Livebetrieb und bei echtem E-Mail-Versand gibt es den Postausgang nicht.
- Empfehlung für den Livebetrieb: `/admin` und `/api/admin` zusätzlich per vorgeschalteter Regel (z. B. IP-Liste) beschränken – siehe `OFFENE_PUNKTE.md`.

# Unveränderter automatischer Textauszug aus Masterkonzept V0.25

Technische Vorschläge und Anbieterangaben sind vor Implementierung zu verifizieren.

## PDF-Seite 121

OKUN GROWTH  /  EXTERNE APIS
Werbeplattformen
API-Zugriffe, Kundenautorisierung und Freigaben.
API01 – Meta Marketing & Graph API
Kampagnen, Anzeigen, Budgets, Insights, Seiten und Werbeidentitäten. OKUN Business-Portfolio und
eigene Meta-App einrichten; Kundenkonten per offiziellem Login verbinden. Kandidaten für Scopes:
ads_management, ads_read, business_management, pages_show_list, pages_manage_ads,
pages_read_engagement. Nur tatsächlich erforderliche Berechtigungen beantragen.
API02 – Meta Lead Ads & Conversions API
Native Formulare erstellen und zuordnen; leadgen-Webhooks abonnieren, Leads per ID abrufen.
leads_retrieval und erforderliche Seitenrechte prüfen. Conversion-Signale mit zulässiger
Rechtsgrundlage und Event-Deduplizierung zurückgeben. App Review, Advanced Access und ggf.
Tech-Provider-Verifizierung einplanen.
API03 – Google Ads API
Google Cloud Projekt, OAuth-Client, Scope adwords, passende Zugriffsstufe und zulässige Nutzung
beantragen. Seit 09.09.2026 keine neuen Developer Tokens: Zugriff projektbezogen. Managerkonto für
verwaltete Konten, Kunden-ID je Verbindung. Search und unterstützte weitere Typen; native Lead Form
Assets und Webhook mit google_key validieren.
API04 – Google Data Manager & Tracking
Neue Offline-Conversions seit 15.06.2026 über Data Manager API; OAuth bzw. zugelassener Service
Account mit Konto-Zugriff. GA4 Data API für Reports; Tag Manager optional. YouTube Data API bei
Bedarf für Video-Upload, zusätzliche Freigaben prüfen.
API05 – Werbeabrechnung
Start mit kundeneigenen Konten und direkter Plattformabrechnung. OKUN-eigene
Werbekonten/Kreditlinien erst nach gesonderter Freigabe und rechtlicher Prüfung. Keine Zahlungskarten
der Kunden an Meta/Google durchreichen. Werbeausgaben getrennt von Softwaregebühren erfassen.
https://developers.facebook.com/docs/marketing-api/
https://developers.google.com/google-ads/api/docs/api-policy/access-levels
https://developers.google.com/google-ads/api/docs/conversions/upload-offline
https://developers.google.com/google-ads/webhook/docs/implementation
V0.25  |  29.11.2026  |  Technischer Vorschlag zur Freigabe
121

## PDF-Seite 122

OKUN GROWTH  /  EXTERNE APIS
Kommunikation & Termine
WhatsApp, E-Mail und echte Kalenderbuchungen.
API06 – WhatsApp Business Cloud API
Meta Tech-Provider-Onboarding, Embedded Signup, Kunden-WABA und Telefonnummer zuordnen;
whatsapp_business_management und whatsapp_business_messaging nach Bedarf. Webhooks für
Nachrichten und Zustellstatus. Erstkontakt und Follow-ups nur nach Kontaktberechtigung und mit
genehmigten Vorlagen, sofern erforderlich. Kosten nach Land, Kategorie und Zustellung erfassen.
API07 – Resend
Eigene verifizierte Versand-Subdomain, SPF/DKIM, DMARC-Konzept; getrennte Schlüssel für Test und
Produktion. Supabase Auth per Custom SMTP anbinden, sonstige transaktionale E-Mails über Email API.
Bounce-/Complaint-Webhooks, Zustellprotokoll, Wiederholungen und Unterdrückung problematischer
Adressen.
API08 – Authentifizierungs-E-Mails
Bestätigung, Passwort-Reset, Einladungen durch Auth-System mit ablaufenden sicheren Links; Resend
übernimmt Versand. Kein Tracking von Auth-Links, keine Tokens in Logs. Willkommens-, Zahlungs-,
Lead-, Termin-, Kampagnen-, Budget- und Fehlerbenachrichtigungen mit zentralen Templates und
Präferenzen.
API09 – Google Calendar & Microsoft Graph
OAuth je Kunde; nur nötige Kalender-Scopes, Verfügbarkeiten und Schreibrecht für gewählte Kalender.
Google Calendar API: Freebusy und Events; Microsoft Graph: delegiertes Calendars.ReadWrite bei
Bedarf. Zeitzonen, Puffer, erneute Verfügbarkeitsprüfung, Buchungsbestätigung, Umbuchung und
Storno.
API10 – Cal.com / weitere Buchungssysteme
Cal.com API v2 mit OAuth und nötigen Booking-/Availability-Scopes. Calendly als spätere Option; Plan-
und API-Berechtigungen prüfen. Kein Termin als bestätigt melden, bevor der Anbieter ihn tatsächlich
angelegt hat.
https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/
https://resend.com/supabase
https://developers.google.com/workspace/calendar/api/auth
https://learn.microsoft.com/en-us/graph/permissions-reference
https://cal.com/integrate
V0.25  |  29.11.2026  |  Technischer Vorschlag zur Freigabe
122

## PDF-Seite 123

OKUN GROWTH  /  EXTERNE APIS
Abrechnung & Infrastruktur
Eigene Plattformkonten, Datenhaltung und Hosting.
API11 – Stripe Payments & Billing
Stripe Checkout/Elements und SetupIntents für sichere Zahlungsmethoden, Billing für 199 EUR
monatlich oder 50 EUR pro gültigem Lead. Eigene unveränderlich nachvollziehbare
Lead-Abrechnungsereignisse, idempotente Übergabe und Gutschriften. Stripe-Webhooks signaturprüfen;
Zahlung, Fehlschlag, Erstattung und Kündigung synchronisieren. Keine parallele Gebühr beider Tarife.
API12 – Supabase
PostgreSQL, Auth, Storage und optional pgvector. EU-Region nach Datenschutzprüfung; RLS und
Mandantentrennung auch für Storage. Separate Entwicklungs-/Produktionsprojekte, Backups,
Migrationen, Restore-Test. Privilegierte Schlüssel ausschließlich serverseitig. OAuth für Login mit
Google/Microsoft separat von Werbekontofreigaben.
API13 – Cloudflare
DNS, TLS, Workers als mögliche Hosting-/Routing-Schicht, R2 für öffentliche Landingpage-Medien;
private Medien mit kontrolliertem Zugriff. Cloudflare for SaaS für Kundendomains. Stabile URLs,
Domain-Verifizierung, Versionierung, Rollback, Rate Limits und Missbrauchsschutz.
API14 – Monitoring & Jobs
Sentry als Vorschlag für Fehlerüberwachung mit PII-Filter; strukturierte Logs, Korrelation, Uptime und
Alarmierung. Durable Queue und Scheduler für Veröffentlichung, Synchronisierung, Optimierung und
Setter. Backend-Hosting noch festlegen; keine kritischen Prozesse nur im Browser oder in kurzlebigen
Requests.
https://stripe.com/de/pricing
https://stripe.com/en-de/billing/pricing
https://supabase.com/pricing
https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/
https://developers.cloudflare.com/workers/platform/pricing/
https://sentry.io/pricing/
V0.25  |  29.11.2026  |  Technischer Vorschlag zur Freigabe
123

## PDF-Seite 124

OKUN GROWTH  /  EXTERNE APIS
CRM, Tracking & Kosten
Anbindungen und laufende Anbietergebühren.
API15 – CRM-Adapter
OKUN CRM: eigenen API-Vertrag und Testinstanz bereitstellen. HubSpot und Pipedrive: OAuth-App,
Kontakte, Unternehmen, Deals, Status, Werte und Webhooks. Salesforce und GoHighLevel später
prüfen. Feldzuordnung, führendes System, externe IDs und Konfliktregeln; keine Dubletten oder
Sync-Schleifen.
API16 – Externe Automatisierung
Make/Zapier über signierte Webhooks und mandantengebundene, widerrufbare API-Zugänge; später
native App bei Bedarf. Externe CRM-/Kalenderabos liegen grundsätzlich beim Kunden. Eigene
Tracking-Events für Seiten, Quiz-Fragen und Formulare; GA4 optional. Consent, CAPI/Data Manager und
Attribution mit Datenqualitätskennzeichnung.
API17 – Anbieterpreise, Stand 29.11.2026
Supabase Pro ab 25 USD/Monat; Cloudflare Workers Paid ab 5 USD/Monat, SaaS 100 Hostnames
inklusive, weitere 0,10 USD je Hostname laut Plan. Resend Transactional Pro 20 USD/Monat für 50.000
E-Mails. Mehrverbrauch, weitere Projekte, R2, Backups, Monitoring und Backend-Hosting separat.
API18 – Variable Kosten
Stripe Standard-EWR-Karten 1,5 % + 0,25 EUR; SEPA 0,35 EUR; Billing Pay-as-you-go zusätzlich 0,7 %
des Billing-Volumens (keine einmaligen Rechnungen). WhatsApp nach aktueller Rate Card, KI gemäß
Kapitel 16. Werbebudget separat. Keine garantierte Gesamtkostenprognose; tatsächlichen Verbrauch
mandantenbezogen erfassen.
https://developers.hubspot.com/developer-platform-basics
https://developers.pipedrive.com/
https://resend.com/pricing?product=transactional
https://stripe.com/de/pricing
https://stripe.com/en-de/billing/pricing
https://supabase.com/pricing
V0.25  |  29.11.2026  |  Technischer Vorschlag zur Freigabe
124

## PDF-Seite 125

OKUN GROWTH  /  EXTERNE APIS
Zugangs- & Abnahmecheckliste
Für die Entwicklerübergabe und Produktionsfreigabe.
API19 – OKUN stellt bereit
Eigene Organisationskonten: Meta Business/Developer, Google Cloud/Ads, OpenAI, Anthropic, Resend,
Stripe, Supabase, Cloudflare, Microsoft Entra, HubSpot/Pipedrive Developer und ggf. Cal.com/Sentry.
Domain und DNS, geschäftliche Zahlungsdaten, Testwerbekonten und eigene CRM-Testumgebung.
Keine Schlüssel oder Passwörter im PDF.
API20 – Entwickler richtet ein
Dev-/Staging-/Prod-Umgebungen, Rollen nach Minimalprinzip, OAuth Redirect-URLs,
Webhook-Endpunkte, Secrets Manager, dokumentierte Umgebungsvariablen, Rotation und Entzug.
Kunden autorisieren ihre eigenen Konten selbst. Platform Reviews früh starten; echte
Produktivberechtigungen nicht unterstellen.
API21 – Technische Abnahmetests
Meta/Google: Testkampagne, Leadform, Import, Pause, Reporting und Retry ohne Duplikate. WhatsApp:
genehmigte Erstnachricht, Antwort, Stopp, Kalenderbuchung. Stripe: Testabrechnung, ungültige Leads
ausschließen, Gutschrift, Webhook-Replay. Resend: Bestätigung/Reset, Ablauf, Zustellung. Hosting: URL,
TLS, mobile Seite und Rollback.
API22 – Sicherheit und offene Entscheidungen
Mandantentrennung, Rollen, Audit, DPA/AVV, Datenregion, internationale Übermittlung, Löschfristen,
Consent und Anbieterbedingungen prüfen. Keine echten Kundendaten in Testsystemen ohne Freigabe.
API-Versionen und Preise vor Release erneut prüfen. Priorität und Anbieterwahl sind Vorschläge;
Produktionszugriffe, verwaltete Werbeabrechnung und Lasttests offen.
Referenz: Kapitel 07, 09, 11, 12, 14 und 16 des Masterkonzepts.
Alle verlinkten Dokumentationen: Recherche 29.11.2026.
V0.25  |  29.11.2026  |  Technischer Vorschlag zur Freigabe
125
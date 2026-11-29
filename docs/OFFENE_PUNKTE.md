# Offene Produktionsfreigaben und Entscheidungen

Diese Punkte sind im Masterkonzept ausdrücklich offen. Sie werden nicht erfunden, sondern parametrisierbar vorbereitet und hier verfolgt.

## Kommerziell / vertraglich (nicht erfunden, nur parametrisiert)

| Thema | Konzeptstelle | Umsetzung bis zur Freigabe |
|---|---|---|
| Konkrete Pflichtkontaktfelder | B05, S. 101 | `billing_settings.required_contact_fields` (Vorschlag: Name + E-Mail **oder** Telefon) |
| Dublettenfrist | B05 | `billing_settings.duplicate_window_days` (Vorschlag: unbegrenzt innerhalb des Mandanten = kundenfreundlichste Auslegung) |
| Reklamationsfrist | B09 | `billing_settings.dispute_window_days` (leer = keine Frist erzwungen) |
| Tarifwechsel, Laufzeit, Wechselzeitpunkt | B10 | Tarifverträge mit Wirksamkeitszeitraum; DB verhindert Überlappung |
| Steuerdarstellung | B07, O11 | Netto-Beträge; Steuer folgt (Stripe Tax o. ä.) |
| KI-Credits / Zusatzgebühren / Videonutzung | B11, MASTER_PROMPT | Keine Credits für Kunden; internes Kostenlimit je Mandant (Betriebsparameter, Standard 100 USD/Monat, Superadmin änderbar) |
| „Kostenlos starten“ / Testphase | O-Korrekturen S. 102 | Registrierung ist kostenlos und schließt keinen Vertrag ab; kein Testtarif |
| AGB, Datenschutzinformationen, AVV | O06 | Versionen werden protokolliert; Texte muss OKUN liefern (aktuell Entwurfsversionen) |
| Verwaltete Werbekonten | P06–P08, API05 | Feature Flag `managed_ad_accounts` aus; nur eigene Konten |

## Technisch

| Thema | Konzeptstelle | Stand |
|---|---|---|
| Backend-Hosting für API/Worker | API14 | offen; Prozesse sind containerfähig |
| Meta App Review, Google Ads API-Zugang, WhatsApp Tech-Provider | T01, T02, API01–API06 | offen (Zugänge fehlen) – Testadapter aktiv |
| Messintervalle, Abbruchfenster, Attribution, Consent-Implementierung | A05–A12 | Parameter vorbereitet |
| Rollenmatrix | SA37, U | Vorschlag in `ROLLENMATRIX.md` |
| Lösch- und Aufbewahrungsfristen | LC39, SA39 | offen; Datenmodell unterstützt Archivierung/Purge |
| Datenregion, internationale Übermittlung | API22, AI05 | offen; EU-Region für Supabase vorgesehen |
| Modell-IDs/Preise erneut verifizieren | AI01, API22 | Modell-IDs in offiziellen SDK-Typen vorhanden; Live-Test ausstehend |
| Malware-Scan für Uploads | S14, U11 | Dateityp-Prüfung umgesetzt; Virenscanner-Anbindung offen |

## Umsetzungsentscheidungen mit Freigabebedarf

Diese Entscheidungen wurden während der Umsetzung getroffen, weil die Spezifikation einen Widerspruch oder eine Lücke enthält. Sie sind bewusst konservativ und können geändert werden.

| Thema | Konzeptstelle | Entscheidung |
|---|---|---|
| Doppelachse im Performance-Diagramm | C22 („Mengen und Euro auf getrennten Achsen“) | Zwei untereinander liegende Diagramme mit gemeinsamer Zeitachse (Leads/Termine; CPL separat) statt einer Doppelachse – Doppelachsen erzeugen nachweislich Fehlinterpretationen. CPL wird nie kumuliert. |
| Wer legt Abrechnungsparameter fest? | B05, B09 | Nur OKUN (Superadmin-Weg, `setTenantBillingRules`), nicht der Kunde selbst – sonst könnte ein Kunde seine eigene Abrechnung beeinflussen. Kunden sehen die hinterlegten Parameter in der Abrechnung. |
| Testverbindungen | I09, I12, MASTER_PROMPT | Im Integrationscenter können klar gekennzeichnete Testverbindungen (Sandbox-Adapter) hergestellt werden, um Abläufe ohne echte Konten zu prüfen. In Produktion standardmäßig aus (`SANDBOX_CONNECTIONS`). Über Testverbindungen veröffentlichte Kampagnen tragen überall das Kennzeichen „Testmodus“ und zählen nicht als laufend. |
| Live-Publishing | P02, P05, I17–I18 | Die Publishing Engine ist vollständig; Live-Adapter für Meta Marketing API und Google Ads API werden erst nach App-Review bzw. API-Zugang angebunden. Bis dahin ist eine Live-Veröffentlichung in der Startprüfung blockiert. |
| Creative-Rendering | S31, S33 | Die veröffentlichungsfähige Fassung (Basisbild + Ebenen) wird im Editor per Canvas als PNG gerendert und als eigene Datei gespeichert; das Original bleibt unverändert. Ein serverseitiger Renderer ist für Video/Karussell vorgesehen. |
| Testbilder | S02 | Ohne OpenAI-Zugang erzeugt der Testadapter SVG-Testbilder mit der Aufschrift „TESTBILD“. Prüfhinweis „Rechte: Testbild – vor echter Veröffentlichung ersetzen“. Live-Plattformen akzeptieren kein SVG – zusätzliche Sperre. |
| Natives Leadformular | P22 | Für Meta-Sofortformular und Google-Lead-Formular-Asset ist eine Datenschutz-URL Pflicht (Startprüfung blockiert ohne). Fragen max. 3, Kontaktfelder mindestens E-Mail oder Telefon. |
| Sammelaktionen im Lead Center | LC22 | Werden als einzelne, je Lead protokollierte Aktionen ausgeführt; Teilerfolge werden angezeigt. „Verloren“ nur einzeln (Pflichtgrund). |
| Setter-Start nach Lead-Eingang | WA, LC33 | Bis das Setter-Modul umgesetzt ist, wird kein Versand ausgelöst; der Grund (z. B. kein Opt-in, kein aktiver Setter) wird am Lead protokolliert. |
| Leserechte | I37, SA37 | Jeder Lese-Endpunkt hat eine ausdrückliche Rollenberechtigung (fail closed). Preis-/Tarifdetails eines Leads sehen nur Rollen mit Abrechnungsrecht. |
| Herkunftsnachweis für die Abrechnung | S. 99–101, F04, F31 | Abrechenbar nur mit nachweisbarem Bezug zu einer über OKUN **live** veröffentlichten Kampagne: native Plattformformulare, veröffentlichte Anzeige (Parameter `oa` bzw. Plattform-Anzeigen-ID), Klick-ID der Plattform oder die OKUN-Kampagnenkennung in `utm_campaign` (`okun-<kampagne>`). Eine frei setzbare `utm_source` allein genügt nicht. Organische Meta-Leads (Seitenformular ohne Anzeige) werden übernommen, aber nie abgerechnet. Die Regel ist ein Vorschlag und über Reklamationen überprüfbar. |
| Zuordnungsparameter in Ziel-URLs | F04, P29 | Nur an von OKUN gehostete Formulare/Seiten werden `oa` und UTM-Kennungen angehängt; externe Websites des Kunden bleiben unverändert (dort zählen die Klick-IDs der Plattform). |
| Spam-Schutz Webformulare | F36 | Signiertes Render-Token (24 h), Mindestausfüllzeit 3 s, Honeypot, Rate-Limits je IP, Herkunftsprüfung, serverseitige Bewertung. Auffällige Eintragungen gehen in die Abrechnungsprüfung statt in die Abrechnung. Ein CAPTCHA-Dienst (z. B. Turnstile) ist nicht angebunden – Entscheidung offen (Datenschutz/Conversion). |
| Native und Web-Formulare | F01, F29 | Native Plattformformulare (Meta-Sofortformular, Google-Lead-Formular) werden im Anzeigenmanager gepflegt (Plattformgrenzen); OKUN-Webformulare im Builder. Ein gemeinsamer Builder für alle Ausgabewege (F28: Kompatibilitätsprüfung je Plattform) folgt, sobald Live-Adapter verfügbar sind. |
| Google-Lead-Webhook-Schlüssel | API03 | Der `google_key` wird je Verbindung aus `GOOGLE_LEAD_FORM_WEBHOOK_KEY` abgeleitet; die Webhook-URL enthält die Verbindungs-ID (`/api/webhooks/google-leads/<verbindung>`). Ein Schlüssel öffnet nie eine fremde Verbindung. |
| Meta-Leadabruf | API02 | Implementiert (Graph API, Abruf im Worker mit Wiederholung), aber mangels App Review (`leads_retrieval`) nicht gegen echte Konten getestet. Ohne Konfiguration wird das Ereignis als „nicht konfiguriert“ protokolliert – kein stiller Erfolg. |
| Landingpage-Hosting und eigene Domains | L03, L31, L32 | Seiten laufen unter der stabilen Adresse `PAGES_BASE_URL/<firma>/<seite>`; `/p/…` muss am Hosting auf die API zeigen. Eigene Domains (DNS-Verifizierung, Zertifikat), CDN und Backups hängen an der offenen Hosting-Entscheidung (Datenmodell `domains` vorbereitet). |
| A/B-Tests für Seiten | L11, L35 | Nicht freigeschaltet: stabile Variantenbindung setzt ein freigegebenes Consent-Konzept voraus. Bis dahin Varianten als eigene Seiten. |
| Meta Pixel / Google-Tag auf Seiten | L04, L33 | IDs können hinterlegt werden, werden aber erst nach Freigabe des Consent-Konzepts eingebunden (Startprüfung weist darauf hin). Eigene Messung ohne Cookies (Sitzungs-ID nur in sessionStorage). |
| Referenzen und Werbeaussagen | L19, L22 | Referenzen werden nur mit Quelle und ausdrücklicher Bestätigung veröffentlicht; KI erzeugt keine Referenzen. Aussagen wie „Garantie“, „Nr. 1“ oder Kundenzahlen erzeugen einen Prüfhinweis. |
| Editor-Leinwand | L02, L40 | Die Leinwand rendert mit demselben Renderer wie die Live-Seite in einem iframe ohne Skriptausführung (`sandbox="allow-same-origin"`); Klicks wertet der Editor aus. |

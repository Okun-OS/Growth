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
| WhatsApp-Gesprächskosten | WA38, WA40, S. 84 | Nicht abgebildet und nicht erfunden: Wer die Plattformkosten trägt und ob es Tarifgrenzen gibt, ist offen. Bis dahin begrenzt ein Tageslimit je Setter die Kontaktaufnahmen (Betriebsparameter, Standard 200). |

## Technisch

| Thema | Konzeptstelle | Stand |
|---|---|---|
| Backend-Hosting für API/Worker | API14 | offen; Prozesse sind containerfähig |
| Meta App Review, Google Ads API-Zugang, WhatsApp Tech-Provider | T01, T02, API01–API06 | offen (Zugänge fehlen) – Testadapter aktiv |
| Messintervalle, Abbruchfenster, Attribution, Consent-Implementierung | A05–A12 | Parameter vorbereitet; Optimization Engine nutzt vorläufige Betriebsparameter (siehe unten) |
| Rollenmatrix | SA37, U | Vorschlag in `ROLLENMATRIX.md` |
| Lösch- und Aufbewahrungsfristen | LC39, SA39 | offen; Datenmodell unterstützt Archivierung/Purge |
| Datenregion, internationale Übermittlung | API22, AI05 | offen; EU-Region für Supabase vorgesehen |
| Modell-IDs/Preise erneut verifizieren | AI01, API22 | Modell-IDs in offiziellen SDK-Typen vorhanden; Live-Test ausstehend |
| Malware-Scan für Uploads | S14, U11 | Dateityp-Prüfung umgesetzt; Virenscanner-Anbindung offen |
| WhatsApp Tech-Provider / Embedded Signup | WA38 | Cloud-API-Adapter und Webhook (`/api/webhooks/whatsapp`) implementiert; Embedded Signup, WABA, Rufnummer und echte Vorlagenprüfung ausstehend – bis dahin Testverbindung (keine Zustellung). |
| Kalender-Liveadapter | WA22–WA25, I21 | Buchungslogik vollständig (nur geprüfte Slots, erneute Prüfung, Alternativen); Google Calendar, Microsoft Graph und Cal.com benötigen eigene OAuth-Apps. Bis dahin Testkalender. |
| Aufbewahrung von Chatverläufen | WA39, LC39 | Löschfristen für Gespräche/Nachrichten sind rechtlich festzulegen; Datenmodell unterstützt Schließen und Purge. |
| KI-Verarbeitung von Chatinhalten | WA39, AI05 | Gesprächsinhalte und Lead-Antworten gehen zur Antwortgenerierung an den konfigurierten KI-Anbieter (nur Daten des Mandanten, keine Geheimnisse). AVV/Datenregion mit dem Anbieter vor Livebetrieb klären. |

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
| Setter-Start nach Lead-Eingang | WA10, WA11, LC33 | Start nur bei aktivem Setter (Standard-Setter = Gesamtschalter), für die Kampagne aktiviertem Setter, aktivierter Quelle, dokumentiertem WhatsApp-Opt-in, gültiger Mobilnummer, ohne Kontaktstopp/Sperrliste und mit genehmigter Vorlage. Testleads und Dubletten nie. Gründe werden am Lead protokolliert. Ein Kontakt hat höchstens ein offenes Gespräch (ein WhatsApp-Chat je Rufnummer). |
| Versand und Wiederholung | WA40 | Jeder Versand läuft als Job; direkt davor wird unter Zeilensperre erneut geprüft. Bei ungeklärtem Ergebnis (Zeitüberschreitung, Serverfehler) wird **nicht** automatisch wiederholt – die Nachricht erscheint als „Zustellstatus ungeklärt“; eine spätere Statusmeldung der Plattform klärt sie. Nur eindeutig nicht gesendete Versuche (Rate-Limit, Verbindungsaufbau) werden wiederholt. |
| Opt-out-Erkennung | WA21, WA39 | Eindeutige Formulierungen (z. B. „STOP“, „abmelden“, „keine Nachrichten mehr“, „löschen Sie meine Daten“) und die KI-Einstufung „opt_out“ lösen sofort Widerruf, Sperrliste und Stopp aus. Die Begriffsliste ist rechtlich zu prüfen. |
| Nicht freigegebene Aussagen | WA18, U32 | KI-Antworten mit Preisen, Prozentangaben oder Zusagen (Rabatt, Garantie, kostenlos), die nicht wörtlich in Angebot, Wissen, Einwandantworten oder Regeln stehen, werden nicht gesendet; der Chat geht mit Entwurf an einen Menschen. |
| Erstnachricht-Modus „KI-entworfen“ | WA09 | Außerhalb des 24-Stunden-Fensters ist nur die genehmigte Vorlage zulässig; KI-entworfene Erstnachrichten kommen nur bei eingehenden Nachrichten in Frage. |
| Setter ohne Sprachmodell | WA16, AI | Ohne OpenAI-/Anthropic-Zugang antwortet der Setter regelbasiert und deutlich als „Testmodus – keine KI“ gekennzeichnet; das dient nur Tests. |
| Kennzahlen des Setters | WA33 | Kohorte = Gespräche mit im Zeitraum gesendeter Erstnachricht. Terminquote = Leads mit vom Setter bestätigtem Termin / qualifizierte Leads derselben Kohorte; Reaktionszeit = Median bis zur nächsten gesendeten Antwort. Der Mockup-Wert 78,9 % wird nicht übernommen. |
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
| Schwellen der Optimization Engine | A02, A03, A09 | Vorläufige Betriebsparameter (`optimization-rules.ts`): Monitoring stündlich; Daten veraltet nach 48 h; CPL-Anstieg ab +30 % bei je ≥ Mindestleads (Standard 10); schwache Anzeige bei CTR < 50 % der übrigen (je ≥ 1.000 Impressionen, gesamt ≥ Mindestklicks); Leadqualität bei Rückgang des Anteils auf ≤ 70 %; Funnel-Abbruch bei Übergang < 50 % (≥ 50 Sitzungen); Lernphase je Kampagne (Standard 7 Tage); Wirkungskontrolle nach 7 Tagen. Freigabe der Werte offen. |
| Autopilot-Aktionen | A03, E16 | Ausgeführt werden nur „Anzeige pausieren“ und „Anzeige fortsetzen“ (auch als Rücknahme). Budgetverschiebung, automatische Creative-Varianten und Setter-Follow-up-Steuerung sind in der Regelauswahl sichtbar, aber deaktiviert, bis die Plattform-Budgetsteuerung bzw. die Module angebunden sind. |
| Kennzahlen aus Testverbindungen | A01, MASTER_PROMPT | Testadapter liefern keine Plattformkennzahlen; Kampagnen nur über Testverbindungen erhalten keine Optimierungsempfehlungen („zu wenig Daten“). |
| API- und Webhook-Grenzen | I33, I34 | Vorläufig: 300 API-Anfragen je Minute und Schlüssel; Schlüssel standardmäßig 1 Jahr gültig; Webhook-Zustellung mit bis zu 8 Versuchen (exponentieller Abstand, max. 1 h), Zeitlimit 10 s, keine Weiterleitungen. Nutzdaten werden nach erfolgreicher Zustellung sofort, nach endgültigem Fehlschlag nach 30 Tagen entfernt (bis dahin manuell wiederholbar). Leads über die API sind nur mit Anzeigenbezug (Klick-ID, OKUN-Kampagnenkennung) abrechenbar. |
| Wissenspflege: Prüfintervall | U28, U36 | Vorläufig 180 Tage (`KNOWLEDGE_REVIEW_INTERVAL_DAYS`); danach Hinweis zur erneuten Bestätigung. Abgelaufene Einträge werden nicht genutzt, aber nicht automatisch geändert. |
| Website-Import: Grenzen | U10, O19 | Vorläufig max. 20 Seiten je Abruf, 2 MiB je Seite, 90 s Gesamtzeit, robots.txt (eigene Gruppe „OKUNGrowthBot“, sonst `*`), Seiten mit `noindex`/`noai` werden übersprungen, nur dieselbe Website. Ob zusätzlich eine Domain-Verifizierung verlangt wird, ist offen. |
| Virenprüfung Dokumente | U11, O20 | ClamAV (clamd, INSTREAM) als Adapter umgesetzt; Betrieb des Dienstes (eigener Container oder Anbieter) ist festzulegen. In Produktion ist der Dokument-Import ohne eingerichtete Prüfung gesperrt. |
| Aufbewahrung importierter Rohtexte | U39, U40 | Abschnitte importierter Quellen (`knowledge_source_segments`) bleiben bis zur Archivierung bzw. Löschung der Quelle erhalten; Löschfristen und Export sind mit dem Datenschutzkonzept festzulegen. |
| Widerspruchserkennung | U28, U36 | Deterministisch für Preisangaben (Angebot ↔ Eintrag, Einträge zum selben Angebot) und abweichende Doppeleinträge. Semantische Widersprüche (z. B. Standort, Leistungsumfang) per Sprachmodell folgen nach Freigabe der KI-Kosten. |
| KI-Extraktion beim Import | U10, U11 | Über die Aufgabe „classification“ (Modellregister, Kostenlimit); jede Aussage muss ein wörtliches Zitat aus dem Abschnitt enthalten, Beträge müssen im Abschnitt vorkommen – sonst wird der Vorschlag verworfen. Ohne Sprachmodell regelbasiert nach Überschriften. |
| Synchronisierungsintervalle | I29, I30 | Vorläufig: Kampagnenstatus alle 15 Minuten, Integrationswartung stündlich (Ablauf von Rechten, automatische Wiederholung fehlgeschlagener CRM-Übertragungen, Vorlagenstatus), Daten gelten nach 24 Stunden als veraltet (je Mandant einstellbar). Abstimmung mit den Rate Limits der Anbieter nach Live-Zugang. |
| Eingehende CRM-Synchronisierung | I20, I25 | Richtung und Konfliktregel sind konfigurierbar; der Abruf aus dem CRM (CRM → OKUN) folgt mit den Live-Adaptern. Bis dahin überträgt OKUN nur ausgehend. |
| Support-Zugriff: Dauer und erlaubte Aktionen | SA16 | Vorläufig 15–240 Minuten je Sitzung, höchstens eine offene Sitzung je Mitarbeiter:in und Kunde. Schreibzugriff nur nach Freigabe durch eine zweite Person mit Rolle Geschäftsführung und nur für: Verbindung testen, fehlgeschlagene CRM-Übertragungen wiederholen, Kampagnenstatus abgleichen, Setter pausieren. Kosten verursachende Aktionen sind ausgeschlossen. Der Kunde wird bei Start, Freigabe und jeder Aktion benachrichtigt. Ob der Kunde vorab zustimmen muss (statt Information), ist mit Datenschutz/AGB zu klären. |
| Geschäftsentwicklung: Definitionen | SA33 | Aktiv = gültiger Tarifvertrag zum Monatsende (ohne Verträge, die auf eine Zahlungsmethode warten); Abgang = Vertrag am Ende des Vormonats, keiner am Monatsende; Abo-MRR = Summe aktiver Growth-Subscription-Verträge; Performance-Umsatz = Netto der Performance-Rechnungen nach Leistungsmonat; Gutschriften separat. Abstimmung mit Buchhaltung/Steuerberatung offen. |
| Exporte und Aufbewahrung | SA35 | CSV (Semikolon, UTF-8 mit BOM), ohne Namen, E-Mail-Adressen oder Telefonnummern von Leads; Zeitraum höchstens 13 Monate je Export; jeder Export im Audit-Log. Weitere Formate (XLSX) und eine Ablage erzeugter Exporte sind nicht vorgesehen, bis Bedarf besteht. |

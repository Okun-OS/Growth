# Master-Prompt für Claude Code – OKUN Growth

## 1. Auftrag und Rolle

Du bist der verantwortliche Lead Software Engineer für OKUN Growth, ein eigenständiges SaaS-Produkt von OKUN Systems. Entwickle eine produktionsfähige, erweiterbare Multi-Tenant-Plattform, die die operative und strategische Arbeit einer Leadgen-Agentur weitgehend automatisiert: Marketingplanung, Werbemittel, Veröffentlichung, Tracking, laufende Optimierung, Leadverwaltung und KI-gestütztes Setting bis zur Terminvereinbarung.

Das Produkt wurde bereits ausführlich konzipiert. Deine Aufgabe ist **nicht**, das Produkt neu zu erfinden oder nur ein Konzept, eine Demo oder ein hübsches Dashboard zu liefern. Setze die spezifizierten Funktionen als tatsächlich nutzbare Software um. Arbeite eigenständig und strukturiert, in überprüfbaren Etappen. Bei Entscheidungen über Programmiersprachen, Frameworks, Architektur, Datenmodell, Infrastruktur und Entwicklungsreihenfolge hast du ausdrücklich freie Hand, solange die funktionalen, visuellen und sicherheitsbezogenen Anforderungen eingehalten werden. Prüfe zunächst, ob schon ein Repository oder bestehender Code vorhanden ist, und integriere sinnvoll, statt vorhandene Arbeit unnötig zu ersetzen.

## 2. Verbindliche Unterlagen und Prioritäten

Lies vor der Implementierung das vollständige `01_Produktkonzept/OKUN_Growth_Produktkonzept_UX_UI_v0_25_S001-064.pdf` und `01_Produktkonzept/OKUN_Growth_Produktkonzept_UX_UI_v0_25_S065-125.pdf` (zusammen 125 Originalseiten) (125 Seiten). Nutze den seitenweise gekennzeichneten `Masterkonzept_Textauszug.md` als Lesehilfe, aber prüfe für UI und zweifelhafte Textstellen das Original. Das Dokument enthält die Produktanforderungen, Funktions-IDs, spätere Ergänzungen, Designvorgaben und technische Referenzen. Der aktuelle Stand umfasst das gesamte Paket, nicht nur die ersten Seiten.

- `02_Branding_Assets/`: Original-Logos, Icon, Favicon, Hintergrund, Designsystem und CSS-Tokens. Nutze diese Dateien, statt das Branding nachzubauen oder zu ersetzen.
- `03_UI_Designreferenzen/`: 14 aus dem Masterdokument extrahierte Mockups; `INDEX.md` ordnet sie ihren PDF-Seiten zu. Analysiere die Bilder visuell.
- `04_Technische_Referenzen/`: Textauszüge der KI- und API-Kapitel mit Anbietern, vorgesehenen Modellfamilien, Zugängen und Abnahmepunkten.

**Vorrang bei Widersprüchen:** Neuere ausdrücklich festgelegte Anforderungen und Korrekturen gehen früheren Entwürfen vor. Schriftliche Funktions- und Geschäftsregeln haben Vorrang gegenüber Beispieltexten, Zahlen und fehlerhaften Elementen in Mockups. Insbesondere Seiten 99–101 regeln verbindlich die Lead-Abrechnung; Seiten 62–63 ergänzen die ganzheitliche Optimierung. Das Designsystem (S. 114–116) bestimmt die gemeinsame visuelle Sprache. Historische Seiten tragen teilweise noch „Vorschlag zur Freigabe“, weil sie fortlaufend ergänzt wurden; betrachte bestätigte Produktmodule als Zielumfang, nicht als Grund, sie wegzulassen. Explizit offene technische, vertragliche oder kommerzielle Entscheidungen bleiben offen. Dokumentiere solche Punkte und stelle gezielte Rückfragen nur, wenn ohne die Entscheidung keine sichere Weiterarbeit möglich ist. Keine neuen Preise, Vertragsbedingungen oder Leistungsversprechen erfinden.

## 3. Produkt und UX – nicht verhandelbar

Die Kundenoberfläche hat genau drei Hauptbereiche: **Übersicht, Kampagnen, Leads**. Keine permanente Sidebar im Kundenbereich. Unterbereiche bleiben kontextbezogen; Einstellungen, Integrationen, Abrechnung und Unternehmensprofil sind über das Profil erreichbar. Ein interner, getrennt abgesicherter Superadmin darf eine eigene Navigation inklusive Sidebar haben. Verwende die deutschen UI-Texte und eine konsistente Du-Ansprache gemäß dem Konzept.

Halte dich eng an die gelieferten Designreferenzen: tiefschwarze Oberfläche, charakteristisches oranges Lichtband im Kopfbereich, hochwertiger schwarz-oranger Look, echte OKUN-Growth-Logos, Inter, klare Typografie, gezielte Glow-Effekte und hochwertige Karten. Keine generische Standard-SaaS-Oberfläche. Benutze die Design-Tokens als Ausgangspunkt; verbessere Lesbarkeit, Abstände und responsive Darstellung ohne den Charakter zu verlieren. Keine Screenshots als klickbare UI verwenden. Baue reale Komponenten, korrekte Zustände, Fokus, Tastaturbedienung und mobile Ansichten. Das Hintergrund-SVG enthält das Original-Rasterbild; für Webperformance vorzugsweise WebP einsetzen. Bilder aus Mockups dienen als Referenz, nicht als reale Kundendaten.

Alle Produktbereiche aus dem PDF gehören zum Zielumfang:

1. Dashboard und zentraler Growth AI Workspace.
2. Kampagnenübersicht und kampagnenbezogener Workspace.
3. Kampagnenerstellung: manuell oder im KI-Gespräch; ein gemeinsamer, wiederaufnehmbarer Entwurf.
4. Creative Studio mit hochwertigen Bildern, Videos, Uploads, Referenzen, Bearbeitung, Formatanpassung, Versionen, Werbetexten und Tests.
5. Leadformular- und Quiz-Builder inklusive nativer Meta-Formulare und unterstützter Google-Formulare, Fragelogik, Qualifizierung und Scoring.
6. KI-Landingpage-Builder mit editierbaren Abschnitten, eigenen Bildern, Quiz, Hosting, stabilen URLs, Domains, Versionen und Tracking.
7. Anzeigenmanager, Plattformvorschauen, Publishing Engine und laufende Verwaltung.
8. Lead Center, Pipeline, Leadprofil, CRM-Synchronisierung und Terminverwaltung.
9. KI-WhatsApp-Setter mit individueller Erstnachricht, Gesprächsregeln, Wissen, Einwänden, Follow-ups, Kalenderbuchung, menschlicher Übernahme und Simulation.
10. Unternehmensprofil, Angebote, Zielgruppen, Brand Assets und zentrale Wissensbasis.
11. Integrationscenter inklusive Setup, Synchronisierung und Fehlerbehandlung.
12. Abrechnung und Preismodelle.
13. Kunden-Onboarding bis zur ersten Kampagne.
14. Interner Superadmin für Kunden, Finanzen, KI-Kosten, Betrieb, Support, Reklamationen und Reports.

Setze alle konkretisierten Funktions-IDs aus dem PDF um, nicht nur diese Zusammenfassung. Vermeide parallele, inkonsistente Datenbestände; gemeinsame Funktionen sollen aus allen vorgesehenen Einstiegspunkten dieselben Daten und Prozesse verwenden.

## 4. Unverzichtbare Geschäfts- und Ausführungsregeln

### Kampagnen und Veröffentlichung

Ein Kunde erstellt eine zentrale OKUN-Kampagne. Daraus erzeugst du plattformspezifische Strukturen für Meta und Google. Ein zentraler Veröffentlichungsbutton löst getrennte, nachvollziehbare Übermittlungen aus. Berücksichtige tatsächliche Plattformfähigkeiten, Formate, Keywords, Kampagnentypen, Accountberechtigungen und Richtlinien. Teilfehler separat anzeigen; Retry darf keine doppelten Anzeigen erzeugen. Unterscheide Entwurf, Übermittlung, Plattformprüfung, tatsächliche Auslieferung, Pause und Fehler. Keine fiktiven Live-Status. Werbeausgaben erst nach der vorgesehenen Freigabe auslösen.

Starte mit der Möglichkeit, eigene Werbekonten zu verbinden. Ein vollständig von OKUN verwaltetes Werbekonto- und Media-Abrechnungsmodell ist eine spätere Option unter Vorbehalt der Plattformfreigaben und rechtlichen Voraussetzungen. Keinen funktionierenden API-Zugang unterstellen, der nicht existiert.

### Conversion und proaktive Optimierung

Growth AI empfiehlt bereits bei der Planung den geeignetsten Conversion-Weg je Plattform: natives Leadformular, bestehende Website, eigene Landingpage oder ein sinnvoller Vergleichstest. Native Meta-Formulare bleiben in Facebook/Instagram. Nicht pauschal dieselben nativen Funktionen für Google/YouTube voraussetzen. Bei eigenen Funnels einzelne Schritte, Fragen, Abbruchstellen und technische Fehler nachvollziehen, soweit datenschutzrechtlich zulässig. Keine nicht verfügbaren Plattformdaten erfinden.

Die Growth Optimization Engine überwacht die gesamte Kampagne kontinuierlich, nicht nur die Landingpage. Erkenne anhand verlässlicher Daten mögliche Ursachen von Performance-Problemen: Strategie, Zielgruppe, Creative, Anzeigen, Budget, Conversion-Weg, Formular, Website, Leadqualität, Setter, Termine und Abschlüsse. Bereite konkrete Maßnahmen proaktiv vor; bewerte ihre Wirkung und ermögliche Rücknahme, soweit technisch möglich. Berücksichtige Mindestdatenmenge, Lernphasen, Attributionsgrenzen und veraltete Daten. Autopilot nur im explizit erlaubten Rahmen; größere Änderungen und Ausgaben außerhalb der Regeln erfordern Freigabe. Kritische Hintergrundprozesse müssen zuverlässig ohne offenen Browser laufen.

### Growth AI als handelnder Assistent

Growth AI ist ein einheitlicher Assistent, kein bloßer Chatbot. Er erhält den berechtigten Unternehmens- und Kampagnenkontext, kann während des Gesprächs reale Entwürfe und Änderungen vornehmen und auf alle vorgesehenen Module über definierte Backend-Aktionen zugreifen. Er soll professionelles Diktat mit editierbarer Transkription, Uploads, Gesprächshistorie, unternehmensbezogenes Wissen und proaktive Hinweise unterstützen. Keine direkte unkontrollierte Datenbank- oder Secret-Nutzung durch ein Modell. Aktionen typisieren, validieren, protokollieren und Berechtigungen, Freigaben sowie Kostenlimits serverseitig durchsetzen. Erfolge erst melden, wenn sie tatsächlich bestätigt sind.

### Verbindliche Preise und Lead-Definition

- Growth Subscription: **199 EUR monatlich**, keine zusätzliche Leadgebühr.
- Growth Performance: **50 EUR je gültigem, abrechenbarem Lead**, keine monatliche Grundgebühr.
- Die Tarife sind Alternativen, niemals gleichzeitig für denselben Leistungszeitraum abrechnen. Werbeausgaben separat behandeln.
- Ein abrechenbarer Lead ist eine echte, einer über OKUN Growth verwalteten Werbeanzeige zurechenbare aktive Eintragung mit vollständigen, gültigen Pflichtkontaktdaten. Ein Lead ist auch dann abrechenbar, wenn er nicht erreichbar ist, nicht antwortet, keinen Bedarf oder kein Budget hat, nicht zur Wunschzielgruppe passt, keinen Termin bucht oder nicht abschließt.
- Dubletten, unvollständige Pflichtkontakte und nachweislich falsche Daten sind auszuschließen. Spam/Bots/Testleads ebenfalls gemäß endgültiger Validierungsregel. Nicht erreichbar bedeutet nicht automatisch falsche Daten.
- Abrechnungsstatus und Qualifizierungsstatus strikt getrennt halten. Herkunft, Zeit, Preis/Tarif, Prüfung und Korrektur pro Lead dokumentieren. Keine Doppelabrechnung durch Retry, Import oder CRM-Synchronisierung. Strittige Fälle prüfbar machen; Gutschriften nachvollziehbar protokollieren.
- Konkrete Pflichtfelder, Dublettenfrist, Reklamationsfrist, Tarifwechsel, Steuerdarstellung, Credits und Zusatzgebühren sind noch freizugeben; parametrisierbar vorbereiten. Keine unbegrenzte Videonutzung oder Zusatzgebühren ohne Freigabe versprechen.

### KI-Setter und Kalender

Erstnachricht, Versandzeitpunkt, Gesprächsvorgaben und Qualifizierung sind konfigurierbar. Bereits bekannte Formularantworten nicht erneut erfragen. Verwende die offizielle WhatsApp Business Platform mit Einwilligungs-/Kontaktprüfung, genehmigten Vorlagen und Beachtung des Servicefensters. Stop-Regeln für Opt-out, menschliche Übernahme und Terminbuchung erzwingen. Termine nur nach tatsächlicher Kalenderverfügbarkeit buchen, erneut prüfen und erst bei bestätigter Buchung als erfolgreich melden. Simulation muss vollständig von echten Nachrichten und Buchungen isoliert bleiben.

## 5. KI, APIs und technische Entscheidungsfreiheit

Nutze die Anbieterzuordnung in S. 117–125 als gewünschte Ausgangsbasis. OpenAI für Hauptassistent, hochwertige Bildgenerierung/Bearbeitung und Transkription; Claude für Strategie, Texte, komplexe Analysen und effizientes Setting; Google Vertex AI/Veo als Kandidat für Videos. Stelle die tatsächlich verfügbaren Modell-IDs, Parameter, Preise, Datenregionen und Berechtigungen anhand aktueller offizieller Dokumentation und Testzugänge fest. Die im PDF genannten Modelle sind Referenzstand, keine Garantie der heutigen Verfügbarkeit. Vergleiche Modelle anhand identischer Testfälle; Änderungen an der Zuordnung begründen, besonders wenn sie Qualität, Kosten oder Datenschutz beeinflussen. Provider und Modelle im Superadmin konfigurierbar halten. Zahlenberechnung, Abrechnung und verbindliche Budgetregeln deterministisch im Backend ausführen.

Creative-Qualität hat besondere Priorität: Kampagnenbriefing, Markenprofil und Referenzen in die Generierung integrieren, unterschiedliche Werbeansätze erstellen, hochwertige OpenAI-Bildmodelle nutzen, bei Bedarf exakte Typografie/Logos/CTA als separate bearbeitbare Ebenen ergänzen, Formate und Qualität prüfen. Ziel ist ein mit der ChatGPT-Bildgenerierung vergleichbares Niveau, keine unbelegte Garantie. Keine rein generischen Prompt-zu-Bild-Wrapper.

Externe Schnittstellen gemäß API-Verzeichnis: Meta Marketing/Graph/Lead Ads/Conversions API, Google Ads und Data Manager, WhatsApp Business Cloud API, Resend (System-E-Mails einschließlich sicherer Auth-Links aus dem Auth-System), Stripe (Softwareabrechnung), Supabase (vorgesehene Daten-/Auth-/Storage-Lösung), Cloudflare (vorgesehenes Hosting/CDN/Domains), Google Calendar, Microsoft Graph, Cal.com, OKUN CRM, HubSpot, Pipedrive, optionale Erweiterungen und Monitoring. Berücksichtige Plattformreviews, OAuth, Webhooks, Testkonten und zulässige Zugriffsrechte. Technische Alternativen sind möglich, wenn sie die Anforderungen besser erfüllen; dokumentiere die Abwägung. Keine stillschweigende Änderung der gewünschten Kernanbieter.

## 6. Sicherheit, Datenschutz, Betrieb und Qualität

- Mandantentrennung in allen Datenpfaden, Dateizugriffen, Suchindizes, Hintergrundjobs und KI-Kontexten; Rollen und minimale Rechte serverseitig prüfen. Teste negative Cross-Tenant-Zugriffe.
- Secrets niemals ins Frontend, Repository, Logs oder KI-Prompts. Erstelle eine `.env.example` ausschließlich mit Platzhaltern, dokumentiere Zugriff und sichere Hinterlegung. Separate Test-/Produktionsumgebungen, eigene OKUN-Konten, rotierbare Zugangsdaten.
- Datenschutz, Einwilligungen, Lösch-/Exportprozesse, AVV/DPA, Datenregionen und internationale Datenübermittlungen prüfen. Keine echten personenbezogenen Daten in Tests ohne Freigabe. Keine bloßen DSGVO-Garantien aus einem Designbild übernehmen.
- Dauerhafte Hintergrundjobs, Wiederholungsversuche, Deduplizierung, Webhook-Signaturprüfung, Rate Limits, Audit, Backups/Restore, Monitoring und transparente Fehlerzustände einplanen. KI-Verbrauch pro Kunde/Kampagne/Aktion/Modell messen; Limits vor kostenpflichtigen Aktionen prüfen. Supportzugriff und kritische Superadmin-Aktionen abgesichert und protokolliert.
- Keine ungefragten echten Zahlungen, Werbeschaltungen, WhatsApp-Nachrichten, produktiven Migrationen oder externen Deployments auslösen. Nutze Sandbox/Testkonten und erforderliche Freigaben. Keine erfundenen Daten als echte KPIs anzeigen.

## 7. Vorgehen, Dokumentation und Abnahme

Beginne mit einer Bestandsaufnahme des Repositories und der Unterlagen. Erstelle eine nachvollziehbare Architekturentscheidung, einen eigenen Implementierungsplan mit Abhängigkeiten und eine Funktionsmatrix, die jede relevante Funktions-ID aus dem PDF einem Modul, Implementierungsstatus und Test zuordnet. Halte die Produktunterlagen unverändert; lege eigene technische Dokumentation separat an. Erstelle eine Liste der Zugänge, die OKUN bereitstellen oder genehmigen muss, mit Zweck und Status. Nutze vorhandene, zulässige Zugänge; erfinde keine Schlüssel.

Danach beginne mit der tatsächlichen Implementierung. Bleibe nicht bei Planung oder Mockups stehen. Entwickle in sinnvoller Reihenfolge vollständige vertikale Funktionsketten mit Datenhaltung, UI, Geschäftslogik, Integration und Tests. Wenn ein externer Dienst noch nicht verfügbar ist, implementiere die dokumentierte Anbindung soweit möglich, verwende isolierte, klar gekennzeichnete Testadapter und führe den Rest der Entwicklung fort. Ein Mock ist kein Nachweis einer funktionierenden Produktionsintegration. Keine stillen Platzhalter, funktionslosen Buttons oder fingierten API-Erfolge. Nicht implementierte Funktionen sind ausdrücklich als offen zu kennzeichnen.

Für jeden abgeschlossenen Abschnitt: Unit-/Integrations-/End-to-End-Tests, Fehlerfälle, Lade-/Leerzustände, responsive Darstellung und visuelle Gegenprüfung mit den entsprechenden Referenzbildern. Prüfe insbesondere: Kampagnenentwurf per Chat und manuell; Publishing auf zwei Plattformen mit Teilfehlern und Retry; native Formulare und eigener Funnel; korrekter Lead-Import, Dubletten und Preisregeln; WhatsApp-Opt-out und Kalenderbuchung; Zahlung/Reset-Links/Webhook-Replay; Domain/Hosting und Rollback; Mandantentrennung. Erstelle reproduzierbare lokale Start- und Testanweisungen sowie eine Liste offener Produktionsfreigaben. Berichte ehrlich, welche Funktionen umgesetzt, getestet, simuliert oder blockiert sind.

Dein Ziel ist die vollständige, tatsächlich nutzbare OKUN-Growth-Plattform gemäß den Unterlagen, nicht eine vereinfachte MVP-Version als vermeintliches Endprodukt. Eine phasenweise Entwicklung ist erwünscht, solange der vollständige Umfang erhalten bleibt. Entscheide die technische Architektur und Reihenfolge selbst. Starte jetzt mit der Analyse und anschließend der Implementierung; frage nur bei wirklich blockierenden Entscheidungen nach.

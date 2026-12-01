# Retargeting

Ziel: Menschen erneut ansprechen, die schon Interesse gezeigt, aber noch keine Anfrage abgeschickt haben – ohne
erfundene Kennzahlen, mit ehrlicher Darstellung und nur auf zulässiger Rechtsgrundlage. Umsetzung in drei Stufen.

| Stufe | Was | Rechtsgrundlage / Voraussetzung | Stand |
|---|---|---|---|
| 1 | Meta-Interaktionszielgruppen + eigene Retargeting-Anzeigengruppe | Interaktionen auf Facebook/Instagram verarbeitet Meta; OKUN überträgt keine personenbezogenen Daten | umgesetzt |
| 2 | Einwilligungsbanner, Meta-Pixel + Conversions API, Google-Tag (Consent Mode v2) auf OKUN-Seiten und -Formularen; Website-Besucher als Retargeting-Quelle | Einwilligung nach § 25 TDDDG / Art. 6 Abs. 1 lit. a DSGVO, vorab blockiert | umgesetzt |
| 3 | Kundenlisten (Meta Custom Audience aus Kundendaten; Google Customer Match folgt) | nur Leads mit ausdrücklicher Werbe-Einwilligung | Meta umgesetzt, Google offen |

## Stufe 1 – Retargeting auf Meta

**Einstellung je Kampagne** (Einstellungen → „Retargeting auf Meta“, auch für Growth AI über `campaign.updateDraft`):
Anteil am Meta-Budget (10–50 %), Zeitfenster (7–180 Tage) und Quellen:

- *Formular geöffnet, aber nicht abgeschickt* – Meta-Ereignis `lead_generation_dropoff` am Sofortformular
  (Meta berücksichtigt Formular-Interaktionen höchstens 90 Tage),
- *Interaktion mit der Facebook-Seite oder ihren Anzeigen* – `page_engaged`,
- *Interaktion mit dem Instagram-Profil oder seinen Anzeigen* – `ig_business_profile_engaged`
  (nur mit verbundenem Instagram-Konto).

Mit Sofortformular werden alle, die das Formular abgeschickt haben (`lead_generation_submitted`, 90 Tage), aus der
Zielgruppe ausgeschlossen. Messaging-Ereignisse werden bewusst nicht genutzt (in Europa teils nicht verfügbar).

**Veröffentlichung** (Publishing Engine, idempotente Schritte, nur nach Freigabe):

1. Interaktionszielgruppe anlegen (`POST act_…/customaudiences`, Regel mit `inclusions`/`exclusions`, `prefill=1`) bzw.
   bei geänderten Quellen/Zeitfenster die Regel der bestehenden Zielgruppe aktualisieren.
2. Retargeting-Anzeigengruppe: gleiche Optimierung und Orte wie die Neukunden-Anzeigengruppe, `custom_audiences` =
   Interaktionszielgruppe, ohne Erweiterung durch Meta (`advantage_audience: 0`).
3. Budgetaufteilung: Neukunden + Retargeting = Meta-Budget der Kampagne (kaufmännisch gerundet, nie mehr als geplant).
   Bei laufenden Kampagnen wird die bestehende Anzeigengruppe angepasst.
4. Je Anzeige eine Retargeting-Variante mit demselben Creative (bei laufenden Anzeigen wird das Creative der
   bestehenden Anzeige übernommen).

Ausschalten pausiert die Retargeting-Anzeigengruppe und gibt der Neukunden-Anzeigengruppe das volle Budget zurück
(die Kampagne wird dabei nicht wieder eingeschaltet). Budgetänderungen über den Änderungsvorschlag teilen im
eingestellten Verhältnis auf. Änderungen an der Einstellung wirken erst mit der nächsten freigegebenen
Veröffentlichung; die Freigabe ist an genau diese Einstellung gebunden (Snapshot-Hash).

**Startprüfung:** Mindestens 1 € pro Tag je Anzeigengruppe (bei Gesamtbudget im Schnitt der Laufzeit); die
Nutzungsbedingungen für Custom Audiences müssen im Werbekonto akzeptiert sein (Link auf
`business.facebook.com/ads/manage/customaudiences/tos/?act=…`); Hinweis, dass Meta erst ausliefert, wenn die
Zielgruppe groß genug ist (bis dahin wird der Anteil nicht ausgegeben); ohne Sofortformular kein automatischer
Ausschluss bereits gewonnener Leads.

**Ergebnisse:** Kennzahlen der Retargeting-Anzeigen werden getrennt gespeichert (`platform_metrics_daily.segment =
'retargeting'`) und in den Einstellungen angezeigt; alle Kampagnensummen bleiben unverändert (Summe beider Segmente).
Die Größe der Zielgruppe (`approximate_count_lower_bound/upper_bound`) und ihr Zustand (`delivery_status` 200 bereit,
300 zu klein, ab 400 nicht nutzbar) kommen beim Statusabgleich von Meta. Der Testmodus liefert bewusst keine Größe
und keine Kennzahlen.

- *Besuch der OKUN-Landingpage ohne Anfrage* (ab Stufe 2) – Meta-Pixel, Seiten- und Formularpfade der Kampagne
  (`url i_contains /p/<unternehmen>/<seite>`), höchstens 180 Tage; wer per Pixel eine Anfrage gesendet hat (`Lead`),
  ist ausgeschlossen. Nur mit eingerichtetem Pixel und veröffentlichter Seite; neue Seiten aktualisieren die Regel.

**Grenzen:** nur Meta (Google-Suchkampagnen brauchen für Remarketing Stufe 2 oder 3); Formular-Interaktionen beziehen
sich auf das mit der Kampagne veröffentlichte Sofortformular. Getestet gegen einen Nachbau der Graph API
(`packages/core/test/retargeting.test.ts`), noch nicht gegen ein echtes Werbekonto.

## Stufe 2 – Einwilligung, Meta-Pixel + Conversions API, Google-Tag

**Einrichtung** (Einstellungen → „Tracking & Einwilligung“, Recht `integration:manage`, nicht für Growth AI):
Pixel-ID (Datensatz-ID), Conversions-API-Schlüssel aus dem Events Manager (nur schreibbar, AES-verschlüsselt, nie
wieder angezeigt, nie im Protokoll), optional Test-Code; Google-Tag-ID (`G-…` GA4 bzw. `AW-…` Google Ads) und optional
die Google-Ads-Conversion (`AW-…/Label`). Gilt für alle veröffentlichten OKUN-Landingpages und -Formulare mit
https-Datenschutz-Link. Ändern sich die eingesetzten Dienste, steigt die Einwilligungs-Version und Besucher werden
erneut gefragt; ein geänderter Test-Code ändert nichts.

**Banner** (`packages/renderer/src/client/consent.ts`): erscheint nur, wenn Tracking eingerichtet ist. „Nur
notwendige“ und „Alle akzeptieren“ gleich gestaltet, „Einstellungen“ mit Kategorien *Statistik* (GA4) und *Marketing*
(Meta-Pixel und Conversions API, Google Ads), Link zur Datenschutzerklärung der Seite, „Cookie-Einstellungen“ zum
Ändern/Widerrufen. Gespeichert wird nur die Auswahl (localStorage, Schlüssel je Unternehmen als Hash). Vor der
Einwilligung lädt die Seite nichts von Meta oder Google (E2E-Test fängt alle Anfragen ab); die CSP erlaubt die Ziele
nur bei eingerichtetem Tracking. Widerruf: Google erhält `consent update`, Meta `consent revoke`, Tracker-Cookies
(`_fbp`, `_fbc`, `_ga*`, `_gcl_*`) werden entfernt, die Seite lädt ohne Dienste neu. Eingebettete Formulare zeigen
keinen eigenen Banner und laden nichts – die umgebende Seite fragt und misst (Nachricht `okun-form:lead` nur vom
eigenen Ursprung und nur aus eigenen eingebetteten Formularen). Auf fremden Websites eingebettete Formulare senden
mangels Einwilligung nichts.

**Google** (Consent Mode v2, Basis-Implementierung): `gtag.js` wird erst nach Einwilligung geladen; vorher
`consent default` (alles `denied`), dann `consent update` gemäß Auswahl. GA4 nur mit Statistik-, Google Ads nur mit
Marketing-Einwilligung. Anfrage: `generate_lead` (GA4) bzw. `conversion` mit `transaction_id` = Ereignis-ID.

**Meta**: Pixel lädt erst mit Marketing-Einwilligung (`PageView`). Bei einer Anfrage erzeugt der Browser eine
Ereignis-ID; der Pixel sendet `Lead` mit dieser `eventID`, der Server sendet über die Conversions API dasselbe
Ereignis (`event_id`) → Meta zählt es einmal. Die Conversions API sendet nur, wenn die Einreichung die
Marketing-Einwilligung in der aktuellen Version trägt, der Lead neu ist und weder Test noch Spam ist. Inhalt:
E-Mail, Telefon, Vor-/Nachname, Ort, Land und Lead-ID nach Meta-Vorgaben normalisiert und SHA-256-gehasht; IP-Adresse,
Browserkennung sowie `_fbp`/`_fbc` ungehasht (IP und Browserkennung im Auftrag verschlüsselt). Ohne `appsecret_proof`,
da der Schlüssel dem Kunden gehört. Die Einwilligung wird am Lead gespeichert (`consent.tracking`). Fehler (z. B.
abgelaufener Schlüssel) erscheinen in den Einstellungen; vorübergehende Fehler werden wiederholt.

**Verantwortung:** Verantwortlicher für die Datenverarbeitung ist das Unternehmen (OKUN verarbeitet im Auftrag). Es muss
seine Datenschutzerklärung um die eingesetzten Dienste ergänzen; der Banner-Text ist ein Vorschlag von OKUN und vor dem
Livebetrieb rechtlich zu prüfen (siehe `OFFENE_PUNKTE.md`).

Tests: `apps/api/test/tracking-api.test.ts` (CSP, Banner, Schlüssel nie in Ausgaben, Conversions API gegen den
Graph-Nachbau inkl. Hashes, Einwilligungs-Versionen, Fehler), `e2e/tracking.spec.ts` (kein Laden vor Einwilligung,
Ablehnen, Ändern, Widerruf, Einwilligung in der Anfrage).

## Stufe 3 – Kundenlisten nur mit Werbe-Einwilligung

**Einwilligung:** Im OKUN-Formular (Einstellungen → „Werbe-Einwilligung anbieten“) erscheint ein eigenes, freiwilliges,
nicht vorausgewähltes Häkchen mit Text (Vorschlag von OKUN, rechtlich zu prüfen). Am Lead gespeichert:
`consent.marketing = { granted, at, source, text }`. Ohne Häkchen keine Aufnahme in Kundenlisten. Widerruf im Lead
Center („Widerruf vermerken“) gilt für alle Anfragen der Person (`granted: false`, `revokedAt`).

**Meta** (Einstellungen → Tracking & Einwilligung → „Kundenliste bei Meta einrichten“, nur Menschen mit Recht
`integration:manage`, nicht Growth AI): Custom Audience im verbundenen Werbekonto (`subtype CUSTOM`,
`customer_file_source USER_PROVIDED_ONLY`). Abgleich stündlich und nach jedem Widerruf: übertragen werden nur
SHA-256-Hashes von E-Mail (klein, getrimmt) und Telefon (nur Ziffern mit Ländervorwahl) aller Kontakte mit gültiger
Werbe-Einwilligung – keine Testleads, keine gelöschten Kontakte. Entfernt wird zuerst (Widerruf hat Vorrang), dann
hinzugefügt. OKUN speichert je Listeneintrag nur die Hashes, damit Personen auch nach Löschung ihrer Kontaktdaten
entfernt werden können; die Zeile verschwindet mit der Entfernung. „Liste löschen“ löscht die Custom Audience bei Meta
und alle Hashes bei OKUN. Testverbindung: nur simuliert, gekennzeichnet.

**Nutzung:** Standardmäßig werden Personen der Liste von neuen Meta-Anzeigengruppen (Neukunden und Retargeting)
ausgeschlossen (`excluded_custom_audiences`) – kein Werbebudget für bereits gewonnene Interessenten; abschaltbar.
Bestehende Anzeigengruppen werden nicht nachträglich geändert. Im Werbekonto steht die Liste zusätzlich für eigene
Zwecke (z. B. Lookalikes) zur Verfügung – im Rahmen der erteilten Einwilligung.

**Google Customer Match – offen:** Upload über die Data Manager API (`audienceMembers:ingest/remove`, Scope
`https://www.googleapis.com/auth/datamanager`, Einwilligungssignale `adUserData`/`adPersonalization`) ist recherchiert.
Fehlend: zusätzliche Google-Berechtigung im Zustimmungsbildschirm (Bestätigung durch Google), Zulassung des
Google-Ads-Kontos für Kundenlisten, Anlage der Liste (CONTACT_ID-Liste) und mindestens 100 Personen für die Nutzung.

Tests: `packages/core/test/customer-lists.test.ts` (nur mit Einwilligung, Hashes, Widerruf, Löschung, Liste löschen,
Testmodus, Rechte), `retargeting.test.ts` (Ausschluss bei Veröffentlichung), `apps/api/test/tracking-api.test.ts`
(Einwilligung im Formular mit Wortlaut).

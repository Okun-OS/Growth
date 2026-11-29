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

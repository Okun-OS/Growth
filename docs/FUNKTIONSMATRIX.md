# Funktionsmatrix OKUN Growth

Automatisch erzeugt aus dem Textauszug des Masterkonzepts V0.25 und `docs/funktionsstatus.json` (`pnpm matrix`). Stand: 2026-11-29.

**Statuslegende:** ✅ umgesetzt (Daten, Logik, UI bzw. API und Tests vorhanden) · 🟡 teilweise (Kern vorhanden, Lücken in „Hinweis“) · 🧪 Testadapter (vollständige Kette, externe Anbindung nur simuliert bzw. ohne Live-Zugang) · ⛔ blockiert (externer Zugang/Entscheidung fehlt) · 📄 dokumentiert (Prozess-/Freigabepunkt, keine Software) · ⬜ offen (noch nicht umgesetzt).

Ein Testadapter ist kein Nachweis einer funktionierenden Produktionsintegration.

## Zusammenfassung

547 Funktions-IDs erkannt. ✅ umgesetzt: 19 · 🟡 teilweise: 57 · ⬜ offen: 460 · ⛔ blockiert: 6 · 🧪 Testadapter: 3 · 📄 dokumentiert: 2

| Bereich | IDs | Status |
|---|---|---|
| Dashboard & Growth AI (S. 9–19) | 28 | ✅ umgesetzt: 5 · 🟡 teilweise: 1 · ⬜ offen: 22 |
| Kampagnenübersicht (S. 20–22) | 15 | ⬜ offen: 14 · 🟡 teilweise: 1 |
| Kampagnen-Workspace (S. 23–27) | 30 | ⬜ offen: 28 · 🟡 teilweise: 2 |
| Kampagnenerstellung (S. 28–33) | 24 | 🟡 teilweise: 22 · ⬜ offen: 2 |
| Kampagnenplattform, Anzeigenmanager & Publishing (S. 34–35, 64–70) | 40 | ⬜ offen: 40 |
| Creative Studio (S. 36, 41–47) | 40 | ⬜ offen: 40 |
| Leadformular- & Quiz-Builder (S. 37, 48–54) | 36 | ⬜ offen: 36 |
| KI-Landingpage-Builder (S. 38, 55–61) | 40 | ⬜ offen: 40 |
| Growth Autopilot, Tracking & Optimierung (S. 39, 62–63) | 12 | ⬜ offen: 12 |
| Technischer Freigabeplan (S. 40) | 3 | ⛔ blockiert: 3 |
| Lead Center (S. 71–77) | 40 | ⬜ offen: 29 · 🟡 teilweise: 8 · ✅ umgesetzt: 3 |
| KI-WhatsApp-Setter (S. 78–84) | 40 | ⬜ offen: 40 |
| Unternehmensprofil & Wissensbasis (S. 85–91) | 40 | ⬜ offen: 32 · 🟡 teilweise: 8 |
| Integrationscenter (S. 92–98) | 40 | ⬜ offen: 40 |
| Abrechnung & Preismodelle (S. 99–101) | 12 | ✅ umgesetzt: 6 · 🟡 teilweise: 4 · 🧪 Testadapter: 1 · ⬜ offen: 1 |
| Kunden-Onboarding (S. 102–107) | 40 | ✅ umgesetzt: 4 · ⛔ blockiert: 2 · 🟡 teilweise: 7 · ⬜ offen: 27 |
| Superadmin (S. 108–113) | 40 | ⬜ offen: 40 |
| KI-Modelle & API (S. 117–120) | 5 | 🟡 teilweise: 3 · ⛔ blockiert: 1 · ⬜ offen: 1 |
| Externe APIs (S. 121–125) | 22 | ⬜ offen: 16 · 🧪 Testadapter: 2 · 🟡 teilweise: 1 · ✅ umgesetzt: 1 · 📄 dokumentiert: 2 |

## Dashboard & Growth AI (S. 9–19)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| D01 | OKUN Growth Logo – freigegeben | 10 | Web-Shell | ✅ umgesetzt | apps/web/src/components/shell/AppShell.tsx | Playwright-Durchlauf (scripts/e2e) | Drei Hauptbereiche, keine Sidebar; Rückfrage bei ungespeicherten Änderungen; erneuter Klick scrollt nach oben |
| D02 | Übersicht – freigegeben | 10 | Web-Shell | ✅ umgesetzt | apps/web/src/components/shell/AppShell.tsx | Playwright-Durchlauf (scripts/e2e) | Drei Hauptbereiche, keine Sidebar; Rückfrage bei ungespeicherten Änderungen; erneuter Klick scrollt nach oben |
| D03 | Kampagnen – freigegeben | 10 | Web-Shell | ✅ umgesetzt | apps/web/src/components/shell/AppShell.tsx | Playwright-Durchlauf (scripts/e2e) | Drei Hauptbereiche, keine Sidebar; Rückfrage bei ungespeicherten Änderungen; erneuter Klick scrollt nach oben |
| D04 | Leads – freigegeben | 10 | Web-Shell | ✅ umgesetzt | apps/web/src/components/shell/AppShell.tsx | Playwright-Durchlauf (scripts/e2e) | Drei Hauptbereiche, keine Sidebar; Rückfrage bei ungespeicherten Änderungen; erneuter Klick scrollt nach oben |
| D05 | Benachrichtigungsglocke | 10, 14 | Benachrichtigungen | ✅ umgesetzt | core/modules/notifications.ts, web NotificationBell | — | Filter Alle/Ungelesen/Freigaben, gelesen markieren, E-Mail nach Präferenz über Worker |
| D06 | Benutzerprofil | 10, 14 | Profilmenü | 🟡 teilweise | web ProfileMenu | Playwright-Screenshot | Menü, Mandantenwechsel, Erscheinungsbild umgesetzt; einzelne Zielseiten folgen |
| D07 | Growth AI – Eingabefeld | 10, 14 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D07.1 | Audio aufnehmen | 18 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D07.2 | Professionelle Transkription | 18 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D07.3 | Prüfen und absenden | 18 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D07.4 | Fehler und Datenschutz | 18 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D08 | Growth AI – Absenden | 10, 14 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D08.1 | Universeller Zugriff | 19 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D08.2 | Während des Gesprächs arbeiten | 19 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D08.3 | Ergebnisse sichtbar machen | 19 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D08.4 | Rechte und Ausführung | 19 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D09 | Neue Kampagne starten | 11, 15 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D10 | Creatives erstellen | 11, 15 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D11 | Performance verbessern | 11, 15 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D12 | Mehr Termine generieren | 11, 15 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D13 | Generierte Leads | 11, 16 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D14 | Qualifizierte Termine | 11, 16 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D15 | Kosten pro Lead | 11, 16 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D16 | Neukunden | 11, 16 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D17 | Zeitraum auswählen | 12, 16 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D18 | Lead-Entwicklung | 12, 16 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D19 | KI-Analyse | 12, 17 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |
| D20 | Vorschlag ansehen | 12, 17 | Dashboard | ⬜ offen | Backend-KPIs vorhanden (core/modules/kpis.ts) | core-chain.test.ts (KPI-Regeln) | Oberfläche in Arbeit |

## Kampagnenübersicht (S. 20–22)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| K01 | Growth AI | 21 | Kampagnenübersicht | ⬜ offen | Backend: listCampaignRows, KPIs | — | Oberfläche in Arbeit |
| K02 | Aktive Kampagnen | 21 | Kampagnenübersicht | ⬜ offen | Backend: listCampaignRows, KPIs | — | Oberfläche in Arbeit |
| K03 | Generierte Leads | 21 | Kampagnenübersicht | ⬜ offen | Backend: listCampaignRows, KPIs | — | Oberfläche in Arbeit |
| K04 | Qualifizierte Termine | 21 | Kampagnenübersicht | ⬜ offen | Backend: listCampaignRows, KPIs | — | Oberfläche in Arbeit |
| K05 | Werbeausgaben | 21 | Kampagnenübersicht | ⬜ offen | Backend: listCampaignRows, KPIs | — | Oberfläche in Arbeit |
| K06 | Statusfilter | 21 | Kampagnenübersicht | ⬜ offen | Backend: listCampaignRows, KPIs | — | Oberfläche in Arbeit |
| K07 | Suche | 21 | Kampagnenübersicht | ⬜ offen | Backend: listCampaignRows, KPIs | — | Oberfläche in Arbeit |
| K08 | Sortieren | 21 | Kampagnenübersicht | ⬜ offen | Backend: listCampaignRows, KPIs | — | Oberfläche in Arbeit |
| K09 | Kampagnenkarte öffnen | 22 | Kampagnenübersicht | ⬜ offen | Backend: listCampaignRows, KPIs | — | Oberfläche in Arbeit |
| K10 | Drei-Punkte-Menü | 22 | Kampagnen | 🟡 teilweise | campaign.duplicate/archive/restore/deleteDraft | core-chain.test.ts | Pausieren/Fortsetzen über Publishing Engine folgt |
| K11 | Kampagnenstatus | 22 | Kampagnenübersicht | ⬜ offen | overallStatus(), Entwurfsfortsetzung | — | Oberfläche in Arbeit |
| K12 | Performance-Bewertung | 22 | Kampagnenübersicht | ⬜ offen | overallStatus(), Entwurfsfortsetzung | — | Oberfläche in Arbeit |
| K13 | Weiter bearbeiten | 22 | Kampagnenübersicht | ⬜ offen | overallStatus(), Entwurfsfortsetzung | — | Oberfläche in Arbeit |
| K14 | Neue Kampagne starten | 22 | Kampagnenübersicht | ⬜ offen | overallStatus(), Entwurfsfortsetzung | — | Oberfläche in Arbeit |
| K15 | Kennzahlen und Mini-Diagramm | 22 | Kampagnenübersicht | ⬜ offen | overallStatus(), Entwurfsfortsetzung | — | Oberfläche in Arbeit |

## Kampagnen-Workspace (S. 23–27)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| C01 | Alle Kampagnen | 24 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C02 | Titel / Stift | 24 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C03 | Status | 24 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C04 | Zeitraum | 24 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C05 | Growth AI anfragen | 24 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C06 | Drei-Punkte-Menü | 24 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C07 | Meta- / Google-Plattformchips | 24 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C08 | Plattform hinzufügen | 24 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C09 | Performance | 25 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C10 | Strategie | 25 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C11 | Creatives | 25 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C12 | Anzeigen | 25 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C13 | Leads | 25 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C14 | Automatisierung | 25 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C15 | Einstellungen | 25 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C16 | Kampagnen bearbeiten | 26 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C17 | Zielerreichung | 26 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C18 | Generierte Leads | 26 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C19 | Qualifizierte Termine | 26 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C20 | Kosten pro Lead | 26 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C21 | Neukunden | 26 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C22 | Performance-Entwicklung | 26 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C23 | Diagramm-Legende / Zeitraum | 26 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C24 | Aktive Creative-Vorschau | 27 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C25 | Alle Creatives anzeigen | 27 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C26 | Neues Creative erstellen | 27 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C27 | Empfehlung umsetzen | 27 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C28 | Details & Begründung | 27 | Kampagnen-Workspace | ⬜ offen | getCampaignDetail, campaignSeries | — | Oberfläche in Arbeit |
| C29 | To-do / Pfeil | 27 | Kampagnen-Aufgaben | 🟡 teilweise | campaignTask.create/toggle (Systemaufgaben nur per Entscheidung) | — | UI folgt |
| C30 | Aufgaben-Checkbox | 27 | Kampagnen-Aufgaben | 🟡 teilweise | campaignTask.create/toggle (Systemaufgaben nur per Entscheidung) | — | UI folgt |

## Kampagnenerstellung (S. 28–33)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| E01 | Einstieg und Moduswahl | 28 | Kampagnenerstellung | 🟡 teilweise | creationMode, gemeinsamer Entwurf | core-chain.test.ts | UI folgt |
| E02 | Ziel definieren | 28 | Kampagnenerstellung | 🟡 teilweise | campaign.createDraft/updateDraft mit gemeinsamem Patch-Schema | core-chain.test.ts | Backend vollständig, Assistent-UI folgt; Werbekontenprüfung (E06) mit Integrationscenter |
| E03 | Angebot auswählen oder anlegen | 28 | Kampagnenerstellung | 🟡 teilweise | campaign.createDraft/updateDraft mit gemeinsamem Patch-Schema | core-chain.test.ts | Backend vollständig, Assistent-UI folgt; Werbekontenprüfung (E06) mit Integrationscenter |
| E04 | Zielgruppe festlegen | 28 | Kampagnenerstellung | 🟡 teilweise | campaign.createDraft/updateDraft mit gemeinsamem Patch-Schema | core-chain.test.ts | Backend vollständig, Assistent-UI folgt; Werbekontenprüfung (E06) mit Integrationscenter |
| E05 | Plattformwahl | 29 | Kampagnenerstellung | 🟡 teilweise | campaign.createDraft/updateDraft mit gemeinsamem Patch-Schema | core-chain.test.ts | Backend vollständig, Assistent-UI folgt; Werbekontenprüfung (E06) mit Integrationscenter |
| E06 | Werbekonten verbinden | 29 | Kampagnenerstellung | 🟡 teilweise | campaign.createDraft/updateDraft mit gemeinsamem Patch-Schema | core-chain.test.ts | Backend vollständig, Assistent-UI folgt; Werbekontenprüfung (E06) mit Integrationscenter |
| E07 | Budget, Verteilung und Laufzeit | 29 | Kampagnenerstellung | 🟡 teilweise | campaign.createDraft/updateDraft mit gemeinsamem Patch-Schema | core-chain.test.ts | Backend vollständig, Assistent-UI folgt; Werbekontenprüfung (E06) mit Integrationscenter |
| E08 | Automatische Speicherung | 29 | Kampagnenerstellung | 🟡 teilweise | campaign.createDraft/updateDraft mit gemeinsamem Patch-Schema | core-chain.test.ts | Backend vollständig, Assistent-UI folgt; Werbekontenprüfung (E06) mit Integrationscenter |
| E09 | Strategie generieren | 30 | Strategie | 🟡 teilweise | campaign.generateStrategy (validierte KI-Ausgabe), saveStrategy, acceptStrategy | core-chain.test.ts | Ohne KI-Zugang Testmodus-Entwurf (gekennzeichnet) |
| E10 | Strategie bearbeiten | 30 | Strategie | 🟡 teilweise | campaign.generateStrategy (validierte KI-Ausgabe), saveStrategy, acceptStrategy | core-chain.test.ts | Ohne KI-Zugang Testmodus-Entwurf (gekennzeichnet) |
| E11 | Creatives und Werbetexte erstellen | 30 | Creatives | ⬜ offen | Datenmodell vorhanden | — | Creative Studio folgt |
| E12 | Creative prüfen und auswählen | 30 | Creatives | ⬜ offen | Datenmodell vorhanden | — | Creative Studio folgt |
| E13 | Conversion-Ort und Tracking | 31 | Leadprozess | 🟡 teilweise | conversionPaths mit Plattformregeln, leadProcess | core-chain.test.ts | UI folgt |
| E14 | CRM und Lead-Zuordnung | 31 | Leadprozess | 🟡 teilweise | conversionPaths mit Plattformregeln, leadProcess | core-chain.test.ts | UI folgt |
| E15 | WhatsApp-Setter optional | 31 | Leadprozess | 🟡 teilweise | conversionPaths mit Plattformregeln, leadProcess | core-chain.test.ts | UI folgt |
| E16 | Automatisierungsmodus | 31 | Automatisierung | 🟡 teilweise | campaign.setAutomation – Autopilot nur mit bestätigten Regeln | — | UI folgt |
| E17 | Gesamtvorschau | 32 | Prüfen & veröffentlichen | 🟡 teilweise | evaluateDraft (Startprüfung) | core-chain.test.ts | Publishing Engine folgt |
| E18 | Startprüfung | 32 | Prüfen & veröffentlichen | 🟡 teilweise | evaluateDraft (Startprüfung) | core-chain.test.ts | Publishing Engine folgt |
| E19 | Veröffentlichung freigeben | 32 | Prüfen & veröffentlichen | 🟡 teilweise | evaluateDraft (Startprüfung) | core-chain.test.ts | Publishing Engine folgt |
| E20 | Status und Ergebnis | 32 | Prüfen & veröffentlichen | 🟡 teilweise | evaluateDraft (Startprüfung) | core-chain.test.ts | Publishing Engine folgt |
| E21 | Handlungsfähiger Assistent | 33 | Growth AI & Entwurf | 🟡 teilweise | gemeinsame Aktionen, Revisionskonflikt, Aktionsprotokoll | core-chain.test.ts, foundation.test.ts | Chat-Workspace folgt |
| E22 | Synchroner Moduswechsel | 33 | Growth AI & Entwurf | 🟡 teilweise | gemeinsame Aktionen, Revisionskonflikt, Aktionsprotokoll | core-chain.test.ts, foundation.test.ts | Chat-Workspace folgt |
| E23 | Validierung und Zustandsmodell | 33 | Growth AI & Entwurf | 🟡 teilweise | gemeinsame Aktionen, Revisionskonflikt, Aktionsprotokoll | core-chain.test.ts, foundation.test.ts | Chat-Workspace folgt |
| E24 | Sicherheit und Wiederaufnahme | 33 | Growth AI & Entwurf | 🟡 teilweise | gemeinsame Aktionen, Revisionskonflikt, Aktionsprotokoll | core-chain.test.ts, foundation.test.ts | Chat-Workspace folgt |

## Kampagnenplattform, Anzeigenmanager & Publishing (S. 34–35, 64–70)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| P01 | Gemeinsamer Kampagnenentwurf | 34 |  | ⬜ offen |  |  |  |
| P02 | Publishing Engine | 34 |  | ⬜ offen |  |  |  |
| P03 | Veröffentlichung & Fehler | 34 |  | ⬜ offen |  |  |  |
| P04 | YouTube und Google | 34 |  | ⬜ offen |  |  |  |
| P05 | Eigene Konten (MVP) | 35 |  | ⬜ offen |  |  |  |
| P06 | Verwaltete Konten (Ziel) | 35 |  | ⬜ offen |  |  |  |
| P07 | Zahlungsabwicklung | 35 |  | ⬜ offen |  |  |  |
| P08 | Offene Voraussetzungen | 35 |  | ⬜ offen |  |  |  |
| P09 | Zurück-Navigation | 65 |  | ⬜ offen |  |  |  |
| P10 | Kennzahlen | 65 |  | ⬜ offen |  |  |  |
| P11 | Kampagne einrichten | 65 |  | ⬜ offen |  |  |  |
| P12 | Anzeigen verwalten | 65 |  | ⬜ offen |  |  |  |
| P13 | A/B-Tests | 65 |  | ⬜ offen |  |  |  |
| P14 | Automatisierung | 65 |  | ⬜ offen |  |  |  |
| P15 | Performance & Tracking | 65 |  | ⬜ offen |  |  |  |
| P16 | Optimierung | 65 |  | ⬜ offen |  |  |  |
| P17 | Einstellungen | 65 |  | ⬜ offen |  |  |  |
| P18 | Growth AI Assistent | 66 |  | ⬜ offen |  |  |  |
| P19 | Ziel & Strategie | 66 |  | ⬜ offen |  |  |  |
| P20 | Creatives auswählen | 66 |  | ⬜ offen |  |  |  |
| P21 | Werbetexte & Anzeigenformate | 66 |  | ⬜ offen |  |  |  |
| P22 | Conversion-Weg | 66 |  | ⬜ offen |  |  |  |
| P23 | Plattformen, Budget & Laufzeit | 66 |  | ⬜ offen |  |  |  |
| P24 | Plattformvorschau | 67 |  | ⬜ offen |  |  |  |
| P25 | Technische Startprüfung | 67 |  | ⬜ offen |  |  |  |
| P26 | Werbekonto verbinden | 67 |  | ⬜ offen |  |  |  |
| P27 | Zahlungsstatus & Kosten | 67 |  | ⬜ offen |  |  |  |
| P28 | Freigabeübersicht | 67 |  | ⬜ offen |  |  |  |
| P29 | Veröffentlichen | 67 |  | ⬜ offen |  |  |  |
| P30 | Publishing-Status | 68 |  | ⬜ offen |  |  |  |
| P31 | Teilfehler & Wiederholen | 68 |  | ⬜ offen |  |  |  |
| P32 | Anzeigenverwaltung | 68 |  | ⬜ offen |  |  |  |
| P33 | Schnellaktionen | 68 |  | ⬜ offen |  |  |  |
| P34 | Bearbeitung & Synchronisierung | 68 |  | ⬜ offen |  |  |  |
| P35 | Funnel & Tracking | 69 |  | ⬜ offen |  |  |  |
| P36 | Performance-Trend | 69 |  | ⬜ offen |  |  |  |
| P37 | A/B-Tests | 69 |  | ⬜ offen |  |  |  |
| P38 | Proaktive Empfehlungen | 69 |  | ⬜ offen |  |  |  |
| P39 | Autopilot & Änderungsverlauf | 69 |  | ⬜ offen |  |  |  |
| P40 | Sicherheit & KI-Aktionszugriff | 69 |  | ⬜ offen |  |  |  |

## Creative Studio (S. 36, 41–47)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| S01 | Creative Brief | 36 |  | ⬜ offen |  |  |  |
| S02 | Generierung | 36 |  | ⬜ offen |  |  |  |
| S03 | Editor und Varianten | 36 |  | ⬜ offen |  |  |  |
| S04 | Qualität und Freigabe | 36 |  | ⬜ offen |  |  |  |
| S05 | Zurück-Navigation | 42 |  | ⬜ offen |  |  |  |
| S06 | Creative-Kennzahlen | 42 |  | ⬜ offen |  |  |  |
| S07 | Generieren | 42 |  | ⬜ offen |  |  |  |
| S08 | Meine Creatives | 42 |  | ⬜ offen |  |  |  |
| S09 | Varianten & Tests | 42 |  | ⬜ offen |  |  |  |
| S10 | Brand & Assets | 42 |  | ⬜ offen |  |  |  |
| S11 | Performance | 42 |  | ⬜ offen |  |  |  |
| S12 | KI-Vorschläge | 43 |  | ⬜ offen |  |  |  |
| S13 | Eigene Idee und Sprache | 43 |  | ⬜ offen |  |  |  |
| S14 | Upload | 43 |  | ⬜ offen |  |  |  |
| S15 | Creative-Typ | 43 |  | ⬜ offen |  |  |  |
| S16 | Format | 43 |  | ⬜ offen |  |  |  |
| S17 | Variantenanzahl | 43 |  | ⬜ offen |  |  |  |
| S18 | Erweiterte Einstellungen | 43 |  | ⬜ offen |  |  |  |
| S19 | Generieren | 43 |  | ⬜ offen |  |  |  |
| S20 | Filter und Sortierung | 44 |  | ⬜ offen |  |  |  |
| S21 | Mehrfachauswahl | 44 |  | ⬜ offen |  |  |  |
| S22 | Drei-Punkte-Menü | 44 |  | ⬜ offen |  |  |  |
| S23 | Creative-Karte | 44 |  | ⬜ offen |  |  |  |
| S24 | Text | 45 |  | ⬜ offen |  |  |  |
| S25 | Bild | 45 |  | ⬜ offen |  |  |  |
| S26 | Elemente | 45 |  | ⬜ offen |  |  |  |
| S27 | Branding | 45 |  | ⬜ offen |  |  |  |
| S28 | KI-Tools | 45 |  | ⬜ offen |  |  |  |
| S29 | Typografie und Layout | 45 |  | ⬜ offen |  |  |  |
| S30 | Ebenen | 45 |  | ⬜ offen |  |  |  |
| S31 | Änderungen speichern | 45 |  | ⬜ offen |  |  |  |
| S32 | Editor schließen | 45 |  | ⬜ offen |  |  |  |
| S33 | Formate und Export | 46 |  | ⬜ offen |  |  |  |
| S34 | Varianten & A/B-Tests | 46 |  | ⬜ offen |  |  |  |
| S35 | Creative-Performance | 46 |  | ⬜ offen |  |  |  |
| S36 | Anzeigenübergabe | 46 |  | ⬜ offen |  |  |  |
| S37 | Brand & Asset-Verwaltung | 46 |  | ⬜ offen |  |  |  |
| S38 | Performance-Lernschleife | 46 |  | ⬜ offen |  |  |  |
| S39 | Handlungsfähiger Creative-Agent | 47 |  | ⬜ offen |  |  |  |
| S40 | Sicherheit und Fehlerzustände | 47 |  | ⬜ offen |  |  |  |

## Leadformular- & Quiz-Builder (S. 37, 48–54)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| F01 | Conversion-Ort | 37 |  | ⬜ offen |  |  |  |
| F02 | Formular-Builder | 37 |  | ⬜ offen |  |  |  |
| F03 | Quiz und Qualifizierung | 37 |  | ⬜ offen |  |  |  |
| F04 | Daten und Tracking | 37 |  | ⬜ offen |  |  |  |
| F05 | Conversion-Empfehlung | 49 |  | ⬜ offen |  |  |  |
| F06 | Weg wählen oder vergleichen | 49 |  | ⬜ offen |  |  |  |
| F07 | Lernen aus realen Ergebnissen | 49 |  | ⬜ offen |  |  |  |
| F08 | Breadcrumb und Rückkehr | 50 |  | ⬜ offen |  |  |  |
| F09 | Kennzahlen und Performance | 50 |  | ⬜ offen |  |  |  |
| F10 | Builder | 50 |  | ⬜ offen |  |  |  |
| F11 | Vorlagen | 50 |  | ⬜ offen |  |  |  |
| F12 | Logik & Scoring | 50 |  | ⬜ offen |  |  |  |
| F13 | Design & Branding | 50 |  | ⬜ offen |  |  |  |
| F14 | Einstellungen | 50 |  | ⬜ offen |  |  |  |
| F15 | Formular mit Growth AI erstellen | 50 |  | ⬜ offen |  |  |  |
| F16 | Formulartyp | 51 |  | ⬜ offen |  |  |  |
| F17 | Schritte verwalten | 51 |  | ⬜ offen |  |  |  |
| F18 | Einstieg bearbeiten | 51 |  | ⬜ offen |  |  |  |
| F19 | Frageneditor | 51 |  | ⬜ offen |  |  |  |
| F20 | Antwortoptionen | 51 |  | ⬜ offen |  |  |  |
| F21 | Fragen mit KI generieren | 51 |  | ⬜ offen |  |  |  |
| F22 | Wenn/Dann-Regeln | 52 |  | ⬜ offen |  |  |  |
| F23 | Lead-Scoring | 52 |  | ⬜ offen |  |  |  |
| F24 | Qualifizierungswege | 52 |  | ⬜ offen |  |  |  |
| F25 | Branding und Abschluss | 52 |  | ⬜ offen |  |  |  |
| F26 | Live-Vorschau | 52 |  | ⬜ offen |  |  |  |
| F27 | Autosave, Undo/Redo und Versionen | 53 |  | ⬜ offen |  |  |  |
| F28 | Kompatibilitätsprüfung | 53 |  | ⬜ offen |  |  |  |
| F29 | Native Veröffentlichung | 53 |  | ⬜ offen |  |  |  |
| F30 | Status und Änderungsregeln | 53 |  | ⬜ offen |  |  |  |
| F31 | Lead-Eingang und Zuordnung | 53 |  | ⬜ offen |  |  |  |
| F32 | Formular-Performance | 53 |  | ⬜ offen |  |  |  |
| F33 | Conversion-Weg überwachen | 54 |  | ⬜ offen |  |  |  |
| F34 | Kontrollierte Tests | 54 |  | ⬜ offen |  |  |  |
| F35 | Growth AI als Aktionsschnittstelle | 54 |  | ⬜ offen |  |  |  |
| F36 | Sicherheit und Abnahme | 54 |  | ⬜ offen |  |  |  |

## KI-Landingpage-Builder (S. 38, 55–61)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| L01 | Generierung | 38 |  | ⬜ offen |  |  |  |
| L02 | Visueller Editor | 38 |  | ⬜ offen |  |  |  |
| L03 | Hosting und URL | 38 |  | ⬜ offen |  |  |  |
| L04 | Tracking und Betrieb | 38 |  | ⬜ offen |  |  |  |
| L05 | Zurück-Navigation | 56 |  | ⬜ offen |  |  |  |
| L06 | Kennzahlen | 56 |  | ⬜ offen |  |  |  |
| L07 | Performance | 56 |  | ⬜ offen |  |  |  |
| L08 | Builder | 56 |  | ⬜ offen |  |  |  |
| L09 | Vorlagen | 56 |  | ⬜ offen |  |  |  |
| L10 | Design & Branding | 56 |  | ⬜ offen |  |  |  |
| L11 | A/B-Tests | 56 |  | ⬜ offen |  |  |  |
| L12 | Einstellungen | 56 |  | ⬜ offen |  |  |  |
| L13 | KI-Erstellung | 57 |  | ⬜ offen |  |  |  |
| L14 | Text, Sprache, Uploads | 57 |  | ⬜ offen |  |  |  |
| L15 | KI-Empfehlung | 57 |  | ⬜ offen |  |  |  |
| L16 | Seitentyp & Seitenliste | 57 |  | ⬜ offen |  |  |  |
| L17 | Desktop/Mobil & Vorschau | 58 |  | ⬜ offen |  |  |  |
| L18 | Abschnitte verwalten | 58 |  | ⬜ offen |  |  |  |
| L19 | Text & Inhalt | 58 |  | ⬜ offen |  |  |  |
| L20 | Bilder & Video | 58 |  | ⬜ offen |  |  |  |
| L21 | Layout & Design | 58 |  | ⬜ offen |  |  |  |
| L22 | Elemente & Interaktion | 58 |  | ⬜ offen |  |  |  |
| L23 | Abschnittsvorlagen | 58 |  | ⬜ offen |  |  |  |
| L24 | KI-Bearbeitung | 58 |  | ⬜ offen |  |  |  |
| L25 | Formular & Quiz | 59 |  | ⬜ offen |  |  |  |
| L26 | Kalender & Abschluss | 59 |  | ⬜ offen |  |  |  |
| L27 | Autosave & Undo/Redo | 59 |  | ⬜ offen |  |  |  |
| L28 | Speichern & Wechsel | 59 |  | ⬜ offen |  |  |  |
| L29 | Startprüfung | 59 |  | ⬜ offen |  |  |  |
| L30 | Online veröffentlichen | 59 |  | ⬜ offen |  |  |  |
| L31 | Stabile URL & eigene Domain | 60 |  | ⬜ offen |  |  |  |
| L32 | Hosting & Betrieb | 60 |  | ⬜ offen |  |  |  |
| L33 | Ziel & Tracking | 60 |  | ⬜ offen |  |  |  |
| L34 | Integration | 60 |  | ⬜ offen |  |  |  |
| L35 | A/B-Tests | 61 |  | ⬜ offen |  |  |  |
| L36 | Performance & Funnel | 61 |  | ⬜ offen |  |  |  |
| L37 | Proaktive KI-Optimierung | 61 |  | ⬜ offen |  |  |  |
| L38 | Anzeigenzuordnung | 61 |  | ⬜ offen |  |  |  |
| L39 | Growth AI Aktionszugriff | 61 |  | ⬜ offen |  |  |  |
| L40 | Sicherheit & Abnahme | 61 |  | ⬜ offen |  |  |  |

## Growth Autopilot, Tracking & Optimierung (S. 39, 62–63)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| A01 | Monitoring | 39 |  | ⬜ offen |  |  |  |
| A02 | Proaktive Empfehlungen | 39 |  | ⬜ offen |  |  |  |
| A03 | Begrenzte automatische Aktionen | 39 |  | ⬜ offen |  |  |  |
| A04 | Kontrolle und Lernschleife | 39 |  | ⬜ offen |  |  |  |
| A05 | Ereignisse und Abbruchstellen | 62 |  | ⬜ offen |  |  |  |
| A06 | Auswertung und Datenqualität | 62 |  | ⬜ offen |  |  |  |
| A07 | Zuordnung und Datenschutz | 62 |  | ⬜ offen |  |  |  |
| A08 | End-to-End-Monitoring | 63 |  | ⬜ offen |  |  |  |
| A09 | Ursachenanalyse und Priorisierung | 63 |  | ⬜ offen |  |  |  |
| A10 | Proaktive Aktionen und Freigaben | 63 |  | ⬜ offen |  |  |  |
| A11 | Kontrollierte Lernschleife | 63 |  | ⬜ offen |  |  |  |
| A12 | Oberfläche und Abnahme | 63 |  | ⬜ offen |  |  |  |

## Technischer Freigabeplan (S. 40)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| T01 | Meta | 40 | Freigabeplan | ⛔ blockiert | — | — | Erfordert Meta-/Google-Testkonten und App-Review |
| T02 | Google | 40 | Freigabeplan | ⛔ blockiert | — | — | Erfordert Meta-/Google-Testkonten und App-Review |
| T03 | End-to-End-Test | 40 | Freigabeplan | ⛔ blockiert | — | — | Erfordert Meta-/Google-Testkonten und App-Review |

## Lead Center (S. 71–77)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| LC01 | Leads gesamt | 72 |  | ⬜ offen |  |  |  |
| LC02 | Qualifizierte Leads | 72 |  | ⬜ offen |  |  |  |
| LC03 | Gebuchte Termine | 72 |  | ⬜ offen |  |  |  |
| LC04 | Neukunden | 72 |  | ⬜ offen |  |  |  |
| LC05 | Umsatz | 72 |  | ⬜ offen |  |  |  |
| LC06 | Performance | 72 |  | ⬜ offen |  |  |  |
| LC07 | Leads & Pipeline | 72 |  | ⬜ offen |  |  |  |
| LC08 | Qualifizierung | 72 |  | ⬜ offen |  |  |  |
| LC09 | WhatsApp-Setter | 72 |  | ⬜ offen |  |  |  |
| LC10 | Termine & Kalender | 73 |  | ⬜ offen |  |  |  |
| LC11 | CRM & Integrationen | 73 |  | ⬜ offen |  |  |  |
| LC12 | Automatisierung | 73 |  | ⬜ offen |  |  |  |
| LC13 | Einstellungen | 73 |  | ⬜ offen |  |  |  |
| LC14 | Growth AI Lead Assistant | 73 |  | ⬜ offen |  |  |  |
| LC15 | Lead-Analyse starten | 73 |  | ⬜ offen |  |  |  |
| LC16 | Vertriebspipeline | 73 |  | ⬜ offen |  |  |  |
| LC17 | Pipeline / Liste | 73 |  | ⬜ offen |  |  |  |
| LC18 | Statusfilter | 74 |  | ⬜ offen |  |  |  |
| LC19 | Quellenfilter | 74 |  | ⬜ offen |  |  |  |
| LC20 | Suche & erweiterte Filter | 74 |  | ⬜ offen |  |  |  |
| LC21 | Lead auswählen | 74 |  | ⬜ offen |  |  |  |
| LC22 | Pagination & Auswahl | 74 |  | ⬜ offen |  |  |  |
| LC23 | Lead manuell anlegen / importieren | 74 | Lead Center | 🟡 teilweise | lead.createManual, lead.import (Dublettenprüfung, nicht abrechenbar) | core-chain.test.ts | UI folgt |
| LC24 | Status & Zuständigkeit | 74 | Lead Center | 🟡 teilweise | lead.setStage/assign/setFavorite/setContactStop/addNote/setQualification | — | UI folgt |
| LC25 | Favorit & Schnellmenü | 74 | Lead Center | 🟡 teilweise | lead.setStage/assign/setFavorite/setContactStop/addNote/setQualification | — | UI folgt |
| LC26 | Übersicht & Kontaktdaten | 75 | Lead Center | 🟡 teilweise | lead.setStage/assign/setFavorite/setContactStop/addNote/setQualification | — | UI folgt |
| LC27 | Aktivitäten | 75 | Lead Center | 🟡 teilweise | lead.setStage/assign/setFavorite/setContactStop/addNote/setQualification | — | UI folgt |
| LC28 | Notizen & Dateien | 75 | Lead Center | 🟡 teilweise | lead.setStage/assign/setFavorite/setContactStop/addNote/setQualification | — | UI folgt |
| LC29 | Qualifizierung & Lead-Score | 75 | Lead Center | 🟡 teilweise | lead.setStage/assign/setFavorite/setContactStop/addNote/setQualification | — | UI folgt |
| LC30 | Nächster Schritt & Termin | 75 |  | ⬜ offen |  |  |  |
| LC31 | WhatsApp-Verlauf | 75 |  | ⬜ offen |  |  |  |
| LC32 | Nachricht & Übergabe | 75 |  | ⬜ offen |  |  |  |
| LC33 | Automatischer Lead-Eingang | 76 | Lead-Eingang | ✅ umgesetzt | core/modules/leads.ts ingestLead() | core-chain.test.ts | Ereignis-Idempotenz, Kontakt/Anfrage getrennt |
| LC34 | Dubletten & Identität | 76 | Lead-Eingang | ✅ umgesetzt | core/modules/leads.ts ingestLead() | core-chain.test.ts | Ereignis-Idempotenz, Kontakt/Anfrage getrennt |
| LC35 | CRM-Synchronisierung | 76 |  | ⬜ offen |  |  |  |
| LC36 | Kalender & Conversion-Feedback | 76 |  | ⬜ offen |  |  |  |
| LC37 | Proaktive Growth AI Optimierung | 76 |  | ⬜ offen |  |  |  |
| LC38 | KI-Aktionszugriff | 76 |  | ⬜ offen |  |  |  |
| LC39 | Datenschutz & Kontaktregeln | 76 | Datenschutz & Kontaktregeln | 🟡 teilweise | Einwilligungen, Sperrliste, Kontaktstopp | — | Lösch-/Exportprozess folgt |
| LC40 | Abrechenbare Leads & Audit | 76 | Abrechnung | ✅ umgesetzt | billing_lead_records, decideBilling() | core-chain.test.ts | Abrechnung getrennt vom Lead-Score |

## KI-WhatsApp-Setter (S. 78–84)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| WA01 | Gespräche | 78 |  | ⬜ offen |  |  |  |
| WA02 | Simulation & Training | 78 |  | ⬜ offen |  |  |  |
| WA03 | Abläufe & Automatisierung | 78 |  | ⬜ offen |  |  |  |
| WA04 | Wissen & Inhalte | 78 |  | ⬜ offen |  |  |  |
| WA05 | Einstellungen | 78 |  | ⬜ offen |  |  |  |
| WA06 | Setter konfigurieren | 79 |  | ⬜ offen |  |  |  |
| WA07 | Identität & Tonalität | 79 |  | ⬜ offen |  |  |  |
| WA08 | Erstnachricht | 79 |  | ⬜ offen |  |  |  |
| WA09 | Erstnachricht-Modus | 79 |  | ⬜ offen |  |  |  |
| WA10 | Versandzeitpunkt | 79 |  | ⬜ offen |  |  |  |
| WA11 | Quellen & Auslöser | 79 |  | ⬜ offen |  |  |  |
| WA12 | Vorlagenverwaltung | 79 |  | ⬜ offen |  |  |  |
| WA13 | Gesprächsphasen | 80 |  | ⬜ offen |  |  |  |
| WA14 | Verbindliche Vorgaben | 80 |  | ⬜ offen |  |  |  |
| WA15 | Qualifizierungsfragen | 80 |  | ⬜ offen |  |  |  |
| WA16 | Dynamischer Gesprächsfluss | 80 |  | ⬜ offen |  |  |  |
| WA17 | Wissensbasis | 80 |  | ⬜ offen |  |  |  |
| WA18 | Einwandbehandlung | 80 |  | ⬜ offen |  |  |  |
| WA19 | Unsicherheit & Übergabe | 80 |  | ⬜ offen |  |  |  |
| WA20 | Follow-up-Sequenzen | 81 |  | ⬜ offen |  |  |  |
| WA21 | Stopp & Ruhezeiten | 81 |  | ⬜ offen |  |  |  |
| WA22 | Kalender verbinden | 81 |  | ⬜ offen |  |  |  |
| WA23 | Buchungsregeln | 81 |  | ⬜ offen |  |  |  |
| WA24 | Termin anbieten & buchen | 81 |  | ⬜ offen |  |  |  |
| WA25 | Erinnerungen & Umbuchung | 81 |  | ⬜ offen |  |  |  |
| WA26 | Leadstatus & CRM | 81 |  | ⬜ offen |  |  |  |
| WA27 | Konversationsliste | 82 |  | ⬜ offen |  |  |  |
| WA28 | Chat & Lead-Details | 82 |  | ⬜ offen |  |  |  |
| WA29 | Manuell übernehmen | 82 |  | ⬜ offen |  |  |  |
| WA30 | Setter-Status | 82 |  | ⬜ offen |  |  |  |
| WA31 | Simulation | 82 |  | ⬜ offen |  |  |  |
| WA32 | Training & Versionierung | 82 |  | ⬜ offen |  |  |  |
| WA33 | Setter-Kennzahlen | 83 |  | ⬜ offen |  |  |  |
| WA34 | Gesprächs-Funnel | 83 |  | ⬜ offen |  |  |  |
| WA35 | Tests & Optimierung | 83 |  | ⬜ offen |  |  |  |
| WA36 | Proaktive Growth AI | 83 |  | ⬜ offen |  |  |  |
| WA37 | Growth AI Aktionszugriff | 83 |  | ⬜ offen |  |  |  |
| WA38 | WhatsApp Business Platform | 84 |  | ⬜ offen |  |  |  |
| WA39 | Datenschutz & Sicherheit | 84 |  | ⬜ offen |  |  |  |
| WA40 | Fehlerbehandlung & Freigaben | 84 |  | ⬜ offen |  |  |  |

## Unternehmensprofil & Wissensbasis (S. 85–91)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| U01 | Unternehmensprofil | 85 |  | ⬜ offen |  |  |  |
| U02 | Angebote & Leistungen | 85 |  | ⬜ offen |  |  |  |
| U03 | Zielgruppen & Personas | 85 |  | ⬜ offen |  |  |  |
| U04 | Marke & Branding | 85 |  | ⬜ offen |  |  |  |
| U05 | Wissensbasis | 86 |  | ⬜ offen |  |  |  |
| U06 | KI-Profile & Tonalität | 86 |  | ⬜ offen |  |  |  |
| U07 | Integrationen | 86 |  | ⬜ offen |  |  |  |
| U08 | Profilstatus | 86 |  | ⬜ offen |  |  |  |
| U09 | KI-Profil-Assistent | 86 |  | ⬜ offen |  |  |  |
| U10 | Website analysieren | 86 |  | ⬜ offen |  |  |  |
| U11 | Dokumente hochladen | 86 |  | ⬜ offen |  |  |  |
| U12 | Spracheingabe | 86 |  | ⬜ offen |  |  |  |
| U13 | Manuelle Einrichtung | 87 | Unternehmensprofil | 🟡 teilweise | company.updateProfile, offer.*, persona.* mit Versionierung | — | UI folgt |
| U14 | Bestehende Daten übernehmen | 87 | Unternehmensprofil | 🟡 teilweise | company.updateProfile, offer.*, persona.* mit Versionierung | — | UI folgt |
| U15 | Unternehmensstammdaten | 87 | Unternehmensprofil | 🟡 teilweise | company.updateProfile, offer.*, persona.* mit Versionierung | — | UI folgt |
| U16 | Beschreibung und USPs | 87 | Unternehmensprofil | 🟡 teilweise | company.updateProfile, offer.*, persona.* mit Versionierung | — | UI folgt |
| U17 | Angebote anlegen | 87 | Unternehmensprofil | 🟡 teilweise | company.updateProfile, offer.*, persona.* mit Versionierung | — | UI folgt |
| U18 | Angebote verwalten | 87 | Unternehmensprofil | 🟡 teilweise | company.updateProfile, offer.*, persona.* mit Versionierung | — | UI folgt |
| U19 | Angebot auswählen | 87 | Unternehmensprofil | 🟡 teilweise | company.updateProfile, offer.*, persona.* mit Versionierung | — | UI folgt |
| U20 | Zielgruppenprofile | 87 | Unternehmensprofil | 🟡 teilweise | company.updateProfile, offer.*, persona.* mit Versionierung | — | UI folgt |
| U21 | Zielgruppen entwickeln | 88 |  | ⬜ offen |  |  |  |
| U22 | Qualifizierungsvorgaben | 88 |  | ⬜ offen |  |  |  |
| U23 | Logos und Medien | 88 |  | ⬜ offen |  |  |  |
| U24 | Farben und Typografie | 88 |  | ⬜ offen |  |  |  |
| U25 | Brand-Regeln | 88 |  | ⬜ offen |  |  |  |
| U26 | Wissenskategorien | 88 |  | ⬜ offen |  |  |  |
| U27 | Wissenseinträge | 88 |  | ⬜ offen |  |  |  |
| U28 | Quellen und Aktualität | 89 |  | ⬜ offen |  |  |  |
| U29 | KI-Wissen prüfen | 89 |  | ⬜ offen |  |  |  |
| U30 | KI-Profile | 89 |  | ⬜ offen |  |  |  |
| U31 | Tonalität | 89 |  | ⬜ offen |  |  |  |
| U32 | Verbindliche Grenzen | 89 |  | ⬜ offen |  |  |  |
| U33 | Kontextpriorität | 89 |  | ⬜ offen |  |  |  |
| U34 | KI-Profile testen | 89 |  | ⬜ offen |  |  |  |
| U35 | Marketingerfahrungen | 90 |  | ⬜ offen |  |  |  |
| U36 | Proaktive Wissenspflege | 90 |  | ⬜ offen |  |  |  |
| U37 | Versionsverwaltung | 90 |  | ⬜ offen |  |  |  |
| U38 | Growth AI Aktionszugriff | 91 |  | ⬜ offen |  |  |  |
| U39 | Sicherheit und Datenschutz | 91 |  | ⬜ offen |  |  |  |
| U40 | Wissensverarbeitung und Fehler | 91 |  | ⬜ offen |  |  |  |

## Integrationscenter (S. 92–98)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| I01 | Integrationen | 92 |  | ⬜ offen |  |  |  |
| I02 | Daten-Synchronisation | 92 |  | ⬜ offen |  |  |  |
| I03 | API & Webhooks | 92 |  | ⬜ offen |  |  |  |
| I04 | Zugriffsrechte | 92 |  | ⬜ offen |  |  |  |
| I05 | Einstellungen | 93 |  | ⬜ offen |  |  |  |
| I06 | Kennzahlen | 93 |  | ⬜ offen |  |  |  |
| I07 | Verbindungsprotokoll | 93 |  | ⬜ offen |  |  |  |
| I08 | Zurück-Navigation | 93 |  | ⬜ offen |  |  |  |
| I09 | Integrationsbibliothek | 93 |  | ⬜ offen |  |  |  |
| I10 | Suche und Filter | 93 |  | ⬜ offen |  |  |  |
| I11 | Integrationsdetails | 93 |  | ⬜ offen |  |  |  |
| I12 | System verbinden | 93 |  | ⬜ offen |  |  |  |
| I13 | Mehrere Konten | 94 |  | ⬜ offen |  |  |  |
| I14 | Verbindung verwalten | 94 |  | ⬜ offen |  |  |  |
| I15 | Growth AI Setup | 94 |  | ⬜ offen |  |  |  |
| I16 | Einrichtungsfortschritt | 94 |  | ⬜ offen |  |  |  |
| I17 | Meta Ads | 94 |  | ⬜ offen |  |  |  |
| I18 | Google Ads | 94 |  | ⬜ offen |  |  |  |
| I19 | WhatsApp Business | 94 |  | ⬜ offen |  |  |  |
| I20 | CRM-Anbindung | 94 |  | ⬜ offen |  |  |  |
| I21 | Kalender | 95 |  | ⬜ offen |  |  |  |
| I22 | Tracking | 95 |  | ⬜ offen |  |  |  |
| I23 | Automatisierung | 95 |  | ⬜ offen |  |  |  |
| I24 | Feldzuordnung | 95 |  | ⬜ offen |  |  |  |
| I25 | Synchronisierungsrichtung | 95 |  | ⬜ offen |  |  |  |
| I26 | Lead-Import | 95 |  | ⬜ offen |  |  |  |
| I27 | Vertriebsfeedback | 95 |  | ⬜ offen |  |  |  |
| I28 | Synchronisierung starten | 95 |  | ⬜ offen |  |  |  |
| I29 | Automatische Synchronisierung | 96 |  | ⬜ offen |  |  |  |
| I30 | Fehlererkennung | 96 |  | ⬜ offen |  |  |  |
| I31 | Wiederholung und Abgleich | 96 |  | ⬜ offen |  |  |  |
| I32 | Benachrichtigungen | 96 |  | ⬜ offen |  |  |  |
| I33 | API-Zugang | 96 |  | ⬜ offen |  |  |  |
| I34 | Webhooks | 96 |  | ⬜ offen |  |  |  |
| I35 | Aktivitätsprotokoll | 96 |  | ⬜ offen |  |  |  |
| I36 | Growth AI Optimierung | 97 |  | ⬜ offen |  |  |  |
| I37 | Rollen und Zugriffsrechte | 97 |  | ⬜ offen |  |  |  |
| I38 | Geheimnisse und Datenschutz | 97 |  | ⬜ offen |  |  |  |
| I39 | Adapter-Architektur | 98 |  | ⬜ offen |  |  |  |
| I40 | Abnahme und Trennung | 98 |  | ⬜ offen |  |  |  |

## Abrechnung & Preismodelle (S. 99–101)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| B01 | Tarifwahl | 100 | Abrechnung | ✅ umgesetzt | core/modules/billing-rules.ts, billing.ts, DB-Constraints | core-chain.test.ts | Pflichtfelder, Dubletten- und Reklamationsfrist parametrisiert (Freigabe offen) |
| B02 | Abrechenbare Eintragung | 100 | Abrechnung | ✅ umgesetzt | core/modules/billing-rules.ts, billing.ts, DB-Constraints | core-chain.test.ts | Pflichtfelder, Dubletten- und Reklamationsfrist parametrisiert (Freigabe offen) |
| B03 | Unabhängig vom Vertrieb | 100 | Abrechnung | ✅ umgesetzt | core/modules/billing-rules.ts, billing.ts, DB-Constraints | core-chain.test.ts | Pflichtfelder, Dubletten- und Reklamationsfrist parametrisiert (Freigabe offen) |
| B04 | Nicht abrechenbare Einträge | 100 | Abrechnung | ✅ umgesetzt | core/modules/billing-rules.ts, billing.ts, DB-Constraints | core-chain.test.ts | Pflichtfelder, Dubletten- und Reklamationsfrist parametrisiert (Freigabe offen) |
| B05 | Dubletten und Validierung | 100 | Abrechnung | ✅ umgesetzt | core/modules/billing-rules.ts, billing.ts, DB-Constraints | core-chain.test.ts | Pflichtfelder, Dubletten- und Reklamationsfrist parametrisiert (Freigabe offen) |
| B06 | Abrechnungsnachweis | 100 | Abrechnung | ✅ umgesetzt | core/modules/billing-rules.ts, billing.ts, DB-Constraints | core-chain.test.ts | Pflichtfelder, Dubletten- und Reklamationsfrist parametrisiert (Freigabe offen) |
| B07 | Kostenübersicht | 101 | Abrechnung | 🟡 teilweise | billingOverview, listBillingRecords, lead.dispute, decideDispute | — | UI folgt; Tarifwechsel/Steuer offen |
| B08 | Lead-Abrechnungsliste | 101 | Abrechnung | 🟡 teilweise | billingOverview, listBillingRecords, lead.dispute, decideDispute | — | UI folgt; Tarifwechsel/Steuer offen |
| B09 | Reklamation und Korrektur | 101 | Abrechnung | 🟡 teilweise | billingOverview, listBillingRecords, lead.dispute, decideDispute | — | UI folgt; Tarifwechsel/Steuer offen |
| B10 | Tarifwechsel & Rechnungen | 101 | Abrechnung | 🟡 teilweise | billingOverview, listBillingRecords, lead.dispute, decideDispute | — | UI folgt; Tarifwechsel/Steuer offen |
| B11 | Zahlungsmethoden & Limits | 101 | Zahlungen | 🧪 Testadapter | StripePayments + SandboxPayments | core-chain.test.ts (Sandbox) | Stripe-Zugang fehlt; nicht live getestet |
| B12 | Growth AI & Optimierung | 101 |  | ⬜ offen |  |  |  |

## Kunden-Onboarding (S. 102–107)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| O01 | Registrierung per E-Mail | 103 | Registrierung | ✅ umgesetzt | registerUser, RegisterPage | foundation.test.ts, auth-api.test.ts | Kein Enumerations-Leak |
| O02 | Google-Anmeldung | 103 | Social Login | ⛔ blockiert | SupabaseAuthClient.authorizeUrl/exchangeCode | — | Supabase-Projekt und OAuth-Clients fehlen |
| O03 | Microsoft-Anmeldung | 103 | Social Login | ⛔ blockiert | SupabaseAuthClient.authorizeUrl/exchangeCode | — | Supabase-Projekt und OAuth-Clients fehlen |
| O04 | E-Mail-Verifizierung | 103 | Verifizierung/Reset | ✅ umgesetzt | verifyEmail, resetPassword (Sitzungen widerrufen) | foundation.test.ts | Lokal über Dev-Outbox; produktiv Supabase + Resend |
| O05 | Passwort zurücksetzen | 103 | Verifizierung/Reset | ✅ umgesetzt | verifyEmail, resetPassword (Sitzungen widerrufen) | foundation.test.ts | Lokal über Dev-Outbox; produktiv Supabase + Resend |
| O06 | Vertrags- und Datenschutzinformationen | 103 | Rechtstexte | 🟡 teilweise | legal_acceptances mit Version/Zeitpunkt | — | AGB/Datenschutztexte müssen von OKUN geliefert werden |
| O07 | Unternehmens-Workspace | 103 | Workspace | ✅ umgesetzt | createTenant, WorkspacePage | foundation.test.ts |  |
| O08 | Anmeldesicherheit | 103 | Anmeldesicherheit | 🟡 teilweise | Server-Sitzungen, TOTP-MFA | — | MFA-Einrichtungs-UI folgt |
| O09 | Preismodell auswählen | 104 | Tarifwahl | 🟡 teilweise | billing.startTariffSelection/confirmTariff | core-chain.test.ts | UI folgt; Zahlungen im Testadapter |
| O10 | Lead-Definition anzeigen | 104 | Tarifwahl | 🟡 teilweise | billing.startTariffSelection/confirmTariff | core-chain.test.ts | UI folgt; Zahlungen im Testadapter |
| O11 | Vertragsübersicht | 104 | Tarifwahl | 🟡 teilweise | billing.startTariffSelection/confirmTariff | core-chain.test.ts | UI folgt; Zahlungen im Testadapter |
| O12 | Zahlungsmethode | 104 | Tarifwahl | 🟡 teilweise | billing.startTariffSelection/confirmTariff | core-chain.test.ts | UI folgt; Zahlungen im Testadapter |
| O13 | Tarif verbindlich bestätigen | 104 | Tarifwahl | 🟡 teilweise | billing.startTariffSelection/confirmTariff | core-chain.test.ts | UI folgt; Zahlungen im Testadapter |
| O14 | Onboarding-Modus | 104 |  | ⬜ offen |  |  |  |
| O15 | Fortschritt und Wiederaufnahme | 104 |  | ⬜ offen |  |  |  |
| O16 | Willkommen und Dashboard | 104 |  | ⬜ offen |  |  |  |
| O17 | KI-Erstgespräch | 105 |  | ⬜ offen |  |  |  |
| O18 | Professionelle Sprachtranskription | 105 |  | ⬜ offen |  |  |  |
| O19 | Website-Import | 105 |  | ⬜ offen |  |  |  |
| O20 | Dokumente & Bilder | 105 |  | ⬜ offen |  |  |  |
| O21 | Angebote & Zielgruppen | 105 |  | ⬜ offen |  |  |  |
| O22 | Markenprofil | 105 |  | ⬜ offen |  |  |  |
| O23 | Wissensfreigabe | 105 |  | ⬜ offen |  |  |  |
| O24 | Aktionsfähige Growth AI | 105 |  | ⬜ offen |  |  |  |
| O25 | Integrationen empfehlen | 106 |  | ⬜ offen |  |  |  |
| O26 | Werbekonten verbinden | 106 |  | ⬜ offen |  |  |  |
| O27 | CRM & Kalender | 106 |  | ⬜ offen |  |  |  |
| O28 | WhatsApp-Setter optional | 106 |  | ⬜ offen |  |  |  |
| O29 | Kampagnenentwurf starten | 106 |  | ⬜ offen |  |  |  |
| O30 | Conversion-Weg empfehlen | 106 |  | ⬜ offen |  |  |  |
| O31 | Assets und Strategie vorbereiten | 106 |  | ⬜ offen |  |  |  |
| O32 | Budget und Autopilot | 106 |  | ⬜ offen |  |  |  |
| O33 | Startprüfung | 107 |  | ⬜ offen |  |  |  |
| O34 | Veröffentlichung freigeben | 107 |  | ⬜ offen |  |  |  |
| O35 | Status nach Veröffentlichung | 107 |  | ⬜ offen |  |  |  |
| O36 | Erste Ergebnisse | 107 |  | ⬜ offen |  |  |  |
| O37 | Onboarding abschließen | 107 |  | ⬜ offen |  |  |  |
| O38 | Fehler und Wiederholung | 107 |  | ⬜ offen |  |  |  |
| O39 | Proaktive Begleitung | 107 |  | ⬜ offen |  |  |  |
| O40 | Onboarding-Analyse & Datenschutz | 107 |  | ⬜ offen |  |  |  |

## Superadmin (S. 108–113)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| SA01 | Superadmin-Übersicht | 109 |  | ⬜ offen |  |  |  |
| SA02 | Kunden | 109 |  | ⬜ offen |  |  |  |
| SA03 | Umsätze | 109 |  | ⬜ offen |  |  |  |
| SA04 | System | 109 |  | ⬜ offen |  |  |  |
| SA05 | KI & Kosten | 109 |  | ⬜ offen |  |  |  |
| SA06 | Reports | 109 |  | ⬜ offen |  |  |  |
| SA07 | Kennzahlen und Diagramme | 109 |  | ⬜ offen |  |  |  |
| SA08 | Aufgaben & Alerts | 109 |  | ⬜ offen |  |  |  |
| SA09 | Kunden suchen und filtern | 110 |  | ⬜ offen |  |  |  |
| SA10 | Kunden anlegen | 110 |  | ⬜ offen |  |  |  |
| SA11 | Kundendetail | 110 |  | ⬜ offen |  |  |  |
| SA12 | Tarife und Verträge | 110 |  | ⬜ offen |  |  |  |
| SA13 | Onboarding-Status | 110 |  | ⬜ offen |  |  |  |
| SA14 | Kundenstatus und Sperren | 110 |  | ⬜ offen |  |  |  |
| SA15 | Supportfälle | 110 |  | ⬜ offen |  |  |  |
| SA16 | Kontrollierter Support-Zugriff | 110 |  | ⬜ offen |  |  |  |
| SA17 | Umsatzübersicht | 111 |  | ⬜ offen |  |  |  |
| SA18 | Lead-Abrechnungsregister | 111 |  | ⬜ offen |  |  |  |
| SA19 | Lead-Reklamationen | 111 |  | ⬜ offen |  |  |  |
| SA20 | Rechnungen und Zahlungen | 111 |  | ⬜ offen |  |  |  |
| SA21 | Werbebudget-Übersicht | 111 |  | ⬜ offen |  |  |  |
| SA22 | KI-Kosten und Credits | 111 |  | ⬜ offen |  |  |  |
| SA23 | Deckungsbeitrag je Kunde | 111 |  | ⬜ offen |  |  |  |
| SA24 | Kostenlimits und Warnungen | 111 |  | ⬜ offen |  |  |  |
| SA25 | Integrationsmonitor | 112 |  | ⬜ offen |  |  |  |
| SA26 | Plattform-Status | 112 |  | ⬜ offen |  |  |  |
| SA27 | Fehler und Logs | 112 |  | ⬜ offen |  |  |  |
| SA28 | Fehlerbehebung und Datenqualität | 112 |  | ⬜ offen |  |  |  |
| SA29 | Feature-Management | 112 |  | ⬜ offen |  |  |  |
| SA30 | System-Updates | 112 |  | ⬜ offen |  |  |  |
| SA31 | Testumgebungen | 112 |  | ⬜ offen |  |  |  |
| SA32 | Changelogs und Schnellaktionen | 112 |  | ⬜ offen |  |  |  |
| SA33 | Geschäftsentwicklung | 113 |  | ⬜ offen |  |  |  |
| SA34 | Onboarding-Funnel | 113 |  | ⬜ offen |  |  |  |
| SA35 | Reports und Exporte | 113 |  | ⬜ offen |  |  |  |
| SA36 | Interner Growth AI Assistant | 113 |  | ⬜ offen |  |  |  |
| SA37 | Rollen und Zugriffsrechte | 113 |  | ⬜ offen |  |  |  |
| SA38 | Audit und Mandantentrennung | 113 |  | ⬜ offen |  |  |  |
| SA39 | Datenschutz und Lebenszyklus | 113 |  | ⬜ offen |  |  |  |
| SA40 | Abnahme und Notfallmechanismen | 113 |  | ⬜ offen |  |  |  |

## KI-Modelle & API (S. 117–120)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| AI01 | Gateway und Modellregister | 120 | KI-Gateway | 🟡 teilweise | core/ai/gateway.ts, Modellregister (Seed) | core-chain.test.ts | Modell-IDs in offiziellen SDK-Typen bestätigt, nicht live getestet |
| AI02 | Aktionen und Sicherheit | 120 | KI-Gateway | 🟡 teilweise | core/ai/gateway.ts, Modellregister (Seed) | core-chain.test.ts | Modell-IDs in offiziellen SDK-Typen bestätigt, nicht live getestet |
| AI03 | Kosten und Optimierung | 120 | KI-Gateway | 🟡 teilweise | core/ai/gateway.ts, Modellregister (Seed) | core-chain.test.ts | Modell-IDs in offiziellen SDK-Typen bestätigt, nicht live getestet |
| AI04 | Zugänge | 120 | Zugänge | ⛔ blockiert | — | — | OpenAI/Anthropic/Vertex-Zugänge fehlen |
| AI05 | Datenschutz und Abnahme | 120 |  | ⬜ offen |  |  |  |

## Externe APIs (S. 121–125)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| API01 | Meta Marketing & Graph API | 121 |  | ⬜ offen |  |  |  |
| API02 | Meta Lead Ads & Conversions API | 121 |  | ⬜ offen |  |  |  |
| API03 | Google Ads API | 121 |  | ⬜ offen |  |  |  |
| API04 | Google Data Manager & Tracking | 121 |  | ⬜ offen |  |  |  |
| API05 | Werbeabrechnung | 121 |  | ⬜ offen |  |  |  |
| API06 | WhatsApp Business Cloud API | 122 |  | ⬜ offen |  |  |  |
| API07 | Resend | 122 | E-Mail | 🧪 Testadapter | ResendTransport, Dev-Outbox | foundation.test.ts (Outbox) | Resend-Zugang fehlt |
| API08 | Authentifizierungs-E-Mails | 122 | E-Mail | 🧪 Testadapter | ResendTransport, Dev-Outbox | foundation.test.ts (Outbox) | Resend-Zugang fehlt |
| API09 | Google Calendar & Microsoft Graph | 122 |  | ⬜ offen |  |  |  |
| API10 | Cal.com / weitere Buchungssysteme | 122 |  | ⬜ offen |  |  |  |
| API11 | Stripe Payments & Billing | 123 |  | ⬜ offen |  |  |  |
| API12 | Supabase | 123 | Datenhaltung | 🟡 teilweise | PostgreSQL mit RLS, Supabase-kompatibel | foundation.test.ts | Supabase-Projekt fehlt (lokal PostgreSQL 16) |
| API13 | Cloudflare | 123 |  | ⬜ offen |  |  |  |
| API14 | Monitoring & Jobs | 123 | Jobs | ✅ umgesetzt | core/jobs.ts, apps/worker | foundation.test.ts | Sentry-Anbindung offen |
| API15 | CRM-Adapter | 124 |  | ⬜ offen |  |  |  |
| API16 | Externe Automatisierung | 124 |  | ⬜ offen |  |  |  |
| API17 | Anbieterpreise, Stand 29.11.2026 | 124 |  | ⬜ offen |  |  |  |
| API18 | Variable Kosten | 124 |  | ⬜ offen |  |  |  |
| API19 | OKUN stellt bereit | 125 | Zugänge | 📄 dokumentiert | docs/ZUGAENGE.md, .env.example | — |  |
| API20 | Entwickler richtet ein | 125 | Zugänge | 📄 dokumentiert | docs/ZUGAENGE.md, .env.example | — |  |
| API21 | Technische Abnahmetests | 125 |  | ⬜ offen |  |  |  |
| API22 | Sicherheit und offene Entscheidungen | 125 |  | ⬜ offen |  |  |  |


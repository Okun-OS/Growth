# Funktionsmatrix OKUN Growth

Automatisch erzeugt aus dem Textauszug des Masterkonzepts V0.25 und `docs/funktionsstatus.json` (`pnpm matrix`). Stand: 2026-11-30.

**Statuslegende:** ✅ umgesetzt (Daten, Logik, UI bzw. API und Tests vorhanden) · 🟡 teilweise (Kern vorhanden, Lücken in „Hinweis“) · 🧪 Testadapter (vollständige Kette, externe Anbindung nur simuliert bzw. ohne Live-Zugang) · ⛔ blockiert (externer Zugang/Entscheidung fehlt) · 📄 dokumentiert (Prozess-/Freigabepunkt, keine Software) · ⬜ offen (noch nicht umgesetzt).

Ein Testadapter ist kein Nachweis einer funktionierenden Produktionsintegration.

## Zusammenfassung

547 Funktions-IDs erkannt. ✅ umgesetzt: 362 · 🟡 teilweise: 109 · 🧪 Testadapter: 21 · ⬜ offen: 38 · ⛔ blockiert: 14 · 📄 dokumentiert: 3

| Bereich | IDs | Status |
|---|---|---|
| Dashboard & Growth AI (S. 9–19) | 28 | ✅ umgesetzt: 21 · 🟡 teilweise: 7 |
| Kampagnenübersicht (S. 20–22) | 15 | ✅ umgesetzt: 15 |
| Kampagnen-Workspace (S. 23–27) | 30 | ✅ umgesetzt: 27 · 🟡 teilweise: 3 |
| Kampagnenerstellung (S. 28–33) | 24 | ✅ umgesetzt: 18 · 🧪 Testadapter: 2 · 🟡 teilweise: 4 |
| Kampagnenplattform, Anzeigenmanager & Publishing (S. 34–35, 64–70) | 40 | ✅ umgesetzt: 13 · 🧪 Testadapter: 6 · ⬜ offen: 10 · ⛔ blockiert: 2 · 📄 dokumentiert: 1 · 🟡 teilweise: 8 |
| Creative Studio (S. 36, 41–47) | 40 | ✅ umgesetzt: 19 · 🧪 Testadapter: 1 · 🟡 teilweise: 16 · ⬜ offen: 4 |
| Leadformular- & Quiz-Builder (S. 37, 48–54) | 36 | ✅ umgesetzt: 24 · 🟡 teilweise: 12 |
| KI-Landingpage-Builder (S. 38, 55–61) | 40 | 🟡 teilweise: 14 · ✅ umgesetzt: 24 · ⬜ offen: 2 |
| Growth Autopilot, Tracking & Optimierung (S. 39, 62–63) | 12 | ✅ umgesetzt: 6 · 🟡 teilweise: 6 |
| Technischer Freigabeplan (S. 40) | 3 | ⛔ blockiert: 3 |
| Lead Center (S. 71–77) | 40 | ✅ umgesetzt: 32 · 🟡 teilweise: 7 · 🧪 Testadapter: 1 |
| KI-WhatsApp-Setter (S. 78–84) | 40 | ✅ umgesetzt: 34 · 🟡 teilweise: 2 · 🧪 Testadapter: 3 · ⬜ offen: 1 |
| Unternehmensprofil & Wissensbasis (S. 85–91) | 40 | ✅ umgesetzt: 36 · 🟡 teilweise: 3 · ⛔ blockiert: 1 |
| Integrationscenter (S. 92–98) | 40 | ✅ umgesetzt: 27 · ⛔ blockiert: 4 · 🟡 teilweise: 7 · 🧪 Testadapter: 1 · ⬜ offen: 1 |
| Abrechnung & Preismodelle (S. 99–101) | 12 | ✅ umgesetzt: 10 · 🟡 teilweise: 1 · 🧪 Testadapter: 1 |
| Kunden-Onboarding (S. 102–107) | 40 | ✅ umgesetzt: 25 · ⛔ blockiert: 3 · 🟡 teilweise: 8 · 🧪 Testadapter: 4 |
| Superadmin (S. 108–113) | 40 | ✅ umgesetzt: 30 · 🟡 teilweise: 7 · ⬜ offen: 3 |
| KI-Modelle & API (S. 117–120) | 5 | 🟡 teilweise: 3 · ⛔ blockiert: 1 · ⬜ offen: 1 |
| Externe APIs (S. 121–125) | 22 | ⬜ offen: 16 · 🧪 Testadapter: 2 · 🟡 teilweise: 1 · ✅ umgesetzt: 1 · 📄 dokumentiert: 2 |

## Dashboard & Growth AI (S. 9–19)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| D01 | OKUN Growth Logo – freigegeben | 10 | Web-Shell | ✅ umgesetzt | apps/web/src/components/shell/AppShell.tsx | e2e/onboarding.spec.ts, e2e/mobile.spec.ts | Drei Hauptbereiche, keine Sidebar; Rückfrage bei ungespeicherten Änderungen |
| D02 | Übersicht – freigegeben | 10 | Web-Shell | ✅ umgesetzt | apps/web/src/components/shell/AppShell.tsx | e2e/onboarding.spec.ts, e2e/mobile.spec.ts | Drei Hauptbereiche, keine Sidebar; Rückfrage bei ungespeicherten Änderungen |
| D03 | Kampagnen – freigegeben | 10 | Web-Shell | ✅ umgesetzt | apps/web/src/components/shell/AppShell.tsx | e2e/onboarding.spec.ts, e2e/mobile.spec.ts | Drei Hauptbereiche, keine Sidebar; Rückfrage bei ungespeicherten Änderungen |
| D04 | Leads – freigegeben | 10 | Web-Shell | ✅ umgesetzt | apps/web/src/components/shell/AppShell.tsx | e2e/onboarding.spec.ts, e2e/mobile.spec.ts | Drei Hauptbereiche, keine Sidebar; Rückfrage bei ungespeicherten Änderungen |
| D05 | Benachrichtigungsglocke | 10, 14 | Benachrichtigungen | ✅ umgesetzt | core/modules/notifications.ts, web NotificationBell | — | Filter, gelesen markieren, E-Mail nach Präferenz über Worker |
| D06 | Benutzerprofil | 10, 14 | Profilmenü | ✅ umgesetzt | apps/web/src/components/shell/ProfileMenu.tsx, apps/web/src/pages/settings/* | settings-api.test.ts | Alle Zielseiten vorhanden; Hilfe ohne Ticketsystem (folgt mit Superadmin) |
| D07 | Growth AI – Eingabefeld | 10, 14 | Transkription prüfen & Fehler | ✅ umgesetzt | GrowthAiInput | — | Transkript editierbar vor Versand; Fehler verständlich |
| D07.1 | Audio aufnehmen | 18 | Transkription prüfen & Fehler | ✅ umgesetzt | GrowthAiInput | — | Transkript editierbar vor Versand; Fehler verständlich |
| D07.2 | Professionelle Transkription | 18 | Transkription prüfen & Fehler | ✅ umgesetzt | GrowthAiInput | — | Transkript editierbar vor Versand; Fehler verständlich |
| D07.3 | Prüfen und absenden | 18 | Transkription prüfen & Fehler | ✅ umgesetzt | GrowthAiInput | — | Transkript editierbar vor Versand; Fehler verständlich |
| D07.4 | Fehler und Datenschutz | 18 | Transkription prüfen & Fehler | ✅ umgesetzt | GrowthAiInput | — | Transkript editierbar vor Versand; Fehler verständlich |
| D08 | Growth AI – Absenden | 10, 14 | Growth AI Workspace | 🟡 teilweise | core/modules/assistant.ts, apps/web/src/pages/ai/* | core-chain.test.ts | Echte Aktionen über Aktionsregister, Freigaberegeln; ohne LLM-Zugang nur Testmodus mit einfachen Absichten |
| D08.1 | Universeller Zugriff | 19 | Growth AI Workspace | 🟡 teilweise | core/modules/assistant.ts, apps/web/src/pages/ai/* | core-chain.test.ts | Echte Aktionen über Aktionsregister, Freigaberegeln; ohne LLM-Zugang nur Testmodus mit einfachen Absichten |
| D08.2 | Während des Gesprächs arbeiten | 19 | Growth AI Workspace | 🟡 teilweise | core/modules/assistant.ts, apps/web/src/pages/ai/* | core-chain.test.ts | Echte Aktionen über Aktionsregister, Freigaberegeln; ohne LLM-Zugang nur Testmodus mit einfachen Absichten |
| D08.3 | Ergebnisse sichtbar machen | 19 | Growth AI Workspace | 🟡 teilweise | core/modules/assistant.ts, apps/web/src/pages/ai/* | core-chain.test.ts | Echte Aktionen über Aktionsregister, Freigaberegeln; ohne LLM-Zugang nur Testmodus mit einfachen Absichten |
| D08.4 | Rechte und Ausführung | 19 | Growth AI Workspace | 🟡 teilweise | core/modules/assistant.ts, apps/web/src/pages/ai/* | core-chain.test.ts | Echte Aktionen über Aktionsregister, Freigaberegeln; ohne LLM-Zugang nur Testmodus mit einfachen Absichten |
| D09 | Neue Kampagne starten | 11, 15 | Schnellaktionen | ✅ umgesetzt | apps/web/src/pages/overview/OverviewPage.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Neue Kampagne, Creatives (Kampagnenauswahl) |
| D10 | Creatives erstellen | 11, 15 | Schnellaktionen | ✅ umgesetzt | apps/web/src/pages/overview/OverviewPage.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Neue Kampagne, Creatives (Kampagnenauswahl) |
| D11 | Performance verbessern | 11, 15 | Schnellaktionen KI | 🟡 teilweise | assistant + insights.performanceAnalysis/appointmentFunnel | — | Analyse aus echten Daten; Formulierung durch LLM erst mit Zugang |
| D12 | Mehr Termine generieren | 11, 15 | Schnellaktionen KI | 🟡 teilweise | assistant + insights.performanceAnalysis/appointmentFunnel | — | Analyse aus echten Daten; Formulierung durch LLM erst mit Zugang |
| D13 | Generierte Leads | 11, 16 | Kennzahlen & Diagramm | ✅ umgesetzt | core/modules/kpis.ts, OverviewPage, LineChart | core-chain.test.ts (KPI-Regeln) | Fehlende Daten nie als 0; CPL aus Summen; Tabellenansicht |
| D14 | Qualifizierte Termine | 11, 16 | Kennzahlen & Diagramm | ✅ umgesetzt | core/modules/kpis.ts, OverviewPage, LineChart | core-chain.test.ts (KPI-Regeln) | Fehlende Daten nie als 0; CPL aus Summen; Tabellenansicht |
| D15 | Kosten pro Lead | 11, 16 | Kennzahlen & Diagramm | ✅ umgesetzt | core/modules/kpis.ts, OverviewPage, LineChart | core-chain.test.ts (KPI-Regeln) | Fehlende Daten nie als 0; CPL aus Summen; Tabellenansicht |
| D16 | Neukunden | 11, 16 | Kennzahlen & Diagramm | ✅ umgesetzt | core/modules/kpis.ts, OverviewPage, LineChart | core-chain.test.ts (KPI-Regeln) | Fehlende Daten nie als 0; CPL aus Summen; Tabellenansicht |
| D17 | Zeitraum auswählen | 12, 16 | Kennzahlen & Diagramm | ✅ umgesetzt | core/modules/kpis.ts, OverviewPage, LineChart | core-chain.test.ts (KPI-Regeln) | Fehlende Daten nie als 0; CPL aus Summen; Tabellenansicht |
| D18 | Lead-Entwicklung | 12, 16 | Kennzahlen & Diagramm | ✅ umgesetzt | core/modules/kpis.ts, OverviewPage, LineChart | core-chain.test.ts (KPI-Regeln) | Fehlende Daten nie als 0; CPL aus Summen; Tabellenansicht |
| D19 | KI-Analyse | 12, 17 | Empfehlungen | ✅ umgesetzt | Optimization Engine erzeugt Empfehlungen; Dashboard-Panel, Entscheidung im Kampagnen-Workspace | packages/core/test/optimization.test.ts |  |
| D20 | Vorschlag ansehen | 12, 17 | Empfehlungen | ✅ umgesetzt | Optimization Engine erzeugt Empfehlungen; Dashboard-Panel, Entscheidung im Kampagnen-Workspace | packages/core/test/optimization.test.ts |  |

## Kampagnenübersicht (S. 20–22)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| K01 | Growth AI | 21 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K02 | Aktive Kampagnen | 21 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K03 | Generierte Leads | 21 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K04 | Qualifizierte Termine | 21 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K05 | Werbeausgaben | 21 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K06 | Statusfilter | 21 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K07 | Suche | 21 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K08 | Sortieren | 21 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K09 | Kampagnenkarte öffnen | 22 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K10 | Drei-Punkte-Menü | 22 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K11 | Kampagnenstatus | 22 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K12 | Performance-Bewertung | 22 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K13 | Weiter bearbeiten | 22 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K14 | Neue Kampagne starten | 22 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |
| K15 | Kennzahlen und Mini-Diagramm | 22 | Kampagnenübersicht | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignsPage.tsx, core listCampaignRows | publishing.test.ts, e2e/campaign.spec.ts | Status inkl. In Prüfung/Teilaktiv/Handlungsbedarf/Testmodus; Pausieren über Anzeigenmanager |

## Kampagnen-Workspace (S. 23–27)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| C01 | Alle Kampagnen | 24 | Workspace-Kopf | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignWorkspacePage.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Status nur aus Plattformbestätigung, Testmodus gekennzeichnet |
| C02 | Titel / Stift | 24 | Workspace-Kopf | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignWorkspacePage.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Status nur aus Plattformbestätigung, Testmodus gekennzeichnet |
| C03 | Status | 24 | Workspace-Kopf | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignWorkspacePage.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Status nur aus Plattformbestätigung, Testmodus gekennzeichnet |
| C04 | Zeitraum | 24 | Workspace-Kopf | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignWorkspacePage.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Status nur aus Plattformbestätigung, Testmodus gekennzeichnet |
| C05 | Growth AI anfragen | 24 | Workspace-Kopf | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignWorkspacePage.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Status nur aus Plattformbestätigung, Testmodus gekennzeichnet |
| C06 | Drei-Punkte-Menü | 24 | Workspace-Kopf | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignWorkspacePage.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Status nur aus Plattformbestätigung, Testmodus gekennzeichnet |
| C07 | Meta- / Google-Plattformchips | 24 | Workspace-Kopf | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignWorkspacePage.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Status nur aus Plattformbestätigung, Testmodus gekennzeichnet |
| C08 | Plattform hinzufügen | 24 | Plattform hinzufügen | ✅ umgesetzt | CampaignWorkspacePage AddPlatformModal; Entwürfe über den Assistenten, gestartete Kampagnen über campaign.addPlatform (eigener Plattformentwurf mit eigenem Budget, Live-Schaltung nur über Startprüfung und Freigabe der Veröffentlichung) | packages/core/test/campaign-changes.test.ts |  |
| C09 | Performance | 25 | Workspace-Tabs | ✅ umgesetzt | workspace/*Tab.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Performance, Strategie, Creatives, Anzeigen, Leads |
| C10 | Strategie | 25 | Workspace-Tabs | ✅ umgesetzt | workspace/*Tab.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Performance, Strategie, Creatives, Anzeigen, Leads |
| C11 | Creatives | 25 | Workspace-Tabs | ✅ umgesetzt | workspace/*Tab.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Performance, Strategie, Creatives, Anzeigen, Leads |
| C12 | Anzeigen | 25 | Workspace-Tabs | ✅ umgesetzt | workspace/*Tab.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Performance, Strategie, Creatives, Anzeigen, Leads |
| C13 | Leads | 25 | Workspace-Tabs | ✅ umgesetzt | workspace/*Tab.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Performance, Strategie, Creatives, Anzeigen, Leads |
| C14 | Automatisierung | 25 | Automatisierung | 🟡 teilweise | workspace/AutomationTab.tsx, campaign.setAutomation | — | Regeln/Grenzen gespeichert; Ausführung durch Optimization Engine offen |
| C15 | Einstellungen | 25 | Einstellungen/Bearbeiten | 🟡 teilweise | workspace/SettingsTab.tsx, workspace/CampaignChangePanel.tsx, modules/campaign-changes.ts: interne Felder direkt; Budget, Verteilung je Plattform, Enddatum und Ausgabenobergrenze gestarteter Kampagnen als Änderungsvorschlag (alt/neu, Werbekosten getrennt vom Tarif, Risiken), Freigabe nur durch Menschen mit campaign:publish, Übertragung je Plattform über den Adapter (updateBudget/updateSchedule), Übernahme erst nach Bestätigung, Teilfehler sichtbar mit Wiederholung, Konflikt bei zwischenzeitlicher Änderung; Growth AI darf vorschlagen | packages/core/test/campaign-changes.test.ts | Zielgruppe, Angebot und Conversion-Weg gestarteter Kampagnen: Übertragung an die Plattformen (Targeting) folgt mit den Live-Adaptern – bis dahin über neue Anzeigen bzw. eine neue Kampagne |
| C16 | Kampagnen bearbeiten | 26 | Einstellungen/Bearbeiten | 🟡 teilweise | workspace/SettingsTab.tsx, workspace/CampaignChangePanel.tsx, modules/campaign-changes.ts: interne Felder direkt; Budget, Verteilung je Plattform, Enddatum und Ausgabenobergrenze gestarteter Kampagnen als Änderungsvorschlag (alt/neu, Werbekosten getrennt vom Tarif, Risiken), Freigabe nur durch Menschen mit campaign:publish, Übertragung je Plattform über den Adapter (updateBudget/updateSchedule), Übernahme erst nach Bestätigung, Teilfehler sichtbar mit Wiederholung, Konflikt bei zwischenzeitlicher Änderung; Growth AI darf vorschlagen | packages/core/test/campaign-changes.test.ts | Zielgruppe, Angebot und Conversion-Weg gestarteter Kampagnen: Übertragung an die Plattformen (Targeting) folgt mit den Live-Adaptern – bis dahin über neue Anzeigen bzw. eine neue Kampagne |
| C17 | Zielerreichung | 26 | Performance-Bereich | ✅ umgesetzt | PerformanceTab.tsx, campaignCostBreakdown | visuelle Prüfung per Browser-Skript (nicht automatisiert) | C22: zwei Diagramme mit gemeinsamer Zeitachse statt Doppelachse (siehe OFFENE_PUNKTE) |
| C18 | Generierte Leads | 26 | Performance-Bereich | ✅ umgesetzt | PerformanceTab.tsx, campaignCostBreakdown | visuelle Prüfung per Browser-Skript (nicht automatisiert) | C22: zwei Diagramme mit gemeinsamer Zeitachse statt Doppelachse (siehe OFFENE_PUNKTE) |
| C19 | Qualifizierte Termine | 26 | Performance-Bereich | ✅ umgesetzt | PerformanceTab.tsx, campaignCostBreakdown | visuelle Prüfung per Browser-Skript (nicht automatisiert) | C22: zwei Diagramme mit gemeinsamer Zeitachse statt Doppelachse (siehe OFFENE_PUNKTE) |
| C20 | Kosten pro Lead | 26 | Performance-Bereich | ✅ umgesetzt | PerformanceTab.tsx, campaignCostBreakdown | visuelle Prüfung per Browser-Skript (nicht automatisiert) | C22: zwei Diagramme mit gemeinsamer Zeitachse statt Doppelachse (siehe OFFENE_PUNKTE) |
| C21 | Neukunden | 26 | Performance-Bereich | ✅ umgesetzt | PerformanceTab.tsx, campaignCostBreakdown | visuelle Prüfung per Browser-Skript (nicht automatisiert) | C22: zwei Diagramme mit gemeinsamer Zeitachse statt Doppelachse (siehe OFFENE_PUNKTE) |
| C22 | Performance-Entwicklung | 26 | Performance-Bereich | ✅ umgesetzt | PerformanceTab.tsx, campaignCostBreakdown | visuelle Prüfung per Browser-Skript (nicht automatisiert) | C22: zwei Diagramme mit gemeinsamer Zeitachse statt Doppelachse (siehe OFFENE_PUNKTE) |
| C23 | Diagramm-Legende / Zeitraum | 26 | Performance-Bereich | ✅ umgesetzt | PerformanceTab.tsx, campaignCostBreakdown | visuelle Prüfung per Browser-Skript (nicht automatisiert) | C22: zwei Diagramme mit gemeinsamer Zeitachse statt Doppelachse (siehe OFFENE_PUNKTE) |
| C24 | Aktive Creative-Vorschau | 27 | Performance-Bereich | ✅ umgesetzt | PerformanceTab.tsx, campaignCostBreakdown | visuelle Prüfung per Browser-Skript (nicht automatisiert) | C22: zwei Diagramme mit gemeinsamer Zeitachse statt Doppelachse (siehe OFFENE_PUNKTE) |
| C25 | Alle Creatives anzeigen | 27 | Performance-Bereich | ✅ umgesetzt | PerformanceTab.tsx, campaignCostBreakdown | visuelle Prüfung per Browser-Skript (nicht automatisiert) | C22: zwei Diagramme mit gemeinsamer Zeitachse statt Doppelachse (siehe OFFENE_PUNKTE) |
| C26 | Neues Creative erstellen | 27 | Performance-Bereich | ✅ umgesetzt | PerformanceTab.tsx, campaignCostBreakdown | visuelle Prüfung per Browser-Skript (nicht automatisiert) | C22: zwei Diagramme mit gemeinsamer Zeitachse statt Doppelachse (siehe OFFENE_PUNKTE) |
| C27 | Empfehlung umsetzen | 27 | Empfehlung umsetzen / Details | ✅ umgesetzt | OptimizationPanel (Freigabepanel mit Werten, Risiken, Datengrundlage) | packages/core/test/optimization.test.ts |  |
| C28 | Details & Begründung | 27 | Empfehlung umsetzen / Details | ✅ umgesetzt | OptimizationPanel (Freigabepanel mit Werten, Risiken, Datengrundlage) | packages/core/test/optimization.test.ts |  |
| C29 | To-do / Pfeil | 27 | Aufgaben | ✅ umgesetzt | campaignTask.create/toggle, TasksCard | — | Systemaufgaben nur per Entscheidung |
| C30 | Aufgaben-Checkbox | 27 | Aufgaben | ✅ umgesetzt | campaignTask.create/toggle, TasksCard | — | Systemaufgaben nur per Entscheidung |

## Kampagnenerstellung (S. 28–33)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| E01 | Einstieg und Moduswahl | 28 | Kampagnenerstellung | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignSetupPage.tsx, campaign.createDraft/updateDraft | core-chain.test.ts, e2e/campaign.spec.ts | Autosave mit Revision, Konfliktanzeige, Speichern beim Verlassen |
| E02 | Ziel definieren | 28 | Kampagnenerstellung | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignSetupPage.tsx, campaign.createDraft/updateDraft | core-chain.test.ts, e2e/campaign.spec.ts | Autosave mit Revision, Konfliktanzeige, Speichern beim Verlassen |
| E03 | Angebot auswählen oder anlegen | 28 | Kampagnenerstellung | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignSetupPage.tsx, campaign.createDraft/updateDraft | core-chain.test.ts, e2e/campaign.spec.ts | Autosave mit Revision, Konfliktanzeige, Speichern beim Verlassen |
| E04 | Zielgruppe festlegen | 28 | Kampagnenerstellung | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignSetupPage.tsx, campaign.createDraft/updateDraft | core-chain.test.ts, e2e/campaign.spec.ts | Autosave mit Revision, Konfliktanzeige, Speichern beim Verlassen |
| E05 | Plattformwahl | 29 | Kampagnenerstellung | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignSetupPage.tsx, campaign.createDraft/updateDraft | core-chain.test.ts, e2e/campaign.spec.ts | Autosave mit Revision, Konfliktanzeige, Speichern beim Verlassen |
| E06 | Werbekonten verbinden | 29 | Kampagnenerstellung | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignSetupPage.tsx, campaign.createDraft/updateDraft | core-chain.test.ts, e2e/campaign.spec.ts | Autosave mit Revision, Konfliktanzeige, Speichern beim Verlassen |
| E07 | Budget, Verteilung und Laufzeit | 29 | Kampagnenerstellung | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignSetupPage.tsx, campaign.createDraft/updateDraft | core-chain.test.ts, e2e/campaign.spec.ts | Autosave mit Revision, Konfliktanzeige, Speichern beim Verlassen |
| E08 | Automatische Speicherung | 29 | Kampagnenerstellung | ✅ umgesetzt | apps/web/src/pages/campaigns/CampaignSetupPage.tsx, campaign.createDraft/updateDraft | core-chain.test.ts, e2e/campaign.spec.ts | Autosave mit Revision, Konfliktanzeige, Speichern beim Verlassen |
| E09 | Strategie generieren | 30 | Strategie & Creatives | ✅ umgesetzt | generateStrategy/acceptStrategy, Creative Studio | core-chain.test.ts, creatives.test.ts | Ohne LLM-Zugang gekennzeichnete Testmodus-Entwürfe |
| E10 | Strategie bearbeiten | 30 | Strategie & Creatives | ✅ umgesetzt | generateStrategy/acceptStrategy, Creative Studio | core-chain.test.ts, creatives.test.ts | Ohne LLM-Zugang gekennzeichnete Testmodus-Entwürfe |
| E11 | Creatives und Werbetexte erstellen | 30 | Strategie & Creatives | ✅ umgesetzt | generateStrategy/acceptStrategy, Creative Studio | core-chain.test.ts, creatives.test.ts | Ohne LLM-Zugang gekennzeichnete Testmodus-Entwürfe |
| E12 | Creative prüfen und auswählen | 30 | Strategie & Creatives | ✅ umgesetzt | generateStrategy/acceptStrategy, Creative Studio | core-chain.test.ts, creatives.test.ts | Ohne LLM-Zugang gekennzeichnete Testmodus-Entwürfe |
| E13 | Conversion-Ort und Tracking | 31 | Leadprozess & Automatisierung | ✅ umgesetzt | CampaignSetupPage LeadProcessStep | — | CRM-Auswahl je Kampagne folgt; Setter nur mit Opt-in |
| E14 | CRM und Lead-Zuordnung | 31 | Leadprozess & Automatisierung | ✅ umgesetzt | CampaignSetupPage LeadProcessStep | — | CRM-Auswahl je Kampagne folgt; Setter nur mit Opt-in |
| E15 | WhatsApp-Setter optional | 31 | Leadprozess & Automatisierung | ✅ umgesetzt | CampaignSetupPage LeadProcessStep | — | CRM-Auswahl je Kampagne folgt; Setter nur mit Opt-in |
| E16 | Automatisierungsmodus | 31 | Automatisierungsmodus | ✅ umgesetzt | campaign.setAutomation (bestätigte Regeln), Autopilot-Grenzen | packages/core/test/optimization.test.ts |  |
| E17 | Gesamtvorschau | 32 | Prüfen & Freigabe | ✅ umgesetzt | publishing.ts preflightCampaign/requestPublish | publishing.test.ts | Startprüfung je Plattform, Freigabe an Fassung gebunden |
| E18 | Startprüfung | 32 | Prüfen & Freigabe | ✅ umgesetzt | publishing.ts preflightCampaign/requestPublish | publishing.test.ts | Startprüfung je Plattform, Freigabe an Fassung gebunden |
| E19 | Veröffentlichung freigeben | 32 | Veröffentlichen & Status | 🧪 Testadapter | publishing.ts runPublishJob/syncCampaignPlatform | publishing.test.ts | Engine vollständig; Meta/Google nur über Testadapter (Live-Zugänge fehlen) |
| E20 | Status und Ergebnis | 32 | Veröffentlichen & Status | 🧪 Testadapter | publishing.ts runPublishJob/syncCampaignPlatform | publishing.test.ts | Engine vollständig; Meta/Google nur über Testadapter (Live-Zugänge fehlen) |
| E21 | Handlungsfähiger Assistent | 33 | Growth AI & gemeinsamer Entwurf | 🟡 teilweise | assistant.ts, gemeinsames Patch-Schema | core-chain.test.ts | Revisionskonflikte erkannt; Gesprächsqualität erst mit LLM-Zugang |
| E22 | Synchroner Moduswechsel | 33 | Growth AI & gemeinsamer Entwurf | 🟡 teilweise | assistant.ts, gemeinsames Patch-Schema | core-chain.test.ts | Revisionskonflikte erkannt; Gesprächsqualität erst mit LLM-Zugang |
| E23 | Validierung und Zustandsmodell | 33 | Growth AI & gemeinsamer Entwurf | 🟡 teilweise | assistant.ts, gemeinsames Patch-Schema | core-chain.test.ts | Revisionskonflikte erkannt; Gesprächsqualität erst mit LLM-Zugang |
| E24 | Sicherheit und Wiederaufnahme | 33 | Growth AI & gemeinsamer Entwurf | 🟡 teilweise | assistant.ts, gemeinsames Patch-Schema | core-chain.test.ts | Revisionskonflikte erkannt; Gesprächsqualität erst mit LLM-Zugang |

## Kampagnenplattform, Anzeigenmanager & Publishing (S. 34–35, 64–70)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| P01 | Gemeinsamer Kampagnenentwurf | 34 | Gemeinsamer Entwurf | ✅ umgesetzt | campaigns/ads/campaignPlatforms | publishing.test.ts |  |
| P02 | Publishing Engine | 34 | Publishing Engine | 🧪 Testadapter | core/modules/publishing.ts | publishing.test.ts | Idempotente Schritte, Teilfehler, Retry ohne Duplikate; extern nur Testadapter |
| P03 | Veröffentlichung & Fehler | 34 | Publishing Engine | 🧪 Testadapter | core/modules/publishing.ts | publishing.test.ts | Idempotente Schritte, Teilfehler, Retry ohne Duplikate; extern nur Testadapter |
| P04 | YouTube und Google | 34 | YouTube/Demand Gen/PMax | ⬜ offen | — | — | Nur Suchanzeigen und Meta-Einzelbild in diesem Stand |
| P05 | Eigene Konten (MVP) | 35 | Eigene Werbekonten | ⛔ blockiert | integrations.ts (Testverbindung) | settings-api.test.ts | OAuth/App-Review ausstehend (ZUGAENGE.md) |
| P06 | Verwaltete Konten (Ziel) | 35 | Verwaltete Konten | ⬜ offen | — | — | Zielmodell, Partnerfreigaben nötig |
| P07 | Zahlungsabwicklung | 35 | Zahlungsabwicklung | 🧪 Testadapter | payments/stripe.ts, sandbox | core-chain.test.ts | Stripe-Adapter vorhanden; ohne Zugang Testmodus |
| P08 | Offene Voraussetzungen | 35 | Offene Voraussetzungen | 📄 dokumentiert | docs/OFFENE_PUNKTE.md | — |  |
| P09 | Zurück-Navigation | 65 | Zurück-Navigation | ✅ umgesetzt | CampaignWorkspacePage | — |  |
| P10 | Kennzahlen | 65 | Kennzahlen Anzeigen | ⬜ offen | — | — | Folgt mit Metrik-Synchronisierung (Testadapter liefert bewusst keine Werte) |
| P11 | Kampagne einrichten | 65 | Einrichten & Anzeigen verwalten | ✅ umgesetzt | AdsTab, ads.ts | publishing.test.ts |  |
| P12 | Anzeigen verwalten | 65 | Einrichten & Anzeigen verwalten | ✅ umgesetzt | AdsTab, ads.ts | publishing.test.ts |  |
| P13 | A/B-Tests | 65 | A/B-Tests | ⬜ offen | — | — |  |
| P14 | Automatisierung | 65 | Automatisierung | 🟡 teilweise | AutomationTab | — |  |
| P15 | Performance & Tracking | 65 | Performance/Optimierung | ⬜ offen | — | — | Optimization Engine |
| P16 | Optimierung | 65 | Performance/Optimierung | ⬜ offen | — | — | Optimization Engine |
| P17 | Einstellungen | 65 | Einstellungen | 🟡 teilweise | SettingsTab, Integrationscenter | — |  |
| P18 | Growth AI Assistent | 66 | Growth AI Assistent | 🟡 teilweise | ad.* Aktionen (aiExposed) | — | LLM-Zugang nötig |
| P19 | Ziel & Strategie | 66 | Strategie & Creatives | ✅ umgesetzt | ad.deriveFromStrategy, Motivauswahl | creatives.test.ts |  |
| P20 | Creatives auswählen | 66 | Strategie & Creatives | ✅ umgesetzt | ad.deriveFromStrategy, Motivauswahl | creatives.test.ts |  |
| P21 | Werbetexte & Anzeigenformate | 66 | Texte & Formate | 🟡 teilweise | validateAd | publishing.test.ts | Meta Einzelbild, Google RSA |
| P22 | Conversion-Weg | 66 | Conversion-Weg, Budget | ✅ umgesetzt | natives Leadformular, Budget je Plattform | publishing.test.ts |  |
| P23 | Plattformen, Budget & Laufzeit | 66 | Conversion-Weg, Budget | ✅ umgesetzt | natives Leadformular, Budget je Plattform | publishing.test.ts |  |
| P24 | Plattformvorschau | 67 | Plattformvorschau | ✅ umgesetzt | AdEditor AdPreview | — | Als Simulation gekennzeichnet |
| P25 | Technische Startprüfung | 67 | Startprüfung | ✅ umgesetzt | preflightCampaign | publishing.test.ts |  |
| P26 | Werbekonto verbinden | 67 | Werbekonto verbinden | ⛔ blockiert | Integrationscenter | — | Nur Testverbindung bis Zugänge vorliegen |
| P27 | Zahlungsstatus & Kosten | 67 | Kosten & Freigabeübersicht | ✅ umgesetzt | PreflightSection | publishing.test.ts | Softwaregebühr getrennt vom Werbebudget |
| P28 | Freigabeübersicht | 67 | Kosten & Freigabeübersicht | ✅ umgesetzt | PreflightSection | publishing.test.ts | Softwaregebühr getrennt vom Werbebudget |
| P29 | Veröffentlichen | 67 | Veröffentlichen, Status, Retry | 🧪 Testadapter | publishing.ts | publishing.test.ts | Teilfehler, Timeout-Abgleich, Retry getestet; extern Testadapter |
| P30 | Publishing-Status | 68 | Veröffentlichen, Status, Retry | 🧪 Testadapter | publishing.ts | publishing.test.ts | Teilfehler, Timeout-Abgleich, Retry getestet; extern Testadapter |
| P31 | Teilfehler & Wiederholen | 68 | Veröffentlichen, Status, Retry | 🧪 Testadapter | publishing.ts | publishing.test.ts | Teilfehler, Timeout-Abgleich, Retry getestet; extern Testadapter |
| P32 | Anzeigenverwaltung | 68 | Anzeigenverwaltung | 🟡 teilweise | AdsTab | publishing.test.ts | Duplizieren, Archivieren, Versionen, Pausieren je Plattform; Metriken/Filter und externe Änderungserkennung offen |
| P33 | Schnellaktionen | 68 | Anzeigenverwaltung | 🟡 teilweise | AdsTab | publishing.test.ts | Duplizieren, Archivieren, Versionen, Pausieren je Plattform; Metriken/Filter und externe Änderungserkennung offen |
| P34 | Bearbeitung & Synchronisierung | 68 | Anzeigenverwaltung | 🟡 teilweise | AdsTab | publishing.test.ts | Duplizieren, Archivieren, Versionen, Pausieren je Plattform; Metriken/Filter und externe Änderungserkennung offen |
| P35 | Funnel & Tracking | 69 | Tracking, Tests, Empfehlungen | ⬜ offen | — | — |  |
| P36 | Performance-Trend | 69 | Tracking, Tests, Empfehlungen | ⬜ offen | — | — |  |
| P37 | A/B-Tests | 69 | Tracking, Tests, Empfehlungen | ⬜ offen | — | — |  |
| P38 | Proaktive Empfehlungen | 69 | Tracking, Tests, Empfehlungen | ⬜ offen | — | — |  |
| P39 | Autopilot & Änderungsverlauf | 69 | Autopilot-Regeln | 🟡 teilweise | campaign.setAutomation | — | Ausführung offen |
| P40 | Sicherheit & KI-Aktionszugriff | 69 | Sicherheit & KI-Zugriff | ✅ umgesetzt | Aktionsregister, Freigaben, Audit | publishing.test.ts, foundation.test.ts | Growth AI kann nicht veröffentlichen |

## Creative Studio (S. 36, 41–47)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| S01 | Creative Brief | 36 | Creative Brief | ✅ umgesetzt | creatives.ts generateCreatives | creatives.test.ts | Aus Strategie/Angebot/Marke vorbelegt |
| S02 | Generierung | 36 | Generierung | 🧪 Testadapter | creatives.ts + ai/openai.ts Images | creatives.test.ts | Ohne OpenAI-Zugang gekennzeichnete Testbilder |
| S03 | Editor und Varianten | 36 | Editor & Qualität | 🟡 teilweise | CreativeEditor: Ebenen, Versionen, Ausschnitt/Zoom (Cropping) des Motivs, sichere Bereiche, Formatvarianten; Prüfhinweise (Aussagen, Branding, Auflösung, Rechte, Kontrast, Layout, sichere Bereiche) | creatives.test.ts | Automatische Rechtschreibprüfung offen (kein Dienst angebunden) |
| S04 | Qualität und Freigabe | 36 | Editor & Qualität | 🟡 teilweise | CreativeEditor: Ebenen, Versionen, Ausschnitt/Zoom (Cropping) des Motivs, sichere Bereiche, Formatvarianten; Prüfhinweise (Aussagen, Branding, Auflösung, Rechte, Kontrast, Layout, sichere Bereiche) | creatives.test.ts | Automatische Rechtschreibprüfung offen (kein Dienst angebunden) |
| S05 | Zurück-Navigation | 42 | Navigation & Bibliothek | ✅ umgesetzt | CreativesTab | visuelle Prüfung per Browser-Skript (nicht automatisiert) |  |
| S06 | Creative-Kennzahlen | 42 | Navigation & Bibliothek | ✅ umgesetzt | CreativesTab | visuelle Prüfung per Browser-Skript (nicht automatisiert) |  |
| S07 | Generieren | 42 | Navigation & Bibliothek | ✅ umgesetzt | CreativesTab | visuelle Prüfung per Browser-Skript (nicht automatisiert) |  |
| S08 | Meine Creatives | 42 | Navigation & Bibliothek | ✅ umgesetzt | CreativesTab | visuelle Prüfung per Browser-Skript (nicht automatisiert) |  |
| S09 | Varianten & Tests | 42 | Varianten & Tests | 🟡 teilweise | VariantsView | creatives.test.ts | Plattformtests offen |
| S10 | Brand & Assets | 42 | Brand & Assets | ✅ umgesetzt | BrandView, BrandSettings | — |  |
| S11 | Performance | 42 | Performance | 🟡 teilweise | Leerzustand ohne Messdaten | — | Keine geschätzten Werte |
| S12 | KI-Vorschläge | 43 | KI-Vorschläge | ✅ umgesetzt | Konzepte je Werbeansatz | creatives.test.ts | LLM-Qualität erst mit Zugang |
| S13 | Eigene Idee und Sprache | 43 | Eigene Idee & Sprache | 🟡 teilweise | Freitext-Prompt | — | Spracheingabe im Studio offen |
| S14 | Upload | 43 | Upload | ✅ umgesetzt | creative.createFromUpload, Asset-Prüfung | — | Zweckauswahl Hintergrund/Vorlage offen |
| S15 | Creative-Typ | 43 | Creative-Typ | 🟡 teilweise | Bild | — | Video/Karussell offen |
| S16 | Format | 43 | Format & Anzahl | ✅ umgesetzt | GeneratePanel | creatives.test.ts |  |
| S17 | Variantenanzahl | 43 | Format & Anzahl | ✅ umgesetzt | GeneratePanel | creatives.test.ts |  |
| S18 | Erweiterte Einstellungen | 43 | Erweiterte Einstellungen | 🟡 teilweise | Qualität, Stil | — |  |
| S19 | Generieren | 43 | Generieren (asynchron) | ✅ umgesetzt | Worker creative.generate | creatives.test.ts | Kostenlimit, Teilergebnisse, Abbruch, Retry ohne Doppelabbuchung |
| S20 | Filter und Sortierung | 44 | Galerie | 🟡 teilweise | Gallery, CardMenu: Filter (Status, Format, Suche), Sortierung (zuletzt bearbeitet, Name), Mehrfachauswahl mit Sammelaktionen (Anzeigenentwürfen zuordnen, Export als ZIP, Archivieren mit Rückmeldung je Creative), Drei-Punkte-Menü inkl. „Entwurf löschen“ (creative.deleteDraft: nur nie freigegebene, nie verwendete Entwürfe ohne Varianten, mit Bestätigung) | creative-gallery.test.ts; Sichtprüfung per Browser-Skript | Sortierung nach CTR/CPL erst mit Metrik-Synchronisierung (als deaktivierte Option sichtbar); Video/Karussell offen (S15) |
| S21 | Mehrfachauswahl | 44 | Galerie | 🟡 teilweise | Gallery, CardMenu: Filter (Status, Format, Suche), Sortierung (zuletzt bearbeitet, Name), Mehrfachauswahl mit Sammelaktionen (Anzeigenentwürfen zuordnen, Export als ZIP, Archivieren mit Rückmeldung je Creative), Drei-Punkte-Menü inkl. „Entwurf löschen“ (creative.deleteDraft: nur nie freigegebene, nie verwendete Entwürfe ohne Varianten, mit Bestätigung) | creative-gallery.test.ts; Sichtprüfung per Browser-Skript | Sortierung nach CTR/CPL erst mit Metrik-Synchronisierung (als deaktivierte Option sichtbar); Video/Karussell offen (S15) |
| S22 | Drei-Punkte-Menü | 44 | Galerie | 🟡 teilweise | Gallery, CardMenu: Filter (Status, Format, Suche), Sortierung (zuletzt bearbeitet, Name), Mehrfachauswahl mit Sammelaktionen (Anzeigenentwürfen zuordnen, Export als ZIP, Archivieren mit Rückmeldung je Creative), Drei-Punkte-Menü inkl. „Entwurf löschen“ (creative.deleteDraft: nur nie freigegebene, nie verwendete Entwürfe ohne Varianten, mit Bestätigung) | creative-gallery.test.ts; Sichtprüfung per Browser-Skript | Sortierung nach CTR/CPL erst mit Metrik-Synchronisierung (als deaktivierte Option sichtbar); Video/Karussell offen (S15) |
| S23 | Creative-Karte | 44 | Galerie | 🟡 teilweise | Gallery, CardMenu: Filter (Status, Format, Suche), Sortierung (zuletzt bearbeitet, Name), Mehrfachauswahl mit Sammelaktionen (Anzeigenentwürfen zuordnen, Export als ZIP, Archivieren mit Rückmeldung je Creative), Drei-Punkte-Menü inkl. „Entwurf löschen“ (creative.deleteDraft: nur nie freigegebene, nie verwendete Entwürfe ohne Varianten, mit Bestätigung) | creative-gallery.test.ts; Sichtprüfung per Browser-Skript | Sortierung nach CTR/CPL erst mit Metrik-Synchronisierung (als deaktivierte Option sichtbar); Video/Karussell offen (S15) |
| S24 | Text | 45 | Text | ✅ umgesetzt | CreativeEditor | visuelle Prüfung per Browser-Skript (nicht automatisiert) |  |
| S25 | Bild | 45 | Bild & Elemente | 🟡 teilweise | Bild- und Motivebene: eigenes Bild einfügen, Motiv ersetzen, Ausschnitt per Fokuspunkt, Zoom, Helligkeit, Kontrast, Sättigung (Original bleibt in früheren Versionen); Formen, Linien, Rahmen, Icons und Bilder als Ebenen – verschieben, skalieren, drehen, ausrichten, entfernen; Raster und Fanglinien optional | creatives.test.ts | Hintergrund freistellen erfordert KI-Bildbearbeitung (S28) |
| S26 | Elemente | 45 | Bild & Elemente | 🟡 teilweise | Bild- und Motivebene: eigenes Bild einfügen, Motiv ersetzen, Ausschnitt per Fokuspunkt, Zoom, Helligkeit, Kontrast, Sättigung (Original bleibt in früheren Versionen); Formen, Linien, Rahmen, Icons und Bilder als Ebenen – verschieben, skalieren, drehen, ausrichten, entfernen; Raster und Fanglinien optional | creatives.test.ts | Hintergrund freistellen erfordert KI-Bildbearbeitung (S28) |
| S27 | Branding | 45 | Branding | ✅ umgesetzt | Logo/Farben/Schriften aus dem Markenprofil, Logo unverändert proportional; Prüfung Logo-Mindestabstand und Textkontrast (Farbfläche exakt, Motiv geschätzt); Abweichungen vom Markenprofil (fremde Farben außer neutralen Grautönen, nicht hinterlegte Schriften, fremdes, gedrehtes oder transparentes Logo) als Prüfhinweis mit Einzelbefunden; Freigabe nur mit bewusster Bestätigung, gespeichert an der Version (creative_versions.brand_ack) | packages/core/test/creatives.test.ts (inkl. Abweichungen vom Markenprofil) |  |
| S28 | KI-Tools | 45 | KI-Tools | ⬜ offen | — | — |  |
| S29 | Typografie und Layout | 45 | Typografie & Ebenen | ✅ umgesetzt | Schriftart (Inter bzw. verfügbare Markenschriften), Stärke, Größe, Zeilenabstand, Laufweite, Ausrichtung, Farbe, Fläche; sichere Bereiche je Format; Ebenen sortieren, sperren, ausblenden, duplizieren, löschen; Undo/Redo und Tastaturkürzel | creatives.test.ts | Nicht verfügbare Markenschriften werden nicht angeboten (keine stille Ersatzschrift) |
| S30 | Ebenen | 45 | Typografie & Ebenen | ✅ umgesetzt | Schriftart (Inter bzw. verfügbare Markenschriften), Stärke, Größe, Zeilenabstand, Laufweite, Ausrichtung, Farbe, Fläche; sichere Bereiche je Format; Ebenen sortieren, sperren, ausblenden, duplizieren, löschen; Undo/Redo und Tastaturkürzel | creatives.test.ts | Nicht verfügbare Markenschriften werden nicht angeboten (keine stille Ersatzschrift) |
| S31 | Änderungen speichern | 45 | Speichern & Schließen | ✅ umgesetzt | creative.saveVersion, PNG-Rendering | creatives.test.ts | Live-Anzeigen bleiben unverändert |
| S32 | Editor schließen | 45 | Speichern & Schließen | ✅ umgesetzt | creative.saveVersion, PNG-Rendering | creatives.test.ts | Live-Anzeigen bleiben unverändert |
| S33 | Formate und Export | 46 | Formate & Export | 🟡 teilweise | creative.duplicate (Formatvariante), Download; Export ausgewählter Creatives (modules/creative-export.ts): Motive als Bilddateien, Werbetexte separat als CSV (UTF-8 mit BOM) inkl. Texte im Motiv, Testbilder gekennzeichnet | creatives.test.ts, creative-gallery.test.ts | Layout-Anpassung je Kanal statt Zuschnitt und Prüfung sicherer Bereiche folgen |
| S34 | Varianten & A/B-Tests | 46 | Tests & Performance | ⬜ offen | — | — |  |
| S35 | Creative-Performance | 46 | Tests & Performance | ⬜ offen | — | — |  |
| S36 | Anzeigenübergabe | 46 | Anzeigenübergabe | ✅ umgesetzt | creative.assignToAds | creatives.test.ts |  |
| S37 | Brand & Asset-Verwaltung | 46 | Brand & Assets | 🟡 teilweise | BrandSettings | — |  |
| S38 | Performance-Lernschleife | 46 | Lernschleife | ⬜ offen | — | — |  |
| S39 | Handlungsfähiger Creative-Agent | 47 | Creative-Agent | 🟡 teilweise | Aktionen aiExposed | creatives.test.ts | Freigabe nur durch Menschen |
| S40 | Sicherheit und Fehlerzustände | 47 | Sicherheit & Fehler | ✅ umgesetzt | RLS, Rollen, Kostenlimit, Audit | creatives.test.ts |  |

## Leadformular- & Quiz-Builder (S. 37, 48–54)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| F01 | Conversion-Ort | 37 | Leadformular & Quiz | ✅ umgesetzt | CampaignSetupPage (Conversion-Weg je Plattform), form.useAsDestination | forms.test.ts | Meta-/Google-nativ, externe URL, OKUN-Webformular; Landingpage folgt mit L-Modul |
| F02 | Formular-Builder | 37 | Leadformular & Quiz | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/BuilderTab.tsx, packages/shared/src/forms.ts | forms.test.ts, e2e/funnel.spec.ts | Titel, Einstieg, Bild, Kontaktfelder, Fragen, Optionen, Reihenfolge, Pflichtfelder, Datenschutzlink, Abschluss, CTA |
| F03 | Quiz und Qualifizierung | 37 | Leadformular & Quiz | ✅ umgesetzt | shared/forms.ts (Pfade, Scoring), LogicTab.tsx, FormPreview.tsx | forms.test.ts | Mehrstufig, Verzweigungen, Punkte, Vorschau mobil/desktop, Testeinreichung, Versionen |
| F04 | Daten und Tracking | 37 | Leadformular & Quiz | 🟡 teilweise | lead-webhooks.ts, forms.ts (submitPublicForm), ingestLead | lead-webhooks.test.ts, forms.test.ts | Webhooks Meta/Google, Dubletten, Zuordnung Kanal/Anzeige/Version, Einwilligung + separates WhatsApp-Opt-in; Live-Abruf bei Meta ungetestet (App Review offen) |
| F05 | Conversion-Empfehlung | 49 | Conversion-Strategie | 🟡 teilweise | Strategie (conversionRecommendation), CampaignSetupPage | core-chain.test.ts | Empfehlung je Plattform mit Gründen/Risiken aus der Strategie; Lernen aus realen Ergebnissen (F07) folgt mit Optimization Engine |
| F06 | Weg wählen oder vergleichen | 49 | Conversion-Strategie | 🟡 teilweise | Strategie (conversionRecommendation), CampaignSetupPage | core-chain.test.ts | Empfehlung je Plattform mit Gründen/Risiken aus der Strategie; Lernen aus realen Ergebnissen (F07) folgt mit Optimization Engine |
| F07 | Lernen aus realen Ergebnissen | 49 | Conversion-Strategie | 🟡 teilweise | Strategie (conversionRecommendation), CampaignSetupPage | core-chain.test.ts | Empfehlung je Plattform mit Gründen/Risiken aus der Strategie; Lernen aus realen Ergebnissen (F07) folgt mit Optimization Engine |
| F08 | Breadcrumb und Rückkehr | 50 | Formular-Workspace | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/FormBuilderPage.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Brotkrumen, Rückkehr, Autosave beim Verlassen; Kennzahlen nur gemessen (30 Tage, ohne Tests) |
| F09 | Kennzahlen und Performance | 50 | Formular-Workspace | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/FormBuilderPage.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Brotkrumen, Rückkehr, Autosave beim Verlassen; Kennzahlen nur gemessen (30 Tage, ohne Tests) |
| F10 | Builder | 50 | Formular-Workspace | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/BuilderTab, TemplatesTab, LogicTab, DesignTab, FormSettingsTab | forms.test.ts, visuelle Prüfung per Browser-Skript (nicht automatisiert) | Builder, Vorlagen (Start + eigene), Logik & Scoring, Design & Branding, Einstellungen |
| F11 | Vorlagen | 50 | Formular-Workspace | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/BuilderTab, TemplatesTab, LogicTab, DesignTab, FormSettingsTab | forms.test.ts, visuelle Prüfung per Browser-Skript (nicht automatisiert) | Builder, Vorlagen (Start + eigene), Logik & Scoring, Design & Branding, Einstellungen |
| F12 | Logik & Scoring | 50 | Formular-Workspace | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/BuilderTab, TemplatesTab, LogicTab, DesignTab, FormSettingsTab | forms.test.ts, visuelle Prüfung per Browser-Skript (nicht automatisiert) | Builder, Vorlagen (Start + eigene), Logik & Scoring, Design & Branding, Einstellungen |
| F13 | Design & Branding | 50 | Formular-Workspace | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/BuilderTab, TemplatesTab, LogicTab, DesignTab, FormSettingsTab | forms.test.ts, visuelle Prüfung per Browser-Skript (nicht automatisiert) | Builder, Vorlagen (Start + eigene), Logik & Scoring, Design & Branding, Einstellungen |
| F14 | Einstellungen | 50 | Formular-Workspace | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/BuilderTab, TemplatesTab, LogicTab, DesignTab, FormSettingsTab | forms.test.ts, visuelle Prüfung per Browser-Skript (nicht automatisiert) | Builder, Vorlagen (Start + eigene), Logik & Scoring, Design & Branding, Einstellungen |
| F15 | Formular mit Growth AI erstellen | 50 | Formular mit Growth AI | 🟡 teilweise | BuilderTab startAi → Growth AI (Kontext forms), Aktionen form.* | forms.test.ts (KI-Aktionen) | Echte Entwürfe nur mit verbundenem Sprachmodell; ohne Schlüssel Testmodus |
| F16 | Formulartyp | 51 | Fragen & Ablauf | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/BuilderTab.tsx, model.ts | forms.test.ts | Formulartypen, Schritte verwalten, Einstieg, Frageneditor, Antwortoptionen; abhängige Regeln werden beim Löschen angepasst (mit Rückfrage) |
| F17 | Schritte verwalten | 51 | Fragen & Ablauf | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/BuilderTab.tsx, model.ts | forms.test.ts | Formulartypen, Schritte verwalten, Einstieg, Frageneditor, Antwortoptionen; abhängige Regeln werden beim Löschen angepasst (mit Rückfrage) |
| F18 | Einstieg bearbeiten | 51 | Fragen & Ablauf | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/BuilderTab.tsx, model.ts | forms.test.ts | Formulartypen, Schritte verwalten, Einstieg, Frageneditor, Antwortoptionen; abhängige Regeln werden beim Löschen angepasst (mit Rückfrage) |
| F19 | Frageneditor | 51 | Fragen & Ablauf | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/BuilderTab.tsx, model.ts | forms.test.ts | Formulartypen, Schritte verwalten, Einstieg, Frageneditor, Antwortoptionen; abhängige Regeln werden beim Löschen angepasst (mit Rückfrage) |
| F20 | Antwortoptionen | 51 | Fragen & Ablauf | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/BuilderTab.tsx, model.ts | forms.test.ts | Formulartypen, Schritte verwalten, Einstieg, Frageneditor, Antwortoptionen; abhängige Regeln werden beim Löschen angepasst (mit Rückfrage) |
| F21 | Fragen mit KI generieren | 51 | Fragen mit KI | 🟡 teilweise | form.suggestQuestions | forms.test.ts | Vorschläge mit begründeten Punkten, sensible Fragen gefiltert; ohne Sprachmodell gekennzeichnete Testmodus-Beispiele |
| F22 | Wenn/Dann-Regeln | 52 | Logik & Scoring | ✅ umgesetzt | shared/forms.ts (validateFormDefinition, formPath, resolveEnding), LogicTab.tsx | forms.test.ts | Wenn/Dann, keine Schleifen, kein Überspringen der Kontaktdaten, Schwelle, alternative Endseiten; Bewertung serverseitig |
| F23 | Lead-Scoring | 52 | Logik & Scoring | ✅ umgesetzt | shared/forms.ts (validateFormDefinition, formPath, resolveEnding), LogicTab.tsx | forms.test.ts | Wenn/Dann, keine Schleifen, kein Überspringen der Kontaktdaten, Schwelle, alternative Endseiten; Bewertung serverseitig |
| F24 | Qualifizierungswege | 52 | Logik & Scoring | ✅ umgesetzt | shared/forms.ts (validateFormDefinition, formPath, resolveEnding), LogicTab.tsx | forms.test.ts | Wenn/Dann, keine Schleifen, kein Überspringen der Kontaktdaten, Schwelle, alternative Endseiten; Bewertung serverseitig |
| F25 | Branding und Abschluss | 52 | Branding & Vorschau | ✅ umgesetzt | packages/renderer (Formularseite), DesignTab.tsx, FormPreview.tsx | public-forms-api.test.ts, e2e/funnel.spec.ts | Responsiv, barrierearm, kontraststarke Button-Schrift, Vorschau mit identischem Renderer |
| F26 | Live-Vorschau | 52 | Branding & Vorschau | ✅ umgesetzt | packages/renderer (Formularseite), DesignTab.tsx, FormPreview.tsx | public-forms-api.test.ts, e2e/funnel.spec.ts | Responsiv, barrierearm, kontraststarke Button-Schrift, Vorschau mit identischem Renderer |
| F27 | Autosave, Undo/Redo und Versionen | 53 | Autosave & Versionen | ✅ umgesetzt | FormBuilderPage.tsx (Verlauf, Revisionsschutz), form.restoreVersion/duplicate/rename/archive | forms.test.ts, visuelle Prüfung per Browser-Skript (nicht automatisiert) | Undo/Redo, Konflikterkennung, ungenutzte Entwürfe löschbar |
| F28 | Kompatibilitätsprüfung | 53 | Kompatibilitätsprüfung | 🟡 teilweise | validateFormDefinition, validateAd/Preflight | forms.test.ts, publishing.test.ts | Webformular vollständig; native Plattformgrenzen über den nativen Formulareditor (max. 3 Fragen) |
| F29 | Native Veröffentlichung | 53 | Veröffentlichung | 🟡 teilweise | form.publishWeb, /p/f/:id (public-forms.ts), Publishing Engine (native) | forms.test.ts, public-forms-api.test.ts, publishing.test.ts, e2e/funnel.spec.ts | OKUN-Webformular live; native Meta/Google-Formulare nur im Testmodus (Live-Adapter blockiert) |
| F30 | Status und Änderungsregeln | 53 | Veröffentlichung | 🟡 teilweise | form.publishWeb, /p/f/:id (public-forms.ts), Publishing Engine (native) | forms.test.ts, public-forms-api.test.ts, publishing.test.ts, e2e/funnel.spec.ts | OKUN-Webformular live; native Meta/Google-Formulare nur im Testmodus (Live-Adapter blockiert) |
| F31 | Lead-Eingang und Zuordnung | 53 | Lead-Eingang | 🟡 teilweise | lead-webhooks.ts, routes/webhooks.ts, submitPublicForm | lead-webhooks.test.ts, forms.test.ts, e2e/funnel.spec.ts | Meta-Signatur + Abruf im Worker, Google-Schlüssel je Verbindung, Replay-Schutz; Live-Test mit echten Konten offen |
| F32 | Formular-Performance | 53 | Formular-Performance | ✅ umgesetzt | apps/web/src/pages/campaigns/forms/PerformanceView.tsx, formStats | forms.test.ts | Aufrufe/Starts/Abschlüsse, Abbruch je Schritt, qualifizierte Leads; Kosten nur auf Kampagnenebene |
| F33 | Conversion-Weg überwachen | 54 | Optimierung Conversion-Weg | 🟡 teilweise | Funnel-Abbruch-Signal (F33) | packages/core/test/optimization.test.ts | Kontrollierte Tests (F34) folgen mit dem Experiment-Modul |
| F34 | Kontrollierte Tests | 54 | Optimierung Conversion-Weg | 🟡 teilweise | Funnel-Abbruch-Signal (F33) | packages/core/test/optimization.test.ts | Kontrollierte Tests (F34) folgen mit dem Experiment-Modul |
| F35 | Growth AI als Aktionsschnittstelle | 54 | Growth AI | ✅ umgesetzt | form.* Aktionen im Aktionsregister (aiExposed), Veröffentlichung nur durch Menschen | forms.test.ts | Gleiche API wie UI, echte IDs; KI darf nicht veröffentlichen |
| F36 | Sicherheit und Abnahme | 54 | Sicherheit | ✅ umgesetzt | RLS, signierte Render-Token, Honeypot, Mindestausfüllzeit, Rate-Limits, CSP, Testleads nie abrechenbar | forms.test.ts, public-forms-api.test.ts, e2e/funnel.spec.ts | Kein CAPTCHA-Dienst (offener Punkt); API-Pilot mit echten Konten offen |

## KI-Landingpage-Builder (S. 38, 55–61)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| L01 | Generierung | 38 | KI-Landingpage | 🟡 teilweise | page.generate (core/modules/pages.ts), strukturierte Abschnitte (shared/pages.ts) | pages.test.ts | Entwurf aus Strategie/Angebot/Profil ohne erfundene Belege; echte KI-Texte nur mit verbundenem Sprachmodell (sonst gekennzeichneter Testmodus) |
| L02 | Visueller Editor | 38 | KI-Landingpage | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageBuilderPage.tsx, PageCanvas.tsx, SectionEditor.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Abschnitte hinzufügen/verschieben/ändern, Bilder, CTA, Desktop/Mobil, Formular/Quiz eingebettet |
| L03 | Hosting und URL | 38 | KI-Landingpage | 🟡 teilweise | /p/<firma>/<seite> (public-pages.ts), stabile Slugs | public-pages-api.test.ts | Stabile URL, HTTPS über Hosting; eigene Domains und Hosting-Anbieter offen (OFFENE_PUNKTE) |
| L04 | Tracking und Betrieb | 38 | KI-Landingpage | 🟡 teilweise | Versionen/Rollback, Nonce-CSP, UTM/Klick-ID/oa-Weitergabe, Impressum/Datenschutz Pflicht | pages.test.ts, public-pages-api.test.ts | Meta Pixel/CAPI und Google-Tag erst nach Consent-Freigabe |
| L05 | Zurück-Navigation | 56 | Navigation & Builder | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageBuilderPage.tsx (Brotkrumen, Kennzahlen, Builder), workspace/PagesSection.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Kennzahlen nur gemessen; Termine 'nicht verfügbar' bis Kalenderintegration |
| L06 | Kennzahlen | 56 | Navigation & Builder | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageBuilderPage.tsx (Brotkrumen, Kennzahlen, Builder), workspace/PagesSection.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Kennzahlen nur gemessen; Termine 'nicht verfügbar' bis Kalenderintegration |
| L07 | Performance | 56 | Navigation & Builder | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageBuilderPage.tsx (Brotkrumen, Kennzahlen, Builder), workspace/PagesSection.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Kennzahlen nur gemessen; Termine 'nicht verfügbar' bis Kalenderintegration |
| L08 | Builder | 56 | Navigation & Builder | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageBuilderPage.tsx (Brotkrumen, Kennzahlen, Builder), workspace/PagesSection.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Kennzahlen nur gemessen; Termine 'nicht verfügbar' bis Kalenderintegration |
| L09 | Vorlagen | 56 | Vorlagen & Branding | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/model.ts (Seiten-/Abschnittsvorlagen), PageDesignTab.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Markenprofil übernehmen, Kontrastprüfung; eigene Seitenvorlagen speichern folgt |
| L10 | Design & Branding | 56 | Vorlagen & Branding | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/model.ts (Seiten-/Abschnittsvorlagen), PageDesignTab.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Markenprofil übernehmen, Kontrastprüfung; eigene Seitenvorlagen speichern folgt |
| L11 | A/B-Tests | 56 | A/B-Tests | ⬜ offen | Hinweis im Builder |  | Variantenbindung benötigt freigegebenes Consent-Konzept |
| L12 | Einstellungen | 56 | Einstellungen | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageSettingsTab.tsx | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Name, Adresse (bis zur Veröffentlichung änderbar), SEO/Indexierung, Rechtstexte, Tracking-IDs, Integration |
| L13 | KI-Erstellung | 57 | KI-Erstellung & Seitentypen | 🟡 teilweise | page.create/page.generate/page.duplicate/page.archive | pages.test.ts | Seitentypen, mehrere Seiten je Kampagne, KI-Empfehlung aus Strategie; Upload-/Sprachkontext über Growth AI |
| L14 | Text, Sprache, Uploads | 57 | KI-Erstellung & Seitentypen | 🟡 teilweise | page.create/page.generate/page.duplicate/page.archive | pages.test.ts | Seitentypen, mehrere Seiten je Kampagne, KI-Empfehlung aus Strategie; Upload-/Sprachkontext über Growth AI |
| L15 | KI-Empfehlung | 57 | KI-Erstellung & Seitentypen | 🟡 teilweise | page.create/page.generate/page.duplicate/page.archive | pages.test.ts | Seitentypen, mehrere Seiten je Kampagne, KI-Empfehlung aus Strategie; Upload-/Sprachkontext über Growth AI |
| L16 | Seitentyp & Seitenliste | 57 | KI-Erstellung & Seitentypen | 🟡 teilweise | page.create/page.generate/page.duplicate/page.archive | pages.test.ts | Seitentypen, mehrere Seiten je Kampagne, KI-Empfehlung aus Strategie; Upload-/Sprachkontext über Growth AI |
| L17 | Desktop/Mobil & Vorschau | 58 | Visueller Editor | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageCanvas.tsx (sandboxed iframe), SectionEditor.tsx, model.ts | pages.test.ts (Renderer), visuelle Prüfung per Browser-Skript (nicht automatisiert) | Responsive Vorschau, geschützter Vorschau-Link, Abschnitte (Ziehen + Tasten), Elemente, Abschnittsvorlagen; Zuschnitt/Fokuspunkt folgen |
| L18 | Abschnitte verwalten | 58 | Visueller Editor | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageCanvas.tsx (sandboxed iframe), SectionEditor.tsx, model.ts | pages.test.ts (Renderer), visuelle Prüfung per Browser-Skript (nicht automatisiert) | Responsive Vorschau, geschützter Vorschau-Link, Abschnitte (Ziehen + Tasten), Elemente, Abschnittsvorlagen; Zuschnitt/Fokuspunkt folgen |
| L19 | Text & Inhalt | 58 | Visueller Editor | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageCanvas.tsx (sandboxed iframe), SectionEditor.tsx, model.ts | pages.test.ts (Renderer), visuelle Prüfung per Browser-Skript (nicht automatisiert) | Responsive Vorschau, geschützter Vorschau-Link, Abschnitte (Ziehen + Tasten), Elemente, Abschnittsvorlagen; Zuschnitt/Fokuspunkt folgen |
| L20 | Bilder & Video | 58 | Visueller Editor | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageCanvas.tsx (sandboxed iframe), SectionEditor.tsx, model.ts | pages.test.ts (Renderer), visuelle Prüfung per Browser-Skript (nicht automatisiert) | Responsive Vorschau, geschützter Vorschau-Link, Abschnitte (Ziehen + Tasten), Elemente, Abschnittsvorlagen; Zuschnitt/Fokuspunkt folgen |
| L21 | Layout & Design | 58 | Visueller Editor | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageCanvas.tsx (sandboxed iframe), SectionEditor.tsx, model.ts | pages.test.ts (Renderer), visuelle Prüfung per Browser-Skript (nicht automatisiert) | Responsive Vorschau, geschützter Vorschau-Link, Abschnitte (Ziehen + Tasten), Elemente, Abschnittsvorlagen; Zuschnitt/Fokuspunkt folgen |
| L22 | Elemente & Interaktion | 58 | Visueller Editor | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageCanvas.tsx (sandboxed iframe), SectionEditor.tsx, model.ts | pages.test.ts (Renderer), visuelle Prüfung per Browser-Skript (nicht automatisiert) | Responsive Vorschau, geschützter Vorschau-Link, Abschnitte (Ziehen + Tasten), Elemente, Abschnittsvorlagen; Zuschnitt/Fokuspunkt folgen |
| L23 | Abschnittsvorlagen | 58 | Visueller Editor | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PageCanvas.tsx (sandboxed iframe), SectionEditor.tsx, model.ts | pages.test.ts (Renderer), visuelle Prüfung per Browser-Skript (nicht automatisiert) | Responsive Vorschau, geschützter Vorschau-Link, Abschnitte (Ziehen + Tasten), Elemente, Abschnittsvorlagen; Zuschnitt/Fokuspunkt folgen |
| L24 | KI-Bearbeitung | 58 | KI-Bearbeitung | ✅ umgesetzt | page.rewriteSection (Vorschlag je Feld mit alt/neu, ganzer Abschnitt oder ausgewählte Texte, Vorgabe frei oder als Schnellwahl; Growth AI darf vorschlagen, nichts wird geändert) und page.applySectionRewrite (nur Menschen, nur Felder dieses Abschnitts, Konflikt bei geändertem Entwurf, Sicherung als Version); Kundenstimmen, Rechtstexte und Medien ausgenommen; ohne Sprachmodell gekennzeichneter Testmodus; pages/SectionRewrite.tsx | packages/core/test/pages.test.ts, packages/shared/test/page-rewrite.test.ts |  |
| L25 | Formular & Quiz | 59 | Formular & Kalender | 🟡 teilweise | Formular-Abschnitt (Einbettung veröffentlichter Webformulare), Lead mit Seite/Version | pages.test.ts | Terminbuchung nur mit verbundenem Kalender (noch keine Live-Kalenderadapter) |
| L26 | Kalender & Abschluss | 59 | Formular & Kalender | 🟡 teilweise | Formular-Abschnitt (Einbettung veröffentlichter Webformulare), Lead mit Seite/Version | pages.test.ts | Terminbuchung nur mit verbundenem Kalender (noch keine Live-Kalenderadapter) |
| L27 | Autosave & Undo/Redo | 59 | Speichern & Veröffentlichen | ✅ umgesetzt | useDraftEditor.ts, page.save/publish/restoreVersion/rollback, validatePage | pages.test.ts | Autosave, Undo/Redo, Konflikterkennung, Startprüfung mit Blockern, Veröffentlichung getrennt von Ads |
| L28 | Speichern & Wechsel | 59 | Speichern & Veröffentlichen | ✅ umgesetzt | useDraftEditor.ts, page.save/publish/restoreVersion/rollback, validatePage | pages.test.ts | Autosave, Undo/Redo, Konflikterkennung, Startprüfung mit Blockern, Veröffentlichung getrennt von Ads |
| L29 | Startprüfung | 59 | Speichern & Veröffentlichen | ✅ umgesetzt | useDraftEditor.ts, page.save/publish/restoreVersion/rollback, validatePage | pages.test.ts | Autosave, Undo/Redo, Konflikterkennung, Startprüfung mit Blockern, Veröffentlichung getrennt von Ads |
| L30 | Online veröffentlichen | 59 | Speichern & Veröffentlichen | ✅ umgesetzt | useDraftEditor.ts, page.save/publish/restoreVersion/rollback, validatePage | pages.test.ts | Autosave, Undo/Redo, Konflikterkennung, Startprüfung mit Blockern, Veröffentlichung getrennt von Ads |
| L31 | Stabile URL & eigene Domain | 60 | Hosting & Domain | 🟡 teilweise | Stabile Adresse, Rollback, Offline-Nahme, Rate-Limits, CSP | pages.test.ts, public-pages-api.test.ts | Eigene Domains/DNS-Verifizierung, CDN und Backups hängen an der Hosting-Entscheidung |
| L32 | Hosting & Betrieb | 60 | Hosting & Domain | 🟡 teilweise | Stabile Adresse, Rollback, Offline-Nahme, Rate-Limits, CSP | pages.test.ts, public-pages-api.test.ts | Eigene Domains/DNS-Verifizierung, CDN und Backups hängen an der Hosting-Entscheidung |
| L33 | Ziel & Tracking | 60 | Tracking & Integration | 🟡 teilweise | Funnel-Ereignisse ohne Cookies, Weitergabe oa/UTM/Klick-IDs an eingebettete Formulare, Lead Center/CRM | pages.test.ts | Pixel/CAPI/Google-Tag nach Consent-Freigabe |
| L34 | Integration | 60 | Tracking & Integration | 🟡 teilweise | Funnel-Ereignisse ohne Cookies, Weitergabe oa/UTM/Klick-IDs an eingebettete Formulare, Lead Center/CRM | pages.test.ts | Pixel/CAPI/Google-Tag nach Consent-Freigabe |
| L35 | A/B-Tests | 61 | A/B-Tests | ⬜ offen |  |  | siehe L11 |
| L36 | Performance & Funnel | 61 | Performance | ✅ umgesetzt | apps/web/src/pages/campaigns/pages/PagePerformance.tsx, pageStats, components/FunnelSegments.tsx: Aufrufe (Sitzungen), Button-Klicks, Leads, qualifiziert, Conversion-Rate; Vergleich nach Quelle, Gerät und Version; Termine nur mit Kalender, CPL/Kosten je Termin auf Kampagnenebene | pages.test.ts, segments.test.ts |  |
| L37 | Proaktive KI-Optimierung | 61 | Proaktive Optimierung | 🟡 teilweise | Funnel-/Formular-Signale der Optimization Engine | packages/core/test/optimization.test.ts | Seitenspezifische Varianten folgen |
| L38 | Anzeigenzuordnung | 61 | Anzeigenzuordnung | ✅ umgesetzt | page.useAsDestination, trackedDestination (oa/UTM) | lead-webhooks.test.ts (Zuordnungsparameter) | Live-Anzeigen nur nach Freigabe im Anzeigenmanager |
| L39 | Growth AI Aktionszugriff | 61 | Growth AI | ✅ umgesetzt | page.* Aktionen (aiExposed), Veröffentlichung nur durch Menschen | pages.test.ts |  |
| L40 | Sicherheit & Abnahme | 61 | Sicherheit | ✅ umgesetzt | Validierte Komponenten, maskierter Renderer, sandboxed Leinwand, Nonce-CSP, RLS, Referenzen nur bestätigt | pages.test.ts, public-pages-api.test.ts | Kein Ausführen von KI-Code |

## Growth Autopilot, Tracking & Optimierung (S. 39, 62–63)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| A01 | Monitoring | 39 | Monitoring | ✅ umgesetzt | optimization.ts (campaignSnapshot, monitorCampaign, Zeitplan optimization-monitor stündlich), monitor_runs mit Datenaktualität | packages/core/test/optimization.test.ts | Testadapter liefern bewusst keine Kennzahlen → Status „zu wenig Daten“ |
| A02 | Proaktive Empfehlungen | 39 | Proaktive Empfehlungen | ✅ umgesetzt | optimization-rules.ts (Signale mit Mindestdaten/Lernphase), Empfehlungen mit Datengrundlage, Nutzen, Risiken, Unsicherheit; Benachrichtigungen | packages/core/test/optimization.test.ts | KI-Analyse ergänzt die Regeln über Growth AI; Schwellen sind Betriebsparameter |
| A03 | Begrenzte automatische Aktionen | 39 | Begrenzte automatische Aktionen | 🟡 teilweise | Autopilot: nur bestätigte Regeln, erlaubte Aktionen (Anzeige pausieren/fortsetzen), Tageslimit, Abkühlzeit, frische Daten; ad.setDelivery | packages/core/test/optimization.test.ts | Budgetverschiebung durch den Autopilot folgt; die Plattform-Budgetsteuerung (updateBudget) steht über Änderungsvorschläge bereit |
| A04 | Kontrolle und Lernschleife | 39 | Kontrolle und Lernschleife | ✅ umgesetzt | change_log (Vorher/Nachher), Rücknahme, Not-Aus (automation.emergencyStop, global_job_stop), Stopp bei veralteten Daten | packages/core/test/optimization.test.ts | CRM-Conversion-Rückspielung folgt |
| A05 | Ereignisse und Abbruchstellen | 62 | Funnel-Ereignisse & Datenqualität | 🟡 teilweise | funnel_events (eigene Formulare/Seiten, eindeutige Event-IDs, pseudonyme Sitzungen ohne Cookies), Übergangsquote im Monitoring; modules/funnel-segments.ts: Auswertung je Gerät, Quelle (Klick-ID-Kennzeichen vor UTM, ohne Wert), Anzeige (Parameter oa, nur Anzeigen derselben Kampagne) und veröffentlichter Version mit Sitzungszuordnung zum Einstieg, Kennzeichnung geringer Datenbasis; frei wählbarer Zeitraum (GET /api/funnel/segments, Tage in der Zeitzone des Unternehmens); Beobachtungsfenster: junge Sitzungen ohne Absendung zählen nicht als Abbruch (offen ausgewiesen), Absendungen kurz nach Zeitraumende zählen zur Sitzung | forms.test.ts, segments.test.ts, packages/core/test/optimization.test.ts | Rückkehrer ohne Einwilligung nicht wiedererkennbar (neue Sitzung); optionale Messgrößen (Scrolltiefe, Verweildauer, Ladezeiten) und ein Terminbuchungs-Ereignis folgen |
| A06 | Auswertung und Datenqualität | 62 | Funnel-Ereignisse & Datenqualität | 🟡 teilweise | funnel_events (eigene Formulare/Seiten, eindeutige Event-IDs, pseudonyme Sitzungen ohne Cookies), Übergangsquote im Monitoring; modules/funnel-segments.ts: Auswertung je Gerät, Quelle (Klick-ID-Kennzeichen vor UTM, ohne Wert), Anzeige (Parameter oa, nur Anzeigen derselben Kampagne) und veröffentlichter Version mit Sitzungszuordnung zum Einstieg, Kennzeichnung geringer Datenbasis; frei wählbarer Zeitraum (GET /api/funnel/segments, Tage in der Zeitzone des Unternehmens); Beobachtungsfenster: junge Sitzungen ohne Absendung zählen nicht als Abbruch (offen ausgewiesen), Absendungen kurz nach Zeitraumende zählen zur Sitzung | forms.test.ts, segments.test.ts, packages/core/test/optimization.test.ts | Rückkehrer ohne Einwilligung nicht wiedererkennbar (neue Sitzung); optionale Messgrößen (Scrolltiefe, Verweildauer, Ladezeiten) und ein Terminbuchungs-Ereignis folgen |
| A07 | Zuordnung und Datenschutz | 62 | Funnel-Ereignisse & Datenqualität | 🟡 teilweise | funnel_events (eigene Formulare/Seiten, eindeutige Event-IDs, pseudonyme Sitzungen ohne Cookies), Übergangsquote im Monitoring; modules/funnel-segments.ts: Auswertung je Gerät, Quelle (Klick-ID-Kennzeichen vor UTM, ohne Wert), Anzeige (Parameter oa, nur Anzeigen derselben Kampagne) und veröffentlichter Version mit Sitzungszuordnung zum Einstieg, Kennzeichnung geringer Datenbasis; frei wählbarer Zeitraum (GET /api/funnel/segments, Tage in der Zeitzone des Unternehmens); Beobachtungsfenster: junge Sitzungen ohne Absendung zählen nicht als Abbruch (offen ausgewiesen), Absendungen kurz nach Zeitraumende zählen zur Sitzung | forms.test.ts, segments.test.ts, packages/core/test/optimization.test.ts | Rückkehrer ohne Einwilligung nicht wiedererkennbar (neue Sitzung); optionale Messgrößen (Scrolltiefe, Verweildauer, Ladezeiten) und ein Terminbuchungs-Ereignis folgen |
| A08 | End-to-End-Monitoring | 63 | End-to-End-Monitoring | 🟡 teilweise | Kosten, Klicks, CTR, CPL, Anzeigen, Funnel, Leadqualität, Setter, Termine | packages/core/test/optimization.test.ts | Zielgruppen/Platzierungen nach Live-Adaptern |
| A09 | Ursachenanalyse und Priorisierung | 63 | Ursachenanalyse und Priorisierung | ✅ umgesetzt | Tracking zuerst, dann Werbemittel, Funnel, Setter/Vertrieb; Priorität nach Schwere; Hypothesen als solche gekennzeichnet | packages/core/test/optimization.test.ts |  |
| A10 | Proaktive Aktionen und Freigaben | 63 | Proaktive Aktionen und Freigaben | 🟡 teilweise | recommendation.approve/dismiss/snooze/markDone, Ausführung im Worker über das Aktionsregister; Modi Manuell/Copilot/Autopilot | packages/core/test/optimization.test.ts | Automatische Erstellung von Creative-/Formularvarianten folgt |
| A11 | Kontrollierte Lernschleife | 63 | Kontrollierte Lernschleife | ✅ umgesetzt | Wirkungskontrolle nach 7 Tagen (echte Kennzahlen), Rücknahme-Empfehlung bzw. Autopilot-Rücknahme, marketing_learnings | packages/core/test/optimization.test.ts | Keine Garantie; „nicht bewertbar“ bei zu wenig Daten |
| A12 | Oberfläche und Abnahme | 63 | Oberfläche und Abnahme | ✅ umgesetzt | OptimizationPanel (Kampagne › Automatisierung), Dashboard-Hinweise | packages/core/test/optimization.test.ts (steigender CPL, Funnel-Abbruch, fehlende Trackingdaten, sinkende Leadqualität, Freigabe, Rollback) |  |

## Technischer Freigabeplan (S. 40)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| T01 | Meta | 40 | Freigabeplan | ⛔ blockiert | — | — | Produktive Plattformtests stehen aus |
| T02 | Google | 40 | Freigabeplan | ⛔ blockiert | — | — | Produktive Plattformtests stehen aus |
| T03 | End-to-End-Test | 40 | Freigabeplan | ⛔ blockiert | — | — | Produktive Plattformtests stehen aus |

## Lead Center (S. 71–77)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| LC01 | Leads gesamt | 72 | Kennzahlen & Pipeline | ✅ umgesetzt | apps/web/src/pages/leads/LeadsPage.tsx, /api/leads/summary | settings-api.test.ts | Anfragen und Kontakte getrennt |
| LC02 | Qualifizierte Leads | 72 | Kennzahlen & Pipeline | ✅ umgesetzt | apps/web/src/pages/leads/LeadsPage.tsx, /api/leads/summary | settings-api.test.ts | Anfragen und Kontakte getrennt |
| LC03 | Gebuchte Termine | 72 | Kennzahlen & Pipeline | ✅ umgesetzt | apps/web/src/pages/leads/LeadsPage.tsx, /api/leads/summary | settings-api.test.ts | Anfragen und Kontakte getrennt |
| LC04 | Neukunden | 72 | Kennzahlen & Pipeline | ✅ umgesetzt | apps/web/src/pages/leads/LeadsPage.tsx, /api/leads/summary | settings-api.test.ts | Anfragen und Kontakte getrennt |
| LC05 | Umsatz | 72 | Kennzahlen & Pipeline | ✅ umgesetzt | apps/web/src/pages/leads/LeadsPage.tsx, /api/leads/summary | settings-api.test.ts | Anfragen und Kontakte getrennt |
| LC06 | Performance | 72 | Kennzahlen & Pipeline | ✅ umgesetzt | apps/web/src/pages/leads/LeadsPage.tsx, /api/leads/summary | settings-api.test.ts | Anfragen und Kontakte getrennt |
| LC07 | Leads & Pipeline | 72 | Kennzahlen & Pipeline | ✅ umgesetzt | apps/web/src/pages/leads/LeadsPage.tsx, /api/leads/summary | settings-api.test.ts | Anfragen und Kontakte getrennt |
| LC08 | Qualifizierung | 72 | Qualifizierung | ✅ umgesetzt | LeadCenterSections › Qualifizierung (Profile, Kriterien, Punkte, Ausschlüsse, Übergabe; Quote nach Quelle/Kampagne) | packages/core/test/lead-center.test.ts |  |
| LC09 | WhatsApp-Setter | 72 | WhatsApp-Setter | ✅ umgesetzt | Bereich verlinkt auf Leads › KI-WhatsApp-Setter | setter.test.ts |  |
| LC10 | Termine & Kalender | 73 | Termine & Kalender | ✅ umgesetzt | Terminliste, 7-Tage-Ansicht, Status, Umbuchung, Kalender-Storno | packages/core/test/lead-center.test.ts | Kalender-Liveadapter folgen (Testkalender) |
| LC11 | CRM & Integrationen | 73 | CRM & Integrationen | ✅ umgesetzt | Verbundene CRM, Sync-Status je Lead, Wiederholung ohne Dubletten (crm.retryFailed) | packages/core/test/lead-center.test.ts, setter.test.ts |  |
| LC12 | Automatisierung | 73 | Automatisierung | ✅ umgesetzt | Rundlauf-Zuweisung (lead_center_settings), Überblick der Abläufe, unternehmensweiter Not-Aus | packages/core/test/lead-center.test.ts |  |
| LC13 | Einstellungen | 73 | Einstellungen | ✅ umgesetzt | Rollen & Rechte aus der Rollenmatrix, Kontaktregeln, protokollierter CSV-Export | packages/core/test/lead-center.test.ts | Aufbewahrungsfristen offen |
| LC14 | Growth AI Lead Assistant | 73 | Lead Assistant & Analyse | 🟡 teilweise | assistant, insights.appointmentFunnel | — | LLM-Zugang nötig |
| LC15 | Lead-Analyse starten | 73 | Lead Assistant & Analyse | 🟡 teilweise | assistant, insights.appointmentFunnel | — | LLM-Zugang nötig |
| LC16 | Vertriebspipeline | 73 | Pipeline, Liste, Filter, Detail | ✅ umgesetzt | components/leads/LeadList.tsx | core-chain.test.ts, e2e/leads.spec.ts, e2e/funnel.spec.ts, e2e/isolation.spec.ts | Drag-and-drop, Sammelaktionen mit Einzelprotokoll |
| LC17 | Pipeline / Liste | 73 | Pipeline, Liste, Filter, Detail | ✅ umgesetzt | components/leads/LeadList.tsx | core-chain.test.ts, e2e/leads.spec.ts, e2e/funnel.spec.ts, e2e/isolation.spec.ts | Drag-and-drop, Sammelaktionen mit Einzelprotokoll |
| LC18 | Statusfilter | 74 | Pipeline, Liste, Filter, Detail | ✅ umgesetzt | components/leads/LeadList.tsx | core-chain.test.ts, e2e/leads.spec.ts, e2e/funnel.spec.ts, e2e/isolation.spec.ts | Drag-and-drop, Sammelaktionen mit Einzelprotokoll |
| LC19 | Quellenfilter | 74 | Pipeline, Liste, Filter, Detail | ✅ umgesetzt | components/leads/LeadList.tsx | core-chain.test.ts, e2e/leads.spec.ts, e2e/funnel.spec.ts, e2e/isolation.spec.ts | Drag-and-drop, Sammelaktionen mit Einzelprotokoll |
| LC20 | Suche & erweiterte Filter | 74 | Pipeline, Liste, Filter, Detail | ✅ umgesetzt | components/leads/LeadList.tsx | core-chain.test.ts, e2e/leads.spec.ts, e2e/funnel.spec.ts, e2e/isolation.spec.ts | Drag-and-drop, Sammelaktionen mit Einzelprotokoll |
| LC21 | Lead auswählen | 74 | Pipeline, Liste, Filter, Detail | ✅ umgesetzt | components/leads/LeadList.tsx | core-chain.test.ts, e2e/leads.spec.ts, e2e/funnel.spec.ts, e2e/isolation.spec.ts | Drag-and-drop, Sammelaktionen mit Einzelprotokoll |
| LC22 | Pagination & Auswahl | 74 | Pipeline, Liste, Filter, Detail | ✅ umgesetzt | components/leads/LeadList.tsx | core-chain.test.ts, e2e/leads.spec.ts, e2e/funnel.spec.ts, e2e/isolation.spec.ts | Drag-and-drop, Sammelaktionen mit Einzelprotokoll |
| LC23 | Lead manuell anlegen / importieren | 74 | Pipeline, Liste, Filter, Detail | ✅ umgesetzt | components/leads/LeadList.tsx | core-chain.test.ts, e2e/leads.spec.ts, e2e/funnel.spec.ts, e2e/isolation.spec.ts | Drag-and-drop, Sammelaktionen mit Einzelprotokoll |
| LC24 | Status & Zuständigkeit | 74 | Pipeline, Liste, Filter, Detail | ✅ umgesetzt | components/leads/LeadList.tsx | core-chain.test.ts, e2e/leads.spec.ts, e2e/funnel.spec.ts, e2e/isolation.spec.ts | Drag-and-drop, Sammelaktionen mit Einzelprotokoll |
| LC25 | Favorit & Schnellmenü | 74 | Favorit & Schnellmenü | ✅ umgesetzt | RowMenu, Favoriten; CSV-Export mit Formelschutz und Audit; zulässige Löschung (privacy.eraseContact, nur Inhaber/Admin, nicht durch Growth AI) | packages/core/test/lead-center.test.ts, privacy.test.ts, e2e/leads.spec.ts |  |
| LC26 | Übersicht & Kontaktdaten | 75 | Profil & Aktivitäten | ✅ umgesetzt | LeadDetailPanel | — |  |
| LC27 | Aktivitäten | 75 | Profil & Aktivitäten | ✅ umgesetzt | LeadDetailPanel | — |  |
| LC28 | Notizen & Dateien | 75 | Notizen & Dateien | ✅ umgesetzt | Notizen; Anhänge (PDF, Bilder, TXT, max. 15 MB) mit Magic-Byte-Prüfung und Virenprüfung (in Produktion Pflicht für Dokumente), Rollenprüfung, endgültige Löschung beim Entfernen; unterliegen Löschung und Fristen | privacy.test.ts, privacy-api.test.ts, e2e/leads.spec.ts |  |
| LC29 | Qualifizierung & Lead-Score | 75 | Qualifizierung & Score | ✅ umgesetzt | LeadDetailPanel | core-chain.test.ts | Getrennt von Abrechnung |
| LC30 | Nächster Schritt & Termin | 75 | Nächster Schritt & Termin | ✅ umgesetzt | Nächster Schritt, manueller Termin im Lead-Panel (appointment.create) | packages/core/test/lead-center.test.ts |  |
| LC31 | WhatsApp-Verlauf | 75 | WhatsApp-Verlauf | ✅ umgesetzt | Letzte Nachrichten mit Status im Lead-Panel, Sprung in den Setter-Chat | setter-api.test.ts |  |
| LC32 | Nachricht & Übergabe | 75 | Nachricht & Übergabe | ✅ umgesetzt | Setter-Chat: Übernahme/Pause, Nachrichten nur nach Kontakt-/Kanalprüfung (24-h-Fenster, Vorlagen) | setter.test.ts | Anhänge/Spracheingabe im Chat folgen |
| LC33 | Automatischer Lead-Eingang | 76 | Automatischer Lead-Eingang | 🟡 teilweise | ingestLead, lead-webhooks.ts, submitPublicForm | core-chain.test.ts, lead-webhooks.test.ts, forms.test.ts, e2e/funnel.spec.ts | OKUN-Formulare live; Meta/Google-Webhooks implementiert, mit echten Konten noch nicht getestet; Setter-Start nach Lead-Eingang umgesetzt (setter-runtime.ts) |
| LC34 | Dubletten & Identität | 76 | Dubletten & Identität | ✅ umgesetzt | ingestLead | core-chain.test.ts, e2e/funnel.spec.ts |  |
| LC35 | CRM-Synchronisierung | 76 | CRM-Synchronisierung | 🧪 Testadapter | lead-followups.ts | lead-followups.test.ts | Engine mit externen Referenzen; nur Test-CRM |
| LC36 | Kalender & Conversion-Feedback | 76 | Kalender & Conversion-Feedback | 🟡 teilweise | Stattgefunden/No-show/Absage/Umbuchung werden ins CRM übertragen | packages/core/test/lead-center.test.ts | Conversion-Signale an Werbeplattformen nach Consent-Freigabe |
| LC37 | Proaktive Growth AI Optimierung | 76 | Proaktive Growth AI Optimierung | 🟡 teilweise | Optimization Engine: Leadqualität, Setter-Antwortquote, qualifizierte Leads ohne Termin | optimization.test.ts |  |
| LC38 | KI-Aktionszugriff | 76 | KI-Zugriff & Kontaktregeln | 🟡 teilweise | Aktionen, Kontaktstopp, Opt-in-Prüfung; Datenauskunft und Löschung (LC39) mit Sperrvermerk, Nacharbeit für externe Systeme | lead-followups.test.ts, privacy.test.ts |  |
| LC39 | Datenschutz & Kontaktregeln | 76 | KI-Zugriff & Kontaktregeln | 🟡 teilweise | Aktionen, Kontaktstopp, Opt-in-Prüfung; Datenauskunft und Löschung (LC39) mit Sperrvermerk, Nacharbeit für externe Systeme | lead-followups.test.ts, privacy.test.ts |  |
| LC40 | Abrechenbare Leads & Audit | 76 | Abrechenbare Leads | ✅ umgesetzt | billing-rules.ts | core-chain.test.ts |  |

## KI-WhatsApp-Setter (S. 78–84)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| WA01 | Gespräche | 78 | Setter-Bereiche | ✅ umgesetzt | apps/web/src/pages/leads/setter/SetterPage.tsx (Leads › KI-WhatsApp-Setter, lokale Bereichsnavigation) | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Keine Sidebar; Hauptnavigation bleibt Übersicht, Kampagnen, Leads |
| WA02 | Simulation & Training | 78 | Setter-Bereiche | ✅ umgesetzt | apps/web/src/pages/leads/setter/SetterPage.tsx (Leads › KI-WhatsApp-Setter, lokale Bereichsnavigation) | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Keine Sidebar; Hauptnavigation bleibt Übersicht, Kampagnen, Leads |
| WA03 | Abläufe & Automatisierung | 78 | Setter-Bereiche | ✅ umgesetzt | apps/web/src/pages/leads/setter/SetterPage.tsx (Leads › KI-WhatsApp-Setter, lokale Bereichsnavigation) | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Keine Sidebar; Hauptnavigation bleibt Übersicht, Kampagnen, Leads |
| WA04 | Wissen & Inhalte | 78 | Setter-Bereiche | ✅ umgesetzt | apps/web/src/pages/leads/setter/SetterPage.tsx (Leads › KI-WhatsApp-Setter, lokale Bereichsnavigation) | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Keine Sidebar; Hauptnavigation bleibt Übersicht, Kampagnen, Leads |
| WA05 | Einstellungen | 78 | Setter-Bereiche | ✅ umgesetzt | apps/web/src/pages/leads/setter/SetterPage.tsx (Leads › KI-WhatsApp-Setter, lokale Bereichsnavigation) | visuelle Prüfung per Browser-Skript (nicht automatisiert) | Keine Sidebar; Hauptnavigation bleibt Übersicht, Kampagnen, Leads |
| WA06 | Setter konfigurieren | 79 | Setter konfigurieren | ✅ umgesetzt | setter.saveDraft, setter.createCampaignOverride, Growth-AI-Kontext „setter“ | setter.test.ts | Growth AI legt nur Entwürfe an; Freigabe/Aktivierung durch Menschen |
| WA07 | Identität & Tonalität | 79 | Identität & Tonalität | ✅ umgesetzt | SettingsTab, setterDefinitionSchema (discloseAi fest) | setter.test.ts | KI-Kennzeichnung nicht abschaltbar |
| WA08 | Erstnachricht | 79 | Erstnachricht | ✅ umgesetzt | renderTemplate (Variablen, Fallbacks), Vorschau, Versionen | setter.test.ts (shared) |  |
| WA09 | Erstnachricht-Modus | 79 | Erstnachricht-Modus | 🟡 teilweise | fest/personalisiert über genehmigte Vorlage | setter.test.ts | „KI-entworfen“ nur im offenen 24-h-Fenster vorgesehen; derzeit wird außerhalb ausschließlich die genehmigte Vorlage gesendet |
| WA10 | Versandzeitpunkt | 79 | Versandzeitpunkt | ✅ umgesetzt | startSetterForLead, checkSend (Geschäftszeiten/Zeitzone, Tageslimit, Opt-in, Sperrliste) | setter.test.ts, shared setter.test.ts | Tageslimit ist Betriebsparameter (Standard 200) |
| WA11 | Quellen & Auslöser | 79 | Quellen & Auslöser | ✅ umgesetzt | triggers.sources, campaigns.leadProcess.setterEnabled | setter.test.ts | Kein Versand bei Testlead, Dublette, fehlendem Opt-in |
| WA12 | Vorlagenverwaltung | 79 | Vorlagenverwaltung | 🧪 Testadapter | setter.createTemplate/updateTemplate/submitTemplate, Jobs setter.templateSubmit/templateSync, WhatsAppCloudApi | setter.test.ts | Testadapter simuliert Prüfung; Live-Adapter ohne echte WABA ungetestet. Genehmigte Vorlagen werden nie verändert (neue Version) |
| WA13 | Gesprächsphasen | 80 | Gesprächsphasen | ✅ umgesetzt | phases (Reihenfolge, Ziel, Bedingung, überspringen) | — |  |
| WA14 | Verbindliche Vorgaben | 80 | Verbindliche Vorgaben | ✅ umgesetzt | rules (Muss-Fragen, zulässig/verboten, Preisgrenzen, Abbruch, Eskalation) | — |  |
| WA15 | Qualifizierungsfragen | 80 | Qualifizierungsfragen | ✅ umgesetzt | qualification (Gewichtung, Pflicht, Ausschluss), Übernahme vorhandener Antworten | setter.test.ts | Score = erfüllte Gewichtungen / Summe × 100 |
| WA16 | Dynamischer Gesprächsfluss | 80 | Dynamischer Gesprächsfluss | ✅ umgesetzt | composeReply (strukturierte KI-Entscheidung), pendingQuestionKey, known answers | setter.test.ts | Ohne Sprachmodell: regelbasierte Testmodus-Antworten (gekennzeichnet) |
| WA17 | Wissensbasis | 80 | Wissensbasis | ✅ umgesetzt | Zentrale Wissensbasis (U-Modul) inkl. Website-/Dokument-Import; Setter nutzt nur bestätigtes Wissen ohne offenen Widerspruch | setter.test.ts, knowledge.test.ts |  |
| WA18 | Einwandbehandlung | 80 | Einwandbehandlung | ✅ umgesetzt | objections + findUnapprovedClaims (Preise, Rabatte, Garantien → Übergabe statt Versand) | shared setter.test.ts |  |
| WA19 | Unsicherheit & Übergabe | 80 | Unsicherheit & Übergabe | ✅ umgesetzt | planReply/handOver (KI pausiert, Benachrichtigung) | setter.test.ts |  |
| WA20 | Follow-up-Sequenzen | 81 | Follow-up-Sequenzen | ✅ umgesetzt | runFollowup, scheduleFollowup (bis 5 Stufen) | setter.test.ts |  |
| WA21 | Stopp & Ruhezeiten | 81 | Stopp & Ruhezeiten | ✅ umgesetzt | Antwort/Opt-out/Buchung/Übernahme stoppen Sequenz; Sperrliste, Widerruf | setter.test.ts |  |
| WA22 | Kalender verbinden | 81 | Kalender verbinden | 🧪 Testadapter | calendarFor, Testkalender | setter.test.ts | Live-Adapter Google/Microsoft/Cal.com folgen (OAuth-Apps fehlen) |
| WA23 | Buchungsregeln | 81 | Buchungsregeln | ✅ umgesetzt | computeFreeSlots (Dauer, Puffer, Vorlauf, Zeiten, Qualifizierungspflicht) | shared setter.test.ts |  |
| WA24 | Termin anbieten & buchen | 81 | Termin anbieten & buchen | 🧪 Testadapter | Nur geprüfte Slots, erneute Prüfung vor Buchung, Alternativen bei Konflikt | setter.test.ts (Kalenderkonflikt) | Mit Testkalender getestet |
| WA25 | Erinnerungen & Umbuchung | 81 | Erinnerungen & Umbuchung | ✅ umgesetzt | Terminbestätigung, Erinnerung per Vorlage; Absage und Umbuchung im Chat bei bestätigtem Termin: Kalenderstornierung vor Bestätigung, Umbuchung mit Alternativen (alter Termin bleibt bis zur neuen Buchung), Erinnerungen werden gestoppt, CRM/Webhooks informiert; ohne Kalender oder bei Fehlern Übergabe; No-show im Lead Center | setter.test.ts | Erkennung der Absage-/Umbuchungswünsche regelbasiert (OFFENE_PUNKTE) |
| WA26 | Leadstatus & CRM | 81 | Leadstatus & CRM | ✅ umgesetzt | Antworten, Score, Termin und Status strukturiert am Lead; bei Übergabe strukturierte Zusammenfassung (erfasste Angaben, offene Kriterien, Qualifizierung, Termin, letzte Nachrichten) im Chat und als Lead-Notiz | setter.test.ts | Zusammenfassung deterministisch aus Gesprächsdaten, keine KI-Interpretation |
| WA27 | Konversationsliste | 82 | Konversationsliste | ✅ umgesetzt | listSetterConversations (Suche, Filter, Seiten) | setter-api.test.ts |  |
| WA28 | Chat & Lead-Details | 82 | Chat & Lead-Details | ✅ umgesetzt | conversationDetail, ChatPanel (Zustell-/Lesestatus, Sperrgründe) | setter-api.test.ts |  |
| WA29 | Manuell übernehmen | 82 | Manuell übernehmen | ✅ umgesetzt | setter.takeOver (atomar), setter.sendManual, setter.assign | setter.test.ts |  |
| WA30 | Setter-Status | 82 | Setter-Status | ✅ umgesetzt | setter.activate/pause (global = Standard), Kampagne, Chat (resumeAi) | setter.test.ts | Keine veralteten Nachrichten nach Fortsetzung |
| WA31 | Simulation | 82 | Simulation | ✅ umgesetzt | setter-sim.ts (Szenarien, isoliert) | setter.test.ts (keine externen Aktionen) |  |
| WA32 | Training & Versionierung | 82 | Training & Versionierung | ✅ umgesetzt | simulationRate, applyLearning, publish/restoreVersion, Vergleich | — |  |
| WA33 | Setter-Kennzahlen | 83 | Setter-Kennzahlen | ✅ umgesetzt | setterKpis (Kohorte, Zähler/Nenner, Definitionen) | setter-api.test.ts | Terminquote = bestätigte Setter-Termine / qualifizierte Leads der Kohorte |
| WA34 | Gesprächs-Funnel | 83 | Gesprächs-Funnel | ✅ umgesetzt | Phasenverlauf je Gespräch; Funnel mit erreichten Phasen, Verweildauer (Median), Abbrüchen nach beobachtbarem Grund (Opt-out, Übergabe, keine Antwort, geschlossen) und Definitionen | setter.test.ts | „Keine Antwort“ = Zustand, keine Ursache (72 h); Phasenbezeichnungen auch bei pausiertem Setter (Entwurf bzw. Standardphasen) |
| WA35 | Tests & Optimierung | 83 | Tests & Optimierung | ⬜ offen | — | — | Kontrollierte Varianten folgen mit dem Experiment-Modul |
| WA36 | Proaktive Growth AI | 83 | Proaktive Growth AI | ✅ umgesetzt | Schwachstellenanalyse aus echten Gesprächen (setter.weakPoints): Antwortquote je Erstnachricht im Vergleich zum eigenen Durchschnitt, Phase mit den meisten Abbrüchen, Abmeldungen, Übergaben – je Befund Datengrundlage, Nutzen, Vorschläge, Risiken; Karte „Verbesserungspotenzial“ im Setter; neue Vorlagenversion nur als Entwurf (KI-Vorschlag über setter.proposeTemplateRevision, Speichern über setter.updateTemplate, vorhandene Entwürfe/Prüfungen werden erkannt); Leitfaden-Überarbeitung über die Growth AI im Setter-Fokus (Entwurf); Befunde im Setter-Kontext der Growth AI | setter-insights.test.ts | Mindeststichprobe 20 Gespräche, Simulationen ausgeschlossen; genehmigte Vorlagen und freigegebene Versionen ändern sich nie automatisch; Regelwerte vorläufig (OFFENE_PUNKTE) |
| WA37 | Growth AI Aktionszugriff | 83 | Growth AI Aktionszugriff | ✅ umgesetzt | aiExposed: saveDraft, createTemplate, knowledge.createEntry, simulationStart/Step, pause, assign, applyLearning, updateTemplate (neue Version als Entwurf), weakPoints, proposeTemplateRevision | — | Kein Zugriff auf Freigabe, Aktivierung, Einreichung, Versand |
| WA38 | WhatsApp Business Platform | 84 | WhatsApp Business Platform | 🟡 teilweise | WhatsAppCloudApi, /api/webhooks/whatsapp (Signatur, Dedupe, Status) | setter-api.test.ts | Embedded Signup und Tests mit echtem Konto ausstehend |
| WA39 | Datenschutz & Sicherheit | 84 | Datenschutz & Sicherheit | ✅ umgesetzt | Opt-in mit Quelle/Zeit/Umfang, sofortiger Widerruf, RLS, Rollen; Löschung je Kontakt (Nachrichteninhalte, geplante Nachrichten storniert), Frist für Nachrichteninhalte durch den Kunden | setter.test.ts, setter-api.test.ts, privacy.test.ts | Fristen legt der Kunde als Verantwortlicher fest; ohne Festlegung keine automatische Löschung |
| WA40 | Fehlerbehandlung & Freigaben | 84 | Fehlerbehandlung & Freigaben | ✅ umgesetzt | Dedupe, idempotente Versandjobs, keine Wiederholung bei ungeklärtem Status, keine Doppelbuchung, Not-Aus | setter.test.ts | WhatsApp-Gesprächskosten noch nicht abgebildet (Tageslimit als Mengenbegrenzung) |

## Unternehmensprofil & Wissensbasis (S. 85–91)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| U01 | Unternehmensprofil | 85 | Unternehmensprofil | ✅ umgesetzt | CompanySettings, BrandSettings | — |  |
| U02 | Angebote & Leistungen | 85 | Unternehmensprofil | ✅ umgesetzt | CompanySettings, BrandSettings | — |  |
| U03 | Zielgruppen & Personas | 85 | Unternehmensprofil | ✅ umgesetzt | CompanySettings, BrandSettings | — |  |
| U04 | Marke & Branding | 85 | Unternehmensprofil | ✅ umgesetzt | CompanySettings, BrandSettings | — |  |
| U05 | Wissensbasis | 86 | Wissensbasis | ✅ umgesetzt | Unternehmensprofil › Wissensbasis (KnowledgeSection): Einträge, Quellen & Importe, Widersprüche, Wissenspflege | packages/core/test/knowledge.test.ts |  |
| U06 | KI-Profile & Tonalität | 86 | KI-Profile & Tonalität | ✅ umgesetzt | Unternehmensprofil › KI-Profile & Tonalität (AiProfilesSection) | packages/core/test/knowledge.test.ts |  |
| U07 | Integrationen | 86 | Integrationen | ✅ umgesetzt | IntegrationsSettings | settings-api.test.ts |  |
| U08 | Profilstatus | 86 | Profilstatus | ✅ umgesetzt | profileStatus | — |  |
| U09 | KI-Profil-Assistent | 86 | KI-Profil-Assistent | 🟡 teilweise | Growth AI mit Fokus „profile“ (Kontext: fehlende Angaben, Widersprüche, Kategorien); echte Entwürfe über company.updateProfile, offer.*, persona.create, knowledge.createEntry, aiProfile.saveDraft | — | Gesprächsführung erst mit verbundenem Sprachmodell; ohne Zugang gekennzeichneter Testmodus |
| U10 | Website analysieren | 86 | Website analysieren | ✅ umgesetzt | knowledge.importWebsite + Worker-Job: robots.txt (RFC 9309), gleiche Website, max. 20 Seiten, SSRF-Schutz bei jeder Verbindung (auch DNS-Rebinding), Boilerplate-Entfernung, Quelle und Abrufdatum, Profil-/Angebotsvorschläge zur Übernahme | packages/core/test/knowledge.test.ts, packages/integrations/test/import.test.ts | KI-Extraktion mit Zitat- und Betragsprüfung nur mit Sprachmodell; sonst regelbasiert nach Überschriften (gekennzeichnet) |
| U11 | Dokumente hochladen | 86 | Dokumente hochladen | ✅ umgesetzt | PDF, PPTX, DOCX, TXT/Markdown; Typprüfung am Inhalt, Makro-/Verschlüsselungs-/ZIP-Bomben-Schutz, ClamAV-Adapter, Extraktion mit Seiten-/Folienbezug | packages/core/test/knowledge.test.ts, packages/integrations/test/import.test.ts | Virenprüfung (ClamAV) muss in Produktion eingerichtet sein – sonst ist der Dokument-Import dort gesperrt |
| U12 | Spracheingabe | 86 | Spracheingabe | ⛔ blockiert | GrowthAiInput mit Aufnahme und editierbarem Text vor dem Absenden (wie D07) | — | Transkription erst mit OpenAI-Zugang (siehe D07.2) |
| U13 | Manuelle Einrichtung | 87 | Manuelle Einrichtung | ✅ umgesetzt | Stammdaten, Wissenseinträge und Kategorien direkt anlegen und bearbeiten | packages/core/test/knowledge.test.ts |  |
| U14 | Bestehende Daten übernehmen | 87 | Bestehende Daten übernehmen | 🟡 teilweise | knowledge.importExisting: freigegebene Einwandbehandlung veröffentlichter Setter-Versionen als Entwurf | packages/core/test/knowledge.test.ts | Import aus externen Systemen (CRM) folgt mit den Live-Adaptern |
| U15 | Unternehmensstammdaten | 87 | Stammdaten, Angebote, Zielgruppen | ✅ umgesetzt | company.ts, CompanySettings (eingebettet im Unternehmensprofil) | core-chain.test.ts | Versionierung, Bestätigung; Angebotsänderungen lösen keine Anzeigenänderung aus |
| U16 | Beschreibung und USPs | 87 | Stammdaten, Angebote, Zielgruppen | ✅ umgesetzt | company.ts, CompanySettings (eingebettet im Unternehmensprofil) | core-chain.test.ts | Versionierung, Bestätigung; Angebotsänderungen lösen keine Anzeigenänderung aus |
| U17 | Angebote anlegen | 87 | Stammdaten, Angebote, Zielgruppen | ✅ umgesetzt | company.ts, CompanySettings (eingebettet im Unternehmensprofil) | core-chain.test.ts | Versionierung, Bestätigung; Angebotsänderungen lösen keine Anzeigenänderung aus |
| U18 | Angebote verwalten | 87 | Stammdaten, Angebote, Zielgruppen | ✅ umgesetzt | company.ts, CompanySettings (eingebettet im Unternehmensprofil) | core-chain.test.ts | Versionierung, Bestätigung; Angebotsänderungen lösen keine Anzeigenänderung aus |
| U19 | Angebot auswählen | 87 | Stammdaten, Angebote, Zielgruppen | ✅ umgesetzt | company.ts, CompanySettings (eingebettet im Unternehmensprofil) | core-chain.test.ts | Versionierung, Bestätigung; Angebotsänderungen lösen keine Anzeigenänderung aus |
| U20 | Zielgruppenprofile | 87 | Stammdaten, Angebote, Zielgruppen | ✅ umgesetzt | company.ts, CompanySettings (eingebettet im Unternehmensprofil) | core-chain.test.ts | Versionierung, Bestätigung; Angebotsänderungen lösen keine Anzeigenänderung aus |
| U21 | Zielgruppen entwickeln | 88 | Stammdaten, Angebote, Zielgruppen | ✅ umgesetzt | company.ts, CompanySettings (eingebettet im Unternehmensprofil) | core-chain.test.ts | Versionierung, Bestätigung; Angebotsänderungen lösen keine Anzeigenänderung aus |
| U22 | Qualifizierungsvorgaben | 88 | Qualifizierungsvorgaben | ✅ umgesetzt | qualification.saveProfile/deleteProfile (qualification_profiles) | packages/core/test/lead-center.test.ts |  |
| U23 | Logos und Medien | 88 | Logos, Farben, Regeln | ✅ umgesetzt | brand.update, BrandSettings | — |  |
| U24 | Farben und Typografie | 88 | Logos, Farben, Regeln | ✅ umgesetzt | brand.update, BrandSettings | — |  |
| U25 | Brand-Regeln | 88 | Logos, Farben, Regeln | ✅ umgesetzt | brand.update, BrandSettings | — |  |
| U26 | Wissenskategorien | 88 | Wissenskategorien, Einträge, Quellen | ✅ umgesetzt | System- und eigene Kategorien; Status Entwurf/bestätigt/veraltet/archiviert; Suche, Tags, Archiv; Quelle, Version, Gültigkeit, Prüfzeitpunkt, zuständige Person; Widersprüche (Preise, Doppeleinträge) werden angezeigt und von KI-Antworten ausgeschlossen | packages/core/test/knowledge.test.ts |  |
| U27 | Wissenseinträge | 88 | Wissenskategorien, Einträge, Quellen | ✅ umgesetzt | System- und eigene Kategorien; Status Entwurf/bestätigt/veraltet/archiviert; Suche, Tags, Archiv; Quelle, Version, Gültigkeit, Prüfzeitpunkt, zuständige Person; Widersprüche (Preise, Doppeleinträge) werden angezeigt und von KI-Antworten ausgeschlossen | packages/core/test/knowledge.test.ts |  |
| U28 | Quellen und Aktualität | 89 | Wissenskategorien, Einträge, Quellen | ✅ umgesetzt | System- und eigene Kategorien; Status Entwurf/bestätigt/veraltet/archiviert; Suche, Tags, Archiv; Quelle, Version, Gültigkeit, Prüfzeitpunkt, zuständige Person; Widersprüche (Preise, Doppeleinträge) werden angezeigt und von KI-Antworten ausgeschlossen | packages/core/test/knowledge.test.ts |  |
| U29 | KI-Wissen prüfen | 89 | KI-Wissen prüfen | ✅ umgesetzt | Vorschau (KI-Wissen) / knowledge.ask: nur bestätigtes, gültiges Wissen mit Quellen, Unsicherheiten und Hinweis auf unbestätigte Treffer; kein Versand | packages/core/test/knowledge.test.ts | Antwortformulierung nur mit Sprachmodell; im Testmodus werden Quellen und Regeln angezeigt |
| U30 | KI-Profile | 89 | KI-Profile, Tonalität, Grenzen, Kontextpriorität | ✅ umgesetzt | ai-profiles.ts: Rollen Strategie/Creatives/Setter; Tonalität inkl. Begriffe; Systemregeln (Ebene 1) fest; Entwurf/Freigabe; roleSystemPrompt in Setter, Growth AI, Strategie, Creatives, Landingpages, Formularen; Konfliktprüfung (Belege, Begriffe, Markenregeln, Setter-Ansprache) | packages/core/test/knowledge.test.ts |  |
| U31 | Tonalität | 89 | KI-Profile, Tonalität, Grenzen, Kontextpriorität | ✅ umgesetzt | ai-profiles.ts: Rollen Strategie/Creatives/Setter; Tonalität inkl. Begriffe; Systemregeln (Ebene 1) fest; Entwurf/Freigabe; roleSystemPrompt in Setter, Growth AI, Strategie, Creatives, Landingpages, Formularen; Konfliktprüfung (Belege, Begriffe, Markenregeln, Setter-Ansprache) | packages/core/test/knowledge.test.ts |  |
| U32 | Verbindliche Grenzen | 89 | KI-Profile, Tonalität, Grenzen, Kontextpriorität | ✅ umgesetzt | ai-profiles.ts: Rollen Strategie/Creatives/Setter; Tonalität inkl. Begriffe; Systemregeln (Ebene 1) fest; Entwurf/Freigabe; roleSystemPrompt in Setter, Growth AI, Strategie, Creatives, Landingpages, Formularen; Konfliktprüfung (Belege, Begriffe, Markenregeln, Setter-Ansprache) | packages/core/test/knowledge.test.ts |  |
| U33 | Kontextpriorität | 89 | KI-Profile, Tonalität, Grenzen, Kontextpriorität | ✅ umgesetzt | ai-profiles.ts: Rollen Strategie/Creatives/Setter; Tonalität inkl. Begriffe; Systemregeln (Ebene 1) fest; Entwurf/Freigabe; roleSystemPrompt in Setter, Growth AI, Strategie, Creatives, Landingpages, Formularen; Konfliktprüfung (Belege, Begriffe, Markenregeln, Setter-Ansprache) | packages/core/test/knowledge.test.ts |  |
| U34 | KI-Profile testen | 89 | KI-Profile testen | ✅ umgesetzt | aiProfile.test: isolierte Szenarien mit Quellen, Unsicherheiten und Prüfung nicht belegter Aussagen; Übernahme als Beispiel in den Entwurf | packages/core/test/knowledge.test.ts | Keine Nachrichten, keine Jobs (Abnahmetest) |
| U35 | Marketingerfahrungen | 90 | Marketingerfahrungen | ✅ umgesetzt | marketing_learnings aus der Wirkungskontrolle der Optimization Engine (Stichprobe, Zeitraum, Datenqualität); Anzeige „Marketingerfahrungen“ im Unternehmensprofil mit Bereich, Datenqualität, Stichprobe, Zeitraum und Kampagne | optimization.test.ts, segments.test.ts |  |
| U36 | Proaktive Wissenspflege | 90 | Proaktive Wissenspflege | ✅ umgesetzt | knowledgeHealth + täglicher Job knowledge.maintenance (Meldung höchstens wöchentlich): Lücken, abgelaufene/ungeprüfte Einträge, fehlende Preise/FAQs je Angebot, Widersprüche, fehlgeschlagene Importe | packages/core/test/knowledge.test.ts | Prüfintervall vorläufig 180 Tage (OFFENE_PUNKTE) |
| U37 | Versionsverwaltung | 90 | Versionsverwaltung | ✅ umgesetzt | Wissenseinträge und KI-Profile: Historie, Diff, Wiederherstellung als Entwurf. Unternehmensprofil und Angebote: Verlauf je Version mit Feld-Änderungen (alt → neu, hinzugefügt/entfernt), Urheber (Person oder Growth AI) und Zeitpunkt; Wiederherstellen legt eine neue Version an, der vorherige Stand bleibt erhalten (company.restoreVersion, offer.restoreVersion – nur Menschen mit Profilrecht, nicht durch Growth AI). Kampagnen behalten ihre festgehaltene Angebotsversion; Konfliktprüfung des Wissens läuft nach der Wiederherstellung erneut | packages/core/test/knowledge.test.ts, packages/core/test/versions.test.ts, packages/shared/test/versions.test.ts |  |
| U38 | Growth AI Aktionszugriff | 91 | Growth AI Aktionszugriff | ✅ umgesetzt | Gleiche Aktionen wie UI (Rollen, Mandantengrenzen, Kosten/Freigaben); Bestätigen/Freigeben nur durch Menschen | packages/core/test/knowledge.test.ts |  |
| U39 | Sicherheit und Datenschutz | 91 | Sicherheit und Datenschutz | 🟡 teilweise | Mandantentrennung (RLS), Rollen, importierte Inhalte als Daten, Zugriffsprotokoll (Audit); Frist für archivierte Importquellen (Rohtexte, Originaldatei) durch den Kunden; Komplettexport der Unternehmensdaten (Datenschutz & Aufbewahrung, nur Owner/Admin, nicht durch Growth AI); Löschung des gesamten Kontos über die Kontoschließung (SA39) | packages/core/test/knowledge.test.ts, privacy.test.ts, tenant-export.test.ts, tenant-closure.test.ts, apps/api/test/privacy-api.test.ts | Dokumentierte Verarbeitungsgrundlagen (Verzeichnis von Verarbeitungstätigkeiten, AV-Vertrag) stellt OKUN als Rechtstexte bereit (O06) |
| U40 | Wissensverarbeitung und Fehler | 91 | Wissensverarbeitung und Fehler | ✅ umgesetzt | Strukturierte Einträge + quellengebundene Rohabschnitte; Importfehler, Dubletten (Inhaltsfingerabdruck), Versionskonflikte und archivierte Quellen sichtbar behandelt | packages/core/test/knowledge.test.ts |  |

## Integrationscenter (S. 92–98)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| I01 | Integrationen | 92 | Integrationen | ✅ umgesetzt | IntegrationsSettings | settings-api.test.ts |  |
| I02 | Daten-Synchronisation | 92 | Daten-Synchronisation | ✅ umgesetzt | Integrationscenter › Daten-Synchronisation: Datenarten, letzte Aktualisierung und Datenalter, Zustand, letzter Lauf, Laufprotokoll je Verbindung | packages/core/test/integrations.test.ts |  |
| I03 | API & Webhooks | 92 | API & Webhooks | ✅ umgesetzt | Einstellungen › API & Webhooks (ApiSettings), nur Inhaber/Admin | apps/api/test/public-api.test.ts |  |
| I04 | Zugriffsrechte | 92 | Zugriffsrechte | ✅ umgesetzt | Gewährte Anbieter-Rechte und Ressourcen je Verbindung; Nutzung in OKUN je Funktion (Veröffentlichung, Lead-Übernahme, Setter, CRM, Terminbuchung) – serverseitig durchgesetzt; Rollenübersicht | packages/core/test/integrations.test.ts | Rechte beim Anbieter erweitert nur der Nutzer über die offizielle Autorisierung |
| I05 | Einstellungen | 93 | Einstellungen | ✅ umgesetzt | integration.saveSettings: automatische Abgleiche, Meldung bei Handlungsbedarf, Schwelle für veraltete Daten | packages/core/test/integrations.test.ts |  |
| I06 | Kennzahlen | 93 | Kennzahlen, Protokoll, Bibliothek, Details | ✅ umgesetzt | integrations.ts, IntegrationsSettings | settings-api.test.ts | Nur produktiv konfigurierte Adapter als live verfügbar |
| I07 | Verbindungsprotokoll | 93 | Kennzahlen, Protokoll, Bibliothek, Details | ✅ umgesetzt | integrations.ts, IntegrationsSettings | settings-api.test.ts | Nur produktiv konfigurierte Adapter als live verfügbar |
| I08 | Zurück-Navigation | 93 | Kennzahlen, Protokoll, Bibliothek, Details | ✅ umgesetzt | integrations.ts, IntegrationsSettings | settings-api.test.ts | Nur produktiv konfigurierte Adapter als live verfügbar |
| I09 | Integrationsbibliothek | 93 | Kennzahlen, Protokoll, Bibliothek, Details | ✅ umgesetzt | integrations.ts, IntegrationsSettings | settings-api.test.ts | Nur produktiv konfigurierte Adapter als live verfügbar |
| I10 | Suche und Filter | 93 | Kennzahlen, Protokoll, Bibliothek, Details | ✅ umgesetzt | integrations.ts, IntegrationsSettings | settings-api.test.ts | Nur produktiv konfigurierte Adapter als live verfügbar |
| I11 | Integrationsdetails | 93 | Kennzahlen, Protokoll, Bibliothek, Details | ✅ umgesetzt | integrations.ts, IntegrationsSettings | settings-api.test.ts | Nur produktiv konfigurierte Adapter als live verfügbar |
| I12 | System verbinden | 93 | System verbinden | ⛔ blockiert | startLiveConnect | settings-api.test.ts | Live-OAuth erst mit Zugängen; Testverbindung verfügbar |
| I13 | Mehrere Konten | 94 | Mehrere Konten | 🟡 teilweise | integrationResources | — |  |
| I14 | Verbindung verwalten | 94 | Verbindung verwalten | ✅ umgesetzt | integration.test/disconnect | — | Trennen stoppt externe Anzeigen nicht (Hinweis) |
| I15 | Growth AI Setup | 94 | Growth AI Setup | 🟡 teilweise | Setup-Assistent mit Fokus „integrations“: fehlende/gestörte Verbindungen mit Lösung im Kontext; darf testen, Synchronisierung nur mit Freigabe, keine Rechteerweiterung | packages/core/test/integrations.test.ts | Gesprächsführung erst mit verbundenem Sprachmodell |
| I16 | Einrichtungsfortschritt | 94 | Einrichtungsfortschritt | ✅ umgesetzt | Pflicht- und optionale Schritte (Werbekonten Pflicht; WhatsApp, CRM, Kalender, Tracking, Datenabgleich optional) im Integrationscenter und Onboarding | packages/core/test/integrations.test.ts |  |
| I17 | Meta Ads | 94 | Meta, Google, WhatsApp | ⛔ blockiert | Testadapter | publishing.test.ts | Live-Zugänge fehlen |
| I18 | Google Ads | 94 | Meta, Google, WhatsApp | ⛔ blockiert | Testadapter | publishing.test.ts | Live-Zugänge fehlen |
| I19 | WhatsApp Business | 94 | Meta, Google, WhatsApp | ⛔ blockiert | Testadapter | publishing.test.ts | Live-Zugänge fehlen |
| I20 | CRM-Anbindung | 94 | CRM | 🧪 Testadapter | lead-followups.ts | lead-followups.test.ts |  |
| I21 | Kalender | 95 | Kalender | 🟡 teilweise | Testkalender mit Verfügbarkeitsprüfung, Buchung nur in freien Zeiten, Nutzung je Verbindung | setter.test.ts, integrations.test.ts | Live-Adapter Google/Microsoft/Cal.com nach OAuth-Freigabe |
| I22 | Tracking | 95 | Tracking | ⬜ offen | Katalog: Google Tag Manager, GA4 als „nicht verfügbar“ | — | Erst nach freigegebenem Consent-Konzept |
| I23 | Automatisierung | 95 | Automatisierung | ✅ umgesetzt | Make, Zapier und eigene Systeme über signierte Webhooks (freigegebene Ereignisse) und REST-API mit eingeschränkten Schlüsseln | public-api.test.ts |  |
| I24 | Feldzuordnung | 95 | Feldzuordnung | ✅ umgesetzt | Editor: Quell-/Zielfelder, Pflichtfelder, Statusmapping, führendes System, Vorschau mit Testlead bzw. gekennzeichneten Beispieldaten; Validierung (Dubletten-Schlüssel, doppelte Ziele); Pflichtfelder blockieren unvollständige Übertragung | packages/core/test/integrations.test.ts |  |
| I25 | Synchronisierungsrichtung | 95 | Synchronisierungsrichtung | 🟡 teilweise | Richtung je Datenart und Konfliktregel festlegbar; „nur eingehend“ sendet nichts | packages/core/test/integrations.test.ts | Eingehende Synchronisierung (CRM → OKUN) mit den Live-Adaptern |
| I26 | Lead-Import | 95 | Lead-Import | 🟡 teilweise | Ereignisgesteuerte Aufnahme (Meta/Google) mit externen IDs, Dubletten und Zuordnung; Übernahme je Verbindung abschaltbar | lead-webhooks.test.ts | Nachladen fehlender Ereignisse mit Live-Zugängen |
| I27 | Vertriebsfeedback | 95 | Vertriebsfeedback | 🟡 teilweise | Qualifikation, Termine, Abschlüsse und Umsatz im Lead Center; Übertragung ins CRM | lead-center.test.ts | Conversion-Rückmeldung an Plattformen nach Consent-Freigabe |
| I28 | Synchronisierung starten | 95 | Synchronisierung starten | ✅ umgesetzt | integration.syncNow je Verbindung oder global (externe Wirkung → Growth AI nur mit Freigabe); Fortschritt, Ergebnis, betroffene Datensätze | packages/core/test/integrations.test.ts |  |
| I29 | Automatische Synchronisierung | 96 | Automatische Synchronisierung | ✅ umgesetzt | Webhooks + geplante Abgleiche (Kampagnenstatus 15 min, stündliche Wartung: CRM-Wiederholung, Vorlagenstatus); letzte Aktualisierung und Datenalter sichtbar | packages/core/test/integrations.test.ts |  |
| I30 | Fehlererkennung | 96 | Fehlererkennung | ✅ umgesetzt | Abgelaufene/entzogene Rechte (Status „abgelaufen“), fehlende Rechte/Zahlung, Fehler, veraltete Daten, abgelehnte Datensätze (Pflichtfelder); betroffene Funktionen und Kampagnen markiert | packages/core/test/integrations.test.ts |  |
| I31 | Wiederholung und Abgleich | 96 | Wiederholung & Abgleich | ✅ umgesetzt | Job-Queue, externe Referenzen | lead-followups.test.ts, publishing.test.ts |  |
| I32 | Benachrichtigungen | 96 | Benachrichtigungen | ✅ umgesetzt | Handlungsbedarf über D05 mit Lösung und betroffenen Kampagnen, höchstens einmal täglich je Verbindung und Thema; abschaltbar | packages/core/test/integrations.test.ts |  |
| I33 | API-Zugang | 96 | API-Zugang | ✅ umgesetzt | api-access.ts (Schlüssel mit Rechten, Ablauf, Rotation, Widerruf, Testschlüssel), REST-API v1 (public-api.ts), Dokumentation | apps/api/test/public-api.test.ts | Klartext nur einmal angezeigt; Hash gespeichert; externe/kostenpflichtige Aktionen über API gesperrt |
| I34 | Webhooks | 96 | Webhooks | ✅ umgesetzt | Ereignisse lead.created/updated, appointment.booked/updated; HMAC-Signatur mit Zeitstempel, Testereignis, Zustellprotokoll, Wiederholung, Schutz vor internen Zielen | apps/api/test/public-api.test.ts |  |
| I35 | Aktivitätsprotokoll | 96 | Aktivitätsprotokoll | ✅ umgesetzt | integrationLogs | — |  |
| I36 | Growth AI Optimierung | 97 | Growth AI Optimierung | 🟡 teilweise | Diagnose im Kontext (fehlende Verbindungen, Störungen, Datenlücken), Testen, Synchronisierung vorschlagen; keine eigenmächtige Rechteerweiterung | packages/core/test/integrations.test.ts | Gesprächsführung erst mit verbundenem Sprachmodell |
| I37 | Rollen und Zugriffsrechte | 97 | Rollen & Geheimnisse | ✅ umgesetzt | Leserechte fail-closed, AES-GCM | settings-api.test.ts |  |
| I38 | Geheimnisse und Datenschutz | 97 | Rollen & Geheimnisse | ✅ umgesetzt | Leserechte fail-closed, AES-GCM | settings-api.test.ts |  |
| I39 | Adapter-Architektur | 98 | Adapter-Architektur | ✅ umgesetzt | packages/integrations | alle Tests |  |
| I40 | Abnahme und Trennung | 98 | Abnahme & Trennung | ✅ umgesetzt | Abnahmetests: Rechteentzug/Ablauf, Konflikte/Validierung, Mandantentrennung, Reconnect, Trennung verhindert neue Aktionen und zeigt laufende Kampagnen | packages/core/test/integrations.test.ts, lead-webhooks.test.ts |  |

## Abrechnung & Preismodelle (S. 99–101)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| B01 | Tarifwahl | 100 | Abrechnung | ✅ umgesetzt | billing.ts, billing-rules.ts | core-chain.test.ts | Lead-Definition S. 99–101; Regeln parametriert |
| B02 | Abrechenbare Eintragung | 100 | Abrechnung | ✅ umgesetzt | billing.ts, billing-rules.ts | core-chain.test.ts | Lead-Definition S. 99–101; Regeln parametriert |
| B03 | Unabhängig vom Vertrieb | 100 | Abrechnung | ✅ umgesetzt | billing.ts, billing-rules.ts | core-chain.test.ts | Lead-Definition S. 99–101; Regeln parametriert |
| B04 | Nicht abrechenbare Einträge | 100 | Abrechnung | ✅ umgesetzt | billing.ts, billing-rules.ts | core-chain.test.ts | Lead-Definition S. 99–101; Regeln parametriert |
| B05 | Dubletten und Validierung | 100 | Abrechnung | ✅ umgesetzt | billing.ts, billing-rules.ts | core-chain.test.ts | Lead-Definition S. 99–101; Regeln parametriert |
| B06 | Abrechnungsnachweis | 100 | Abrechnung | ✅ umgesetzt | billing.ts, billing-rules.ts | core-chain.test.ts | Lead-Definition S. 99–101; Regeln parametriert |
| B07 | Kostenübersicht | 101 | Übersicht, Liste, Reklamation | ✅ umgesetzt | apps/web/src/pages/settings/BillingSettings.tsx, lead.dispute | core-chain.test.ts | Entscheidung über Reklamation durch OKUN (Superadmin-Oberfläche offen) |
| B08 | Lead-Abrechnungsliste | 101 | Übersicht, Liste, Reklamation | ✅ umgesetzt | apps/web/src/pages/settings/BillingSettings.tsx, lead.dispute | core-chain.test.ts | Entscheidung über Reklamation durch OKUN (Superadmin-Oberfläche offen) |
| B09 | Reklamation und Korrektur | 101 | Übersicht, Liste, Reklamation | ✅ umgesetzt | apps/web/src/pages/settings/BillingSettings.tsx, lead.dispute | core-chain.test.ts | Entscheidung über Reklamation durch OKUN (Superadmin-Oberfläche offen) |
| B10 | Tarifwechsel & Rechnungen | 101 | Tarifwechsel & Rechnungen | 🟡 teilweise | Rechnungsübersicht | — | Tarifwechselbedingungen offen (kommerziell) |
| B11 | Zahlungsmethoden & Limits | 101 | Zahlungsmethoden | 🧪 Testadapter | payments/sandbox, stripe | core-chain.test.ts |  |
| B12 | Growth AI & Optimierung | 101 | Growth AI & Optimierung | ✅ umgesetzt | billing.explain (lesend, KI-freigegeben): Monatserklärung aus Verträgen, Leadnachweisen und Reklamationen (Tarif, Leadgebühren bzw. Softwaregebühr, nicht berechnete Eintragungen mit Gründen, Prüfung, Gutschriften, offene/abgelehnte Reklamationen, Grundregeln) und Einzelnachweis je Lead mit lesbaren Prüfschritten; Karte „So setzen sich deine Kosten zusammen“ in der Abrechnung; Growth-AI-Fokus „billing“ (nur mit billing:read) | billing-explain.test.ts | Keine KI-Aktion mit Abrechnungsbezug ist schreibend (Registry-Test); Reklamationen reicht nur der Nutzer ein; Tarifwechsel innerhalb eines Monats wird als offener Punkt benannt statt berechnet |

## Kunden-Onboarding (S. 102–107)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| O01 | Registrierung per E-Mail | 103 | Registrierung | ✅ umgesetzt | auth.ts | auth-api.test.ts |  |
| O02 | Google-Anmeldung | 103 | Social Login | ⛔ blockiert | SupabaseAuthClient.authorizeUrl | — | OAuth-Zugänge fehlen |
| O03 | Microsoft-Anmeldung | 103 | Social Login | ⛔ blockiert | SupabaseAuthClient.authorizeUrl | — | OAuth-Zugänge fehlen |
| O04 | E-Mail-Verifizierung | 103 | Verifizierung/Reset | ✅ umgesetzt | auth.ts | auth-api.test.ts |  |
| O05 | Passwort zurücksetzen | 103 | Verifizierung/Reset | ✅ umgesetzt | auth.ts | auth-api.test.ts |  |
| O06 | Vertrags- und Datenschutzinformationen | 103 | Rechtstexte | 🟡 teilweise | legalAcceptances | — | Texte durch OKUN bereitzustellen |
| O07 | Unternehmens-Workspace | 103 | Workspace & Sicherheit | ✅ umgesetzt | tenants.ts, AccountSettings, team.ts | settings-api.test.ts | MFA, Passwortänderung, Sitzungen, Einladungen |
| O08 | Anmeldesicherheit | 103 | Workspace & Sicherheit | ✅ umgesetzt | tenants.ts, AccountSettings, team.ts | settings-api.test.ts | MFA, Passwortänderung, Sitzungen, Einladungen |
| O09 | Preismodell auswählen | 104 | Tarifwahl & Vertragsübersicht | ✅ umgesetzt | BillingSettings TariffModal | core-chain.test.ts | Steuer/Laufzeit als offene Punkte gekennzeichnet |
| O10 | Lead-Definition anzeigen | 104 | Tarifwahl & Vertragsübersicht | ✅ umgesetzt | BillingSettings TariffModal | core-chain.test.ts | Steuer/Laufzeit als offene Punkte gekennzeichnet |
| O11 | Vertragsübersicht | 104 | Tarifwahl & Vertragsübersicht | ✅ umgesetzt | BillingSettings TariffModal | core-chain.test.ts | Steuer/Laufzeit als offene Punkte gekennzeichnet |
| O12 | Zahlungsmethode | 104 | Zahlung & Bestätigung | 🧪 Testadapter | billing.confirmTariff, BillingConfirmPage | core-chain.test.ts | Testmodus-Zahlungsseite |
| O13 | Tarif verbindlich bestätigen | 104 | Zahlung & Bestätigung | 🧪 Testadapter | billing.confirmTariff, BillingConfirmPage | core-chain.test.ts | Testmodus-Zahlungsseite |
| O14 | Onboarding-Modus | 104 | Modus, Fortschritt, Dashboard | ✅ umgesetzt | onboarding.ts, OnboardingPage | settings-api.test.ts | Fortschritt aus echten Daten |
| O15 | Fortschritt und Wiederaufnahme | 104 | Modus, Fortschritt, Dashboard | ✅ umgesetzt | onboarding.ts, OnboardingPage | settings-api.test.ts | Fortschritt aus echten Daten |
| O16 | Willkommen und Dashboard | 104 | Modus, Fortschritt, Dashboard | ✅ umgesetzt | onboarding.ts, OnboardingPage | settings-api.test.ts | Fortschritt aus echten Daten |
| O17 | KI-Erstgespräch | 105 | KI-Erstgespräch & Transkription | 🟡 teilweise | assistant, GrowthAiInput | — | LLM/Transkription mit Zugang |
| O18 | Professionelle Sprachtranskription | 105 | KI-Erstgespräch & Transkription | 🟡 teilweise | assistant, GrowthAiInput | — | LLM/Transkription mit Zugang |
| O19 | Website-Import | 105 | Website-Import | ✅ umgesetzt | Onboarding-Schritt Unternehmensdaten → Schnell-Import (U10) | packages/core/test/knowledge.test.ts |  |
| O20 | Dokumente & Bilder | 105 | Dokumente & Bilder | 🟡 teilweise | Dokumente (U11), Logos/Bilder im Markenprofil | packages/core/test/knowledge.test.ts | Markenprofil-Vorschläge aus hochgeladenen Bildern folgen |
| O21 | Angebote & Zielgruppen | 105 | Angebote, Marke, Wissensfreigabe | ✅ umgesetzt | CompanySettings, BrandSettings, company.ts | — | KI-Vorschläge bis zur Bestätigung unbestätigt |
| O22 | Markenprofil | 105 | Angebote, Marke, Wissensfreigabe | ✅ umgesetzt | CompanySettings, BrandSettings, company.ts | — | KI-Vorschläge bis zur Bestätigung unbestätigt |
| O23 | Wissensfreigabe | 105 | Angebote, Marke, Wissensfreigabe | ✅ umgesetzt | CompanySettings, BrandSettings, company.ts | — | KI-Vorschläge bis zur Bestätigung unbestätigt |
| O24 | Aktionsfähige Growth AI | 105 | KI-Aktionen & Empfehlungen | 🟡 teilweise | Aktionsregister | — |  |
| O25 | Integrationen empfehlen | 106 | KI-Aktionen & Empfehlungen | 🟡 teilweise | Aktionsregister | — |  |
| O26 | Werbekonten verbinden | 106 | Werbekonten verbinden | ⛔ blockiert | Integrationscenter | settings-api.test.ts | Testverbindung möglich |
| O27 | CRM & Kalender | 106 | CRM & Kalender | 🟡 teilweise | Test-CRM | lead-followups.test.ts | Kalender offen |
| O28 | WhatsApp-Setter optional | 106 | WhatsApp-Setter | ✅ umgesetzt | setterReadiness: offizielle Verbindung, Kontaktberechtigung (Opt-in-Erfassung bzw. dokumentierte Einwilligungen), genehmigte Erstnachricht-Vorlage, festgelegte Erstnachricht, freigegebene Gesprächsvorgaben, Simulationstest, Aktivierung – im Onboarding-Schritt und bei der Freigabe; Aktivierung ohne Simulationstest nur nach Rückfrage; serverseitige Sperren in setter.activate | setter.test.ts | Versand bleibt ohne Opt-in und genehmigte Vorlage technisch gesperrt |
| O29 | Kampagnenentwurf starten | 106 | Kampagne, Assets, Budget, Startprüfung | ✅ umgesetzt | Kampagnen, Studio, Publishing | publishing.test.ts | Formular-/Landingpage-Builder folgen |
| O30 | Conversion-Weg empfehlen | 106 | Kampagne, Assets, Budget, Startprüfung | ✅ umgesetzt | Kampagnen, Studio, Publishing | publishing.test.ts | Formular-/Landingpage-Builder folgen |
| O31 | Assets und Strategie vorbereiten | 106 | Kampagne, Assets, Budget, Startprüfung | ✅ umgesetzt | Kampagnen, Studio, Publishing | publishing.test.ts | Formular-/Landingpage-Builder folgen |
| O32 | Budget und Autopilot | 106 | Kampagne, Assets, Budget, Startprüfung | ✅ umgesetzt | Kampagnen, Studio, Publishing | publishing.test.ts | Formular-/Landingpage-Builder folgen |
| O33 | Startprüfung | 107 | Kampagne, Assets, Budget, Startprüfung | ✅ umgesetzt | Kampagnen, Studio, Publishing | publishing.test.ts | Formular-/Landingpage-Builder folgen |
| O34 | Veröffentlichung freigeben | 107 | Veröffentlichen & Status | 🧪 Testadapter | publishing.ts | publishing.test.ts |  |
| O35 | Status nach Veröffentlichung | 107 | Veröffentlichen & Status | 🧪 Testadapter | publishing.ts | publishing.test.ts |  |
| O36 | Erste Ergebnisse | 107 | Erste Ergebnisse & Abschluss | ✅ umgesetzt | OverviewPage, onboarding.finish | — |  |
| O37 | Onboarding abschließen | 107 | Erste Ergebnisse & Abschluss | ✅ umgesetzt | OverviewPage, onboarding.finish | — |  |
| O38 | Fehler und Wiederholung | 107 | Fehler & Wiederholung | 🟡 teilweise | Retry/Idempotenz | publishing.test.ts |  |
| O39 | Proaktive Begleitung | 107 | Begleitung & Analyse | ✅ umgesetzt | modules/guidance.ts (O39): Hinweise ausschließlich aus echten Zuständen – blockierte/abgelehnte Veröffentlichungen, abgelehnte Anzeigen, nicht übertragene Kampagnenänderungen, gestörte Verbindungen, offene Freigaben, fehlende Pflichtschritte, offene Optimierungsempfehlungen; Übersicht „Was jetzt wichtig ist“, Growth AI liest dieselben Hinweise über guidance.list; keine Kosten oder externen Aktionen. modules/onboarding-insights.ts (O40): erster Abschluss je Schritt nur als Schlüssel + Zeitpunkt (stündlicher Job und beim Öffnen), Abbruchstelle nach Stillstand, aggregierte Abbruchanalyse im Superadmin | packages/core/test/guidance.test.ts |  |
| O40 | Onboarding-Analyse & Datenschutz | 107 | Begleitung & Analyse | ✅ umgesetzt | modules/guidance.ts (O39): Hinweise ausschließlich aus echten Zuständen – blockierte/abgelehnte Veröffentlichungen, abgelehnte Anzeigen, nicht übertragene Kampagnenänderungen, gestörte Verbindungen, offene Freigaben, fehlende Pflichtschritte, offene Optimierungsempfehlungen; Übersicht „Was jetzt wichtig ist“, Growth AI liest dieselben Hinweise über guidance.list; keine Kosten oder externen Aktionen. modules/onboarding-insights.ts (O40): erster Abschluss je Schritt nur als Schlüssel + Zeitpunkt (stündlicher Job und beim Öffnen), Abbruchstelle nach Stillstand, aggregierte Abbruchanalyse im Superadmin | packages/core/test/guidance.test.ts |  |

## Superadmin (S. 108–113)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| SA01 | Superadmin-Übersicht | 109 | Superadmin | ✅ umgesetzt | apps/web/src/pages/admin/AdminApp.tsx (eigene Anmeldung, Shell), core/modules/admin.ts | admin.test.ts, admin-api.test.ts | Getrennter Bereich, serverseitige Rollenprüfung, Pflicht-MFA |
| SA02 | Kunden | 109 | Superadmin | ✅ umgesetzt | apps/web/src/pages/admin/AdminApp.tsx (eigene Anmeldung, Shell), core/modules/admin.ts | admin.test.ts, admin-api.test.ts | Getrennter Bereich, serverseitige Rollenprüfung, Pflicht-MFA |
| SA03 | Umsätze | 109 | Superadmin | 🟡 teilweise | Abrechnung/System-Bereiche | admin.test.ts | Umsätze aus Rechnungen (Sandbox-Belege bis Stripe live), Systemstatus mit echten Prüfungen |
| SA04 | System | 109 | Superadmin | 🟡 teilweise | Abrechnung/System-Bereiche | admin.test.ts | Umsätze aus Rechnungen (Sandbox-Belege bis Stripe live), Systemstatus mit echten Prüfungen |
| SA05 | KI & Kosten | 109 | KI & Kosten | ✅ umgesetzt | apps/web/src/pages/admin/AdminPages.tsx (AdminAiPage), adminAiCosts | admin.test.ts | Kosten aus tatsächlichem Verbrauch; unbekannte Kosten gekennzeichnet |
| SA06 | Reports | 109 | Reports | ✅ umgesetzt | Berichte & Exporte (/admin/reports): Berichtskatalog nach Rolle, Zeitraumfilter, Währung (EUR netto, KI-Kosten USD) und Datenstand sichtbar | admin-support.test.ts |  |
| SA07 | Kennzahlen und Diagramme | 109 | Übersicht | ✅ umgesetzt | adminOverview (Kennzahlen, Hinweise, Aktivitäten) | admin.test.ts | Definitionen sichtbar, keine erfundenen Daten; Hinweise verlinken auf den Vorgang |
| SA08 | Aufgaben & Alerts | 109 | Übersicht | ✅ umgesetzt | adminOverview (Kennzahlen, Hinweise, Aktivitäten) | admin.test.ts | Definitionen sichtbar, keine erfundenen Daten; Hinweise verlinken auf den Vorgang |
| SA09 | Kunden suchen und filtern | 110 | Kunden | ✅ umgesetzt | adminTenants/adminTenantDetail | admin.test.ts | Suche, Filter, Paginierung, Detail mit Vertrag, Nutzern, Abrechnung, Integrationen, Supportfällen |
| SA10 | Kunden anlegen | 110 | Kunden anlegen | ✅ umgesetzt | createCustomer/resendOwnerInvite (nur Geschäftsführung): Workspace mit Standardwerten und Inhaber-Einladung per E-Mail; kein Vertrag, keine Kosten, keine Werbeschaltung; Einladung erneut senden im Kundendetail | admin-support.test.ts | Tarif, Profil und Freigaben erledigt der Kunde selbst |
| SA11 | Kundendetail | 110 | Kunden | ✅ umgesetzt | adminTenants/adminTenantDetail | admin.test.ts | Suche, Filter, Paginierung, Detail mit Vertrag, Nutzern, Abrechnung, Integrationen, Supportfällen |
| SA12 | Tarife und Verträge | 110 | Tarife und Verträge | 🟡 teilweise | Vertragshistorie im Kundendetail | core-chain.test.ts | Änderungen nur mit Zustimmung des Kunden (Kundenseite); DB verhindert Überlappung |
| SA13 | Onboarding-Status | 110 | Onboarding-Status | ✅ umgesetzt | Onboarding-Funnel der Kohorte mit Abbruchstellen je Schritt (erreicht, Median ab Anlage, abgebrochen); je Kunde Fortschritt, fehlende Pflichtschritte, Abbruchstelle, letzte Anmeldung und Hinweis zum nächsten Schritt (Support/Geschäftsführung, protokolliert, höchstens einmal je Schritt und Tag, führt nichts für den Kunden aus) | admin.test.ts, guidance.test.ts |  |
| SA14 | Kundenstatus und Sperren | 110 | Kundenstatus und Sperren | ✅ umgesetzt | setTenantStatus; Sperrwirkung in requireTenant, öffentlichen Formularen/Seiten, Worker | admin.test.ts | Anzeigen laufen bewusst weiter (Hinweis) |
| SA15 | Supportfälle | 110 | Supportfälle | ✅ umgesetzt | createTicket/updateTicket/adminTickets | admin-api.test.ts | Notizen, Status, Priorität, Verlauf |
| SA16 | Kontrollierter Support-Zugriff | 110 | Support-Zugriff | ✅ umgesetzt | support_access_sessions: befristet (15–240 Min.), begründet, standardmäßig lesend; Schreibzugriff erst nach Freigabe durch eine zweite Person (Geschäftsführung) und nur für SUPPORT_ACTIONS über das Aktionsregister; jede Ansicht und Aktion im Audit-Log; Kunde wird benachrichtigt; Personendaten maskiert | admin-support.test.ts | Keine Passwortübernahme oder Anmeldung als Kunde; erlaubte Supportaktionen siehe OFFENE_PUNKTE |
| SA17 | Umsatzübersicht | 111 | Umsatzübersicht | 🟡 teilweise | revenueMtd/revenueByMonth | admin.test.ts | Netto aus Rechnungen; Steuer/Brutto mit Stripe Tax |
| SA18 | Lead-Abrechnungsregister | 111 | Abrechnungsregister & Reklamationen | ✅ umgesetzt | adminBillingRecords, adminDisputes, adminDecideDispute | admin.test.ts | Entscheidung als neue Buchung, Benachrichtigung des Kunden |
| SA19 | Lead-Reklamationen | 111 | Abrechnungsregister & Reklamationen | ✅ umgesetzt | adminBillingRecords, adminDisputes, adminDecideDispute | admin.test.ts | Entscheidung als neue Buchung, Benachrichtigung des Kunden |
| SA20 | Rechnungen und Zahlungen | 111 | Rechnungen und Zahlungen | 🟡 teilweise | Gutschrift über Zahlungsanbieter (wenn berechnet) | admin.test.ts | Abgleich mit Stripe nach Live-Anbindung |
| SA21 | Werbebudget-Übersicht | 111 | Werbebudget-Übersicht | ⬜ offen |  |  | Folgt mit Metrik-Synchronisierung |
| SA22 | KI-Kosten und Credits | 111 | KI-Kosten & Limits | ✅ umgesetzt | adminAiCosts, setAiLimit, reserveCost | admin.test.ts | Limit je Kunde, Warnhinweis ab 80 %; Deckungsbeitrag (SA23) folgt |
| SA23 | Deckungsbeitrag je Kunde | 111 | KI-Kosten & Limits | ✅ umgesetzt | adminAiCosts, setAiLimit, reserveCost | admin.test.ts | Limit je Kunde, Warnhinweis ab 80 %; Deckungsbeitrag (SA23) folgt |
| SA24 | Kostenlimits und Warnungen | 111 | KI-Kosten & Limits | ✅ umgesetzt | adminAiCosts, setAiLimit, reserveCost | admin.test.ts | Limit je Kunde, Warnhinweis ab 80 %; Deckungsbeitrag (SA23) folgt |
| SA25 | Integrationsmonitor | 112 | Systembetrieb | ✅ umgesetzt | platformStatus, adminIntegrations, adminJobs, retryJob | admin.test.ts | Echte Prüfungen; Retry idempotent; strukturierte Logs ohne Geheimnisse |
| SA26 | Plattform-Status | 112 | Systembetrieb | ✅ umgesetzt | platformStatus, adminIntegrations, adminJobs, retryJob | admin.test.ts | Echte Prüfungen; Retry idempotent; strukturierte Logs ohne Geheimnisse |
| SA27 | Fehler und Logs | 112 | Systembetrieb | ✅ umgesetzt | platformStatus, adminIntegrations, adminJobs, retryJob | admin.test.ts | Echte Prüfungen; Retry idempotent; strukturierte Logs ohne Geheimnisse |
| SA28 | Fehlerbehebung und Datenqualität | 112 | Systembetrieb | ✅ umgesetzt | platformStatus, adminIntegrations, adminJobs, retryJob | admin.test.ts | Echte Prüfungen; Retry idempotent; strukturierte Logs ohne Geheimnisse |
| SA29 | Feature-Management | 112 | Feature-Management | ✅ umgesetzt | modules/feature-flags.ts: Auswertung je Kunde (Zuweisung vor Standard, Abhängigkeiten), Zuweisung für ausgewählte Kunden, Rollout/Rücknahme für alle nur mit Begründung und Bestätigung des Schlüssels, Zyklusschutz, Historie aus dem Audit-Log, Wirkung je Flag sichtbar; live_publishing_meta/google wirken in der Freigabe-Vorprüfung | flags-releases.test.ts | Flags ohne Code-Wirkung sind als „Vorbereitet“ gekennzeichnet (managed_ad_accounts, video_generation) |
| SA30 | System-Updates | 112 | System-Updates | ⬜ offen |  |  | Deployment-Prozess hängt an der Hosting-Entscheidung |
| SA31 | Testumgebungen | 112 | Testumgebungen | ✅ umgesetzt | Testverbindungen/Sandbox-Adapter, SANDBOX_CONNECTIONS | publishing.test.ts | Keine echten Ausgaben/Nachrichten durch Simulation |
| SA32 | Changelogs und Schnellaktionen | 112 | Changelogs und Schnellaktionen | ✅ umgesetzt | modules/release-notes.ts auf system_releases: Version, Titel, Änderungen, Zielgruppe (intern/Kunden), Teststatus; Entwurf → veröffentlicht → begründet zurückgenommen, nach Veröffentlichung unveränderlich, eindeutige Versionen, keine Veröffentlichung mit fehlgeschlagenen Tests; „Neuigkeiten“ in der Hilfe (nur veröffentlichte Kundeneinträge, App-Rolle nur lesend); Schnellaktionen auf der Superadmin-Übersicht (rollenabhängig, verlinken auf bestehende Vorgänge mit eigener Bestätigung) | flags-releases.test.ts | Dokumentiert Versionen – die Auslieferung selbst (Deployment, schrittweiser Rollout) hängt an SA30/Hosting |
| SA33 | Geschäftsentwicklung | 113 | Geschäftsentwicklung | ✅ umgesetzt | businessDevelopment: aktive Kunden, Neukunden, Abgänge, Abo-MRR (nur aktive Growth-Subscription-Verträge) und Performance-Umsatz (Rechnungen nach Leistungsmonat) getrennt, Gutschriften separat, Kohorten nach Anlagemonat; Definitionen und Datenstand in der Ansicht | admin-support.test.ts | Kein MRR aus Lead-Erlösen |
| SA34 | Onboarding-Funnel | 113 | Onboarding-Funnel | ✅ umgesetzt | onboardingFunnelReport: Registrierung, Workspace, Tarif, Profil, Integration, Kampagnenentwurf, bestätigte Veröffentlichung; Kohorte, Zeitfenster (7/30/90 Tage) und Schrittdefinition sichtbar | admin-support.test.ts | Testverbindungen zählen nicht als Veröffentlichung |
| SA35 | Reports und Exporte | 113 | Reports und Exporte | ✅ umgesetzt | adminExport (CSV): Kunden & Nutzung, Umsatz, KI-Kosten, Leadqualität (nur Anzahlen), Systembetrieb; rollengebunden, ohne Lead-Personendaten, jeder Export mit Bericht/Zeitraum/Zeilenzahl im Audit-Log | admin-support.test.ts |  |
| SA36 | Interner Growth AI Assistant | 113 | Interner Growth AI Assistant | ⬜ offen |  |  |  |
| SA37 | Rollen und Zugriffsrechte | 113 | Rollen & Audit | ✅ umgesetzt | requireStaffRole, Audit-Log mit Hash-Kette, Audit-Ansicht | admin.test.ts, admin-api.test.ts | Rollenmatrix in ROLLENMATRIX.md |
| SA38 | Audit und Mandantentrennung | 113 | Rollen & Audit | ✅ umgesetzt | requireStaffRole, Audit-Log mit Hash-Kette, Audit-Ansicht | admin.test.ts, admin-api.test.ts | Rollenmatrix in ROLLENMATRIX.md |
| SA39 | Datenschutz und Lebenszyklus | 113 | Datenschutz & Lebenszyklus | 🟡 teilweise | modules/privacy.ts: Datenauskunft je Kontakt (JSON), zulässige Löschung per Anonymisierung (Abrechnungsnachweis ohne Personenbezug bleibt), vom Kunden festgelegte Aufbewahrungsfristen mit Vorschau und täglichem Lauf, Register der Anfragen, endgültige Dateilöschung im Bereinigungsjob, Protokolle ohne Kontaktdaten (personalData im Aktionsregister). modules/tenant-export.ts: Komplettexport aller Mandantendaten als ZIP (JSON je Tabelle, Mitglieder, optional Dateien bis TENANT_EXPORT_MAX_FILE_MB) im Worker mit Mandantenkontext (RLS), Geheimnisse ausgelassen, Download-Fenster TENANT_EXPORT_DOWNLOAD_DAYS mit Audit je Download, automatische Löschung der Exportdatei. modules/tenant-closure.ts: Kontoschließung – Antrag/Rücknahme durch Owner (account:close, nicht Growth AI), Bearbeitung im Superadmin (ausführen nur Geschäftsführung mit Namensbestätigung und ohne laufende Kampagnen/offene Reklamationen; nicht ausführen mit Begründung für den Kunden; Wiederaktivierung in der Karenzzeit), Sperre aller Zugänge (Kundenbereich, API-Schlüssel, Worker), Löschlauf nach TENANT_PURGE_GRACE_DAYS mit aufbewahrten, anonymisierten Abrechnungsnachweisen | privacy.test.ts, privacy-api.test.ts, tenant-export.test.ts, tenant-closure.test.ts, e2e/leads.spec.ts, e2e/account.spec.ts | Backups/Wiederherstellung hängen an der Hosting-Entscheidung; Aufbewahrungsdauer der Nachweise und Karenzzeit mit OKUN Legal abzustimmen (OFFENE_PUNKTE) |
| SA40 | Abnahme und Notfallmechanismen | 113 | Notfallmechanismen | 🟡 teilweise | Globaler Stopp im Worker (setGlobalStop); modules/emergency.ts: Notfall-Pausierung externer Kampagnen je Kunde oder für alle Kunden (Geschäftsführung/Technik, Begründung und Bestätigungswort, Audit), eigene Notfall-Warteschlange läuft auch bei globalem Stopp und für gesperrte Kunden, Autopilot-Not-Aus der betroffenen Kunden, Bestätigungsstand je Plattformkampagne (bestätigt/ausstehend/fehlgeschlagen) | admin.test.ts, packages/core/test/emergency.test.ts | Wiederherstellungstests (Backups) hängen an der Hosting-Entscheidung |

## KI-Modelle & API (S. 117–120)

| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |
|---|---|---|---|---|---|---|---|
| AI01 | Gateway und Modellregister | 120 | KI-Gateway | 🟡 teilweise | core/ai/gateway.ts | creatives.test.ts | Routing, Kostenlimit, Protokoll; Live mit Zugängen |
| AI02 | Aktionen und Sicherheit | 120 | KI-Gateway | 🟡 teilweise | core/ai/gateway.ts | creatives.test.ts | Routing, Kostenlimit, Protokoll; Live mit Zugängen |
| AI03 | Kosten und Optimierung | 120 | KI-Gateway | 🟡 teilweise | core/ai/gateway.ts | creatives.test.ts | Routing, Kostenlimit, Protokoll; Live mit Zugängen |
| AI04 | Zugänge | 120 | Zugänge | ⛔ blockiert | — | — | OpenAI/Anthropic-Schlüssel |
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
| API07 | Resend | 122 | E-Mail | 🧪 Testadapter | email/send.ts | auth-api.test.ts | Resend-Adapter; Dev-Outbox |
| API08 | Authentifizierungs-E-Mails | 122 | E-Mail | 🧪 Testadapter | email/send.ts | auth-api.test.ts | Resend-Adapter; Dev-Outbox |
| API09 | Google Calendar & Microsoft Graph | 122 |  | ⬜ offen |  |  |  |
| API10 | Cal.com / weitere Buchungssysteme | 122 |  | ⬜ offen |  |  |  |
| API11 | Stripe Payments & Billing | 123 |  | ⬜ offen |  |  |  |
| API12 | Supabase | 123 | Datenhaltung | 🟡 teilweise | Postgres/RLS | foundation.test.ts |  |
| API13 | Cloudflare | 123 |  | ⬜ offen |  |  |  |
| API14 | Monitoring & Jobs | 123 | Jobs | ✅ umgesetzt | core/jobs.ts | foundation.test.ts |  |
| API15 | CRM-Adapter | 124 |  | ⬜ offen |  |  |  |
| API16 | Externe Automatisierung | 124 |  | ⬜ offen |  |  |  |
| API17 | Anbieterpreise, Stand 29.11.2026 | 124 |  | ⬜ offen |  |  |  |
| API18 | Variable Kosten | 124 |  | ⬜ offen |  |  |  |
| API19 | OKUN stellt bereit | 125 | Zugänge | 📄 dokumentiert | docs/ZUGAENGE.md | — |  |
| API20 | Entwickler richtet ein | 125 | Zugänge | 📄 dokumentiert | docs/ZUGAENGE.md | — |  |
| API21 | Technische Abnahmetests | 125 |  | ⬜ offen |  |  |  |
| API22 | Sicherheit und offene Entscheidungen | 125 |  | ⬜ offen |  |  |  |


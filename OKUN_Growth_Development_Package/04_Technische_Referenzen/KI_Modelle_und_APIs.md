# Unveränderter automatischer Textauszug aus Masterkonzept V0.25

Technische Vorschläge und Anbieterangaben sind vor Implementierung zu verifizieren.

## PDF-Seite 117

OKUN GROWTH  /  KI-MODELLE & API
Modellzuordnung
Drei Anbieter, eine einheitliche Growth AI. Modellwahl konfigurierbar.
V0.24  |  29.11.2026  |  Technischer Vorschlag zur Freigabe
117
Aufgabe
Modell / API
Hauptchat, Tool-Aufrufe
gpt-6.2-sol / Responses API
Komplexe Planung, Eskalation
gpt-6.2-astra oder claude-opus-5-5
Marketingstrategie
claude-opus-5-5; Sonnet als günstigere Option
Werbetexte, Hooks, Funnel, Quiz
claude-sonnet-5-5
WhatsApp-Setter
claude-haiku-5-5; Sonnet bei komplexen Fällen
Klassifizierung und Routing
claude-haiku-5-5; GPT-6 Luna als Testkandidat
Premium-Bilder und Bearbeitung
gpt-image-2.6-sunburst
Schnelle Bilditerationen
gpt-image-2.6-flare
KI-Videoclips
veo-3.1-generate-001 / Vertex AI
Diktat und Sprachnachrichten
gpt-transcribe
Live-Transkription (optional)
gpt-live-transcribe
Wissenssuche
text-embedding-3-small + PostgreSQL/pgvector
KPIs, Budgets, Lead-Abrechnung
Eigener deterministischer Backend-Code
Entscheidung
Die Modellzuordnung ist ein Startvorschlag, kein belegtes Qualitätsranking. Gleiche Testfälle für
GPT und Claude; Auswahl nach Qualität, Latenz, Kosten und zuverlässigen Tool-Aufrufen.

## PDF-Seite 118

OKUN GROWTH  /  KI-MODELLE & API
Creative-Qualität & Sprache
Nicht nur ein Bildmodell: reproduzierbare Erstellung und Bearbeitung.
V0.24  |  29.11.2026  |  Technischer Vorschlag zur Freigabe
118
Bildgenerierung
OpenAI Images API / Responses API: Sunburst für hochwertige finalisierte Motive, Flare für
schnelle Iterationen. Beide unterstützen Bildreferenzen und Bearbeitung. Qualität und
Komplexität getrennt konfigurieren, nicht pauschal maximieren.
Creative-Pipeline
Kampagnenbriefing, Markenprofil und Referenzen zusammenführen; unterschiedliche Konzepte
erstellen; Bild generieren; Texte, Produktlogo und CTA bei Bedarf als eigene Ebenen setzen;
Ausgabe auf Lesbarkeit, Rechtschreibung und Plattformformat prüfen.
Formate und Versionen
Originale und bearbeitbare Ebenen speichern, Varianten historisieren und Formate gezielt neu
setzen. Referenzbilder nur mit Nutzungsrechten verwenden. Keine Garantie identischer
ChatGPT-Ausgaben.
Video
Vertex AI Veo 3.1 als Kandidat (Standard und Fast). Kurze Szenen erstellen, per FFmpeg
montieren, Untertitel, Logo und CTA ergänzen. Vor dem Einsatz Modellzugang, Region, Kosten pro
Sekunde und Richtlinien testen.
Professionelle Transkription
Audio aufnehmen, gpt-transcribe nutzen; optional Fachbegriffe aus dem Profil mitgeben.
Interpunktion und Absatzstruktur verbessern, Inhalt nicht verändern; Transkript vor Versand
editierbar. Live-Transkription optional, kein Live-Voice-Agent nötig.
Wissensbasis
Dokumente segmentieren, Embeddings und Quellen pro Mandant speichern. Nur relevante,
berechtigte Ausschnitte abrufen; bestätigte aktuelle Fakten priorisieren. Löschung und
Versionswechsel im Index nachvollziehen.

## PDF-Seite 119

OKUN GROWTH  /  KI-MODELLE & API
API-Preise & Beispielrechnung
USD; öffentliche Preisangaben, ohne Steuern, Rabatte oder Wechselkurs.
V0.24  |  29.11.2026  |  Technischer Vorschlag zur Freigabe
119
Modell
Input / 1 Mio.
Output / 1 Mio.
GPT-6.2 Sol
$2
$10
GPT-6.2 Astra
$8
$40
Claude Sonnet 5.5
$2
$10
Claude Opus 5.5
$4
$20
Claude Haiku 5.5 (bis 100k Input)
$0,10
$0,50
GPT Image 2.6 (beide)
$5 Text / $8 Bild
$30 Bild
Embeddings 3-small
$0,02
–
Audio und Video
GPT-Transcribe $0,0045/Min.; Live-Transcribe $0,017/Min. Veo 3.1: Kalkulationsannahme
$0,40/Sek. Standard mit Audio, 720p/1080p; tatsächlichen Vertex-SKU und Region prüfen.
Beispiel pro Kunde / Monat
Nutzung
USD
GPT-6.2 Sol
2 Mio. in / 0,4 Mio. out
8,00
Sonnet
1 Mio. in / 0,2 Mio. out
4,00
Opus
0,5 Mio. in / 0,1 Mio. out
4,00
Haiku
2 Mio. in / 0,2 Mio. out
0,30
Bildgenerierung (Annahme)
40 × $0,20
8,00
Videoclips (Annahme)
4 × 8 Sek. × $0,40
12,80
Transkription
300 Minuten
1,35
Summe (nur KI-Beispiel)
38,45
Keine Kosten- oder Margengarantie
Bildpreis ist eine Planannahme, nicht Festpreis. Wiederholungen, zusätzliche Tokens, WhatsApp,
Hosting, Zahlungsgebühren und Support sind nicht enthalten.

## PDF-Seite 120

OKUN GROWTH  /  KI-MODELLE & API
Entwicklungsanforderungen
KI-Gateway, API-Zugänge, Freigaben und Abnahme.
V0.24  |  29.11.2026  |  Technischer Vorschlag zur Freigabe
120
AI01 – Gateway und Modellregister
Provider-Adapter für OpenAI Responses/Images/Audio/Embeddings, Anthropic Messages und
Google Vertex AI. Modell-ID, Version, Parameter, zulässige Funktionen, Preise und Fallbacks pro
Aufgabe zentral konfigurieren.
AI02 – Aktionen und Sicherheit
KI ruft typisierte Backend-Aktionen auf. Mandant, Rolle, Freigabe und Kostenlimit serverseitig
prüfen; keine freien DB-Schreibzugriffe oder Geheimnisse in Prompts. Externe Aktionen
idempotent ausführen und erst nach Bestätigung als erfolgreich melden.
AI03 – Kosten und Optimierung
Verbrauch pro Kunde, Kampagne, Modell und Aktion erfassen; Limits vor Generierung reservieren.
Monitoring per Scheduler und Regeln, KI nur bei relevantem Ereignis aufrufen. Keine
Budgeterhöhung oder Veröffentlichung außerhalb genehmigter Regeln.
AI04 – Zugänge
OKUN-eigene OpenAI API Organisation mit Billing und Projektschlüsseln; Anthropic API Workspace
mit Billing und Schlüssel; Google Cloud Projekt mit aktivierter Vertex AI API, Billing und minimal
berechtigtem Service Account. Dev und Produktion trennen; Secrets nur serverseitig.
AI05 – Datenschutz und Abnahme
AVV/DPA, Datenregion, Retention und Löschpfade prüfen. Testfälle: deutsche Diktate, Creatives
mit exaktem Text, sichere Aktionen, Setter-Eskalation, Quellenbezug und Kosten. Produktive
API-Tests stehen aus.
developers.openai.com/api/docs/pricing
developers.openai.com/api/docs/guides/image-generation
platform.claude.com/docs/en/about-claude/pricing
cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing
docs.cloud.google.com/gemini-enterprise-agent-platform/models/veo/3-1-generate
developers.openai.com/api/docs/guides/your-data
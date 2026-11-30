# Projektanweisung – OKUN Growth

## Produktauftrag (aus `OKUN_Growth_Development_Package/CLAUDE.md`, unverändert übernommen)

Lies zuerst `OKUN_Growth_Development_Package/MASTER_PROMPT.md` vollständig und beachte ihn als Projektauftrag. Die maßgebliche Produktspezifikation ist `OKUN_Growth_Development_Package/01_Produktkonzept/OKUN_Growth_Produktkonzept_UX_UI_v0_25_S001-064.pdf` und `…_S065-125.pdf` (zusammen 125 Originalseiten); der Textauszug daneben ist eine Lesehilfe. Verwende die benannten Original-Assets und UI-Referenzen. Neuere verbindliche Korrekturen haben Vorrang, besonders die Lead-Definition auf S. 99–101. Keine permanente Sidebar im Kundenbereich; genau Übersicht, Kampagnen, Leads. Technik und Entwicklungsreihenfolge selbst entscheiden, offene kommerzielle Regeln nicht erfinden. Keine echten externen Aktionen mit Kosten ohne vorgesehene Freigabe. Implementierung und Tests nachvollziehbar dokumentieren. Keine Mock-Erfolge als Produktivfunktion ausweisen.

Die Produktunterlagen in `OKUN_Growth_Development_Package/` werden nicht verändert. Eigene technische Dokumentation liegt in `docs/`.

## Technischer Stand und Arbeitsweise

- Architektur: `docs/ARCHITEKTUR.md` (ADR), Plan: `docs/IMPLEMENTIERUNGSPLAN.md`, Status je Funktions-ID: `docs/FUNKTIONSMATRIX.md` (generiert aus `docs/funktionsstatus.json` via `pnpm matrix`), Zugänge: `docs/ZUGAENGE.md`, offene Entscheidungen: `docs/OFFENE_PUNKTE.md`, Hosting (Railway): `docs/DEPLOY_RAILWAY.md`.
- Monorepo (pnpm): `apps/api` (Fastify), `apps/web` (React/Vite), `apps/worker` (Job-Worker), `packages/db` (Drizzle-Schema, Migrationen, RLS), `packages/core` (Domänenlogik, Aktionsregister), `packages/integrations` (Adapter), `packages/shared` (Typen, Schemas, Formatierung), `packages/renderer` (Landingpage-/Formular-Renderer).
- Jede schreibende Funktion – ob aus UI oder Growth AI – läuft über das Aktionsregister (`packages/core/src/actions`). Keine direkten DB-Schreibzugriffe aus Routen oder KI.
- Mandantendaten nur über `withTenant()` (RLS). Die Systemrolle (`db.system`, BYPASSRLS) nur für Auth, Webhook-Routing, Worker-Fan-out und Superadmin.
- Testadapter (Sandbox) sind überall als „Testmodus“ gekennzeichnet; niemals als Produktiverfolg darstellen.
- Befehle: `pnpm db:setup` (lokale Rollen/DBs), `pnpm db:reset`, `pnpm db:seed`, `pnpm dev`, `pnpm test`, `pnpm test:e2e`, `pnpm typecheck`, `pnpm matrix`; gehostet: `node --import tsx packages/core/src/cli/deploy.ts` (Vorbereitung vor jedem Deployment), `node scripts/start.mjs` (Start, `OKUN_PROCESS=api|worker|all`).
- Gehostete Stufen (`APP_STAGE=staging|production`) laufen immer mit `NODE_ENV=production`; Entwicklungsrouten (z. B. `/api/dev/mail`) gibt es dort nicht.
- Deutsche UI-Texte, Du-Ansprache. Commit-Nachrichten ohne Modellbezeichnungen.

# Rollenmatrix (Vorschlag – Freigabe offen)

Technische Quelle: `packages/shared/src/domain.ts` (`ROLE_PERMISSIONS`). Prüfung serverseitig in jeder Aktion.

| Berechtigung | Inhaber:in | Administration | Marketing | Vertrieb | Nur Lesen |
|---|:-:|:-:|:-:|:-:|:-:|
| Unternehmen & Team verwalten (`tenant:manage`) | ✓ | ✓ | – | – | – |
| Abrechnung ansehen / verwalten | ✓ / ✓ | ✓ / ✓ | ✓ / – | – | – |
| Profil, Angebote, Wissen bearbeiten | ✓ | ✓ | ✓ | – | – |
| Globales Markenprofil ändern (`brand:write`) | ✓ | ✓ | – | – | – |
| Kampagnen lesen / Entwürfe bearbeiten | ✓ | ✓ | ✓ | lesen | lesen |
| Veröffentlichen & Budget (`campaign:publish`) | ✓ | ✓ | ✓ | – | – |
| Creatives generieren (kostenpflichtig) | ✓ | ✓ | ✓ | – | – |
| Leads lesen / bearbeiten / exportieren | ✓ | ✓ | lesen | ✓ | lesen |
| Setter verwalten, Nachrichten senden | ✓ | ✓ | – | ✓ | – |
| Integrationen verwalten | ✓ | ✓ | – | – | – |
| Automatisierung/Autopilot-Regeln | ✓ | ✓ | ✓ | – | – |
| Growth AI nutzen | ✓ | ✓ | ✓ | ✓ | – |
| Datenauskunft, Löschung, Aufbewahrungsfristen (`privacy:manage`; nie durch Growth AI) | ✓ | ✓ | – | – | – |
| Lead-Anhänge hochladen/entfernen (`lead:write`) – ansehen mit `lead:read` | ✓ | ✓ | ansehen | ✓ | ansehen |
| Komplettexport der Unternehmensdaten (`privacy:manage`; nie durch Growth AI) | ✓ | ✓ | – | – | – |
| Kontoschließung beantragen/zurückziehen (`account:close`; nie durch Growth AI) | ✓ | – | – | – | – |

Growth AI handelt immer mit den Rechten des chattenden Nutzers; externe Aktionen (Veröffentlichung, Nachrichtenversand, Zahlungen) bereitet sie nur vor – die Ausführung erfordert eine ausdrückliche Freigabe.

## Superadmin (getrennte Identitäten, MFA Pflicht)

Rollen: Geschäftsführung, Finance, Support, Technik, Audit. Supportzugriff nur befristet, begründet, standardmäßig lesend und protokolliert (SA16).

| Superadmin-Funktion | Geschäftsführung | Finance | Support | Technik | Audit |
|---|---|---|---|---|---|
| Übersicht, Kundenliste, Kundendetail (Metadaten) | ✓ | ✓ | ✓ | ✓ | ✓ (lesend) |
| Kunde sperren/reaktivieren | ✓ | – | – | – | – |
| Kontoschließung ausführen, wieder aktivieren | ✓ | – | – | – | – |
| Schließungsantrag nicht ausführen (mit Begründung an den Kunden) | ✓ | ✓ | ✓ | – | – |
| Abrechnungsregeln je Kunde, KI-Kostenlimit | ✓ | ✓ | – | – | – |
| Lead-Abrechnungsregister | ✓ | ✓ | – | – | ✓ (lesend) |
| Reklamationen entscheiden (inkl. Kontaktdaten des reklamierten Leads) | ✓ | ✓ | – | – | lesend ohne Kontaktdaten |
| KI-Kosten | ✓ | ✓ | – | ✓ | ✓ |
| Jobs wiederholen, globaler Stopp, Feature Flags | ✓ | – | – | ✓ | lesend |
| Notfall: externe Kampagnen pausieren (je Kunde oder alle) | ✓ | – | – | ✓ | lesend |
| Integrationsmonitor | ✓ | – | ✓ | ✓ | ✓ |
| Supportfälle | ✓ | – | ✓ | – | lesend |
| Audit-Log | ✓ | – | – | ✓ | ✓ |

Umsetzung: Rollenprüfung in jeder Core-Funktion (`requireStaffRole`), MFA vor jedem Zugriff, eigenes Sitzungscookie nur für `/api/admin` (SameSite=Strict), jede Änderung im Audit-Log. Mitarbeiterkonten werden ausschließlich per CLI angelegt (`pnpm staff:create`).

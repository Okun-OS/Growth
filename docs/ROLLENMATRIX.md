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

Growth AI handelt immer mit den Rechten des chattenden Nutzers; externe Aktionen (Veröffentlichung, Nachrichtenversand, Zahlungen) bereitet sie nur vor – die Ausführung erfordert eine ausdrückliche Freigabe.

## Superadmin (getrennte Identitäten, MFA Pflicht)

Rollen: Geschäftsführung, Finance, Support, Technik, Audit. Supportzugriff nur befristet, begründet, standardmäßig lesend und protokolliert (SA16).

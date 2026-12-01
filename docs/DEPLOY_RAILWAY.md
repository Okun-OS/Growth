# Hosting auf Railway

Stand: 30.11.2026 · Hosting-Entscheidung: **Railway** (API, Web-App und Worker). Für den direkten Livebetrieb: Abschnitte
„Was läuft wo“, „Railway hat beim Import mehrere Services angelegt?“, „Eigene Domain“ und **„Livebetrieb einrichten“**.
Die Testumgebung (`APP_STAGE=staging`) ist optional.

Lokal verifiziert: Das Docker-Image wurde gebaut und gegen eine frische PostgreSQL-16-Datenbank mit Superuser-Zugang
(wie Railway Postgres) betrieben – Vorbereitung (Rollen, Migrationen, Referenzdaten, erster Superadmin) zweimal
hintereinander (idempotent), danach Registrierung → Superadmin-Anmeldung mit Zwei-Faktor-Einrichtung → E-Mail-Postausgang
→ Bestätigung → Workspace → Passwortwechsel im Browser. Railway selbst (Projekt, Domain, Bucket) wurde **nicht** angelegt:
Dafür braucht es dein Railway-Konto, und es entstehen Kosten.

## Was läuft wo

```
Railway-Projekt „OKUN Growth“ (Umgebung: staging)
 ├─ Service „okun-growth“   Dockerfile aus dem Repository, öffentliche Domain
 │    Pre-Deploy: Rollen + Migrationen + Referenzdaten (+ erster Superadmin)
 │    Start: node scripts/start.mjs  →  OKUN_PROCESS=all: API (inkl. Web-App) + Worker
 ├─ Postgres                Railway-Datenbank (DATABASE_URL mit Admin-Rechten)
 └─ Bucket                  S3-kompatibler, privater Speicher (Creatives, Uploads, Exporte)
```

- **Ein Image für alles** (`Dockerfile` im Repository-Wurzelverzeichnis, Railway erkennt es automatisch). Die API liefert
  die gebaute Web-App mit aus – eine Domain, dadurch bleiben Sitzungscookie und CSRF-Prüfung „same-origin“.
- **`OKUN_PROCESS`** wählt die Prozesse: `api` (API + Web-App), `worker` (Hintergrundjobs) oder `all` (beides in einem
  Container). Für die Testumgebung genügt ein Service mit `all`.
- **Datenbankrollen**: Die App arbeitet nie mit dem Superuser. `deploy:prepare` legt aus `DATABASE_URL` die Rollen
  `okun_app` (ohne BYPASSRLS, für alle Mandantendaten) und `okun_system` (BYPASSRLS, nur Auth, Webhook-Routing,
  Worker-Fan-out, Superadmin) an; die App leitet ihre Verbindungen daraus ab.
- Es gibt bewusst **keine `railway.json`**: Railway führt Konfiguration als Code für neue Services nicht mehr ein
  (Altdienste nur noch bis 01.01.2027). Die wenigen Einstellungen unten setzt du einmalig im Dashboard.

## Testumgebung einrichten (einmalig, ca. 20 Minuten)

1. **Projekt anlegen**: Railway → *New Project* → *Deploy from GitHub repo* → `okun-os/growth`. Branch: der Zweig, den du
   testen willst (aktuell `claude/gracious-planck-aq3s12`, nach einem Merge `main`). Jeder Push auf diesen Zweig löst ein
   neues Deployment aus.
2. **Datenbank**: im Projekt *New* → *Database* → *PostgreSQL*. Der Servicename ist meist `Postgres`.
3. **Speicher**: *New* → *Bucket*. Notiere den Servicenamen (unten als `Bucket` angenommen). **Region beim Anlegen
   wählen** – sie lässt sich danach nicht mehr ändern (nur Bucket löschen und neu anlegen, solange er leer ist).
   **Region allgemein**: Für Postgres, Bucket und App-Service eine EU-Region wählen, sofern Railway sie anbietet
   (Servicename → *Settings* → Region). Für reine Testdaten geht auch eine US-Region; echte Kundendaten (Leads, Uploads)
   sollen laut Konzept in der EU liegen, und ein späterer Umzug ist aufwendiger als die Wahl am Anfang.
4. **Variablen** im App-Service setzen (Tabelle unten). Werte in `${{…}}` sind Railway-Referenzen und werden von Railway
   eingesetzt – so wie geschrieben eintragen und den Servicenamen ggf. anpassen.
5. **Einstellungen** im App-Service:
   - *Deploy → Pre-Deploy Command*: `node --import tsx packages/core/src/cli/deploy.ts`
     (nicht `pnpm …`: im Laufzeit-Image müsste pnpm sich erst aus dem Internet nachladen)
   - *Deploy → Healthcheck Path*: `/api/health` (prüft auch die Datenbank)
   - *Deploy → Restart Policy*: *On Failure*
   - *Deploy → Serverless/App Sleeping*: **aus** (der Worker führt zeitgesteuerte Jobs aus)
   - *Settings → Replicas*: **1** (Ratenbegrenzung liegt im Speicher des Prozesses)
   - *Networking → Generate Domain* (Zielport 8080, das Image lauscht auf `PORT`)
6. **Deployen** und die Logs prüfen: zuerst `[deploy] …`-Zeilen aus der Vorbereitung, danach
   `OKUN Growth API (staging) lauscht auf Port 8080` und der Start des Workers. Schlägt die Vorbereitung fehl, startet Railway
   die neue Version nicht – die Meldung nennt die Ursache (siehe Fehlerbehebung).
7. **Erste Anmeldung im Superadmin**: `https://<deine-domain>/admin/login` mit `STAFF_BOOTSTRAP_EMAIL` und
   `STAFF_BOOTSTRAP_PASSWORD`. Die Zwei-Faktor-Anmeldung ist Pflicht und wird direkt eingerichtet (Authenticator-App).
   Danach unter **Mein Zugang** das Passwort ändern und die Variable `STAFF_BOOTSTRAP_PASSWORD` in Railway **löschen**.
8. **Testkonten**: Unter `https://<deine-domain>/register` registrieren. E-Mails werden in der Testumgebung nicht
   versendet: Den Bestätigungslink findest du im Superadmin unter **E-Mail-Postausgang (Test)** (jede Einsicht wird
   protokolliert). Den Link nur an die jeweilige Person weitergeben.

### Railway hat beim Import mehrere Services angelegt?

Railway erkennt das pnpm-Monorepo und legt oft je Paket einen Service an (`@okun/api`, `@okun/web`, `@okun/worker`).
Für die Testumgebung:

- **`@okun/web` löschen.** Die API liefert die Web-App selbst aus. Die Web-App ruft die API über relative Pfade mit
  Sitzungscookie auf und funktioniert nur unter derselben Domain.
- **`@okun/worker` löschen** und `@okun/api` mit `OKUN_PROCESS=all` als einzigen App-Service betreiben (der Worker läuft
  im selben Container). Wer den Worker getrennt behalten will: dort `OKUN_PROCESS=worker`, dieselben Variablen (am
  einfachsten als *Shared Variables*), keine Domain, kein Pre-Deploy-Befehl, kein Healthcheck.
- **Datenbank und Bucket** werden über Referenz-Variablen im App-Service eingebunden (`${{Postgres.DATABASE_URL}}`,
  `${{<Bucket-Name>.BUCKET}}` …), nicht über eine eigene Verbindung. Nur Services mit diesen Variablen nutzen sie.
- Im App-Service unter *Settings* prüfen: *Root Directory* leer (Repository-Wurzel), *Builder* „Dockerfile“, keine
  eigenen *Build*/*Start Commands* (dann startet `node scripts/start.mjs` aus dem Image), *Watch Paths* leer – sonst
  lösen Änderungen unter `packages/` kein neues Deployment aus.
- Ein neu angelegter Bucket ist zunächst nur vorgemerkt („Apply 1 change“) und existiert erst nach *Deploy*.
- Die Domain vor dem ersten Deployment erzeugen, sonst ist `${{RAILWAY_PUBLIC_DOMAIN}}` leer und die App verweigert den
  Start (keine HTTPS-Adresse).
- Der Name der Railway-Umgebung (z. B. „production“) ist nur ein Etikett; das Verhalten bestimmt `APP_STAGE`.

### Variablen der Testumgebung

Schnellweg: im App-Service *Variables → Raw Editor* öffnen, den Block einfügen und die Platzhalter ersetzen
(Servicenamen `Postgres` und `Bucket` an deine Namen anpassen – beim Tippen von `${{` schlägt Railway sie vor):

```env
NODE_ENV=production
APP_STAGE=staging
OKUN_PROCESS=all
APP_BASE_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}
API_BASE_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}
PAGES_BASE_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}/p
DATABASE_URL=${{Postgres.DATABASE_URL}}
OKUN_DB_APP_PASSWORD=<zufallswert>
OKUN_DB_SYSTEM_PASSWORD=<anderer-zufallswert>
OKUN_ALLOW_PROD_MIGRATION=yes
ENCRYPTION_KEYS=k1:<zufallswert-base64>
URL_SIGNING_SECRET=<zufallswert-base64>
HASH_PEPPER=<zufallswert-base64>
AUTH_PROVIDER=local
EMAIL_TRANSPORT=dev_outbox
PAYMENTS_PROVIDER=sandbox
STORAGE_DRIVER=s3
S3_ENDPOINT=${{Bucket.ENDPOINT}}
S3_BUCKET=${{Bucket.BUCKET}}
S3_ACCESS_KEY_ID=${{Bucket.ACCESS_KEY_ID}}
S3_SECRET_ACCESS_KEY=${{Bucket.SECRET_ACCESS_KEY}}
S3_REGION=${{Bucket.REGION}}
STAFF_BOOTSTRAP_EMAIL=<interne-admin-adresse>
STAFF_BOOTSTRAP_PASSWORD=<startpasswort-mind-14-zeichen>
LOG_LEVEL=info
```

Die fünf Zufallswerte erzeugt dieser Befehl lokal (Terminal), fertig zum Einfügen:

```bash
echo "OKUN_DB_APP_PASSWORD=$(openssl rand -hex 24)"
echo "OKUN_DB_SYSTEM_PASSWORD=$(openssl rand -hex 24)"
echo "ENCRYPTION_KEYS=k1:$(openssl rand -base64 32)"
echo "URL_SIGNING_SECRET=$(openssl rand -base64 32)"
echo "HASH_PEPPER=$(openssl rand -base64 32)"
```

Einzeln erklärt:

| Variable | Wert | Hinweis |
|---|---|---|
| `NODE_ENV` | `production` | Gehärteter Betrieb (sichere Cookies, keine Entwicklungsrouten) |
| `APP_STAGE` | `staging` | Testumgebung: Hinweisleiste, nicht indexierbar, Testadapter erlaubt |
| `OKUN_PROCESS` | `all` | API, Web-App und Worker in einem Container |
| `APP_BASE_URL` | `https://${{RAILWAY_PUBLIC_DOMAIN}}` | Nach „Generate Domain“; später die eigene Domain |
| `API_BASE_URL` | `https://${{RAILWAY_PUBLIC_DOMAIN}}` | Gleiche Domain wie die Web-App |
| `PAGES_BASE_URL` | `https://${{RAILWAY_PUBLIC_DOMAIN}}/p` | Gehostete Landingpages und Formulare |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | Admin-Verbindung für die Vorbereitung |
| `OKUN_DB_APP_PASSWORD` | Zufallswert (≥ 16 Zeichen) | Passwort der Rolle `okun_app` |
| `OKUN_DB_SYSTEM_PASSWORD` | anderer Zufallswert (≥ 16 Zeichen) | Passwort der Rolle `okun_system` |
| `OKUN_ALLOW_PROD_MIGRATION` | `yes` | Bestätigt Migrationen bei `NODE_ENV=production` |
| `ENCRYPTION_KEYS` | `k1:<32 Byte Base64>` | Verschlüsselt Zugangsdaten von Integrationen. **Sicher aufbewahren** – ohne Schlüssel sind gespeicherte Zugänge unlesbar |
| `URL_SIGNING_SECRET` | 32 Byte Base64 | Signierte Vorschau- und Asset-Links |
| `HASH_PEPPER` | 32 Byte Base64 | Für Token- und IP-Hashes; danach **nie ändern** |
| `AUTH_PROVIDER` | `local` | Testumgebung (im Livebetrieb Supabase Auth) |
| `EMAIL_TRANSPORT` | `dev_outbox` | E-Mails nur im Superadmin-Postausgang |
| `PAYMENTS_PROVIDER` | `sandbox` | Keine echten Zahlungen |
| `STORAGE_DRIVER` | `s3` | Railway Bucket |
| `S3_ENDPOINT` | `${{Bucket.ENDPOINT}}` | |
| `S3_BUCKET` | `${{Bucket.BUCKET}}` | |
| `S3_ACCESS_KEY_ID` | `${{Bucket.ACCESS_KEY_ID}}` | |
| `S3_SECRET_ACCESS_KEY` | `${{Bucket.SECRET_ACCESS_KEY}}` | |
| `S3_REGION` | `${{Bucket.REGION}}` | Railway: `auto` |
| `STAFF_BOOTSTRAP_EMAIL` | interne Adresse | Erster Superadmin (Rolle Geschäftsführung) |
| `STAFF_BOOTSTRAP_PASSWORD` | Startpasswort (≥ 14 Zeichen) | Nur bis zur ersten Anmeldung, dann löschen |
| `LOG_LEVEL` | `info` | |

Optional: `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` für echte KI-Antworten. Ohne Schlüssel arbeitet die KI im gekennzeichneten
Testmodus. Die Kosten gehen auf das jeweilige Anbieterkonto, die Tageslimits je Unternehmen gelten weiter.

**Zufallswerte erzeugen** (lokal, nie in Chats oder Tickets kopieren):

```bash
openssl rand -base64 32                     # ENCRYPTION_KEYS (mit „k1:“ davor), URL_SIGNING_SECRET, HASH_PEPPER
openssl rand -base64 24 | tr -d '/+='       # OKUN_DB_APP_PASSWORD, OKUN_DB_SYSTEM_PASSWORD
```

Railway zeigt Variablen allen Projektmitgliedern. Für Geheimnisse die Option zum Versiegeln („sealed“) nutzen, wo
verfügbar, und Zugriffe auf das Projekt klein halten.

### Was in der Testumgebung echt ist und was nicht

- **Echt**: Anmeldung, Mandantentrennung (RLS), Kampagnen-, Formular- und Landingpage-Builder, öffentliche Formulare und
  Seiten unter `/p/…`, Lead Center, Aktionsregister mit Audit, Superadmin, Hintergrundjobs.
- **Testmodus (gekennzeichnet)**: Zahlungen (Sandbox), Veröffentlichung auf Meta/Google und WhatsApp (Testverbindungen ohne
  echte Ausgaben oder Nachrichten), KI ohne Schlüssel, E-Mail-Versand (nur Postausgang).
- Jede Seite zeigt oben die Leiste „Testumgebung – keine echten Zahlungen, Veröffentlichungen oder Nachrichten“.
  Suchmaschinen erhalten `noindex` (Header und `robots.txt`).

### Sicherheit im gehosteten Betrieb

- **Client-IP**: Ratenbegrenzung und Anmeldeprotokoll nutzen auf Railway den Header `X-Real-IP` des Railway-Proxys. Das
  wird automatisch erkannt (an `RAILWAY_PROJECT_ID`). Ein vom Client mitgeschicktes `X-Forwarded-For` wird nicht als
  Client-IP übernommen. Außerhalb von Railway gilt nur der rechte Eintrag aus `X-Forwarded-For` (eine Proxy-Stufe,
  `TRUST_PROXY_HOPS=1`).
- **Web-App**: Content-Security-Policy (nur eigene Skripte, kein `eval`, Einbettung nur durch die eigene Domain), HSTS,
  `X-Frame-Options`. HTTP leitet Railway auf HTTPS um.
- **Healthcheck** `/api/health` gibt nur Status und Stufe aus, keine Adapter- oder Zugangsdetails.
- **Entwicklungsrouten** (z. B. die öffentliche Entwicklungs-Outbox `/api/dev/mail`) existieren bei `NODE_ENV=production`
  nicht. Die Testumgebung startet nur mit `NODE_ENV=production`.

## Eigene Domain (z. B. bei Squarespace registriert)

1. **Subdomain wählen**, z. B. `app.deinedomain.de`. Die Hauptdomain bleibt für die bestehende Website frei.
   Für die Hauptdomain selbst (ohne Subdomain) siehe den Abschnitt darunter.
2. **Railway**: App-Service → *Settings* → *Networking* → *Custom Domain* → Subdomain eintragen, Port **8080**. Railway
   zeigt die nötigen DNS-Einträge an (CNAME, ggf. zusätzlich einen TXT-Eintrag zur Bestätigung).
3. **Squarespace**: *Domains* → Domain wählen → *DNS* → *DNS Settings* → *Add record*: genau die Einträge von Railway
   übernehmen (Typ `CNAME`, Host z. B. `app`, Wert = Ziel von Railway). Bestehende Einträge (Website, `www`, E-Mail/MX)
   nicht ändern. Nutzt die Domain fremde Nameserver, die Einträge dort setzen.
4. **Warten**, bis Railway die Domain als verifiziert zeigt (meist Minuten, selten bis 72 Stunden). Das
   HTTPS-Zertifikat stellt Railway automatisch aus.
5. **Variablen umstellen** (danach baut Railway neu):
   `APP_BASE_URL=https://app.deinedomain.de`, `API_BASE_URL=https://app.deinedomain.de`,
   `PAGES_BASE_URL=https://app.deinedomain.de/p`.
   Wichtig: Die API nimmt Formulare und Anmeldungen nur von der Adresse in `APP_BASE_URL`/`API_BASE_URL` an
   (CSRF-Schutz). Ab der Umstellung also nur noch die eigene Domain nutzen; Links in E-Mails zeigen dann ebenfalls dorthin.
6. **Prüfen**: `https://app.deinedomain.de/api/health` liefert `{"ok":true,…,"stage":"staging"}`. Die Testumgebung
   bleibt auch unter eigener Domain für Suchmaschinen gesperrt (`noindex`).

### Hauptdomain ohne Subdomain (`deinedomain.de`) bei Squarespace

Railway vergibt laut eigener Doku keine feste IP-Adresse (also kein `A`-Eintrag möglich), sondern nur ein CNAME-Ziel
(`….up.railway.app`) plus einen TXT-Eintrag zur Bestätigung – beide sind Pflicht. Auf der Hauptdomain unterstützt Railway
nur „CNAME-Flattening“ oder dynamische `ALIAS`-Einträge und führt Squarespace als Anbieter ohne diese Möglichkeit.
(Anbieter wie Vercel oder Netlify funktionieren mit Squarespace-DNS, weil sie eine feste IP für einen `A`-Eintrag
vergeben – Railway nicht.)

**Zuerst probieren:** Die Squarespace-Hilfe nennt inzwischen `ALIAS` als Eintragstyp. Bietet der DNS-Editor für den
Host `@` den Typ `ALIAS` an: `ALIAS` `@` → Railway-Ziel anlegen, dazu den TXT-Eintrag von Railway. Zeigt Railway die
Domain danach als verifiziert (Squarespace-Einträge haben 4 Stunden TTL, Änderungen brauchen bis zu 48 Stunden), ist
nichts weiter nötig. Keinen `A`-Eintrag mit einer Railway-IP anlegen – diese Adressen sind nicht fest.

**Sonst:** Die Domain bleibt bei Squarespace registriert, nur die DNS-Verwaltung zieht (kostenlos) zu Cloudflare – der
Weg, den Railway selbst empfiehlt, und passend zum Konzept, das Cloudflare ohnehin für Domains und spätere
Kundendomains vorsieht.

1. Cloudflare-Konto (Free) → *Add a domain* → Domain eintragen. Cloudflare übernimmt die bestehenden Einträge –
   prüfen, dass E-Mail-Einträge (MX, SPF/DKIM als TXT) vollständig da sind.
2. Squarespace → Domain → *DNS*: **DNSSEC ausschalten**, falls aktiv (sonst ist die Domain nach dem Wechsel stundenlang
   nicht auflösbar). Später kann DNSSEC über Cloudflare wieder eingeschaltet werden.
3. Squarespace → Domain → *Nameservers* → *Use custom nameservers* → die zwei Nameserver von Cloudflare eintragen.
4. Railway → App-Service → *Custom Domain* → `deinedomain.de`, Port 8080 → CNAME-Ziel (und ggf. TXT) notieren.
5. Cloudflare → *DNS* → bestehende `A`/`AAAA`-Einträge für `@` entfernen und einen Eintrag anlegen: Typ `CNAME`, Name
   `@`, Ziel = Railway-Ziel, Proxy-Status **DNS only** (graue Wolke); TXT-Eintrag von Railway ebenfalls anlegen.
6. Warten, bis Cloudflare die Domain als *Active* und Railway sie als verifiziert zeigt; danach die Variablen wie oben
   auf `https://deinedomain.de` umstellen.

Achtung: Läuft auf der Hauptdomain bisher eine Squarespace-Website, ist sie dort danach nicht mehr erreichbar – die
Hauptdomain kann nur auf ein Ziel zeigen.

## Lokal nachstellen (optional)

```bash
docker build -t okun-growth .
docker run -d --name okun-pg -e POSTGRES_PASSWORD=<admin-pw> -e POSTGRES_DB=railway -p 55432:5432 postgres:16
# env-Datei mit den Variablen oben (DATABASE_URL=postgresql://postgres:<admin-pw>@localhost:55432/railway,
# APP_BASE_URL beliebig mit https, STORAGE_DRIVER=local + OKUN_PROCESS=all + STORAGE_LOCAL_DIR=/tmp/okun-storage)
docker run --rm --network host --env-file staging.env okun-growth node --import tsx packages/core/src/cli/deploy.ts
docker run -d --network host --env-file staging.env -e PORT=8085 okun-growth
curl http://localhost:8085/api/health
```

Hinweis: Lokaler Speicher ist gehostet nur mit `OKUN_PROCESS=all` und einem absoluten Pfad zulässig (Railway-Volume
unter z. B. `/data/storage`; das Image läuft als Benutzer `node`, auf Railway dafür `RAILWAY_RUN_UID=0` setzen). Empfohlen
ist der Bucket.

## Updates, Rollback und mehrere Umgebungen (SA30)

- **Update**: Push auf den verbundenen Zweig → Railway baut das Image, führt die Vorbereitung aus (Migrationen) und
  schaltet erst auf die neue Version um, wenn `/api/health` antwortet. Schlägt die Vorbereitung fehl, läuft die alte
  Version weiter.
- **Rollback**: im Railway-Dashboard ein früheres Deployment erneut ausrollen. Migrationen laufen nur vorwärts – sie
  werden deshalb rückwärtskompatibel geschrieben (erst Spalten ergänzen, später entfernen). Vor riskanten Migrationen
  eine Sicherung ziehen.
- **Funktionen schrittweise freigeben**: Feature-Flags und Rollout im Superadmin (SA32) – unabhängig vom Deployment.
- **Zweite Umgebung**: Railway-Umgebungen (z. B. `staging` und `production`) im selben Projekt, jede mit eigener
  Datenbank, eigenem Bucket und eigenen Variablen. Nie Datenbank oder Bucket zwischen Umgebungen teilen.

## Livebetrieb einrichten

Der Livebetrieb (`APP_STAGE=production`) startet nur, wenn jeder Adapter echt angebunden ist. Fehlt ein Zugang, bricht
schon die Vorbereitung vor dem Deployment ab und nennt alles Fehlende – live läuft so nie still ein Testadapter (keine
Schein-Zahlungen, keine verschluckten E-Mails, keine Testmodus-Antworten der KI). Eine Testumgebung ist dafür nicht nötig.

### Zugänge (legt OKUN an – Verträge und Zahlungsdaten)

| Dienst | Einrichten | Variablen |
|---|---|---|
| **Supabase** (Anmeldung) | Projekt in der Region Frankfurt (EU). *Authentication → URL Configuration*: Site URL `https://deinedomain.de`, Redirect URLs `https://deinedomain.de/auth/confirm` und `https://deinedomain.de/auth/reset`. *Authentication → Emails → SMTP Settings*: eigener SMTP über Resend (Host `smtp.resend.com`, Port `465`, Benutzer `resend`, Passwort = eigener Resend-API-Schlüssel, Absender `no-reply@deinedomain.de`, Name „OKUN Growth“). E-Mail-Vorlagen siehe unten | `SUPABASE_URL`, `SUPABASE_ANON_KEY` (Wert des *publishable key*; der Name `SUPABASE_PUBLISHABLE_KEY` wird ebenfalls akzeptiert). Den *secret key* nicht eintragen – er wird nicht gebraucht |
| **Resend** (E-Mail) | Domain hinzufügen (Region EU). Die angezeigten DNS-Einträge bei Squarespace anlegen, bis Resend „Verified“ zeigt. API-Schlüssel mit Sendezugriff. Webhook auf `https://deinedomain.de/api/webhooks/resend` mit `email.bounced` und `email.complained` | `RESEND_API_KEY`, `EMAIL_FROM`, `RESEND_WEBHOOK_SECRET` |
| **Stripe** (Zahlungen) | Konto aktivieren (Unternehmensdaten, Bankkonto). Im Live-Modus: Produkt „Growth Subscription“ mit Preis 199 € netto monatlich; Zähler (*Billing → Meters*) mit Ereignisname `okun_billable_lead` (Aggregation: Summe) und Produkt „Growth Performance“ mit nutzungsbasiertem Preis 50 € netto je Einheit auf diesem Zähler. Webhook auf `https://deinedomain.de/api/webhooks/stripe` mit den Ereignissen unten | `STRIPE_SECRET_KEY` (`sk_live_…` oder eingeschränkt `rk_live_…`), `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_SUBSCRIPTION`, `STRIPE_PRICE_PERFORMANCE` |
| **OpenAI** und **Anthropic** (KI) | Je ein API-Schlüssel mit Zahlungsmethode; beim Anbieter zusätzlich ein Ausgabenlimit setzen | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` |
| **Rechtstexte** | Impressum, Datenschutzerklärung, AGB, AVV (OKUN bzw. Anwalt) – vor Öffnung der Registrierung | werden als Seiten eingebaut |

Stripe-Webhook-Ereignisse: `invoice.finalized`, `invoice.paid`, `invoice.payment_failed`, `invoice.voided`,
`invoice.marked_uncollectible`, `customer.subscription.updated`, `customer.subscription.deleted` (Nutzlast-Stil
„Snapshot“/„Momentaufnahme“).

Umsatzsteuer (Stripe Tax, `STRIPE_AUTOMATIC_TAX=enabled` ist Standard): In Stripe unter *Einstellungen → Steuern*
Stripe Tax aktivieren, Firmensitz und Steuerregistrierung Deutschland hinterlegen und das **Standard-Steuerverhalten auf
„Exklusiv“** stellen (die Preise 199 € und 50 € sind netto). Kunden hinterlegen vor der Tarifbuchung ihre Rechnungsdaten
(Firma, Adresse, ggf. USt-IdNr.); OKUN Growth überträgt sie an Stripe und legt das Abo mit automatischer Steuer an.

Supabase-E-Mail-Vorlagen (*Authentication → Emails → Templates*), damit die Links auf OKUN Growth zeigen:

- **Confirm signup** – Betreff „Bestätige deine E-Mail-Adresse“, Link:
  `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=signup`
- **Reset password** – Betreff „Passwort zurücksetzen“, Link:
  `{{ .SiteURL }}/auth/reset?token_hash={{ .TokenHash }}&type=recovery`

Hinweis: Die Supabase-Anbindung ist im Code fertig, aber noch nicht gegen ein echtes Projekt geprüft. Die erste
Registrierung (Bestätigung, Anmeldung, Passwort zurücksetzen) direkt nach dem Start einmal vollständig durchspielen.

### Variablen des Livebetriebs (Raw Editor)

Wie in der Testumgebung, aber mit echten Anbietern (Platzhalter ersetzen, Servicenamen anpassen):

```env
NODE_ENV=production
APP_STAGE=production
OKUN_PROCESS=all
APP_BASE_URL=https://deinedomain.de
API_BASE_URL=https://deinedomain.de
PAGES_BASE_URL=https://deinedomain.de/p
DATABASE_URL=${{Postgres.DATABASE_URL}}
OKUN_DB_APP_PASSWORD=<zufallswert>
OKUN_DB_SYSTEM_PASSWORD=<anderer-zufallswert>
OKUN_ALLOW_PROD_MIGRATION=yes
ENCRYPTION_KEYS=k1:<zufallswert-base64>
URL_SIGNING_SECRET=<zufallswert-base64>
HASH_PEPPER=<zufallswert-base64>
AUTH_PROVIDER=supabase
SUPABASE_URL=https://<projekt>.supabase.co
SUPABASE_ANON_KEY=<supabase-publishable-key>
EMAIL_TRANSPORT=resend
RESEND_API_KEY=<resend-api-key>
RESEND_WEBHOOK_SECRET=<resend-webhook-secret>
EMAIL_FROM=OKUN Growth <no-reply@deinedomain.de>
PAYMENTS_PROVIDER=stripe
STRIPE_SECRET_KEY=<sk_live_…>
STRIPE_WEBHOOK_SECRET=<whsec_…>
STRIPE_PRICE_SUBSCRIPTION=<price_…>
STRIPE_PRICE_PERFORMANCE=<price_…>
STRIPE_METER_EVENT_NAME=okun_billable_lead
OPENAI_API_KEY=<openai-key>
ANTHROPIC_API_KEY=<anthropic-key>
STORAGE_DRIVER=s3
S3_ENDPOINT=${{Bucket.ENDPOINT}}
S3_BUCKET=${{Bucket.BUCKET}}
S3_ACCESS_KEY_ID=${{Bucket.ACCESS_KEY_ID}}
S3_SECRET_ACCESS_KEY=${{Bucket.SECRET_ACCESS_KEY}}
S3_REGION=${{Bucket.REGION}}
STAFF_BOOTSTRAP_EMAIL=<interne-admin-adresse>
STAFF_BOOTSTRAP_PASSWORD=<startpasswort-mind-14-zeichen>
META_APP_ID=<meta-app-id>
META_APP_SECRET=<meta-app-geheimnis>
META_GRAPH_VERSION=v27.0
META_LOGIN_CONFIG_ID=<konfigurations-id-facebook-login-for-business>
META_WEBHOOK_VERIFY_TOKEN=<zufallswert>
WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID=<konfigurations-id-whatsapp-embedded-signup>
GOOGLE_OAUTH_CLIENT_ID=<google-oauth-client-id>
GOOGLE_OAUTH_CLIENT_SECRET=<google-oauth-client-geheimnis>
LOG_LEVEL=info
```

### Zugang neuer Kunden (Demo oder Tarif)

Wer sich selbst registriert, sieht nach dem Anlegen des Unternehmens nur die Seite „Willkommen bei OKUN Growth“: entweder
**Tarif buchen** (Zugang sofort nach bestätigter Zahlungsmethode) oder **Demo anfragen** (OKUN stimmt den Termin ab und
schaltet nach der Demo frei: Superadmin → Freischaltungen → „Zugang freischalten“). Der Kundenbereich ist bis dahin auch
serverseitig gesperrt. Optionale Variablen:

```env
# Externer Buchungskalender für Demos (z. B. Cal.com) – zeigt zusätzlich „Termin direkt auswählen“
DEMO_BOOKING_URL=https://cal.com/<okun>/demo
# Postfach von OKUN, das bei jeder neuen Demo-Anfrage eine E-Mail erhält
DEMO_REQUEST_EMAIL=<demo-postfach>
# Nur für interne Testsysteme: Zugang sofort ohne Tarif oder Demo
# ACCESS_GATE=off
```

### Meta live einrichten (Facebook Login for Business)

Kunden verbinden Meta selbst im Integrationscenter („Mit Meta Ads verbinden“). Sie melden sich bei Meta an, wählen
Werbekonten, Seiten und optional Instagram-Konten aus und landen wieder in OKUN Growth. OKUN erhält dabei einen
System-User-Zugriffsschlüssel des Kunden-Portfolios (verschlüsselt gespeichert, nie angezeigt).

In der Meta-App (developers.facebook.com, App „OKUN Growth“):

1. **Facebook Login for Business → Einstellungen → Gültige OAuth-Weiterleitungs-URIs:**
   `https://okun-growth.com/api/integrations/meta_ads/callback`
2. **Konfiguration** (bereits angelegt): Zugriffsschlüssel „System-User“, Ablauf „Nie“; Assets Seiten und Werbekonten
   (Pflicht), Instagram-Konten (optional); Berechtigungen `ads_management`, `ads_read`, `business_management`,
   `pages_show_list`, `pages_read_engagement`, `pages_manage_ads`, `pages_manage_metadata`, `leads_retrieval`.
   Die ID der Konfiguration gehört in `META_LOGIN_CONFIG_ID`.
3. **Webhooks** (Callback-URL jeweils `https://okun-growth.com/api/webhooks/meta`, Prüftoken = `META_WEBHOOK_VERIFY_TOKEN`):
   - Thema **Page**: Feld `leadgen` (neue Leads aus Sofortformularen). Die Seiten der Kunden abonniert OKUN beim Verbinden
     automatisch.
   - Thema **Application**: Felder `business_integration_uninstall` und `business_integration_update`. Entfernt ein Kunde
     OKUN in der Meta Business Suite, trennt OKUN die Verbindung und löscht die Zugangsdaten; ändert er Freigaben, liest
     OKUN die Konten neu ein.
4. **App-Einstellungen → Allgemein:** URL der Datenschutzrichtlinie (verbindlicher Text kommt von OKUN; ohne ihn lässt sich
   die App nicht live schalten) und **Callback-URL für Datenlöschung** `https://okun-growth.com/api/webhooks/meta/data-deletion`.
   Unter *Facebook Login → Einstellungen* den **Deautorisierungs-Callback** `https://okun-growth.com/api/webhooks/meta/deauthorize`.
   Die Statusseite für Löschanfragen ist `https://okun-growth.com/legal/datenloeschung`.
5. **Unternehmensverifizierung** und **App-Prüfung (Advanced Access)** für die Berechtigungen aus Schritt 2. Ohne Advanced
   Access funktioniert die Anmeldung nur für Konten, die selbst eine Rolle in der App haben (eigene Tests).
6. App in den Modus **Live** schalten.

**Freischaltung je Kunde:** Echte Veröffentlichungen sind zusätzlich pro Kunde freizuschalten: Superadmin →
Feature-Management → `live_publishing_meta` → Kunde zuweisen (oder nach dem Pilot für alle ausrollen). Ohne Freischaltung
blockiert die Freigabe-Vorprüfung; Verbinden und Lead-Abruf funktionieren trotzdem.

**Was beim Veröffentlichen passiert:** Kampagne pausiert anlegen → Anzeigengruppe (Sofortformular: Ziel „Leads“,
Optimierung auf Leads; Website/Landingpage: Ziel „Traffic“, Optimierung auf Link-Klicks) mit Tagesbudget bzw.
Gesamtbudget, Laufzeit, EU-DSA-Angaben (rechtlicher Unternehmensname aus dem Unternehmensprofil) und Orten aus den
Kampagnenregionen (über die Ortssuche von Meta, nicht zuordenbare Regionen blockieren) → Sofortformular auf der Seite →
Bild-Upload → Creative (bekannte automatische Anpassungen abgewählt) → Anzeige → Kampagne einschalten. Danach prüft Meta;
Status, Ablehnungsgründe und Kennzahlen holt OKUN alle 15 Minuten ab.

**Grenzen (bewusst):** nur Werbekonten in EUR; keine Sonderkategorien (Stellen, Wohnen, Kredit, Finanzprodukte, Politik,
Glücksspiel – die Vorprüfung weist darauf hin); ohne Meta-Pixel keine Lead-Optimierung bei Website-Zielen;
Formular-Verzweigungen und Mehrfachauswahl kann ein Sofortformular nicht abbilden (Vorprüfung). Die Anbindung ist gegen
einen Nachbau der Graph API getestet, aber noch nicht gegen ein echtes Werbekonto: die erste Kampagne mit kleinem Budget
veröffentlichen und im Werbeanzeigenmanager kontrollieren.

### WhatsApp live einrichten (KI-Setter, Embedded Signup)

Kunden verbinden ihre WhatsApp-Rufnummer selbst im Integrationscenter („WhatsApp Business verbinden“). Eine eigene
Anmeldeseite öffnet das Meta-Fenster: Unternehmensportfolio wählen, WhatsApp-Business-Konto wählen oder anlegen,
Rufnummer bestätigen. OKUN erhält einen Business-Zugriffsschlüssel (verschlüsselt gespeichert), abonniert die Webhooks am
WhatsApp-Business-Konto und registriert die Rufnummer für die Cloud API. OKUN tritt dabei als **Tech Provider** auf; die
Gesprächskosten bezahlt jeder Kunde selbst über die Zahlungsmethode in seinem WhatsApp Manager.

In der Meta-App (dieselbe App „OKUN Growth“):

1. **Produkt „WhatsApp“** hinzufügen und die App als **Tech Provider** registrieren (WhatsApp → Quickstart). Voraussetzung
   ist die Unternehmensverifizierung des OKUN-Portfolios.
2. **Facebook Login for Business → Konfigurationen → Konfiguration erstellen** mit der Login-Variante
   **„WhatsApp Embedded Signup“**, Zugriffsschlüssel „System-User“, Ablauf „Nie“, Assets **WhatsApp-Konten** und
   Berechtigungen `whatsapp_business_management`, `whatsapp_business_messaging` (sowie `business_management`). Die ID
   dieser Konfiguration gehört in `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID`.
3. **Facebook Login for Business → Einstellungen:** `okun-growth.com` unter **Zulässige Domains für das JavaScript-SDK**
   eintragen und `https://okun-growth.com/api/integrations/whatsapp/signup` unter **Gültige OAuth-Weiterleitungs-URIs**
   ergänzen (Meta verlangt die Domain der Anmeldeseite, nur HTTPS).
4. **Webhooks → Thema „WhatsApp Business Account“**: Callback-URL `https://okun-growth.com/api/webhooks/whatsapp`,
   Prüftoken = `META_WEBHOOK_VERIFY_TOKEN`; Feld `messages` (eingehende Nachrichten und Zustellstatus). Den Prüfstatus
   der Vorlagen gleicht OKUN selbst regelmäßig ab. Das Abo je Kundenkonto setzt OKUN beim Verbinden selbst.
5. **App-Prüfung (Advanced Access)** für `whatsapp_business_management` und `whatsapp_business_messaging`. Bis dahin
   klappt die Anmeldung nur mit Konten, die eine Rolle in der App haben.
6. Railway-Variable `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID` setzen und neu bereitstellen.

**Hinweise für Kunden:** Die Rufnummer darf nicht gleichzeitig in der normalen WhatsApp-App bzw. WhatsApp-Business-App
genutzt werden (sonst vorher dort löschen). Ohne Unternehmensverifizierung bei Meta gelten niedrige Versandgrenzen. Erst-
und Folgenachrichten brauchen von Meta genehmigte Vorlagen; OKUN reicht sie im Setter unter „Vorlagen“ zur Prüfung ein.

**Grenzen (bewusst):** Die Anbindung ist gegen einen Nachbau der Graph API getestet, noch nicht gegen ein echtes
WhatsApp-Business-Konto – nach dem Verbinden zuerst eine Simulation und dann eine echte Testnachricht an eine eigene
Nummer senden. Bilder oder Videos in Vorlagen (z. B. Grußvideo) folgen.

### Google Ads live einrichten

Seit dem 09.09.2026 braucht die Google Ads API **keinen Developer Token** mehr; der Zugang hängt am Google-Cloud-Projekt.
Kunden verbinden Google Ads selbst im Integrationscenter („Mit Google Ads verbinden“) und melden sich mit dem Google-Konto
an, das Zugriff auf ihr Google-Ads-Konto hat (direkt oder über ein Verwaltungskonto/MCC – OKUN erkennt beides).

In der Google Cloud Console (console.cloud.google.com):

1. **Projekt** anlegen (z. B. „OKUN Growth“) und unter *APIs & Dienste → Bibliothek* die **Google Ads API** aktivieren.
   Damit gilt die Zugriffsstufe *Test* (nur Testkonten).
2. Auf der Übersichtsseite der Google Ads API die Zugriffsstufe **Explorer** beantragen (meist automatisch freigegeben;
   bis 2.880 Vorgänge pro Tag auf echten Konten). Für mehr Volumen später *Basic* (Markenprüfung) bzw. *Standard*.
3. **OAuth-Zustimmungsbildschirm** (Google Auth Platform → Branding/Zielgruppe): App-Name „OKUN Growth“, Support-E-Mail,
   Startseite `https://okun-growth.com`, Datenschutzerklärung (verbindlicher Text kommt von OKUN), autorisierte Domain
   `okun-growth.com`; Zielgruppe **Extern**. Unter *Datenzugriff* die Berechtigung
   `https://www.googleapis.com/auth/adwords` hinzufügen. Für den Betrieb mit Kunden die **App-Bestätigung** (Verification)
   einreichen – solange die App im Status „Testen“ ist, können sich nur eingetragene Testnutzer anmelden und deren Zugriff
   läuft nach 7 Tagen ab.
4. **OAuth-Client** anlegen: Typ *Webanwendung*, autorisierte Weiterleitungs-URI
   `https://okun-growth.com/api/integrations/google_ads/callback`. Client-ID und Client-Geheimnis in
   `GOOGLE_OAUTH_CLIENT_ID` und `GOOGLE_OAUTH_CLIENT_SECRET` eintragen.
5. Hinweis für Kunden: Google verlangt zum Erteilen des Zugriffs eine Anmeldung mit **Passkey**; neu angelegte Passkeys
   können bis zu 7 Tage brauchen, bis sie dafür gelten.

**Freischaltung je Kunde:** Superadmin → Feature-Management → `live_publishing_google` (wie bei Meta).

**Was beim Veröffentlichen passiert:** Budget, Suchkampagne (pausiert, nur Google-Suche und Suchnetzwerk, Angabe „keine
politische Werbung in der EU“) und Orte in einem einzigen Aufruf → Anzeigengruppe → Lead-Formular (falls gewählt) mit
Zustellung der Leads an OKUN → Keywords (inkl. ausschließender) → responsive Suchanzeige → Kampagne einschalten. Gebot:
„Conversions maximieren“ bei Lead-Formular oder vorhandenem Conversion-Tracking, sonst „Klicks maximieren“. Status,
Richtlinienhinweise und Kennzahlen alle 15 Minuten.

**Grenzen (bewusst):** nur Konten in EUR; Sprach-Ausrichtung gibt es bei Suchkampagnen nicht mehr (Google-Vorgabe);
Lead-Formulare setzen voraus, dass der Kunde die Lead-Formular-Bedingungen einmal in Google Ads akzeptiert hat (die
Veröffentlichung meldet das verständlich); enthält das Konto Kampagnen ohne Angabe zur politischen Werbung, blockiert
Google neue Kampagnen (die Vorprüfung nennt sie). Getestet gegen einen Nachbau der API, noch nicht gegen ein echtes Konto.

### Google Kalender live einrichten (KI-Setter bucht echte Termine)

Nutzt **denselben OAuth-Client** wie Google Ads (`GOOGLE_OAUTH_CLIENT_ID`/`GOOGLE_OAUTH_CLIENT_SECRET`) – keine neuen
Variablen. Kunden verbinden ihren Kalender selbst im Integrationscenter („Google Kalender → Verbinden“) und wählen ihn im
KI-Setter unter *Einstellungen → Terminbuchung*.

In der Google Cloud Console (gleiches Projekt wie Google Ads):

1. Unter *APIs & Dienste → Bibliothek* die **Google Calendar API** aktivieren.
2. **OAuth-Client** (Webanwendung) um die Weiterleitungs-URI
   `https://okun-growth.com/api/integrations/google_calendar/callback` ergänzen.
3. **Zustimmungsbildschirm → Datenzugriff**: die Berechtigungen `https://www.googleapis.com/auth/calendar.readonly`
   (freie Zeiten, Kalenderliste) und `https://www.googleapis.com/auth/calendar.events` (Termine anlegen und absagen)
   hinzufügen. Beide gelten bei Google als *sensibel* → bei der App-Bestätigung begründen (Terminbuchung durch den
   WhatsApp-Assistenten im Auftrag des Unternehmens) und ein kurzes Video des Ablaufs beilegen. Bis zur Bestätigung
   können sich nur eingetragene Testnutzer anmelden.

**Ablauf beim Kunden:** Anmeldung mit Offline-Zugriff → OKUN übernimmt alle Kalender, in die das Konto Termine eintragen
darf (Hauptkalender vorausgewählt) und speichert nur den Refresh-Token verschlüsselt. Der Setter bietet ausschließlich
Zeiten an, die laut Google frei sind, prüft vor der Buchung erneut und meldet den Termin erst nach Bestätigung durch
Google. Auf Wunsch (Standard: an) erhält der Lead eine Kalendereinladung an seine E-Mail-Adresse. Absage im Chat
storniert den Google-Termin (mit Benachrichtigung), Umbuchung storniert den alten erst nach der neuen Buchung. Kurze
Störungen bei Google werden einmal wiederholt (ohne Doppeltermin, die Termin-ID ist fest); bleibt Google gestört,
übernimmt ein Mensch das Gespräch. Trennen widerruft den Zugriff bei Google. Getestet gegen einen Nachbau der API, noch
nicht gegen ein echtes Konto.

### Outlook-Kalender live einrichten (Microsoft Graph)

Kunden verbinden ihren Outlook-/Microsoft-365-Kalender im Integrationscenter („Outlook-Kalender → Verbinden“) und
wählen ihn im KI-Setter unter *Einstellungen → Terminbuchung*. Einmalig von OKUN einzurichten
(entra.microsoft.com → *Anwendungen → App-Registrierungen → Neue Registrierung*):

1. Name „OKUN Growth“, unterstützte Kontotypen **„Konten in einem beliebigen Organisationsverzeichnis und persönliche
   Microsoft-Konten“** (mehrinstanzenfähig). Umleitungs-URI Plattform *Web*:
   `https://okun-growth.com/api/integrations/microsoft_calendar/callback`.
2. *Zertifikate & Geheimnisse → Neuer geheimer Clientschlüssel* (Laufzeit notieren, rechtzeitig erneuern). Anwendungs-ID
   (Client) in `MICROSOFT_CLIENT_ID`, den Wert des Geheimnisses in `MICROSOFT_CLIENT_SECRET` eintragen;
   `MICROSOFT_TENANT` leer lassen (Standard `common`).
3. *API-Berechtigungen*: Microsoft Graph, **delegiert**: `Calendars.ReadWrite`, `User.Read`, `offline_access`
   (keine Administratorzustimmung nötig; manche Firmen erlauben Nutzern aber nur Apps verifizierter Herausgeber).
4. *Branding & Eigenschaften*: Startseite, Datenschutz- und Nutzungsbedingungen-Link; **Herausgeberüberprüfung**
   (Microsoft Partner Network) abschließen, damit Kunden keine Warnung „nicht überprüft“ sehen.

**Ablauf beim Kunden:** Anmeldung mit Offline-Zugriff → alle Kalender mit Schreibrecht (Standardkalender
vorausgewählt). Belegte Zeiten über die Kalenderansicht (UTC), Buchung mit Einladung an den Lead (Outlook versendet sie),
idempotent über `transactionId`; Absage löscht den Termin (Outlook informiert die Teilnehmer). Microsoft erneuert den
Refresh-Token bei jeder Verwendung – OKUN speichert den neuen verschlüsselt. Trennen löscht die Zugangsdaten bei OKUN;
den Zugriff selbst entzieht der Kunde unter myapps.microsoft.com bzw. account.microsoft.com. Getestet gegen einen
Nachbau, noch nicht gegen ein echtes Konto.

### Was live erst nach Freigaben der Plattformen geht

- **Meta**: umgesetzt (siehe oben); live nutzbar nach App-Prüfung, Live-Modus der App und Freischaltung je Kunde.
  Retargeting (Interaktionszielgruppen) nutzt dieselbe Berechtigung `ads_management`; jeder Kunde muss einmalig die
  Nutzungsbedingungen für Custom Audiences in seinem Werbekonto akzeptieren (die Startprüfung verlinkt die Seite).
  Details: `RETARGETING.md`.
- **Google Ads**: umgesetzt (siehe oben); live nutzbar mit Cloud-Projekt (Explorer), bestätigtem Zustimmungsbildschirm und
  Freischaltung je Kunde.
- **Google Kalender**: umgesetzt (siehe oben); live nutzbar mit aktivierter Calendar API, Weiterleitungs-URI und
  bestätigten Kalender-Berechtigungen im Zustimmungsbildschirm.
- **Outlook-Kalender**: umgesetzt (siehe oben); live nutzbar mit Entra-App (`MICROSOFT_CLIENT_ID`/`_SECRET`) und
  Herausgeberüberprüfung.
- **WhatsApp**: umgesetzt (siehe oben); live nutzbar mit Tech-Provider-Registrierung, App-Prüfung und
  `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID`. Eigene Formulare, Landingpages, Lead Center, Growth AI und Abrechnung funktionieren
  unabhängig davon.
- **Dokument-Import** (Wissensbasis): live nur mit Schadsoftware-Prüfung. Optional einen Railway-Service aus dem Image
  `clamav/clamav` anlegen und `MALWARE_SCANNER=clamav`, `CLAMAV_HOST=<service>.railway.internal`, `CLAMAV_PORT=3310`
  setzen; sonst bleibt nur der Dokument-Import gesperrt.
- **Betrieb**: Backups und Wiederherstellungstest, Monitoring (`SENTRY_DSN`), Alarmierung (`OFFENE_PUNKTE.md`).

Laut Masterkonzept sind Supabase (Daten/Auth/Storage) und Cloudflare (Domains/Kundendomains) vorgesehen. Railway übernimmt
das Hosting von API, Web-App und Worker. Ob die Live-Datenbank bei Supabase oder Railway liegt, ist offen
(`OFFENE_PUNKTE.md`); beides wird unterstützt (explizite `DATABASE_URL_*` bzw. `DATABASE_URL` + Rollen-Passwörter).

Bei mehr Last: zwei Services aus demselben Image – `web` (`OKUN_PROCESS=api`, Domain, Healthcheck, Pre-Deploy-Befehl) und
`worker` (`OKUN_PROCESS=worker`, ohne Domain, **ohne** Pre-Deploy) – mit gemeinsamen Variablen (*Shared Variables*,
`${{shared.NAME}}`). Weiterhin genau eine API-Instanz, solange die Ratenbegrenzung prozesslokal ist.

## Kosten

Railway rechnet nach Verbrauch ab (Plan plus CPU, Arbeitsspeicher, Datenbank-Speicher und ausgehender Datenverkehr).
Aktuelle Preise stehen auf railway.com/pricing. Bucket-Speicher kostet laut Railway-Doku 0,015 USD je GB und Monat (Stand
der Recherche). Es gibt keine Kosten, die das System selbst auslöst: Zahlungen, Werbeausgaben und Nachrichten laufen in
der Testumgebung nur im Testmodus.

## Fehlerbehebung

| Meldung | Ursache und Lösung |
|---|---|
| `Die Admin-Verbindung (DATABASE_URL) braucht Superuser-Rechte …` | `DATABASE_URL` zeigt nicht auf die Admin-Verbindung → `${{Postgres.DATABASE_URL}}` verwenden |
| `OKUN_DB_APP_PASSWORD und OKUN_DB_SYSTEM_PASSWORD setzen …` | Rollen-Passwörter fehlen, sind kürzer als 16 Zeichen oder gleich |
| `DATABASE_URL_APP fehlt (oder DATABASE_URL und OKUN_DB_APP_PASSWORD setzen)` | Rollen-Passwort fehlt |
| `Migrationen im gehosteten Betrieb nur mit ausdrücklicher Freigabe …` | `OKUN_ALLOW_PROD_MIGRATION=yes` setzen |
| `Start der Testumgebung verweigert: …` | Die Meldung listet jede fehlende Einstellung (z. B. HTTPS-Adresse, S3-Zugang) |
| `APP_STAGE=staging erfordert NODE_ENV=production` | `NODE_ENV=production` setzen |
| Healthcheck schlägt fehl (503) | Datenbank nicht erreichbar → Postgres-Service und `DATABASE_URL` prüfen |
| Superadmin-Erstzugang „übersprungen“ | Es gibt bereits Mitarbeitende → mit bestehendem Zugang anmelden; Variable löschen |
| Registrierung ohne E-Mail | Erwartet: Bestätigungslink im Superadmin unter „E-Mail-Postausgang (Test)“ |

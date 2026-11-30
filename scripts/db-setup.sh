#!/usr/bin/env bash
# Lokales Datenbank-Setup für die Entwicklung (NICHT für Produktion).
# Legt drei Rollen an:
#   okun_owner  – Eigentümer des Schemas, führt Migrationen aus
#   okun_app    – Anwendungsrolle OHNE BYPASSRLS (Mandantentrennung per Row Level Security)
#   okun_system – Systemrolle MIT BYPASSRLS (Auth, Webhook-Routing, Superadmin; Nutzung wird protokolliert)
# Passwörter kommen aus der Umgebung; die Defaults sind ausschließlich für lokale Entwicklung gedacht.
set -euo pipefail

OWNER_PW="${OKUN_DB_OWNER_PASSWORD:-okun_owner_dev}"
APP_PW="${OKUN_DB_APP_PASSWORD:-okun_app_dev}"
SYSTEM_PW="${OKUN_DB_SYSTEM_PASSWORD:-okun_system_dev}"

# run_sql <db> [extra psql flags]  – liest SQL von stdin
run_sql() {
  local db="$1"; shift
  if [ "$(id -u)" = "0" ] && id postgres >/dev/null 2>&1; then
    su postgres -c "psql -v ON_ERROR_STOP=1 -q -d ${db} $*"
  else
    psql -v ON_ERROR_STOP=1 -q -U "${PGUSER:-postgres}" -d "${db}" "$@"
  fi
}

run_sql postgres <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'okun_owner') THEN
    CREATE ROLE okun_owner LOGIN PASSWORD '${OWNER_PW}';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'okun_app') THEN
    CREATE ROLE okun_app LOGIN NOBYPASSRLS PASSWORD '${APP_PW}';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'okun_system') THEN
    CREATE ROLE okun_system LOGIN BYPASSRLS PASSWORD '${SYSTEM_PW}';
  END IF;
END \$\$;
SQL

for DB in okun_growth okun_growth_test okun_growth_e2e; do
  EXISTS=$(echo "SELECT 1 FROM pg_database WHERE datname='${DB}'" | run_sql postgres -tA)
  if [ "${EXISTS}" != "1" ]; then
    echo "CREATE DATABASE ${DB} OWNER okun_owner" | run_sql postgres
  fi
  run_sql "${DB}" <<SQL
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
GRANT CONNECT ON DATABASE ${DB} TO okun_app, okun_system;
SQL
done
echo "Datenbanken okun_growth, okun_growth_test und okun_growth_e2e bereit."

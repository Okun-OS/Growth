-- =====================================================================================
-- OKUN Growth – Sicherheits-Setup nach jeder Migration (idempotent).
-- Mandantentrennung per Row Level Security als zweite Verteidigungslinie zusätzlich zur
-- serverseitigen Prüfung in der Anwendung (MASTER_PROMPT §6, API12, SA38).
-- =====================================================================================

GRANT USAGE ON SCHEMA public TO okun_app, okun_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO okun_app, okun_system;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO okun_app, okun_system;

-- Drizzle-Migrationsjournal nur für den Owner
REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM okun_app, okun_system;

-- Audit-Log ist append-only (Manipulationsschutz SA38)
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM okun_app, okun_system;
-- Abrechnungskorrekturen sind append-only (B09, SA20)
REVOKE UPDATE, DELETE, TRUNCATE ON billing_lead_adjustments FROM okun_app, okun_system;
REVOKE DELETE, TRUNCATE ON billing_lead_records, invoices FROM okun_app, okun_system;

-- Interne Superadmin-Tabellen: kein Zugriff für die Kundenanwendung
REVOKE ALL ON staff_users, staff_sessions, support_access_sessions, support_tickets, support_ticket_events, emergency_stops FROM okun_app;
-- Anmeldegeheimnisse: nur Systemrolle (Auth-Dienst)
REVOKE ALL ON auth_local_credentials, auth_tokens, auth_identities, sessions, mfa_totp, email_suppressions FROM okun_app;
-- Globale Konfiguration: für die Kundenanwendung nur lesbar
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ai_models, ai_task_routes, feature_flags, system_releases, incidents FROM okun_app;
REVOKE ALL ON job_schedules FROM okun_app;

-- --------------------------------------------------------------------- RLS je Mandantentabelle
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', r.table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', r.table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      r.table_name
    );
  END LOOP;
END $$;

-- Mandantentabelle selbst: nur der eigene Mandant
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_self ON tenants;
CREATE POLICY tenant_self ON tenants
  USING (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Nutzer: nur man selbst und Mitglieder des aktuellen Mandanten
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS users_visibility ON users;
CREATE POLICY users_visibility ON users
  USING (
    id = NULLIF(current_setting('app.user_id', true), '')::uuid
    OR EXISTS (
      SELECT 1 FROM memberships m
      WHERE m.user_id = users.id
        AND m.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
  )
  WITH CHECK (id = NULLIF(current_setting('app.user_id', true), '')::uuid);

-- Staff-Tabellen ohne tenant_id werden über Rechte geschützt (oben); Systemrolle hat BYPASSRLS.

-- --------------------------------------------------------------------- Tarif-Überschneidungssperre
-- Subscription und Performance sind Alternativen: niemals zwei wirksame Tarife im selben Zeitraum (B01, B10, SA12).
ALTER TABLE tariff_contracts DROP CONSTRAINT IF EXISTS tariff_contracts_no_overlap;
ALTER TABLE tariff_contracts ADD CONSTRAINT tariff_contracts_no_overlap
  EXCLUDE USING gist (
    tenant_id WITH =,
    tstzrange(effective_from, coalesce(effective_to, 'infinity'::timestamptz), '[)') WITH &&
  ) WHERE (status IN ('active', 'pending_payment_method', 'ended'));

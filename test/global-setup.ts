/** Setzt die Testdatenbank einmal pro Testlauf vollständig zurück (Migrationen + RLS). */
import { resetDatabase } from '../packages/db/src/reset.js';
import { seedReferenceData } from '../packages/db/src/seed.js';

export default async function setup() {
  const owner = process.env.TEST_DATABASE_URL_OWNER ?? 'postgres://okun_owner:okun_owner_dev@localhost:5432/okun_growth_test';
  const system = process.env.TEST_DATABASE_URL_SYSTEM ?? 'postgres://okun_system:okun_system_dev@localhost:5432/okun_growth_test';
  await resetDatabase(owner, () => {});
  await seedReferenceData(system);
}

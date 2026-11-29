import { customType, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Case-insensitive Text (PostgreSQL citext) – für E-Mail-Adressen und Hostnamen. */
export const citext = customType<{ data: string }>({
  dataType() {
    return 'citext';
  },
});

export const pk = () => uuid('id').primaryKey().defaultRandom();

export const createdAt = () => timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();
export const updatedAt = () => timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();

export const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

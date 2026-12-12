import { defineConfig } from 'drizzle-kit';
import { databaseMigrationUrl } from './src/config/env';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  ...(databaseMigrationUrl ? { dbCredentials: { url: databaseMigrationUrl } } : {}),
});

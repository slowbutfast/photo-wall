import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createClient } from '@libsql/client';
import { afterEach, describe, expect, it } from 'vitest';

import { createDatabase, schema } from '@/db';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function seedLegacyDb(extraMigrationMillis?: number): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'photo-wall-mig-'));
  tempDirs.push(dir);
  const url = `file:${path.join(dir, 'test.db')}`;
  const client = createClient({ url });

  const initSql = await readFile(path.resolve('./drizzle/0000_init.sql'), 'utf8');
  for (const stmt of initSql.split('--> statement-breakpoint')) {
    const trimmed = stmt.trim();
    if (trimmed) await client.execute(trimmed);
  }

  await client.execute(
    'CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)',
  );
  await client.execute({
    sql: 'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)',
    args: ['init-hash', 1795453816746],
  });
  if (extraMigrationMillis !== undefined) {
    await client.execute({
      sql: 'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)',
      args: ['other-branch-hash', extraMigrationMillis],
    });
  }

  client.close();
  return url;
}

describe('album contact-sheet migrations', () => {
  it('applies contact-sheet columns when another branch already recorded a newer migration timestamp', async () => {
    // Reproduces PR #26 (0001_video_media at 1797646500000) running on a shared Turso preview DB.
    const url = await seedLegacyDb(1797646500000);
    const db = await createDatabase({ url });

    const rows = await db.select().from(schema.albums);
    expect(rows).toEqual([]);
  });

  it('recovers missing contact-sheet columns even when __drizzle_migrations has a future timestamp', async () => {
    const url = await seedLegacyDb(1999999999999);
    const db = await createDatabase({ url });

    const rows = await db.select().from(schema.albums);
    expect(rows).toEqual([]);
  });

  it('tolerates concurrent createDatabase calls racing on additive column migrations', async () => {
    const url = await seedLegacyDb(1797646500000);
    const [dbA, dbB] = await Promise.all([createDatabase({ url }), createDatabase({ url })]);

    expect(await dbA.select().from(schema.albums)).toEqual([]);
    expect(await dbB.select().from(schema.albums)).toEqual([]);
  });
});

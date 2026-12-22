import { revalidateTag } from 'next/cache';

import { listPublishedAlbumsWithPhotos } from '@/db/repository';
import { guardAdminMutation, jsonResponse } from '@/lib/auth';
import { rebuildAlbumContactSheet } from '@/lib/cdn/contactSheetBuilder';

interface RebuildBody {
  force?: boolean;
}

function parseBody(raw: string): RebuildBody | null {
  if (raw.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const force = (parsed as { force?: unknown }).force;
  if (force !== undefined && typeof force !== 'boolean') return null;
  return force === undefined ? {} : { force };
}

/**
 * Backfill/refresh contact sheets for every published album. With `{ force:
 * true }` every published album is re-encoded even when its ordered hash
 * already matches; otherwise up-to-date albums are skipped.
 */
export async function POST(request: Request): Promise<Response> {
  const guard = await guardAdminMutation(request);
  if (guard) return guard;

  const body = parseBody(await request.text().catch(() => ''));
  if (body === null) return jsonResponse({ error: 'invalid_body' }, 400);

  const albums = await listPublishedAlbumsWithPhotos();
  let rebuilt = 0;
  let skipped = 0;
  let failed = 0;

  for (const album of albums) {
    try {
      const result = await rebuildAlbumContactSheet(album.id, {
        force: body.force === true,
      });
      if (result.status === 'rebuilt') rebuilt += 1;
      else skipped += 1;
    } catch {
      failed += 1;
    }
  }

  revalidateTag('wall', { expire: 0 });
  return jsonResponse({ rebuilt, skipped, failed });
}

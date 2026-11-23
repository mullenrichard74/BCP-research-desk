import { getDb } from '../../../db';
import { workspace } from '../../../db/schema';
import { eq } from 'drizzle-orm';
import { getViewerData } from '../../../lib/viewer-data';
import { getVerifiedAccessSubject } from '../../../lib/cloudflare-access-runtime';

export const dynamic = 'force-dynamic';

const privateResponseHeaders = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
};

export async function GET(request: Request) {
  if (!await getVerifiedAccessSubject(request)) {
    return Response.json(
      { error: 'Authentication required' },
      { status: 401, headers: privateResponseHeaders },
    );
  }
  try {
    const rows = await getDb().select().from(workspace).where(eq(workspace.id, 'desk'));
    const data = rows[0] ? JSON.parse(rows[0].data) as unknown : null;
    return Response.json(getViewerData(data), { headers: privateResponseHeaders });
  } catch {
    return Response.json(
      { error: 'Unable to load approved viewer data' },
      { status: 500, headers: privateResponseHeaders },
    );
  }
}
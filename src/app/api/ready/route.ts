import { getDatabase, migrations } from '@/server/database';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export function GET() {
  try {
    const db = getDatabase();
    db.prepare('SELECT 1').get();
    return Response.json(
      { status: 'ready', schemaVersion: migrations.at(-1)!.version },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    return Response.json(
      { status: 'unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

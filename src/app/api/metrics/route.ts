import { metricsResponse, registry } from '@/server/metrics';
import manifest from '../../../../package.json';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export function GET(request: Request) {
  return metricsResponse(request, registry, manifest.version);
}

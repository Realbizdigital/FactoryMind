import { afterEach, beforeEach } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { audit } from './audit';
import {
  isAuditStreamGap,
  readAuditStream,
  type AuditStreamEvent,
  type AuditStreamRecord,
} from './operations';
import { auditView } from './teams';

export const DAY = 86400000;
export const owner = auditView('owner');
export const member = auditView('planner');

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
/** A fresh backend per test, closed afterwards. */
export function setupAuditStreamFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
  });
  afterEach(() => fixture.db.close());
}

export function record(
  event: string,
  metadata: Record<string, string | number | boolean | null> = {},
  userId = fixture.alice.id
) {
  fixture.advance(1000);
  audit(fixture.db, userId, event, null, metadata, fixture.now());
}
export const read = (
  after = 0,
  limit = 1000,
  view = owner,
  userId = fixture.alice.id
) => readAuditStream(fixture.db, userId, { after, limit }, view);
export const events = (items: AuditStreamRecord[]) =>
  items.filter((item): item is AuditStreamEvent => !isAuditStreamGap(item));
/** The positions a page covers, gap by gap and event by event. */
export const positions = (items: AuditStreamRecord[]) =>
  items.flatMap((item) =>
    isAuditStreamGap(item)
      ? Array.from(
          { length: item.throughSeq - item.seq + 1 },
          (_, index) => item.seq + index
        )
      : [item.seq]
  );

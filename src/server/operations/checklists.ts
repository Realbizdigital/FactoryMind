import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import { checklistItemSchema, checklistPatchSchema } from '../contracts';
import { ApiError, notFound } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';
import { getOrder } from './work-orders';

export const CHECKLIST_LIMIT = 50;
export type ChecklistItem = {
  id: string;
  position: number;
  description: string;
  required: boolean;
  done: boolean;
  doneAt: string | null;
  note: string;
};
export type Checklist = {
  workOrderId: string;
  items: ChecklistItem[];
  total: number;
  done: number;
  requiredOpen: number;
};

export function checklistRow(row: Record<string, unknown>): ChecklistItem {
  return {
    id: String(row.id),
    position: Number(row.position),
    description: String(row.description),
    required: Number(row.required) === 1,
    done: row.done_at !== null,
    doneAt: row.done_at === null ? null : String(row.done_at),
    note: String(row.note),
  };
}

function editableOrder(db: DatabaseSync, userId: string, orderId: string) {
  const order = getOrder(db, userId, orderId);
  if (order.status !== 'open' && order.status !== 'in_progress')
    throw new ApiError(
      409,
      'ORDER_CLOSED',
      'Reopen this work order to change its checklist.'
    );
  return order;
}

export function getChecklist(
  db: DatabaseSync,
  userId: string,
  orderId: string
): Checklist {
  getOrder(db, userId, orderId);
  const items = db
    .prepare(
      'SELECT * FROM work_order_checklist WHERE user_id = ? AND work_order_id = ? ORDER BY position'
    )
    .all(userId, orderId)
    .map(checklistRow);
  return {
    workOrderId: orderId,
    items,
    total: items.length,
    done: items.filter((entry) => entry.done).length,
    requiredOpen: items.filter((entry) => entry.required && !entry.done).length,
  };
}

/** Append items inside the caller's transaction, keeping at most 50 per order. */
export function appendChecklist(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  items: z.infer<typeof checklistItemSchema>[],
  now: number
) {
  const current = db
    .prepare(
      'SELECT count(*) AS total, coalesce(max(position), 0) AS last FROM work_order_checklist WHERE user_id = ? AND work_order_id = ?'
    )
    .get(userId, orderId)!;
  if (Number(current.total) + items.length > CHECKLIST_LIMIT)
    throw new ApiError(
      409,
      'CHECKLIST_LIMIT',
      `A work order can have at most ${CHECKLIST_LIMIT} checklist items.`
    );
  const insert = db.prepare(
    "INSERT INTO work_order_checklist VALUES (?, ?, ?, ?, ?, ?, NULL, '', ?)"
  );
  const stamp = new Date(now).toISOString();
  items.forEach((entry, index) =>
    insert.run(
      randomUUID(),
      userId,
      orderId,
      Number(current.last) + index + 1,
      entry.description,
      entry.required ? 1 : 0,
      stamp
    )
  );
}

export function addChecklistItem(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  input: z.infer<typeof checklistItemSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    editableOrder(db, userId, orderId);
    appendChecklist(db, userId, orderId, [input], now);
    audit(db, userId, 'checklist.item_added', orderId, {}, now);
    return getChecklist(db, userId, orderId);
  });
}

function findItem(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  itemId: string
) {
  const row = db
    .prepare(
      'SELECT * FROM work_order_checklist WHERE id = ? AND user_id = ? AND work_order_id = ?'
    )
    .get(itemId, userId, orderId);
  if (!row) throw notFound();
  return checklistRow(row);
}

export function patchChecklistItem(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  itemId: string,
  input: z.infer<typeof checklistPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    editableOrder(db, userId, orderId);
    const old = findItem(db, userId, orderId, itemId);
    const doneAt =
      input.done === undefined
        ? old.doneAt
        : input.done
          ? (old.doneAt ?? new Date(now).toISOString())
          : null;
    db.prepare(
      'UPDATE work_order_checklist SET done_at = ?, note = ? WHERE id = ? AND user_id = ?'
    ).run(doneAt, input.note ?? old.note, itemId, userId);
    if (input.done !== undefined && input.done !== old.done)
      audit(
        db,
        userId,
        input.done ? 'checklist.item_done' : 'checklist.item_reopened',
        orderId,
        { position: old.position },
        now
      );
    return getChecklist(db, userId, orderId);
  });
}

export function deleteChecklistItem(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  itemId: string,
  now = Date.now()
) {
  return transaction(db, () => {
    editableOrder(db, userId, orderId);
    const old = findItem(db, userId, orderId, itemId);
    db.prepare(
      'DELETE FROM work_order_checklist WHERE id = ? AND user_id = ?'
    ).run(itemId, userId);
    audit(
      db,
      userId,
      'checklist.item_removed',
      orderId,
      { position: old.position, required: old.required },
      now
    );
    return getChecklist(db, userId, orderId);
  });
}

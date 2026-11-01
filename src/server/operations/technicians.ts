import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import type {
  craftCreateSchema,
  craftPatchSchema,
  technicianFiltersSchema,
  technicianPatchSchema,
  technicianSchema,
} from '../contracts';
import { audit } from '../audit';
import { transaction } from '../database';
import { ApiError, notFound } from '../errors';

/**
 * Who does the maintenance work. Crafts are the trades a workspace plans by (mechanical,
 * electrical, instrumentation...); technicians are workspace members or named contractors,
 * with the crafts they hold and the hours they are available each week. Neither is
 * deleted: retiring one keeps it on the work orders and history that name it.
 */
export const CRAFT_LIMIT = 50;
/** One page holds every technician, so the workspace can list them all at once. */
export const TECHNICIAN_LIMIT = 100;

export type Craft = {
  id: string;
  name: string;
  active: boolean;
  /** Active technicians who hold the craft. */
  technicians: number;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export type Technician = {
  id: string;
  kind: 'member' | 'contractor';
  /** The workspace member's user ID (the owner's own included); null for a contractor. */
  memberId: string | null;
  /** The member's account name or the contractor's name. Email addresses are never shown. */
  name: string;
  crafts: string[];
  weeklyHours: number;
  active: boolean;
  /** Open and in-progress work orders assigned to the technician. */
  openOrders: number;
  /** The estimated hours of those orders, where given. */
  openEstimatedHours: number;
  version: number;
  createdAt: string;
  updatedAt: string;
};

const byName = (a: string, b: string) =>
  a.localeCompare(b, 'en', { sensitivity: 'base' });

const SELECT_CRAFT =
  'SELECT c.*, (SELECT count(*) FROM technician_crafts tc JOIN technicians t ON t.id = tc.technician_id AND t.user_id = tc.user_id WHERE tc.user_id = c.user_id AND tc.craft_id = c.id AND t.active = 1) AS technician_count FROM crafts c';
function craft(row: Record<string, unknown>): Craft {
  return {
    id: String(row.id),
    name: String(row.name),
    active: Number(row.active) === 1,
    technicians: Number(row.technician_count),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

const OPEN_ASSIGNED =
  "FROM work_orders w WHERE w.user_id = t.user_id AND w.assignee_id = t.id AND w.status IN ('open','in_progress')";
const SELECT_TECHNICIAN = `SELECT t.*, coalesce(t.name, u.name) AS display_name,
  (SELECT json_group_array(c.name) FROM technician_crafts tc JOIN crafts c ON c.id = tc.craft_id AND c.user_id = tc.user_id WHERE tc.technician_id = t.id AND tc.user_id = t.user_id) AS crafts_json,
  (SELECT count(*) ${OPEN_ASSIGNED}) AS open_orders,
  (SELECT coalesce(sum(w.estimated_hours), 0) ${OPEN_ASSIGNED}) AS open_hours
  FROM technicians t LEFT JOIN users u ON u.id = t.member_id`;
function technician(row: Record<string, unknown>): Technician {
  return {
    id: String(row.id),
    kind: row.member_id === null ? 'contractor' : 'member',
    memberId: row.member_id === null ? null : String(row.member_id),
    name: String(row.display_name),
    crafts: (JSON.parse(String(row.crafts_json)) as string[]).sort(byName),
    weeklyHours: Number(row.weekly_hours),
    active: Number(row.active) === 1,
    openOrders: Number(row.open_orders),
    openEstimatedHours: Number(row.open_hours),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function listCrafts(db: DatabaseSync, userId: string) {
  return {
    items: db
      .prepare(SELECT_CRAFT + ' WHERE c.user_id = ? ORDER BY c.name, c.id')
      .all(userId)
      .map(craft),
  };
}

export function getCraft(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare(SELECT_CRAFT + ' WHERE c.id = ? AND c.user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return craft(row);
}

/**
 * The craft a name refers to, ignoring case. Only crafts in `held` (already recorded where
 * the name is being set) may be retired: a retired craft stays where it was used.
 */
export function craftId(
  db: DatabaseSync,
  userId: string,
  name: string,
  held: ReadonlySet<string> = new Set()
) {
  const row = db
    .prepare('SELECT id, active FROM crafts WHERE user_id = ? AND name = ?')
    .get(userId, name);
  if (!row || (Number(row.active) !== 1 && !held.has(String(row.id))))
    throw new ApiError(
      400,
      'UNKNOWN_CRAFT',
      `${name} is not an active craft in this workspace.`
    );
  return String(row.id);
}

/**
 * The craft a write leaves on a record that stores `current`: undefined keeps it, null
 * clears it, and a name must be an active craft unless it is the one already there.
 */
export function nextCraftId(
  db: DatabaseSync,
  userId: string,
  name: string | null | undefined,
  current: string | null
) {
  if (name === undefined) return current;
  if (name === null) return null;
  return craftId(db, userId, name, new Set(current === null ? [] : [current]));
}

function assertCraftNameFree(
  db: DatabaseSync,
  userId: string,
  name: string,
  except: string | null = null
) {
  const row = db
    .prepare('SELECT id FROM crafts WHERE user_id = ? AND name = ?')
    .get(userId, name);
  if (row && String(row.id) !== except)
    throw new ApiError(409, 'CRAFT_EXISTS', `${name} is already a craft.`);
}

export function createCraft(
  db: DatabaseSync,
  userId: string,
  input: z.infer<typeof craftCreateSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    assertCraftNameFree(db, userId, input.name);
    const count = Number(
      db
        .prepare('SELECT count(*) AS total FROM crafts WHERE user_id = ?')
        .get(userId)!.total
    );
    if (count >= CRAFT_LIMIT)
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        `A workspace can define at most ${CRAFT_LIMIT} crafts.`
      );
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO crafts (id, user_id, name, active, version, created_at, updated_at) VALUES (?, ?, ?, 1, 1, ?, ?)'
    ).run(id, userId, input.name, stamp, stamp);
    audit(db, userId, 'craft.created', id, { name: input.name }, now);
    return getCraft(db, userId, id);
  });
}

/** Rename or retire a craft. Renames follow every work order and technician that holds it. */
export function patchCraft(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof craftPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getCraft(db, userId, id);
    if (old.version !== input.version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This craft changed. Reload before editing.'
      );
    if (input.name !== undefined)
      assertCraftNameFree(db, userId, input.name, id);
    const name = input.name ?? old.name;
    const active = input.active ?? old.active;
    db.prepare(
      'UPDATE crafts SET name = ?, active = ?, version = version + 1, updated_at = ? WHERE id = ? AND user_id = ?'
    ).run(name, active ? 1 : 0, new Date(now).toISOString(), id, userId);
    audit(
      db,
      userId,
      'craft.updated',
      id,
      { name, active, version: old.version + 1 },
      now
    );
    return getCraft(db, userId, id);
  });
}

export function getTechnician(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare(SELECT_TECHNICIAN + ' WHERE t.id = ? AND t.user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return technician(row);
}

export function listTechnicians(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof technicianFiltersSchema>
) {
  const where = ['t.user_id = ?'];
  const args: SQLInputValue[] = [userId];
  if (filters.active) {
    where.push('t.active = ?');
    args.push(filters.active === 'true' ? 1 : 0);
  }
  if (filters.craft) {
    where.push(
      'EXISTS (SELECT 1 FROM technician_crafts tc JOIN crafts c ON c.id = tc.craft_id AND c.user_id = tc.user_id WHERE tc.technician_id = t.id AND tc.user_id = t.user_id AND c.name = ?)'
    );
    args.push(filters.craft);
  }
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        `${SELECT_TECHNICIAN} WHERE ${clause} ORDER BY display_name COLLATE NOCASE, t.id LIMIT ? OFFSET ?`
      )
      .all(...args, filters.limit, filters.offset)
      .map(technician),
    total: Number(
      db
        .prepare(`SELECT count(*) AS total FROM technicians t WHERE ${clause}`)
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}

/**
 * Everyone who can be linked as a technician: the owner and current members, by name.
 * Email addresses are never included.
 */
export function workspacePeople(db: DatabaseSync, userId: string) {
  return db
    .prepare(
      'SELECT id, name FROM users WHERE id = ? UNION ALL SELECT u.id, u.name FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY 2 COLLATE NOCASE, 1'
    )
    .all(userId, userId)
    .map((row) => ({ userId: String(row.id), name: String(row.name) }));
}

/** The technician record of a workspace member (or of the owner), if they have one. */
export function memberTechnician(
  db: DatabaseSync,
  userId: string,
  memberId: string
) {
  const row = db
    .prepare(SELECT_TECHNICIAN + ' WHERE t.user_id = ? AND t.member_id = ?')
    .get(userId, memberId);
  return row ? technician(row) : null;
}

/** Every technician of the account, oldest first; bounded by the technician limit. */
export function allTechnicians(db: DatabaseSync, userId: string) {
  return db
    .prepare(
      SELECT_TECHNICIAN + ' WHERE t.user_id = ? ORDER BY t.created_at, t.id'
    )
    .all(userId)
    .map(technician);
}

/** A technician who can be given new work: one of the workspace's, and active. */
export function activeTechnician(db: DatabaseSync, userId: string, id: string) {
  const found = getTechnician(db, userId, id);
  if (!found.active)
    throw new ApiError(
      409,
      'TECHNICIAN_INACTIVE',
      `${found.name} is inactive. Assign an active technician.`
    );
  return found;
}

/** Work that names a craft goes to someone who holds it. */
export function assertHoldsCraft(
  db: DatabaseSync,
  userId: string,
  technicianId: string,
  craft: string
) {
  if (
    db
      .prepare(
        'SELECT 1 FROM technician_crafts WHERE user_id = ? AND technician_id = ? AND craft_id = ?'
      )
      .get(userId, technicianId, craft)
  )
    return;
  const names = db
    .prepare(
      'SELECT coalesce(t.name, u.name) AS technician, c.name AS craft FROM technicians t LEFT JOIN users u ON u.id = t.member_id JOIN crafts c ON c.user_id = t.user_id AND c.id = ? WHERE t.id = ? AND t.user_id = ?'
    )
    .get(craft, technicianId, userId)!;
  throw new ApiError(
    409,
    'CRAFT_MISMATCH',
    `${String(names.technician)} does not hold the ${String(names.craft)} craft.`
  );
}

/** The workspace owner, or someone who is a member of the workspace now. */
function inWorkspace(db: DatabaseSync, userId: string, personId: string) {
  return (
    personId === userId ||
    db
      .prepare(
        'SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
      )
      .get(userId, personId) !== undefined
  );
}

function assertContractorNameFree(
  db: DatabaseSync,
  userId: string,
  name: string,
  except: string | null = null
) {
  const row = db
    .prepare(
      'SELECT id FROM technicians WHERE user_id = ? AND member_id IS NULL AND name = ?'
    )
    .get(userId, name);
  if (row && String(row.id) !== except)
    throw new ApiError(
      409,
      'TECHNICIAN_EXISTS',
      `A contractor named ${name} already exists.`
    );
}

function replaceCrafts(
  db: DatabaseSync,
  userId: string,
  technicianId: string,
  craftIds: string[]
) {
  db.prepare(
    'DELETE FROM technician_crafts WHERE technician_id = ? AND user_id = ?'
  ).run(technicianId, userId);
  const insert = db.prepare(
    'INSERT INTO technician_crafts (user_id, technician_id, craft_id) VALUES (?, ?, ?)'
  );
  for (const id of craftIds) insert.run(userId, technicianId, id);
}

/**
 * Add a technician: a member of the workspace (or its owner), at most once, or a contractor
 * with a name no other contractor of the workspace has.
 */
export function createTechnician(
  db: DatabaseSync,
  userId: string,
  input: z.infer<typeof technicianSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const memberId = input.memberId ?? null;
    if (memberId !== null) {
      // Someone outside the workspace is as unknown here as a user who does not exist.
      if (!inWorkspace(db, userId, memberId)) throw notFound();
      if (
        db
          .prepare(
            'SELECT 1 FROM technicians WHERE user_id = ? AND member_id = ?'
          )
          .get(userId, memberId)
      )
        throw new ApiError(
          409,
          'TECHNICIAN_EXISTS',
          'This member is already a technician.'
        );
    } else assertContractorNameFree(db, userId, input.name!);
    const crafts = input.crafts.map((name) => craftId(db, userId, name));
    const count = Number(
      db
        .prepare('SELECT count(*) AS total FROM technicians WHERE user_id = ?')
        .get(userId)!.total
    );
    if (count >= TECHNICIAN_LIMIT)
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        `A workspace can have at most ${TECHNICIAN_LIMIT} technicians.`
      );
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO technicians (id, user_id, member_id, name, weekly_hours, active, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)'
    ).run(
      id,
      userId,
      memberId,
      memberId === null ? input.name! : null,
      input.weeklyHours,
      stamp,
      stamp
    );
    replaceCrafts(db, userId, id, crafts);
    // A contractor's name is personal data, so the log records only the kind.
    audit(
      db,
      userId,
      'technician.created',
      id,
      { kind: memberId === null ? 'contractor' : 'member', memberId },
      now
    );
    return getTechnician(db, userId, id);
  });
}

export function patchTechnician(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof technicianPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getTechnician(db, userId, id);
    if (old.version !== input.version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This technician changed. Reload before editing.'
      );
    if (input.name !== undefined) {
      if (old.memberId !== null)
        throw new ApiError(
          400,
          'MEMBER_NAME',
          'A member technician is shown under their account name.'
        );
      assertContractorNameFree(db, userId, input.name, id);
    }
    if (
      input.active === true &&
      !old.active &&
      old.memberId !== null &&
      !inWorkspace(db, userId, old.memberId)
    )
      throw new ApiError(
        409,
        'NOT_A_MEMBER',
        `${old.name} is no longer a member of this workspace.`
      );
    if (input.crafts !== undefined) {
      const held = new Set(
        db
          .prepare(
            'SELECT craft_id FROM technician_crafts WHERE technician_id = ? AND user_id = ?'
          )
          .all(id, userId)
          .map((row) => String(row.craft_id))
      );
      replaceCrafts(
        db,
        userId,
        id,
        input.crafts.map((name) => craftId(db, userId, name, held))
      );
    }
    const active = input.active ?? old.active;
    db.prepare(
      'UPDATE technicians SET name = ?, weekly_hours = ?, active = ?, version = version + 1, updated_at = ? WHERE id = ? AND user_id = ?'
    ).run(
      old.memberId === null ? (input.name ?? old.name) : null,
      input.weeklyHours ?? old.weeklyHours,
      active ? 1 : 0,
      new Date(now).toISOString(),
      id,
      userId
    );
    audit(
      db,
      userId,
      'technician.updated',
      id,
      { version: old.version + 1, active },
      now
    );
    return getTechnician(db, userId, id);
  });
}

/**
 * A member who leaves or is removed can no longer do the workspace's work, so their
 * technician record is retired inside the caller's transaction and nobody new is assigned
 * to them. Orders already assigned keep them until a planner moves the work.
 */
export function retireMemberTechnician(
  db: DatabaseSync,
  userId: string,
  memberId: string,
  now: number
) {
  const row = db
    .prepare(
      'SELECT id, version FROM technicians WHERE user_id = ? AND member_id = ? AND active = 1'
    )
    .get(userId, memberId);
  if (!row) return;
  db.prepare(
    'UPDATE technicians SET active = 0, version = version + 1, updated_at = ? WHERE id = ? AND user_id = ?'
  ).run(new Date(now).toISOString(), String(row.id), userId);
  audit(
    db,
    userId,
    'technician.updated',
    String(row.id),
    { version: Number(row.version) + 1, active: false, memberLeft: true },
    now
  );
}

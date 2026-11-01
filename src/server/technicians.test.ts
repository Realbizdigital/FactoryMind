// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { transaction } from './database';
import { removeMember } from './teams';
import {
  CRAFT_LIMIT,
  TECHNICIAN_LIMIT,
  allTechnicians,
  createCraft,
  createTechnician,
  getCraft,
  getTechnician,
  listCrafts,
  listTechnicians,
  patchCraft,
  patchTechnician,
} from './operations';
import { technicianFiltersSchema, technicianSchema } from './contracts';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});

const alice = () => fixture.alice.id;
const craft = (name: string, owner = alice()) =>
  createCraft(fixture.db, owner, { name }, fixture.now());
const technician = (input: Record<string, unknown>, owner = alice()) =>
  createTechnician(
    fixture.db,
    owner,
    technicianSchema.parse(input),
    fixture.now()
  );
const list = (filters: Record<string, unknown> = {}, owner = alice()) =>
  listTechnicians(fixture.db, owner, technicianFiltersSchema.parse(filters));
/** Make `user` a member of Alice's workspace. */
function join(user: { id: string }, role = 'technician') {
  const stamp = new Date(fixture.now()).toISOString();
  fixture.db
    .prepare(
      'INSERT INTO workspace_members (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    )
    .run(alice(), user.id, role, stamp, stamp);
}
const events = (event: string) =>
  fixture.db
    .prepare(
      'SELECT resource_id, metadata_json FROM audit_events WHERE user_id = ? AND event = ? ORDER BY seq'
    )
    .all(alice(), event)
    .map((row) => ({
      resourceId: row.resource_id,
      metadata: JSON.parse(String(row.metadata_json)),
    }));
const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { code: string }).code;
  }
  throw new Error('Expected the operation to be refused.');
};

describe('crafts', () => {
  it('keeps a catalogue of uniquely named crafts, sorted by name', () => {
    const mechanical = craft('Mechanical');
    craft('electrical');
    craft('Instrumentation');
    expect(mechanical).toMatchObject({
      name: 'Mechanical',
      active: true,
      technicians: 0,
      version: 1,
      createdAt: new Date(fixture.now()).toISOString(),
    });
    expect(listCrafts(fixture.db, alice()).items.map((c) => c.name)).toEqual([
      'electrical',
      'Instrumentation',
      'Mechanical',
    ]);
    expect(code(() => craft('MECHANICAL'))).toBe('CRAFT_EXISTS');
    expect(events('craft.created').map((e) => e.metadata)).toEqual([
      { name: 'Mechanical' },
      { name: 'electrical' },
      { name: 'Instrumentation' },
    ]);
    // Another workspace has a catalogue of its own.
    expect(craft('Mechanical', fixture.bob.id).name).toBe('Mechanical');
    expect(
      code(() => getCraft(fixture.db, fixture.bob.id, mechanical.id))
    ).toBe('NOT_FOUND');
  });

  it('renames and retires crafts with version checks', () => {
    const mechanical = craft('Mechanical');
    craft('Electrical');
    const renamed = patchCraft(
      fixture.db,
      alice(),
      mechanical.id,
      { name: 'Mechanical fitter', version: 1 },
      fixture.now()
    );
    expect(renamed).toMatchObject({ name: 'Mechanical fitter', version: 2 });
    expect(
      code(() =>
        patchCraft(fixture.db, alice(), mechanical.id, {
          active: false,
          version: 1,
        })
      )
    ).toBe('VERSION_CONFLICT');
    expect(
      code(() =>
        patchCraft(fixture.db, alice(), mechanical.id, {
          name: 'electrical',
          version: 2,
        })
      )
    ).toBe('CRAFT_EXISTS');
    // Changing only the case of its own name is not a clash.
    expect(
      patchCraft(fixture.db, alice(), mechanical.id, {
        name: 'MECHANICAL FITTER',
        active: false,
        version: 2,
      })
    ).toMatchObject({ name: 'MECHANICAL FITTER', active: false, version: 3 });
    expect(events('craft.updated').map((e) => e.metadata)).toEqual([
      { name: 'Mechanical fitter', active: true, version: 2 },
      { name: 'MECHANICAL FITTER', active: false, version: 3 },
    ]);
    expect(
      code(() =>
        patchCraft(fixture.db, fixture.bob.id, mechanical.id, {
          active: true,
          version: 3,
        })
      )
    ).toBe('NOT_FOUND');
  });

  it('bounds the catalogue per workspace', () => {
    for (let index = 0; index < CRAFT_LIMIT; index += 1)
      craft('Craft ' + index);
    expect(code(() => craft('One more'))).toBe('STORAGE_LIMIT');
    expect(craft('One more', fixture.bob.id).name).toBe('One more');
  });
});

describe('technicians', () => {
  it('links members, the owner included, and names contractors', async () => {
    craft('Mechanical');
    craft('Electrical');
    const carol = await fixture.seed('carol@example.test');
    join(carol);
    const owner = technician({ memberId: alice(), crafts: ['electrical'] });
    const member = technician({
      memberId: carol.id,
      crafts: ['Mechanical', 'Electrical'],
      weeklyHours: 32.5,
    });
    const contractor = technician({
      name: 'Hydra Services',
      crafts: [],
      weeklyHours: 0,
    });
    expect(owner).toMatchObject({
      kind: 'member',
      memberId: alice(),
      name: 'alice',
      crafts: ['Electrical'],
      weeklyHours: 40,
      active: true,
      version: 1,
    });
    expect(member).toMatchObject({
      memberId: carol.id,
      name: 'carol',
      crafts: ['Electrical', 'Mechanical'],
      weeklyHours: 32.5,
    });
    expect(contractor).toMatchObject({
      kind: 'contractor',
      memberId: null,
      name: 'Hydra Services',
      crafts: [],
      weeklyHours: 0,
    });
    expect(JSON.stringify(member)).not.toContain('@example.test');
    // Members follow their account name.
    fixture.db
      .prepare('UPDATE users SET name = ? WHERE id = ?')
      .run('Carol Diaz', carol.id);
    expect(getTechnician(fixture.db, alice(), member.id).name).toBe(
      'Carol Diaz'
    );
    expect(events('technician.created').map((e) => e.metadata)).toEqual([
      { kind: 'member', memberId: alice() },
      { kind: 'member', memberId: carol.id },
      { kind: 'contractor', memberId: null },
    ]);
    expect(
      listCrafts(fixture.db, alice()).items.map((c) => [c.name, c.technicians])
    ).toEqual([
      ['Electrical', 2],
      ['Mechanical', 1],
    ]);
  });

  it('refuses people outside the workspace, duplicates and unknown crafts', async () => {
    craft('Mechanical');
    const retired = craft('Rigging');
    patchCraft(fixture.db, alice(), retired.id, { active: false, version: 1 });
    const carol = await fixture.seed('carol@example.test');
    // Bob owns another workspace and Carol has not joined Alice's.
    expect(code(() => technician({ memberId: fixture.bob.id }))).toBe(
      'NOT_FOUND'
    );
    expect(code(() => technician({ memberId: carol.id }))).toBe('NOT_FOUND');
    expect(code(() => technician({ memberId: randomUUID() }))).toBe(
      'NOT_FOUND'
    );
    technician({ memberId: alice() });
    expect(code(() => technician({ memberId: alice() }))).toBe(
      'TECHNICIAN_EXISTS'
    );
    technician({ name: 'Hydra Services' });
    expect(code(() => technician({ name: 'HYDRA services' }))).toBe(
      'TECHNICIAN_EXISTS'
    );
    expect(
      code(() => technician({ name: 'Volt Ltd', crafts: ['Welding'] }))
    ).toBe('UNKNOWN_CRAFT');
    expect(
      code(() => technician({ name: 'Volt Ltd', crafts: ['Rigging'] }))
    ).toBe('UNKNOWN_CRAFT');
    // Bob's catalogue is not Alice's.
    craft('Welding', fixture.bob.id);
    expect(
      code(() => technician({ name: 'Volt Ltd', crafts: ['Welding'] }))
    ).toBe('UNKNOWN_CRAFT');
    expect(list().total).toBe(2);
    expect(list({}, fixture.bob.id).total).toBe(0);
  });

  it('edits crafts, hours and contractor names, keeping retired crafts already held', () => {
    craft('Mechanical');
    const rigging = craft('Rigging');
    craft('Welding');
    const hydra = technician({
      name: 'Hydra Services',
      crafts: ['Rigging', 'Mechanical'],
    });
    technician({ name: 'Volt Ltd' });
    patchCraft(fixture.db, alice(), rigging.id, { active: false, version: 1 });
    const edited = patchTechnician(
      fixture.db,
      alice(),
      hydra.id,
      {
        name: 'Hydra Hydraulics',
        crafts: ['rigging', 'Welding'],
        weeklyHours: 20,
        version: 1,
      },
      fixture.now()
    );
    expect(edited).toMatchObject({
      name: 'Hydra Hydraulics',
      crafts: ['Rigging', 'Welding'],
      weeklyHours: 20,
      version: 2,
    });
    // A retired craft cannot be given to anyone new.
    const volt = list().items.find((item) => item.name === 'Volt Ltd')!;
    expect(
      code(() =>
        patchTechnician(fixture.db, alice(), volt.id, {
          crafts: ['Rigging'],
          version: 1,
        })
      )
    ).toBe('UNKNOWN_CRAFT');
    expect(
      code(() =>
        patchTechnician(fixture.db, alice(), volt.id, {
          name: 'hydra hydraulics',
          version: 1,
        })
      )
    ).toBe('TECHNICIAN_EXISTS');
    expect(
      code(() =>
        patchTechnician(fixture.db, alice(), hydra.id, {
          weeklyHours: 10,
          version: 1,
        })
      )
    ).toBe('VERSION_CONFLICT');
    expect(
      patchTechnician(fixture.db, alice(), hydra.id, {
        crafts: [],
        active: false,
        version: 2,
      })
    ).toMatchObject({ crafts: [], active: false, version: 3 });
    expect(events('technician.updated').map((e) => e.metadata)).toEqual([
      { version: 2, active: true },
      { version: 3, active: false },
    ]);
    expect(
      code(() =>
        patchTechnician(fixture.db, fixture.bob.id, hydra.id, {
          active: true,
          version: 3,
        })
      )
    ).toBe('NOT_FOUND');
  });

  it('keeps member technicians under their account name', () => {
    const own = technician({ memberId: alice() });
    expect(
      code(() =>
        patchTechnician(fixture.db, alice(), own.id, {
          name: 'Someone else',
          version: 1,
        })
      )
    ).toBe('MEMBER_NAME');
    expect(
      patchTechnician(fixture.db, alice(), own.id, {
        weeklyHours: 8,
        version: 1,
      })
    ).toMatchObject({ name: 'alice', weeklyHours: 8 });
  });

  it('lists by name with active and craft filters', async () => {
    craft('Mechanical');
    craft('Electrical');
    const carol = await fixture.seed('carol@example.test');
    join(carol, 'viewer');
    const zed = technician({ name: 'Zed Contracting', crafts: ['Mechanical'] });
    fixture.advance(1000);
    technician({ memberId: carol.id, crafts: ['Electrical'] });
    fixture.advance(1000);
    technician({ name: 'anders', crafts: ['Mechanical', 'Electrical'] });
    patchTechnician(fixture.db, alice(), zed.id, { active: false, version: 1 });
    const names = (filters: Record<string, unknown>) =>
      list(filters).items.map((item) => item.name);
    expect(names({})).toEqual(['anders', 'carol', 'Zed Contracting']);
    expect(names({ active: 'true' })).toEqual(['anders', 'carol']);
    expect(names({ active: 'false' })).toEqual(['Zed Contracting']);
    expect(names({ craft: 'mechanical' })).toEqual([
      'anders',
      'Zed Contracting',
    ]);
    expect(names({ craft: 'Plumbing' })).toEqual([]);
    expect(list({ limit: 1, offset: 1 })).toMatchObject({
      total: 3,
      limit: 1,
      offset: 1,
      items: [{ name: 'carol' }],
    });
    expect(allTechnicians(fixture.db, alice()).map((t) => t.name)).toEqual([
      'Zed Contracting',
      'carol',
      'anders',
    ]);
  });

  it('bounds technicians per workspace', () => {
    transaction(fixture.db, () => {
      const stamp = new Date(fixture.now()).toISOString();
      const insert = fixture.db.prepare(
        'INSERT INTO technicians (id, user_id, member_id, name, weekly_hours, active, created_at, updated_at) VALUES (?, ?, NULL, ?, 40, 1, ?, ?)'
      );
      for (let index = 0; index < TECHNICIAN_LIMIT; index += 1)
        insert.run(randomUUID(), alice(), 'Filler ' + index, stamp, stamp);
    });
    expect(code(() => technician({ name: 'One more' }))).toBe('STORAGE_LIMIT');
    expect(technician({ name: 'One more' }, fixture.bob.id).name).toBe(
      'One more'
    );
  });

  it('enforces the technician invariants in the schema itself', () => {
    const insert = (member: string | null, name: string | null, hours = 40) =>
      fixture.db
        .prepare(
          'INSERT INTO technicians (id, user_id, member_id, name, weekly_hours, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)'
        )
        .run(randomUUID(), alice(), member, name, hours, '', '');
    expect(() => insert(alice(), 'Both')).toThrow(/CHECK/);
    expect(() => insert(null, null)).toThrow(/CHECK/);
    expect(() => insert(null, 'Too many hours', 169)).toThrow(/CHECK/);
    insert(alice(), null);
    expect(() => insert(alice(), null)).toThrow(/UNIQUE/);
    insert(null, 'Hydra');
    expect(() => insert(null, 'HYDRA')).toThrow(/UNIQUE/);
  });
});

describe('members leaving the workspace', () => {
  it('retires their technician record and refuses to reactivate it', async () => {
    const carol = await fixture.seed('carol@example.test');
    join(carol);
    const own = technician({ memberId: alice() });
    const member = technician({ memberId: carol.id });
    removeMember(fixture.db, alice(), 'owner', carol.id, fixture.now());
    expect(getTechnician(fixture.db, alice(), member.id)).toMatchObject({
      active: false,
      version: 2,
    });
    expect(getTechnician(fixture.db, alice(), own.id).active).toBe(true);
    expect(events('technician.updated')).toEqual([
      {
        resourceId: member.id,
        metadata: { version: 2, active: false, memberLeft: true },
      },
    ]);
    expect(
      code(() =>
        patchTechnician(fixture.db, alice(), member.id, {
          active: true,
          version: 2,
        })
      )
    ).toBe('NOT_A_MEMBER');
    // Back in the workspace, a planner can reactivate them.
    join(carol);
    expect(
      patchTechnician(fixture.db, alice(), member.id, {
        active: true,
        version: 2,
      }).active
    ).toBe(true);
    // Leaving a workspace without a technician record changes nothing else.
    const dave = await fixture.seed('dave@example.test');
    join(dave);
    removeMember(fixture.db, alice(), 'self', dave.id, fixture.now());
    expect(events('technician.updated')).toHaveLength(2);
  });
});

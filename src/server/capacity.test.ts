// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  capacity,
  cells,
  data,
  fixture,
  order,
  refused,
  type Row,
  send,
  setupCapacityFixture,
  workshop,
} from './capacity.fixtures';

setupCapacityFixture();

describe('capacity by week', () => {
  it('sets each craft, technician and the crew against the work scheduled each week', async () => {
    const { ana, ben, volt, omar } = await workshop();
    await order({
      craft: 'Mechanical',
      estimatedHours: 30,
      scheduledWeek: '2026-W44',
      assigneeId: ana.id,
    });
    await order({
      craft: 'Mechanical',
      estimatedHours: 30,
      scheduledWeek: '2026-W44',
    });
    const started = await order({
      craft: 'Mechanical',
      estimatedHours: 2,
      scheduledWeek: '2026-W44',
      assigneeId: ben.id,
    });
    await data(
      send(
        '/work-orders/' + started.id,
        { status: 'in_progress', version: 1 },
        'PATCH'
      )
    );
    const done = await order({
      craft: 'Mechanical',
      estimatedHours: 10,
      scheduledWeek: '2026-W44',
    });
    await data(
      send(
        '/work-orders/' + done.id,
        { status: 'cancelled', version: 1 },
        'PATCH'
      )
    );
    await order({
      craft: 'Electrical',
      estimatedHours: 10,
      scheduledWeek: '2026-W45',
      assigneeId: volt.id,
    });
    await order({ estimatedHours: 5, scheduledWeek: '2026-W45' });
    await order({ craft: 'Mechanical', estimatedHours: 8 });
    await order({ craft: 'Electrical' });
    await order({
      craft: 'Mechanical',
      estimatedHours: 4,
      scheduledWeek: '2026-W43',
    });
    await order({
      craft: 'Mechanical',
      estimatedHours: 6,
      scheduledWeek: '2026-W50',
    });
    await order({
      craft: 'Mechanical',
      estimatedHours: 3,
      scheduledWeek: '2026-W46',
      assigneeId: omar.id,
    });
    await data(
      send('/technicians/' + omar.id, { active: false, version: 1 }, 'PATCH')
    );

    const report = await capacity();
    expect(report.weeks).toEqual([
      { week: '2026-W44', startsOn: '2026-10-26' },
      { week: '2026-W45', startsOn: '2026-11-02' },
      { week: '2026-W46', startsOn: '2026-11-09' },
      { week: '2026-W47', startsOn: '2026-11-16' },
    ]);
    expect(cells({ load: report.totals })).toEqual([
      [90, 62, 3, false],
      [90, 15, 2, false],
      [90, 3, 1, false],
      [90, 0, 0, false],
    ]);
    // Rigging is retired and unused, so it has no row; work with no craft comes last.
    expect(
      report.crafts.map((row: Row & { technicians: number }) => [
        row.craft,
        row.technicians,
        cells(row as never),
      ])
    ).toEqual([
      [
        'Electrical',
        2,
        [
          [35, 0, 0, false],
          [35, 10, 1, false],
          [35, 0, 0, false],
          [35, 0, 0, false],
        ],
      ],
      [
        'Mechanical',
        2,
        [
          [55, 62, 3, true],
          [55, 0, 0, false],
          [55, 3, 1, false],
          [55, 0, 0, false],
        ],
      ],
      [
        null,
        3,
        [
          [null, 0, 0, false],
          [null, 5, 1, false],
          [null, 0, 0, false],
          [null, 0, 0, false],
        ],
      ],
    ]);
    expect(
      report.technicians.map(
        (row: Row & { active: boolean; crafts: string[] }) => [
          row.name,
          row.active,
          row.crafts,
          cells(row as never).map((cell) => cell.slice(0, 2)),
        ]
      )
    ).toEqual([
      [
        'Ana',
        true,
        ['Mechanical'],
        [
          [40, 30],
          [40, 0],
          [40, 0],
          [40, 0],
        ],
      ],
      [
        'Ben',
        true,
        ['Electrical', 'Mechanical'],
        [
          [30, 2],
          [30, 0],
          [30, 0],
          [30, 0],
        ],
      ],
      [
        'Omar',
        false,
        ['Mechanical'],
        [
          [0, 0],
          [0, 0],
          [0, 3],
          [0, 0],
        ],
      ],
      [
        'Volt Ltd',
        true,
        ['Electrical'],
        [
          [20, 0],
          [20, 10],
          [20, 0],
          [20, 0],
        ],
      ],
    ]);
    expect(report.backlog).toEqual({
      orders: 3,
      estimatedHours: 12,
      unestimated: 1,
      pastWeek: 1,
      crewWeeks: 0.1,
      crafts: [
        { craft: 'Electrical', orders: 1, estimatedHours: 0, crewWeeks: 0 },
        { craft: 'Mechanical', orders: 2, estimatedHours: 12, crewWeeks: 0.2 },
      ],
    });
    expect(report.later).toEqual({ orders: 1, estimatedHours: 6 });
    expect(
      report.warnings.map((warning: { code: string; week: string | null }) => [
        warning.code,
        warning.week,
      ])
    ).toEqual([
      ['assignee_inactive', null],
      ['unestimated', null],
      ['past_week', null],
      ['craft_overloaded', '2026-W44'],
      ['technician_overloaded', '2026-W46'],
    ]);
    expect(report.warnings[3]).toEqual({
      code: 'craft_overloaded',
      week: '2026-W44',
      craft: 'Mechanical',
      technicianId: null,
      message: '2026-W44: Mechanical has 62 h planned against 55 h available.',
    });
    expect(report.warnings[4]).toMatchObject({
      technicianId: omar.id,
      message: '2026-W46: Omar has 3 h planned against 0 h available.',
    });
  });

  it('flags work no one can do, a crew overload and the crew-weeks of the backlog', async () => {
    await data(send('/crafts', { name: 'Welding' }));
    await order({
      craft: 'Welding',
      estimatedHours: 6,
      scheduledWeek: '2026-W44',
    });
    await order({ estimatedHours: 4 });
    const empty = await capacity('?weeks=1');
    expect(cells({ load: empty.totals })).toEqual([[0, 6, 1, true]]);
    expect(empty.backlog.crewWeeks).toBeNull();
    expect(empty.backlog.crafts).toEqual([
      { craft: null, orders: 1, estimatedHours: 4, crewWeeks: null },
    ]);
    expect(empty.warnings).toEqual([
      {
        code: 'craft_unstaffed',
        week: null,
        craft: 'Welding',
        technicianId: null,
        message:
          '1 open order needs Welding, but no active technician has hours for it.',
      },
      {
        code: 'crew_overloaded',
        week: '2026-W44',
        craft: null,
        technicianId: null,
        message: '2026-W44: 6 h planned against 0 h for the whole crew.',
      },
      {
        code: 'craft_overloaded',
        week: '2026-W44',
        craft: 'Welding',
        technicianId: null,
        message: '2026-W44: Welding has 6 h planned against 0 h available.',
      },
    ]);
    // A technician without crafts adds to the crew but to no craft.
    await data(send('/technicians', { name: 'Helper', weeklyHours: 8 }));
    const staffed = await capacity('?weeks=1');
    expect(cells({ load: staffed.totals })).toEqual([[8, 6, 1, false]]);
    expect(staffed.backlog.crewWeeks).toBe(0.5);
    expect(staffed.crafts[0]).toMatchObject({
      craft: 'Welding',
      technicians: 0,
    });
  });

  it('shares fractional hours without false overloads', async () => {
    for (const name of ['A', 'B', 'C']) await data(send('/crafts', { name }));
    await data(
      send('/technicians', {
        name: 'Tri',
        crafts: ['A', 'B', 'C'],
        weeklyHours: 10,
      })
    );
    for (let index = 0; index < 3; index += 1)
      await order({
        craft: 'A',
        estimatedHours: 10 / 9,
        scheduledWeek: '2026-W44',
      });
    const report = await capacity('?weeks=1');
    expect(cells(report.crafts[0])).toEqual([[3.33, 3.33, 3, false]]);
    expect(report.warnings).toEqual([]);
  });
});

describe('the capacity horizon', () => {
  it('runs 1-12 weeks from the current one, across the new year', async () => {
    const report = await capacity('?weeks=12');
    expect(report.weeks.map((week: { week: string }) => week.week)).toEqual([
      '2026-W44',
      '2026-W45',
      '2026-W46',
      '2026-W47',
      '2026-W48',
      '2026-W49',
      '2026-W50',
      '2026-W51',
      '2026-W52',
      '2026-W53',
      '2027-W01',
      '2027-W02',
    ]);
    for (const query of [
      '?weeks=0',
      '?weeks=13',
      '?weeks=2.5',
      '?weeks=many',
      '?from=2026-W45',
    ])
      await refused(
        send('/planning/capacity' + query),
        400,
        'VALIDATION_ERROR'
      );
  });

  it('moves with the clock: last week becomes backlog', async () => {
    await data(send('/technicians', { name: 'Ana', weeklyHours: 40 }));
    await order({ estimatedHours: 4, scheduledWeek: '2026-W44' });
    fixture.advance(7 * 86400000);
    fixture.db
      .prepare('UPDATE sessions SET expires_ms = ?')
      .run(fixture.now() + 3600000);
    const report = await capacity('?weeks=1');
    expect(report.weeks[0].week).toBe('2026-W45');
    expect(report.backlog).toMatchObject({ orders: 1, pastWeek: 1 });
  });
});

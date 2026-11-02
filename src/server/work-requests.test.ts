// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  DUPLICATE_WINDOW_MS,
  OPEN_WORK_REQUEST_LIMIT,
  WORK_REQUEST_LIMIT,
  WORK_REQUEST_RATE,
} from './operations';
import {
  accept,
  alice,
  bob,
  data,
  decline,
  events,
  fixture,
  insertRequests,
  join,
  machine,
  refused,
  report,
  setupWorkRequestFixture,
  token,
  withToken,
} from './work-requests.fixtures';

setupWorkRequestFixture();

describe('reporting problems', () => {
  it('lets the owner, a viewer and a token with requests:write report, recording who did', async () => {
    const conveyor = await machine();
    const own = await data(
      report({
        assetId: conveyor.id,
        title: 'Belt slipping',
        description: 'Stalls under load.',
        location: 'Packing hall, line 3',
        urgency: 'urgent',
      })
    );
    expect(own).toMatchObject({
      number: 'WR-000001',
      assetId: conveyor.id,
      title: 'Belt slipping',
      description: 'Stalls under load.',
      location: 'Packing hall, line 3',
      urgency: 'urgent',
      status: 'open',
      requestedBy: null,
      requestedByName: 'alice',
      requestedVia: 'session',
      apiTokenId: null,
      workOrderId: null,
      decisionNote: '',
      decidedBy: null,
      decidedByName: null,
      decidedAt: null,
      version: 1,
      createdAt: new Date(fixture.now()).toISOString(),
    });
    await join('viewer');
    const viewer = await data(
      report({ title: 'Guard loose' }, fixture.bob.cookie)
    );
    expect(viewer).toMatchObject({
      number: 'WR-000002',
      assetId: null,
      urgency: 'normal',
      requestedBy: fixture.bob.id,
      requestedByName: 'bob',
      requestedVia: 'session',
    });
    expect(JSON.stringify(viewer)).not.toContain('@example.test');
    const kiosk = await token(['requests:write']);
    const submitted = await data(
      withToken(kiosk.secret)('/work-requests', {
        title: 'Oil on the floor',
        urgency: 'low',
      })
    );
    expect(submitted).toMatchObject({
      number: 'WR-000003',
      requestedBy: null,
      requestedByName: 'alice',
      requestedVia: 'api_token',
      apiTokenId: kiosk.id,
    });
    const created = Object.fromEntries(
      (await events())
        .filter((item) => item.event === 'work_request.created')
        .map((item) => [item.resourceId, [item.metadata, item.actorId]])
    );
    expect(created).toEqual({
      [own.id]: [
        { number: 'WR-000001', urgency: 'urgent', via: 'session' },
        null,
      ],
      [viewer.id]: [
        { number: 'WR-000002', urgency: 'normal', via: 'session' },
        fixture.bob.id,
      ],
      [submitted.id]: [
        { number: 'WR-000003', urgency: 'low', via: 'api_token' },
        null,
      ],
    });
  });

  it('lets technicians report and read requests like work orders', async () => {
    await join('technician');
    const reported = await data(
      report({ title: 'Noisy gearbox' }, fixture.bob.cookie)
    );
    expect(reported.requestedBy).toBe(fixture.bob.id);
    expect((await data(bob()('/work-requests/' + reported.id))).title).toBe(
      'Noisy gearbox'
    );
  });

  it('validates the report and never takes the reporter from the body', async () => {
    const foreign = await machine('Bob press', fixture.bob.cookie);
    await refused(report({ title: '' }), 400, 'VALIDATION_ERROR');
    await refused(report({ title: 'x'.repeat(161) }), 400, 'VALIDATION_ERROR');
    await refused(
      report({ title: 'Leak', description: 'x'.repeat(2001) }),
      400,
      'VALIDATION_ERROR'
    );
    await refused(
      report({ title: 'Leak', location: 'x'.repeat(151) }),
      400,
      'VALIDATION_ERROR'
    );
    await refused(report({ title: 'Leak', urgency: 'critical' }), 400);
    for (const field of ['requestedBy', 'requestedVia', 'status', 'userId'])
      await refused(
        report({ title: 'Leak', [field]: fixture.bob.id }),
        400,
        'VALIDATION_ERROR'
      );
    await refused(report({ title: 'Leak', assetId: foreign.id }), 404);
    expect((await data(alice()('/work-requests'))).total).toBe(0);
  });

  it('answers a duplicate open report for the same asset with the existing request', async () => {
    const conveyor = await machine();
    const press = await machine('Press 4');
    const first = await data(
      report({ assetId: conveyor.id, title: 'Belt slipping' })
    );
    const error = await refused(
      report({ assetId: conveyor.id, title: '  BELT   slipping! ' }),
      409,
      'DUPLICATE_REQUEST'
    );
    expect(error.existingId).toBe(first.id);
    expect(error.message).toContain('WR-000001');
    // Another asset, or no asset, is another problem.
    await data(report({ assetId: press.id, title: 'Belt slipping' }));
    const loose = await data(report({ title: 'Belt slipping' }));
    expect(
      (await refused(report({ title: 'belt-slipping' }), 409)).existingId
    ).toBe(loose.id);
    // Once the open request is a day old, or decided, a new report is accepted.
    fixture.db
      .prepare('UPDATE work_requests SET created_at = ? WHERE id = ?')
      .run(
        new Date(fixture.now() - DUPLICATE_WINDOW_MS - 1).toISOString(),
        first.id
      );
    const again = await data(
      report({ assetId: conveyor.id, title: 'Belt slipping' })
    );
    await data(decline(again, 'Same as WR-000001'));
    await data(report({ assetId: conveyor.id, title: 'Belt slipping' }));
    // Another account's open requests never count.
    const bobConveyor = await machine('Conveyor', fixture.bob.cookie);
    await data(
      report(
        { assetId: bobConveyor.id, title: 'Belt slipping' },
        fixture.bob.cookie
      )
    );
  });

  it('names the existing request only to callers who may read requests', async () => {
    const press = await machine('Press 4');
    const first = await data(
      report({
        assetId: press.id,
        title: 'Hydraulic leak',
        description: 'Under the ram',
      })
    );
    const kiosk = withToken((await token(['requests:write'])).secret);
    const duplicate = { assetId: press.id, title: 'HYDRAULIC  leak!' };
    const hidden = await refused(
      kiosk('/work-requests', duplicate),
      409,
      'DUPLICATE_REQUEST'
    );
    expect(hidden).toEqual({
      code: 'DUPLICATE_REQUEST',
      message: 'This problem is already reported and waiting for triage.',
    });
    // A reporting token cannot read requests any other way either.
    await refused(kiosk('/work-requests/' + first.id), 403);
    const reader = withToken(
      (await token(['requests:write', 'work-orders:read'])).secret
    );
    expect(
      (await refused(reader('/work-requests', duplicate), 409)).existingId
    ).toBe(first.id);
    // Every workspace role reads requests, so members are told which one it is.
    await join('viewer');
    const shown = await refused(
      report(duplicate, fixture.bob.cookie),
      409,
      'DUPLICATE_REQUEST'
    );
    expect(shown).toMatchObject({ existingId: first.id });
    expect(shown.message).toContain('WR-000001');
  });
});

describe('work request limits', () => {
  it('bounds open and total requests per account', async () => {
    insertRequests(OPEN_WORK_REQUEST_LIMIT, 1, 'open');
    await refused(report({ title: 'One more' }), 409, 'OPEN_REQUEST_LIMIT');
    fixture.db
      .prepare(
        "UPDATE work_requests SET status = 'declined', decision_note = 'Filler', decided_at = created_at WHERE user_id = ?"
      )
      .run(fixture.alice.id);
    expect((await data(report({ title: 'One more' }))).number).toBe(
      'WR-' + String(OPEN_WORK_REQUEST_LIMIT + 1).padStart(6, '0')
    );
    insertRequests(
      WORK_REQUEST_LIMIT - OPEN_WORK_REQUEST_LIMIT - 1,
      OPEN_WORK_REQUEST_LIMIT + 2,
      'declined'
    );
    await refused(report({ title: 'Too many' }), 409, 'STORAGE_LIMIT');
  });

  it('limits how often one person or token reports, counting refused reports', async () => {
    await join('viewer');
    for (let index = 0; index < WORK_REQUEST_RATE.maximum - 1; index += 1)
      await data(report({ title: 'Fault ' + index }, fixture.bob.cookie));
    await refused(
      report({ title: 'Fault 0' }, fixture.bob.cookie),
      409,
      'DUPLICATE_REQUEST'
    );
    const limited = await report({ title: 'Fault 99' }, fixture.bob.cookie);
    await refused(limited, 429, 'RATE_LIMITED');
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    // The owner, and each token, has a budget of its own.
    await data(report({ title: 'Owner report' }));
    const kiosk = withToken((await token(['requests:write'])).secret);
    await data(kiosk('/work-requests', { title: 'Kiosk report' }));
    fixture.advance(WORK_REQUEST_RATE.windowMs);
    await data(
      fixture.request('/work-requests', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: { title: 'Fault 99' },
      })
    );
  });

  it('enforces the decision invariants in the schema itself', async () => {
    const request = await data(report({ title: 'Seal weeping' }));
    const set = (sql: string, ...values: string[]) =>
      fixture.db.prepare(sql + ' WHERE id = ?').run(...values, request.id);
    expect(() =>
      set(
        "UPDATE work_requests SET status = 'declined', decided_at = created_at"
      )
    ).toThrow(/CHECK/);
    expect(() => set("UPDATE work_requests SET status = 'accepted'")).toThrow(
      /CHECK/
    );
    expect(() =>
      set('UPDATE work_requests SET decided_by = ?', fixture.alice.id)
    ).toThrow(/CHECK/);
    expect(() =>
      set("UPDATE work_requests SET requested_via = 'cookie'")
    ).toThrow(/CHECK/);
    const order = (await data(accept(request))).workOrder;
    const another = await data(report({ title: 'Seal weeping again' }));
    expect(() =>
      fixture.db
        .prepare(
          "UPDATE work_requests SET status = 'accepted', work_order_id = ?, decided_at = created_at WHERE id = ?"
        )
        .run(order.id, another.id)
    ).toThrow(/UNIQUE/);
  });
});

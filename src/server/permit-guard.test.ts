// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import {
  closePermit,
  configureWebhookDispatch,
  createAsset,
  getOrder,
  getPermit,
  issuePermit,
  patchIsolationProcedure,
  recordIsolationStep,
  type Permit,
  type WorkOrder,
} from './operations';
import { assetSchema, isolationStepSchema, permitSchema } from './contracts';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
let restore: () => void;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  restore = configureWebhookDispatch({ automatic: false });
});
afterEach(() => {
  restore();
  fixture.db.close();
  vi.restoreAllMocks();
});

const alice = () => fixture.alice.id;
const POINTS = [
  {
    energyType: 'electrical',
    location: 'MCC-3, bucket 12',
    method: 'Open the main breaker, fit a personal lock and tag',
    verification: 'Press start at the local station; the press does not move',
  },
  {
    energyType: 'hydraulic',
    location: 'Accumulator valve HV-2',
    method: 'Close the valve and bleed the accumulator to tank',
    verification: 'Gauge PI-2 reads 0 bar',
  },
];
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
async function refused(
  response: Response | Promise<Response>,
  status: number,
  errorCode: string
) {
  const value = await response;
  const body = await value.json();
  expect(value.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(errorCode);
  return body.error.message as string;
}
const call = (path: string, body?: unknown, method = 'POST') =>
  fixture.request(path, body === undefined ? {} : { method, body });
/** An asset, with an isolation procedure unless `points` is empty. */
function asset(name = 'Press 4', points: unknown[] = POINTS) {
  const created = createAsset(
    fixture.db,
    alice(),
    assetSchema.parse({ name, equipmentType: 'Press' }),
    fixture.now()
  );
  if (points.length)
    patchIsolationProcedure(
      fixture.db,
      alice(),
      created.id,
      { points: points as never, version: 0 },
      fixture.now()
    );
  return created;
}
const open = (body: Record<string, unknown>): Promise<WorkOrder> =>
  data(call('/work-orders', { title: 'Replace die', ...body }));
const read = (order: { id: string }) =>
  getOrder(fixture.db, alice(), order.id, fixture.now());
/** PATCH the order at its current version. */
const patch = (order: { id: string }, changes: Record<string, unknown>) =>
  call(
    '/work-orders/' + order.id,
    { ...changes, version: read(order).version },
    'PATCH'
  );
const issue = (order: { id: string }) =>
  issuePermit(
    fixture.db,
    alice(),
    permitSchema.parse({ workOrderId: order.id }),
    fixture.now()
  );
const record = (permit: { id: string }, position: number, step: string) =>
  recordIsolationStep(
    fixture.db,
    alice(),
    permit.id,
    isolationStepSchema.parse({
      position,
      step,
      by: 'Ana Ruiz',
      version: getPermit(fixture.db, alice(), permit.id).version,
    }),
    fixture.now()
  );
/** Apply and verify every point, in order. */
function isolate(permit: Permit) {
  for (const point of permit.isolations) {
    record(permit, point.position, 'applied');
    record(permit, point.position, 'verified');
  }
}
/** Record every point removed, last first. */
function removeAll(permit: Permit) {
  for (const point of [...permit.isolations].reverse())
    record(permit, point.position, 'removed');
}
const close = (permit: { id: string }) =>
  closePermit(
    fixture.db,
    alice(),
    permit.id,
    { version: getPermit(fixture.db, alice(), permit.id).version },
    fixture.now()
  );
/** Open an order on `on`, put it under an isolated permit and start it. */
async function started(on: { id: string }) {
  const order = await open({ assetId: on.id });
  const permit = issue(order);
  isolate(permit);
  await data(patch(order, { status: 'in_progress' }));
  return { order, permit: getPermit(fixture.db, alice(), permit.id) };
}

describe('starting work on an isolated asset', () => {
  it('needs a permit with every point applied and verified', async () => {
    const press = asset();
    const order = await open({ assetId: press.id });
    expect(order.isolation).toEqual({ required: true, permit: null });
    expect(
      await refused(
        patch(order, { status: 'in_progress' }),
        409,
        'PERMIT_REQUIRED'
      )
    ).toBe(
      'Press 4 has an isolation procedure. Issue a permit and record every point applied and verified before starting this work.'
    );
    const permit = issue(order);
    expect(read(order).isolation).toEqual({
      required: true,
      permit: {
        id: permit.id,
        number: 'PTW-000001',
        status: 'issued',
        isolated: false,
        restored: true,
      },
    });
    expect(
      await refused(
        patch(order, { status: 'in_progress' }),
        409,
        'ISOLATION_INCOMPLETE'
      )
    ).toBe(
      '2 of 2 isolation points on PTW-000001 are not applied and verified.'
    );
    record(permit, 1, 'applied');
    record(permit, 1, 'verified');
    record(permit, 2, 'applied');
    expect(
      await refused(
        patch(order, { status: 'in_progress' }),
        409,
        'ISOLATION_INCOMPLETE'
      )
    ).toBe(
      '1 of 2 isolation points on PTW-000001 is not applied and verified.'
    );
    expect(read(order).status).toBe('open');
    record(permit, 2, 'verified');
    const running = await data(patch(order, { status: 'in_progress' }));
    expect(running).toMatchObject({
      status: 'in_progress',
      isolation: {
        required: true,
        permit: { status: 'issued', isolated: true, restored: false },
      },
    });
  });

  it('holds work opened by every path to the same rule', async () => {
    const press = asset();
    const direct = await open({ assetId: press.id, title: 'Direct' });
    const request = await data(
      call('/work-requests', { assetId: press.id, title: 'Ram creeping' })
    );
    const accepted = (
      await data(
        call(`/work-requests/${request.id}/accept`, {
          version: request.version,
        })
      )
    ).workOrder;
    await data(
      call('/maintenance-schedules', {
        assetId: press.id,
        title: 'Inspect guards',
        intervalDays: 30,
        firstDueAt: new Date(fixture.now()).toISOString(),
      })
    );
    const generated = (await data(call('/maintenance-schedules/run', {})))
      .generated[0];
    await data(
      call('/meter-plans', {
        assetId: press.id,
        title: 'Change hydraulic oil',
        metric: 'run_hours',
        interval: 500,
        nextDue: 500,
      })
    );
    await data(
      call('/alert-rules', {
        assetId: press.id,
        name: 'Oil too hot',
        metric: 'oil_celsius',
        operator: 'gt',
        threshold: 70,
        createWorkOrder: true,
      })
    );
    await data(
      call(`/assets/${press.id}/telemetry`, {
        samples: [
          {
            recordedAt: new Date(fixture.now()).toISOString(),
            readings: { run_hours: 501, oil_celsius: 85 },
          },
        ],
      })
    );
    const orders = (await data(call(`/work-orders?assetId=${press.id}`)))
      .items as WorkOrder[];
    const ids = [
      direct.id,
      accepted.id,
      generated.workOrderId,
      orders.find((order) => order.meterPlanId)!.id,
      orders.find((order) => order.title.includes('Oil too hot'))!.id,
    ];
    expect(new Set(ids).size).toBe(5);
    for (const id of ids) {
      expect(read({ id })).toMatchObject({
        status: 'open',
        isolation: { required: true, permit: null },
      });
      await refused(
        patch({ id }, { status: 'in_progress' }),
        409,
        'PERMIT_REQUIRED'
      );
    }
  });

  it('keeps in-progress work from moving onto an isolated asset', async () => {
    const press = asset();
    const bench = asset('Bench grinder', []);
    const drill = asset('Pillar drill', []);
    const order = await open({ assetId: bench.id });
    await data(patch(order, { status: 'in_progress' }));
    await refused(patch(order, { assetId: press.id }), 409, 'PERMIT_REQUIRED');
    expect((await data(patch(order, { assetId: drill.id }))).assetId).toBe(
      drill.id
    );
    // Open work may move there; it then starts under a permit like any other.
    const waiting = await open({ assetId: bench.id, title: 'Waiting' });
    await data(patch(waiting, { assetId: press.id }));
    await refused(
      patch(waiting, { status: 'in_progress' }),
      409,
      'PERMIT_REQUIRED'
    );
    // Starting it while moving it elsewhere is judged on where it ends up.
    expect(
      (await data(patch(waiting, { status: 'in_progress', assetId: drill.id })))
        .status
    ).toBe('in_progress');
  });

  it('leaves work on assets without a procedure as it was', async () => {
    const bench = asset('Bench grinder', []);
    for (const assetId of [bench.id, null]) {
      const order = await open({ assetId });
      expect(order.isolation).toEqual({ required: false, permit: null });
      await data(patch(order, { status: 'in_progress' }));
      expect((await data(patch(order, { status: 'completed' }))).status).toBe(
        'completed'
      );
    }
  });
});

describe('finishing work under a permit', () => {
  it('completes only once every isolation is removed and the permit closed', async () => {
    const press = asset();
    const { order, permit } = await started(press);
    await refused(patch(order, { status: 'completed' }), 409, 'PERMIT_OPEN');
    removeAll(permit);
    expect(read(order).isolation.permit).toMatchObject({
      status: 'issued',
      isolated: false,
      restored: true,
    });
    expect(
      await refused(patch(order, { status: 'completed' }), 409, 'PERMIT_OPEN')
    ).toBe(
      'Record every isolation removed and close PTW-000001 before completing this work.'
    );
    close(permit);
    const done = await data(patch(order, { status: 'completed' }));
    expect(done).toMatchObject({
      status: 'completed',
      isolation: { permit: { status: 'closed', restored: true } },
    });
    // Reopened work is isolated again under a new permit before it restarts.
    await data(patch(order, { status: 'open' }));
    await refused(
      patch(order, { status: 'in_progress' }),
      409,
      'PERMIT_REQUIRED'
    );
    isolate(issue(order));
    expect(
      (await data(patch(order, { status: 'in_progress' }))).isolation
    ).toMatchObject({ permit: { number: 'PTW-000002', isolated: true } });
  });

  it('holds work under a permit in force to its asset', async () => {
    const press = asset();
    const lathe = asset('Lathe 2', []);
    const { order } = await started(press);
    for (const assetId of [lathe.id, null])
      expect(await refused(patch(order, { assetId }), 409, 'PERMIT_OPEN')).toBe(
        'Close PTW-000001 before moving this work to another asset.'
      );
    // An open order with a permit issued but nothing applied is held the same way.
    const next = await open({ assetId: press.id, title: 'Next job' });
    issue(next);
    await refused(patch(next, { assetId: lathe.id }), 409, 'PERMIT_OPEN');
    expect(
      (await data(patch(next, { title: 'Next job, renamed' }))).title
    ).toBe('Next job, renamed');
  });

  it('cancels work under a permit only once every isolation is removed, ending the permit', async () => {
    const press = asset();
    const { order, permit } = await started(press);
    record(permit, 2, 'removed');
    expect(
      await refused(
        patch(order, { status: 'cancelled' }),
        409,
        'ISOLATION_APPLIED'
      )
    ).toBe(
      '1 isolation point is still applied on PTW-000001. Record each one removed before cancelling this work.'
    );
    expect(read(order).status).toBe('in_progress');
    expect(getPermit(fixture.db, alice(), permit.id)).toMatchObject({
      status: 'issued',
      restored: false,
    });
    record(permit, 1, 'removed');
    fixture.advance(60000);
    const cancelled = await data(patch(order, { status: 'cancelled' }));
    expect(cancelled.isolation.permit).toEqual({
      id: permit.id,
      number: 'PTW-000001',
      status: 'cancelled',
      isolated: false,
      restored: true,
    });
    expect(getPermit(fixture.db, alice(), permit.id)).toMatchObject({
      status: 'cancelled',
      closedAt: new Date(fixture.now()).toISOString(),
      closedByName: 'alice',
      isolations: [
        { removed: { by: 'Ana Ruiz' } },
        { removed: { by: 'Ana Ruiz' } },
      ],
    });
    expect(
      fixture.db
        .prepare(
          "SELECT event, resource_id, metadata_json FROM audit_events WHERE user_id = ? AND event IN ('permit.cancelled', 'work_order.updated') ORDER BY seq DESC LIMIT 2"
        )
        .all(alice())
        .map((row) => ({ ...row }))
    ).toEqual([
      {
        event: 'work_order.updated',
        resource_id: order.id,
        metadata_json: JSON.stringify({ version: 3, status: 'cancelled' }),
      },
      {
        event: 'permit.cancelled',
        resource_id: permit.id,
        metadata_json: JSON.stringify({
          number: 'PTW-000001',
          workOrderId: order.id,
        }),
      },
    ]);
    // A cancelled permit is over: reopened work needs a new one.
    await data(patch(order, { status: 'open' }));
    await refused(
      patch(order, { status: 'in_progress' }),
      409,
      'PERMIT_REQUIRED'
    );
    expect(issue(order).number).toBe('PTW-000002');
  });

  it('lets work started before its asset had a procedure finish without a permit', async () => {
    const press = asset('Press 4', []);
    const order = await open({ assetId: press.id });
    await data(patch(order, { status: 'in_progress' }));
    patchIsolationProcedure(
      fixture.db,
      alice(),
      press.id,
      { points: POINTS as never, version: 0 },
      fixture.now()
    );
    expect(read(order).isolation).toEqual({ required: true, permit: null });
    await data(patch(order, { title: 'Replace die, started earlier' }));
    expect((await data(patch(order, { status: 'completed' }))).status).toBe(
      'completed'
    );
  });
});

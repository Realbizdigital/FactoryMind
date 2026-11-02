import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IsolationProcedurePanel,
  PermitPanel,
  PermitsInForceSection,
  permitSummary,
} from './isolation';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type {
  Asset,
  IsolationProcedure,
  Permit,
  WorkOrder,
} from '@/server/operations';
import type { Perform } from './types';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const messages: string[] = [];
const perform: Perform = async (run, success) => {
  const result = await run();
  messages.push(typeof success === 'function' ? success(result) : success);
};
const asset = { id: 'press', name: 'Press 4' } as Asset;
const POINTS = [
  {
    position: 1,
    energyType: 'electrical' as const,
    location: 'MCC-3, bucket 12',
    method: 'Open the breaker, fit a lock and tag',
    verification: 'Press start; nothing moves',
  },
  {
    position: 2,
    energyType: 'hydraulic' as const,
    location: 'Valve HV-2',
    method: 'Close the valve and bleed to tank',
    verification: 'Gauge PI-2 reads 0 bar',
  },
];
const procedure: IsolationProcedure = {
  assetId: 'press',
  points: POINTS,
  version: 2,
  updatedAt: '2026-11-01T08:00:00.000Z',
};
const step = (by: string, at: string) => ({ by, at, recordedBy: 'Alice' });
const permit: Permit = {
  id: 'ptw-2',
  number: 'PTW-000002',
  workOrderId: 'wo',
  workOrderTitle: 'Replace die',
  assetId: 'press',
  assetName: 'Press 4',
  riskClass: null,
  procedureVersion: 2,
  status: 'issued',
  note: 'Night shift',
  issuedAt: '2026-11-01T08:00:00.000Z',
  issuedByName: 'Alice',
  closedAt: null,
  closedByName: null,
  isolations: [
    {
      ...POINTS[0],
      applied: step('Ana Ruiz', '2026-11-01T08:05:00.000Z'),
      verified: step('Ana Ruiz', '2026-11-01T08:06:00.000Z'),
      removed: null,
    },
    { ...POINTS[1], applied: null, verified: null, removed: null },
  ],
  isolated: false,
  restored: false,
  version: 3,
  updatedAt: '2026-11-01T08:06:00.000Z',
};
const order = {
  id: 'wo',
  title: 'Replace die',
  status: 'open',
  isolation: {
    required: true,
    permit: {
      id: 'ptw-2',
      number: 'PTW-000002',
      status: 'issued',
      isolated: false,
      restored: false,
    },
  },
} as WorkOrder;
function open(view: ReturnType<typeof render>) {
  view.container.querySelector('details')!.open = true;
}

describe('isolation procedure panel', () => {
  const show = (canManage: boolean) => {
    messages.length = 0;
    const view = render(
      <IsolationProcedurePanel
        asset={asset}
        canManage={canManage}
        busy={false}
        perform={perform}
      />
    );
    open(view);
    return view;
  };
  const sent = () =>
    JSON.parse(String(vi.mocked(apiRequest).mock.calls.at(-1)![1]!.body));

  it('loads the procedure when opened and lets planners add, reorder and remove points', async () => {
    vi.mocked(apiRequest).mockResolvedValue(procedure as never);
    show(true);
    expect(
      await screen.findByText('2. Hydraulic - Valve HV-2')
    ).toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledWith(
      '/assets/press/isolation-procedure'
    );
    expect(
      screen.getByText('Isolation procedure for Press 4 (2 points)')
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Energy type for Press 4'), {
      target: { value: 'gravity' },
    });
    fireEvent.change(screen.getByLabelText('Where to isolate on Press 4'), {
      target: { value: 'Ram' },
    });
    fireEvent.change(screen.getByLabelText('How to isolate on Press 4'), {
      target: { value: 'Lower onto blocks' },
    });
    fireEvent.change(screen.getByLabelText('How to verify on Press 4'), {
      target: { value: 'Ram rests on blocks' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Add isolation point' })
    );
    await waitFor(() => expect(messages).toContain('Isolation point added.'));
    expect(vi.mocked(apiRequest).mock.calls.at(-1)![0]).toBe(
      '/assets/press/isolation-procedure'
    );
    expect(sent()).toEqual({
      points: [
        ...POINTS.map(({ energyType, location, method, verification }) => ({
          energyType,
          location,
          method,
          verification,
        })),
        {
          energyType: 'gravity',
          location: 'Ram',
          method: 'Lower onto blocks',
          verification: 'Ram rests on blocks',
        },
      ],
      version: 2,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Move point 2 up' }));
    await waitFor(() => expect(messages).toContain('Point 2 moved up.'));
    expect(
      sent().points.map((point: { location: string }) => point.location)
    ).toEqual(['Valve HV-2', 'MCC-3, bucket 12']);
    expect(
      screen.queryByRole('button', { name: 'Move point 1 up' })
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove point 1' }));
    await waitFor(() => expect(messages).toContain('Point 1 removed.'));
    expect(sent()).toMatchObject({
      points: [{ location: 'Valve HV-2' }],
      version: 2,
    });
  });

  it('is read-only without assets:write and says when there is no procedure', async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce({
      ...procedure,
      points: [POINTS[0]],
    } as never);
    show(false);
    expect(
      await screen.findByText('Isolation procedure for Press 4 (1 point)')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText('Energy type for Press 4')).toBeNull();
    cleanup();
    vi.mocked(apiRequest).mockResolvedValueOnce({
      ...procedure,
      points: [],
      version: 0,
    } as never);
    show(false);
    expect(
      await screen.findByText(
        'No isolation procedure: work on Press 4 starts without a permit.'
      )
    ).toBeInTheDocument();
  });

  it('reports load failures', async () => {
    vi.mocked(apiRequest).mockRejectedValueOnce(
      new BackendRequestError('Sign in again.', 401)
    );
    show(true);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sign in again.'
    );
    cleanup();
    vi.mocked(apiRequest).mockRejectedValueOnce('offline');
    show(true);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The isolation procedure could not be loaded.'
    );
  });
});

describe('permit panel', () => {
  const show = (
    target: WorkOrder,
    roles: { canIssue: boolean; canRecord: boolean },
    permits: Permit[]
  ) => {
    messages.length = 0;
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      String(path).startsWith('/permits?')
        ? ({ items: permits, total: permits.length } as never)
        : (permits[0] as never)
    );
    const view = render(
      <PermitPanel order={target} {...roles} busy={false} perform={perform} />
    );
    open(view);
    return view;
  };

  it('says where the work stands with its permit', () => {
    const summary = (
      status: string,
      isolation: Partial<WorkOrder['isolation']>
    ) =>
      permitSummary({
        status,
        isolation: { ...order.isolation, ...isolation },
      } as WorkOrder);
    const latest = order.isolation.permit!;
    expect(summary('open', { permit: null })).toBe(
      'needed before work starts, none issued'
    );
    expect(summary('open', {})).toBe('PTW-000002 in force, partly isolated');
    expect(summary('open', { permit: { ...latest, restored: true } })).toBe(
      'PTW-000002 in force, not isolated'
    );
    expect(
      summary('in_progress', { permit: { ...latest, isolated: true } })
    ).toBe('PTW-000002 in force, isolated');
    expect(
      summary('open', {
        permit: { ...latest, status: 'closed', restored: true },
      })
    ).toBe('needed before work starts; PTW-000002 closed');
    expect(
      summary('cancelled', { permit: { ...latest, status: 'cancelled' } })
    ).toBe('PTW-000002 cancelled with isolations not recorded as removed');
    expect(
      summary('completed', {
        required: false,
        permit: { ...latest, status: 'closed', restored: true },
      })
    ).toBe('PTW-000002 closed');
    expect(summary('in_progress', { permit: null })).toBe('none issued');
  });

  it('lets planners issue a permit for open work on an isolated asset', async () => {
    const waiting = {
      ...order,
      isolation: { required: true, permit: null },
    } as WorkOrder;
    show(waiting, { canIssue: true, canRecord: true }, []);
    fireEvent.change(
      await screen.findByLabelText('Permit note for Replace die'),
      {
        target: { value: 'Night shift' },
      }
    );
    vi.mocked(apiRequest).mockResolvedValueOnce(permit as never);
    fireEvent.click(screen.getByRole('button', { name: 'Issue permit' }));
    await waitFor(() =>
      expect(messages).toContain('PTW-000002 issued for Replace die.')
    );
    expect(apiRequest).toHaveBeenCalledWith('/permits?workOrderId=wo&limit=20');
    expect(apiRequest).toHaveBeenCalledWith('/permits', {
      method: 'POST',
      body: JSON.stringify({ workOrderId: 'wo', note: 'Night shift' }),
    });
    expect(
      await screen.findByText(/PTW-000002 issued by Alice/)
    ).toBeInTheDocument();
  });

  it('records each step in the procedure order under the name on the lock', async () => {
    show(order, { canIssue: false, canRecord: true }, [permit]);
    const first = (await screen.findByText('1. Electrical - MCC-3, bucket 12'))
      .parentElement!;
    const second = screen.getByText('2. Hydraulic - Valve HV-2').parentElement!;
    expect(screen.getByText(/1 of 2 points isolated/)).toBeInTheDocument();
    const print = screen.getByRole('link', { name: 'Print PTW-000002' });
    expect(print).toHaveAttribute('href', '/permits/ptw-2');
    expect(print).toHaveAttribute('target', '_blank');
    expect(first).toHaveTextContent('Applied by Ana Ruiz at');
    expect(first).toHaveTextContent('(recorded by Alice)');
    expect(second).toHaveTextContent('Not applied.');
    // Point 1 can only come off once nothing after it is applied; point 2 goes on next.
    expect(
      within(first)
        .getAllByRole('button')
        .map((button) => button.textContent)
    ).toEqual(['Confirm point 1 removed']);
    const apply = within(second).getByRole('button', {
      name: 'Confirm point 2 applied',
    });
    expect(apply).toBeDisabled();
    expect(
      screen.getByText('Enter the name on the lock and tag to record a step.')
    ).toBeInTheDocument();
    fireEvent.change(
      screen.getByLabelText('Name on the lock for Replace die'),
      {
        target: { value: ' Ben Ode ' },
      }
    );
    vi.mocked(apiRequest).mockResolvedValueOnce({
      ...permit,
      isolations: [
        permit.isolations[0],
        {
          ...permit.isolations[1],
          applied: step('Ben Ode', '2026-11-01T08:10:00.000Z'),
        },
      ],
      version: 4,
    } as never);
    fireEvent.click(apply);
    await waitFor(() =>
      expect(messages).toContain('Point 2 applied on PTW-000002.')
    );
    expect(apiRequest).toHaveBeenCalledWith('/permits/ptw-2/steps', {
      method: 'POST',
      body: JSON.stringify({
        position: 2,
        step: 'applied',
        by: 'Ben Ode',
        version: 3,
      }),
    });
    const updated = screen.getByText(
      '2. Hydraulic - Valve HV-2'
    ).parentElement!;
    expect(
      within(updated)
        .getAllByRole('button')
        .map((button) => button.textContent)
    ).toEqual(['Confirm point 2 verified', 'Confirm point 2 removed']);
    expect(
      within(
        screen.getByText('1. Electrical - MCC-3, bucket 12').parentElement!
      ).queryAllByRole('button')
    ).toEqual([]);
    expect(screen.queryByRole('button', { name: /^Close/ })).toBeNull();
  });

  it('lets planners close a restored permit and lists earlier permits', async () => {
    const restored: Permit = {
      ...permit,
      isolations: permit.isolations.map((point) => ({
        ...point,
        applied: point.applied ?? step('Ana Ruiz', '2026-11-01T08:10:00.000Z'),
        removed: step('Ana Ruiz', '2026-11-01T12:00:00.000Z'),
      })),
      restored: true,
    };
    const cancelled: Permit = {
      ...permit,
      id: 'ptw-1',
      number: 'PTW-000001',
      status: 'cancelled',
      closedAt: '2026-10-31T17:00:00.000Z',
      closedByName: 'Bob',
    };
    show(order, { canIssue: true, canRecord: false }, [restored, cancelled]);
    expect(
      await screen.findByRole('list', {
        name: 'Earlier permits for Replace die',
      })
    ).toHaveTextContent(
      /PTW-000001 cancelled by Bob at .*, with isolations not recorded as removed\./
    );
    expect(
      screen.queryByLabelText('Name on the lock for Replace die')
    ).toBeNull();
    vi.mocked(apiRequest).mockResolvedValueOnce({
      ...restored,
      status: 'closed',
      closedAt: '2026-11-01T12:05:00.000Z',
      closedByName: 'Alice',
      version: 6,
    } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Close PTW-000002' }));
    await waitFor(() => expect(messages).toContain('PTW-000002 closed.'));
    expect(apiRequest).toHaveBeenCalledWith('/permits/ptw-2/close', {
      method: 'POST',
      body: JSON.stringify({ version: 3 }),
    });
    expect(
      screen.getByRole('list', { name: 'Earlier permits for Replace die' })
    ).toHaveTextContent(/PTW-000002 closed by Alice at .*\./);
    // Open work can be put under a new permit once the last one is closed.
    expect(screen.getByRole('button', { name: 'Issue permit' })).toBeVisible();
  });

  it('shows viewers where the permit stands without any action', async () => {
    const waiting = {
      ...order,
      isolation: { required: true, permit: null },
    } as WorkOrder;
    show(waiting, { canIssue: false, canRecord: false }, []);
    expect(
      await screen.findByText(
        'A planner issues the permit before this work starts.'
      )
    ).toBeInTheDocument();
    cleanup();
    show(order, { canIssue: false, canRecord: false }, [permit]);
    expect(await screen.findByText('Night shift')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    // An asset that no longer has a procedure keeps the history of its permits.
    show(
      { ...order, isolation: { required: false, permit: null } } as WorkOrder,
      { canIssue: true, canRecord: true },
      []
    );
    expect(await screen.findByText('No permits for this work.')).toBeVisible();
  });

  it('reports load failures', async () => {
    vi.mocked(apiRequest).mockRejectedValueOnce(
      new BackendRequestError('Sign in again.', 401)
    );
    const view = render(
      <PermitPanel
        order={order}
        canIssue
        canRecord
        busy={false}
        perform={perform}
      />
    );
    open(view);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sign in again.'
    );
    cleanup();
    vi.mocked(apiRequest).mockRejectedValueOnce('offline');
    open(
      render(
        <PermitPanel
          order={order}
          canIssue
          canRecord
          busy={false}
          perform={perform}
        />
      )
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Permits could not be loaded.'
    );
  });
});

it('lists the permits in force with how far each isolates its asset', () => {
  render(
    <PermitsInForceSection
      permits={[
        permit,
        {
          ...permit,
          id: 'ptw-3',
          number: 'PTW-000003',
          isolated: true,
          isolations: [permit.isolations[0]],
        },
      ]}
    />
  );
  const rows = screen.getAllByRole('row').slice(1);
  expect(rows[0]).toHaveTextContent(
    /PTW-000002Press 4Not assessedReplace dieAlice, .*1 of 2 isolated - not safe to work/
  );
  expect(rows[1]).toHaveTextContent(/PTW-000003.*1 of 1 isolated$/);
  expect(screen.getByRole('link', { name: 'PTW-000003' })).toHaveAttribute(
    'href',
    '/permits/ptw-3'
  );
  cleanup();
  render(<PermitsInForceSection permits={[]} />);
  expect(screen.getByText('No permits in force.')).toBeInTheDocument();
});

describe('refused actions', () => {
  const errors: string[] = [];
  const reporting: Perform = async (run, success) => {
    try {
      const result = await run();
      messages.push(typeof success === 'function' ? success(result) : success);
    } catch (cause) {
      errors.push((cause as Error).message);
    }
  };
  const conflict = () =>
    new BackendRequestError('This changed. Reload before editing.', 409);
  const body = (call: number) =>
    JSON.parse(String(vi.mocked(apiRequest).mock.calls[call][1]!.body));

  it('reload the permit, so a step recorded after someone else carries the stored version', async () => {
    errors.length = 0;
    messages.length = 0;
    // Someone else applied point 2 while this panel was open.
    const stored: Permit = {
      ...permit,
      isolations: [
        permit.isolations[0],
        {
          ...permit.isolations[1],
          applied: step('Ben Ode', '2026-11-01T08:10:00.000Z'),
        },
      ],
      version: 4,
    };
    let reads = 0;
    vi.mocked(apiRequest).mockImplementation(async (path, init) => {
      if (String(path).startsWith('/permits?'))
        return { items: [reads++ ? stored : permit], total: 1 } as never;
      if (JSON.parse(String(init!.body)).version !== stored.version)
        throw conflict();
      return { ...stored, version: 5 } as never;
    });
    open(
      render(
        <PermitPanel
          order={order}
          canIssue
          canRecord
          busy={false}
          perform={reporting}
        />
      )
    );
    fireEvent.change(
      await screen.findByLabelText('Name on the lock for Replace die'),
      { target: { value: 'Ana Ruiz' } }
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm point 2 applied' })
    );
    await waitFor(() =>
      expect(errors).toEqual(['This changed. Reload before editing.'])
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Confirm point 2 verified' })
    );
    await waitFor(() =>
      expect(messages).toEqual(['Point 2 verified on PTW-000002.'])
    );
    expect(body(3)).toMatchObject({ position: 2, version: 4 });
  });

  it('reload the procedure, so the next save starts from what is stored', async () => {
    errors.length = 0;
    messages.length = 0;
    const stored = {
      ...procedure,
      points: [{ ...POINTS[1], position: 1 }],
      version: 3,
    };
    let reads = 0;
    vi.mocked(apiRequest).mockImplementation(async (_path, init) => {
      if (!init) return (reads++ ? stored : procedure) as never;
      if (JSON.parse(String(init.body)).version !== stored.version)
        throw conflict();
      return { ...stored, points: [], version: 4 } as never;
    });
    open(
      render(
        <IsolationProcedurePanel
          asset={asset}
          canManage
          busy={false}
          perform={reporting}
        />
      )
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove point 2' })
    );
    await waitFor(() => expect(errors).toHaveLength(1));
    expect(
      await screen.findByText('Isolation procedure for Press 4 (1 point)')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove point 1' }));
    await waitFor(() => expect(messages).toEqual(['Point 1 removed.']));
    expect(body(3)).toEqual({ points: [], version: 3 });
  });
});

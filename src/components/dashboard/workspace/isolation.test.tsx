import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IsolationProcedurePanel,
  PermitPanel,
  PermitsInForceSection,
} from './isolation';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { Permit } from '@/server/operations';
import type { Perform } from './types';
import {
  asset,
  messages,
  open,
  order,
  perform,
  permit,
  POINTS,
  procedure,
  step,
} from './isolation.fixtures';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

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

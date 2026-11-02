'use client';
import { useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Craft, Technician } from '@/server/operations';
import type { WorkspaceSnapshot } from '@/server/workspace-snapshot';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const hours = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });
type Person = WorkspaceSnapshot['people'][number];

/**
 * The crafts work is planned by and the people who do it. Everyone reads them; planners,
 * admins and the owner change them.
 */
export function TechniciansSection({
  crafts,
  technicians,
  people,
  canManage,
  busy,
  perform,
}: {
  crafts: Craft[];
  technicians: Technician[];
  /** The owner and members who can be linked as technicians. */
  people: Person[];
  canManage: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const linked = new Set(technicians.map((item) => item.memberId));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Crafts and technicians</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Crafts are the trades work is planned by. Technicians are members of
          this workspace or contractors, with the crafts they hold and the hours
          they are available each week. Work that names a craft can only be
          assigned to someone who holds it.
        </p>
        <h3 className="font-semibold">Crafts</h3>
        {crafts.length ? (
          <ul className="space-y-2 text-sm">
            {crafts.map((craft) => (
              <li
                key={craft.id}
                className="flex flex-wrap items-center gap-2 break-words"
              >
                <span>
                  {craft.name}
                  {craft.active ? '' : ' (retired)'}:{' '}
                  {craft.technicians === 1
                    ? '1 active technician'
                    : `${craft.technicians} active technicians`}
                </span>
                {canManage && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      perform(
                        () =>
                          apiRequest(`/crafts/${craft.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({
                              active: !craft.active,
                              version: craft.version,
                            }),
                          }),
                        `${craft.name} ${craft.active ? 'retired' : 'reactivated'}.`
                      )
                    }
                  >
                    {craft.active ? 'Retire' : 'Reactivate'} {craft.name}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">No crafts yet.</p>
        )}
        {canManage && (
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const name = String(new FormData(form).get('name') ?? '');
              void perform(async () => {
                await apiRequest('/crafts', {
                  method: 'POST',
                  body: JSON.stringify({ name }),
                });
                form.reset();
              }, `${name.trim()} added.`);
            }}
          >
            <div>
              <Label htmlFor="craft-name">New craft</Label>
              <Input id="craft-name" name="name" required maxLength={60} />
            </div>
            <Button disabled={busy}>Add craft</Button>
          </form>
        )}
        <h3 className="font-semibold">Technicians</h3>
        {technicians.length ? (
          <ul className="space-y-2">
            {technicians.map((technician) => (
              <li key={technician.id}>
                <TechnicianItem
                  technician={technician}
                  crafts={crafts}
                  canManage={canManage}
                  busy={busy}
                  perform={perform}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">No technicians yet.</p>
        )}
        {canManage && (
          <AddTechnicianForm
            crafts={crafts}
            people={people.filter((person) => !linked.has(person.userId))}
            busy={busy}
            perform={perform}
          />
        )}
      </CardContent>
    </Card>
  );
}

/** Checkboxes for crafts, named `crafts`, with labels unique on the page. */
function CraftChoices({
  crafts,
  held,
  prefix,
  suffix,
}: {
  crafts: Craft[];
  held: string[];
  prefix: string;
  suffix: string;
}) {
  // Retired crafts stay offered only to those who already hold them.
  const offered = crafts.filter(
    (craft) => craft.active || held.includes(craft.name)
  );
  if (!offered.length)
    return (
      <p className="text-sm text-muted-foreground">
        Add crafts to say who does which work.
      </p>
    );
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      {offered.map((craft) => (
        <div key={craft.id} className="flex items-center gap-2">
          <input
            id={`${prefix}-${craft.id}`}
            type="checkbox"
            name="crafts"
            value={craft.name}
            defaultChecked={held.includes(craft.name)}
          />
          <Label htmlFor={`${prefix}-${craft.id}`}>
            {craft.name}
            {suffix}
          </Label>
        </div>
      ))}
    </div>
  );
}

function AddTechnicianForm({
  crafts,
  people,
  busy,
  perform,
}: {
  crafts: Craft[];
  people: Person[];
  busy: boolean;
  perform: Perform;
}) {
  const [who, setWho] = useState('');
  // A person who becomes a technician leaves the list, so fall back to its first entry.
  const selected = people.some((person) => person.userId === who)
    ? who
    : who === 'contractor' || !people.length
      ? 'contractor'
      : people[0].userId;
  return (
    <form
      className="grid gap-3 rounded border p-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        void perform(
          async () => {
            const added = await apiRequest<Technician>('/technicians', {
              method: 'POST',
              body: JSON.stringify({
                ...(selected === 'contractor'
                  ? { name: data.get('name') }
                  : { memberId: selected }),
                crafts: data.getAll('crafts'),
                weeklyHours: Number(data.get('weeklyHours')),
              }),
            });
            form.reset();
            setWho('');
            return added;
          },
          (result) => `${(result as Technician).name} added as a technician.`
        );
      }}
    >
      <h3 className="font-semibold sm:col-span-2">Add a technician</h3>
      <div>
        <Label htmlFor="technician-who">Member or contractor</Label>
        <select
          id="technician-who"
          className={selectClass}
          value={selected}
          onChange={(event) => setWho(event.target.value)}
        >
          {people.map((person) => (
            <option key={person.userId} value={person.userId}>
              {person.name}
            </option>
          ))}
          <option value="contractor">A contractor (enter a name)</option>
        </select>
      </div>
      {selected === 'contractor' && (
        <div>
          <Label htmlFor="technician-name">Contractor name</Label>
          <Input id="technician-name" name="name" required maxLength={80} />
        </div>
      )}
      <div>
        <Label htmlFor="technician-hours">Available hours a week</Label>
        <Input
          id="technician-hours"
          name="weeklyHours"
          type="number"
          min={0}
          max={168}
          step="any"
          defaultValue={40}
          required
        />
      </div>
      <fieldset className="space-y-2 sm:col-span-2">
        <legend className="mb-2 text-sm font-medium">Crafts held</legend>
        <CraftChoices
          crafts={crafts}
          held={[]}
          prefix="technician-craft"
          suffix=""
        />
      </fieldset>
      <Button disabled={busy}>Add technician</Button>
    </form>
  );
}

function TechnicianItem({
  technician,
  crafts,
  canManage,
  busy,
  perform,
}: {
  technician: Technician;
  crafts: Craft[];
  canManage: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const { name } = technician;
  const prefix = 'technician-' + technician.id;
  const update = (body: object, success: string) =>
    perform(
      () =>
        apiRequest(`/technicians/${technician.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ ...body, version: technician.version }),
        }),
      success
    );
  return (
    <div className="space-y-2 rounded border p-3 text-sm">
      <p className="break-words font-medium">
        {name}
        {technician.kind === 'contractor' ? ' (contractor)' : ''}
        {technician.active ? '' : ' - inactive'}
      </p>
      <p>
        {technician.crafts.length ? technician.crafts.join(', ') : 'No crafts'}{' '}
        - {hours(technician.weeklyHours)} h a week available
      </p>
      <p className="text-muted-foreground">
        {technician.openOrders === 1
          ? '1 open work order'
          : `${technician.openOrders} open work orders`}
        , {hours(technician.openEstimatedHours)} h estimated
      </p>
      {canManage && (
        <>
          <details className="rounded border p-2">
            <summary className="cursor-pointer">Edit {name}</summary>
            <form
              className="mt-3 space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                void update(
                  {
                    crafts: data.getAll('crafts'),
                    weeklyHours: Number(data.get('weeklyHours')),
                  },
                  `${name} updated.`
                );
              }}
            >
              <div>
                <Label htmlFor={`${prefix}-hours`}>
                  Available hours a week for {name}
                </Label>
                <Input
                  id={`${prefix}-hours`}
                  name="weeklyHours"
                  type="number"
                  min={0}
                  max={168}
                  step="any"
                  defaultValue={technician.weeklyHours}
                  required
                />
              </div>
              <fieldset className="space-y-2">
                <legend className="mb-2 font-medium">
                  Crafts {name} holds
                </legend>
                <CraftChoices
                  crafts={crafts}
                  held={technician.crafts}
                  prefix={`${prefix}-craft`}
                  suffix={` for ${name}`}
                />
              </fieldset>
              <Button size="sm" disabled={busy}>
                Save {name}
              </Button>
            </form>
          </details>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              update(
                { active: !technician.active },
                `${name} ${technician.active ? 'deactivated' : 'reactivated'}.`
              )
            }
          >
            {technician.active ? 'Deactivate' : 'Reactivate'} {name}
          </Button>
        </>
      )}
    </div>
  );
}

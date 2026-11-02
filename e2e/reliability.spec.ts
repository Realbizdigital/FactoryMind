import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { addWeeks, isoWeekOf } from '../src/lib/iso-week';

test('usage-based plans open work from telemetry and coded failures reach the Pareto', async ({
  page,
  request,
}) => {
  const email = `reliability-${randomUUID()}@example.test`;
  const password = 'Browser-test-only-password-2026';
  const result = await request.post('/api/v1/auth/register', {
    headers: { Origin: 'http://127.0.0.1:9310' },
    data: {
      name: 'Reliability fixture',
      email,
      password,
      registrationToken: 'browser-disposable-invitation-2026',
    },
  });
  expect(result.status()).toBe(201);
  await page.goto('/dashboard/account');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('link', { name: 'Open server workspace' }).click();
  await page.getByLabel('Asset name').fill('Browser compressor');
  await page.getByLabel('Equipment type', { exact: true }).fill('Compressor');
  await page.getByRole('button', { name: 'Register asset' }).click();
  await expect(page.getByRole('status')).toContainText('Asset registered.');
  await page
    .getByLabel('Metered asset')
    .selectOption({ label: 'Browser compressor' });
  await page.getByLabel('Service task').fill('Change compressor oil');
  await page.getByLabel('Counter reading key').fill('run_hours');
  await page.getByLabel('Every (counter units)').fill('500');
  await page.getByLabel('Open early by (units)').fill('20');
  await page.getByRole('button', { name: 'Create usage-based plan' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Usage-based plan created.'
  );
  await page
    .getByLabel('Telemetry asset')
    .selectOption({ label: 'Browser compressor' });
  // Inside the 20-hour lead before the first service at 500 hours.
  await page
    .getByLabel('Numeric readings (JSON object)')
    .fill('{"run_hours":485}');
  await page.getByRole('button', { name: 'Store sample' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Telemetry sample stored.'
  );
  await expect(
    page.getByText(/next at 1,?000\. Last reading 485/)
  ).toBeVisible();
  await expect(
    page.getByText('Change compressor oil', { exact: true })
  ).toBeVisible();
  await page.getByText('Failure report for Change compressor oil').click();
  const report = page.locator('details').filter({
    hasText: 'Failure report for Change compressor oil',
  });
  await report
    .getByLabel('Problem', { exact: true })
    .selectOption({ label: 'LEAK - Leak' });
  await report
    .getByLabel('Cause', { exact: true })
    .selectOption({ label: 'WEAR - Wear' });
  await report
    .getByLabel('Remedy', { exact: true })
    .selectOption({ label: 'REPLACE - Replace' });
  await report.getByLabel('Downtime (minutes)').fill('45');
  await report.getByRole('button', { name: 'Save failure report' }).click();
  await expect(
    page.getByText(
      'Failure report for Change compressor oil (LEAK / WEAR / REPLACE, 45 min down)'
    )
  ).toBeVisible();
  await page.getByRole('button', { name: 'Start work' }).click();
  await page.getByRole('button', { name: 'Complete', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Reopen' })).toBeVisible();
  await page.getByRole('button', { name: 'Rank failures' }).click();
  const pareto = page.getByRole('table', { name: 'Failures by failure mode' });
  await expect(pareto).toContainText('LEAK - Leak');
  await expect(pareto).toContainText('100% (cumulative 100%)');
  // One failure is too few for a life distribution; the panel says so.
  await page
    .getByLabel('Weibull scope')
    .selectOption({ label: 'Browser compressor' });
  await page.getByRole('button', { name: 'Analyse life data' }).click();
  await expect(
    page.getByText(/^1 failure with a measurable life found/)
  ).toBeVisible();
  // Reported problems wait for triage; accepting one opens a linked work order.
  await page
    .getByLabel('Problem in a few words')
    .fill('Compressor short cycling');
  await page
    .getByLabel('Equipment with the problem')
    .selectOption({ label: 'Browser compressor' });
  await page.getByLabel('How urgent').selectOption('urgent');
  await page.getByRole('button', { name: 'Report problem' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Reported as WR-000001.'
  );
  await page.getByLabel('Problem in a few words').fill('Drain valve dripping');
  await page.getByRole('button', { name: 'Report problem' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Reported as WR-000002.'
  );
  await expect(
    page.getByLabel('Work order priority for WR-000001')
  ).toHaveValue('high');
  await page.getByRole('button', { name: 'Accept WR-000001' }).click();
  await expect(page.getByRole('status')).toContainText(
    'WR-000001 accepted as a high priority work order.'
  );
  await expect(
    page.getByText('Compressor short cycling', { exact: true })
  ).toBeVisible();
  await page.getByText('Accepted and declined requests').click();
  await expect(
    page.getByText(/Accepted into a work order by Reliability fixture/)
  ).toBeVisible();
  // A planner sets up who does what; assigned work reaches the assignee's own queue.
  await page.getByLabel('New craft').fill('Mechanical');
  await page.getByRole('button', { name: 'Add craft' }).click();
  await expect(page.getByRole('status')).toContainText('Mechanical added.');
  await page.getByLabel('Mechanical', { exact: true }).check();
  await page.getByLabel('Available hours a week', { exact: true }).fill('32');
  await page.getByRole('button', { name: 'Add technician' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Reliability fixture added as a technician.'
  );
  await page.getByText('Assignment for Compressor short cycling').click();
  const assignment = page.locator('details').filter({
    hasText: 'Assignment for Compressor short cycling',
  });
  await assignment
    .getByLabel('Assignee for Compressor short cycling')
    .selectOption({ label: 'Reliability fixture (Mechanical)' });
  await assignment
    .getByLabel('Craft for Compressor short cycling')
    .selectOption('Mechanical');
  await assignment
    .getByLabel('Estimated hours for Compressor short cycling')
    .fill('2');
  await assignment.getByRole('button', { name: 'Save assignment' }).click();
  await expect(page.getByRole('status')).toContainText('Assignment saved.');
  await expect(
    page.getByText(
      'Assigned to Reliability fixture - Mechanical - 2 h estimated'
    )
  ).toBeVisible();
  await expect(
    page.getByText(
      '1 open work order assigned to you, 2 h estimated. Most urgent first.'
    )
  ).toBeVisible();
  // Two orders overload this week's 32 mechanical hours; levelling moves the less
  // urgent one to next week.
  const week = isoWeekOf(Date.now());
  await assignment
    .getByLabel('Scheduled week for Compressor short cycling')
    .fill(week);
  await assignment.getByRole('button', { name: 'Save assignment' }).click();
  await expect(page.getByRole('status')).toContainText('Assignment saved.');
  await page
    .getByLabel('Work order title', { exact: true })
    .fill('Rebuild compressor head');
  await page
    .getByLabel('Craft needed', { exact: true })
    .selectOption('Mechanical');
  await page.getByLabel('Estimated hours', { exact: true }).fill('31');
  await page.getByLabel('Scheduled week', { exact: true }).fill(week);
  await page.getByRole('button', { name: 'Create work order' }).click();
  await expect(page.getByRole('status')).toContainText('Work order created.');
  const board = page.getByRole('table', { name: 'Load by craft', exact: true });
  await expect(
    board
      .getByRole('row', { name: /^Mechanical/ })
      .getByRole('cell')
      .first()
  ).toHaveText('33 / 32 hover by 1 h');
  await page.getByRole('button', { name: 'Preview levelling' }).click();
  await expect(page.getByText('1 work order would move.')).toBeVisible();
  await expect(
    page.getByText(
      `Rebuild compressor head (medium, 31 h): ${week} to ${addWeeks(week, 1)}`
    )
  ).toBeVisible();
  const levelling = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(levelling.violations).toEqual([]);
  await page.getByRole('button', { name: 'Apply levelled schedule' }).click();
  await expect(page.getByRole('status')).toContainText('1 work order moved.');
  await expect(
    board.getByRole('row', { name: /^Mechanical/ }).getByRole('cell')
  ).toHaveText(['2 / 32 h', '31 / 32 h', '0 / 32 h', '0 / 32 h']);
  await expect(
    page.getByText(
      `Assigned to Reliability fixture - Mechanical - 2 h estimated - week ${week}`
    )
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Start Compressor short cycling' })
    .click();
  await expect(page.getByRole('status')).toContainText(
    'Work started on Compressor short cycling.'
  );
  // High-priority repairs must start within 2 hours and finish within a day.
  await page.getByLabel('High response target (hours)').fill('2');
  await page.getByLabel('High resolution target (hours)').fill('24');
  await page.getByRole('button', { name: 'Save high targets' }).click();
  await expect(page.getByRole('status')).toContainText('High targets saved.');
  await page
    .getByLabel('Work order title', { exact: true })
    .fill('Hydraulic hose burst');
  await page.getByLabel('Priority', { exact: true }).selectOption('high');
  await page
    .getByLabel('Maintenance type', { exact: true })
    .selectOption('corrective');
  await page.getByRole('button', { name: 'Create work order' }).click();
  await expect(page.getByRole('status')).toContainText('Work order created.');
  await expect(page.getByText(/^Response on track - due/)).toBeVisible();
  await expect(page.getByText(/^Resolution on track - due/)).toBeVisible();
  await page.getByRole('button', { name: 'Calculate compliance' }).click();
  await expect(
    page.getByText(
      'Response: nothing decided yet, 1 running. Resolution: nothing decided yet, 1 running.'
    )
  ).toBeVisible();
  await expect(
    page
      .getByRole('table', { name: 'Compliance by priority' })
      .getByRole('row', { name: /^High/ })
      .getByRole('cell')
      .first()
  ).toHaveText('1');
  const audit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(audit.violations).toEqual([]);
});

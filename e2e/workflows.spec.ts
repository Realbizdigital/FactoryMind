import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { addWeeks, isoWeekOf } from '../src/lib/iso-week';
test('offline planning validates input, saves locally and remains usable on a narrow screen', async ({
  page,
}) => {
  const exceptions: string[] = [];
  page.on('pageerror', (error) => exceptions.push(error.message));
  await page.goto('/dashboard/planning');
  await expect(page.getByRole('table')).toBeVisible();
  await page.locator('#scenario-hours').fill('');
  await expect(
    page
      .getByRole('alert')
      .filter({ hasText: 'Correct the highlighted assumptions' })
  ).toContainText('Correct the highlighted assumptions');
  await expect(page.getByRole('table')).toHaveCount(0);
  await page.locator('#scenario-hours').fill('8');
  await page.getByLabel('Report title').fill('Browser capacity fixture');
  await page
    .getByRole('button', { name: 'Save to reports', exact: true })
    .click();
  await expect(
    page.getByRole('button', { name: 'Saved to reports' })
  ).toBeDisabled();
  await page.goto('/dashboard/reporting');
  await expect(
    page.getByText('Browser capacity fixture', { exact: true })
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText('Browser capacity fixture', { exact: true })
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/planning');
  await expect(page.getByLabel('Report title')).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  expect(exceptions).toEqual([]);
});
test('account workspace registers assets, stores telemetry and manages work orders', async ({
  page,
  request,
}) => {
  const email = `browser-${randomUUID()}@example.test`;
  const password = 'Browser-test-only-password-2026';
  const result = await request.post('/api/v1/auth/register', {
    headers: { Origin: 'http://127.0.0.1:9310' },
    data: {
      name: 'Browser fixture',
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
  await expect(page.getByText('Signed in as Browser fixture')).toBeVisible();
  await page.getByRole('link', { name: 'Open server workspace' }).click();
  await page.getByLabel('Asset name').fill('Browser motor');
  await page.getByLabel('Equipment type', { exact: true }).fill('Motor');
  await page.getByRole('button', { name: 'Register asset' }).click();
  await expect(page.getByRole('status')).toContainText('Asset registered.');
  await page.getByLabel('Asset name').fill('Browser bearing');
  await page.getByLabel('Equipment type', { exact: true }).fill('Bearing');
  await page
    .getByLabel('Parent asset')
    .selectOption({ label: 'Browser motor' });
  await page.getByRole('button', { name: 'Register asset' }).click();
  await expect(
    page.getByRole('list', { name: 'Assets under Browser motor' })
  ).toContainText('Browser bearing');
  await page
    .getByLabel('Monitored asset')
    .selectOption({ label: 'Browser motor' });
  await page.getByLabel('Rule name').fill('Hot motor');
  await page
    .getByLabel('Reading key', { exact: true })
    .fill('temperature_celsius');
  await page.getByLabel('Threshold').fill('70');
  await page.getByLabel('Severity').selectOption('critical');
  await page.getByRole('button', { name: 'Create alert rule' }).click();
  await expect(page.getByRole('status')).toContainText('Alert rule created.');
  await page
    .getByLabel('Telemetry asset')
    .selectOption({ label: 'Browser motor' });
  await page.getByRole('button', { name: 'Store sample' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Telemetry sample stored.'
  );
  await expect(
    page.getByText('Active critical alerts').locator('..')
  ).toContainText('1');
  await expect(
    page.getByText(/Hot motor on Browser motor \(open\)/)
  ).toBeVisible();
  const workspaceAudit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(workspaceAudit.violations).toEqual([]);
  await page.getByRole('button', { name: 'Acknowledge' }).click();
  await expect(page.getByRole('status')).toContainText('Alert updated.');
  await page.getByRole('button', { name: 'Load summary' }).click();
  await expect(page.getByRole('table')).toContainText('75');
  await page.getByLabel('Work order title').fill('Inspect browser motor');
  await page
    .getByLabel('Related asset')
    .selectOption({ label: 'Browser motor' });
  await page.getByRole('button', { name: 'Create work order' }).click();
  await expect(
    page.getByText('Inspect browser motor', { exact: true })
  ).toBeVisible();
  await page.getByRole('button', { name: 'Start work' }).click();
  await expect(
    page.getByRole('button', { name: 'Complete', exact: true })
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Complete', exact: true })
  ).toBeVisible();
  await page.getByLabel('Planned task').fill('Grease browser motor');
  await page
    .getByLabel('Scheduled asset')
    .selectOption({ label: 'Browser motor' });
  await page.getByLabel('Repeat every (days)').fill('7');
  await page.getByLabel('Open this many days early').fill('2');
  const firstDue = new Date(
    Date.now() + 86400000 - new Date().getTimezoneOffset() * 60000
  )
    .toISOString()
    .slice(0, 16);
  await page.getByLabel('First due (your timezone)').fill(firstDue);
  await page.getByRole('button', { name: 'Create schedule' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Maintenance schedule created.'
  );
  await page.getByRole('button', { name: 'Generate due work orders' }).click();
  await expect(page.getByRole('status')).toContainText(
    '1 work order generated.'
  );
  // The schedule entry plus the work order it generated.
  await expect(
    page.getByText('Grease browser motor', { exact: true })
  ).toHaveCount(2);
  await page.getByRole('button', { name: 'Calculate reliability' }).click();
  // The started inspection order and the generated preventive order.
  await expect(page.getByText('Active backlog').locator('..')).toHaveText(
    'Active backlog2'
  );
  const local = (offset: number) =>
    new Date(Date.now() + offset - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
  await page
    .getByLabel('Producing asset')
    .selectOption({ label: 'Browser motor' });
  await page.getByLabel('Run start (your timezone)').fill(local(-9 * 3600000));
  await page.getByLabel('Run end (your timezone)').fill(local(-3600000));
  await page.getByLabel('Planned production minutes').fill('480');
  await page.getByLabel('Downtime minutes').fill('60');
  await page.getByLabel('Ideal cycle time (s/unit)').fill('30');
  await page.getByLabel('Total units produced').fill('700');
  await page.getByLabel('Good units').fill('665');
  await page
    .getByLabel('Downtime reasons (one "Reason: minutes" per line)')
    .fill('Changeover: 45');
  await page.getByRole('button', { name: 'Record production run' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Production run recorded.'
  );
  await expect(page.getByText(/OEE 69\.27%/)).toBeVisible();
  await page.getByRole('button', { name: 'Calculate OEE' }).click();
  await expect(
    page.getByRole('table').filter({ hasText: 'Downtime by reason' })
  ).toContainText('Unclassified');
  await page.getByLabel('SKU', { exact: true }).fill('BRG-6204');
  await page.getByLabel('Part name').fill('Bearing 6204');
  await page.getByLabel('Unit cost', { exact: true }).fill('10');
  await page.getByLabel('Opening quantity').fill('6');
  await page.getByLabel('Reorder point', { exact: true }).fill('4');
  await page.getByLabel('Reorder quantity', { exact: true }).fill('10');
  await page.getByRole('button', { name: 'Add part' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Part added.' })
  ).toBeVisible();
  await page
    .getByText('Parts, labor and cost for Inspect browser motor')
    .click();
  const panel = page.locator('details').filter({
    hasText: 'Parts, labor and cost for Inspect browser motor',
  });
  await expect(panel).toContainText('Total 0');
  await panel
    .getByLabel('Part to book')
    .selectOption({ label: 'BRG-6204 (6 each)' });
  await panel.getByLabel('Part quantity').fill('3');
  await panel.getByRole('button', { name: 'Book parts' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Parts issued.' })
  ).toBeVisible();
  await panel.getByLabel('Technician').fill('Ana');
  await panel.getByLabel('Hours worked').fill('2');
  await panel.getByLabel('Hourly rate').fill('40');
  await panel.getByRole('button', { name: 'Log labor' }).click();
  await expect(panel).toContainText('Total 110: parts 30, labor 80 for 2 h.');
  await expect(page.getByRole('note')).toContainText(
    '1 at or below the reorder point: BRG-6204.'
  );
  await page
    .getByLabel('Supplier for the reorder draft')
    .fill('Browser bearings');
  await page
    .getByRole('button', { name: 'Draft order from reorder suggestions' })
    .click();
  await expect(
    page.getByRole('status').filter({
      hasText: 'Drafted PO-000001 with 1 line from the reorder suggestions.',
    })
  ).toBeVisible();
  // A second draft from the same suggestions would order the bearing twice.
  await page.getByLabel('Supplier for the reorder draft').fill('Second source');
  await page
    .getByRole('button', { name: 'Draft order from reorder suggestions' })
    .click();
  await expect(
    page.getByRole('alert').filter({
      hasText:
        'Every part that needs ordering is already on an open draft (PO-000001).',
    })
  ).toBeVisible();
  await page.getByText('PO-000001 from Browser bearings: Draft').click();
  await expect(
    page.getByLabel('Quantity of BRG-6204 on PO-000001')
  ).toHaveValue('10');
  await page.getByRole('button', { name: 'Place order PO-000001' }).click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'PO-000001 placed with Browser bearings.' })
  ).toBeVisible();
  await expect(page.getByRole('note')).toContainText(
    'Nothing needs reordering. 1 covered by open purchase orders: BRG-6204.'
  );
  await page
    .getByRole('button', { name: 'Post receipt for PO-000001' })
    .click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'PO-000001 received in full; stock updated.' })
  ).toBeVisible();
  await expect(
    page.getByRole('row').filter({ hasText: 'BRG-6204' })
  ).toContainText('13 each');
  await page.getByText('Checklist for Inspect browser motor').click();
  const checklist = page.locator('details').filter({
    hasText: 'Checklist for Inspect browser motor',
  });
  await checklist.getByLabel('New checklist step').fill('Lock out motor');
  await checklist.getByRole('button', { name: 'Add step' }).click();
  await expect(checklist).toContainText('(0 of 1 done, 1 required open)');
  // The box follows the saved state, so it ticks once the server confirms the step;
  // check() would fail when the re-render lands after its own state check.
  await checklist.getByLabel('Lock out motor').click();
  await expect(checklist).toContainText('(1 of 1 done)');
  await expect(checklist.getByLabel('Lock out motor')).toBeChecked();
  const productionAudit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(productionAudit.violations).toEqual([]);
  await page.goto('/dashboard/account');
  await page.getByLabel('Integration name').fill('Browser collector');
  await page
    .getByLabel('Restrict to asset')
    .selectOption({ label: 'Browser motor' });
  await page.getByLabel('Confirm current password').fill(password);
  await page.getByRole('button', { name: 'Create API token' }).click();
  await expect(page.getByLabel('New API token')).toHaveAttribute(
    'type',
    'password'
  );
  await expect(page.getByLabel('New API token')).toHaveValue(/^fmk_/);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    'fmk_'
  );
  await page.getByRole('button', { name: 'Forget displayed token' }).click();
  await page.getByRole('button', { name: 'Revoke all API tokens' }).click();
  await page.getByRole('button', { name: 'Confirm revocation' }).click();
  await expect(page.getByText('Revoked', { exact: true })).toBeVisible();
  await page.getByLabel('Webhook name').fill('Browser receiver');
  await page
    .getByLabel('Endpoint URL')
    .fill('https://factorymind-browser.invalid/hook');
  await page.getByLabel('Work order completed').check();
  await page.getByLabel('Current password for webhooks').fill(password);
  await page.getByRole('button', { name: 'Create webhook' }).click();
  await expect(page.getByLabel('Webhook signing secret')).toHaveValue(
    /^whsec_/
  );
  await page
    .getByRole('button', { name: 'Send test event to Browser receiver' })
    .click();
  // The .invalid host never resolves, so the attempt is reported and retried later.
  await expect(
    page.getByRole('alert').filter({ hasText: 'Test event not delivered' })
  ).toBeVisible();
  await page.getByRole('button', { name: 'Forget displayed secret' }).click();
  await page.getByLabel('Role for the new member').selectOption('viewer');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  await expect(page.getByLabel('New invitation code')).toHaveValue(/^fmi_/);
  await expect(
    page.getByRole('list', { name: 'Pending invitations' })
  ).toContainText('viewer invitation');
  await page.getByRole('button', { name: 'Forget displayed code' }).click();
  await page.getByRole('button', { name: 'Refresh security posture' }).click();
  await expect(page.getByText('Security posture checked again.')).toBeVisible();
  const findings = page.getByRole('list', { name: 'Security findings' });
  await expect(findings).toContainText(
    'The workspace owner has no two-factor authentication'
  );
  await expect(page.getByText(/^Score \d+ of 100$/)).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
});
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
test('lockout/tagout holds work until every isolation is recorded and prints the permit', async ({
  page,
  request,
}) => {
  const email = `isolation-${randomUUID()}@example.test`;
  const password = 'Browser-test-only-password-2026';
  const result = await request.post('/api/v1/auth/register', {
    headers: { Origin: 'http://127.0.0.1:9310' },
    data: {
      name: 'Isolation fixture',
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
  await page.getByLabel('Asset name').fill('Browser press');
  await page.getByLabel('Equipment type', { exact: true }).fill('Press');
  await page.getByRole('button', { name: 'Register asset' }).click();
  await expect(page.getByRole('status')).toContainText('Asset registered.');
  // A planner writes the press's isolation procedure, point by point.
  await page.getByText('Isolation procedure for Browser press').click();
  const procedure = page
    .locator('details')
    .filter({ hasText: 'Isolation procedure for Browser press' });
  for (const [energy, location, method, verification] of [
    [
      'electrical',
      'MCC-3, bucket 12',
      'Open the breaker, fit a lock and tag',
      'Press start; nothing moves',
    ],
    ['gravity', 'Ram', 'Lower onto the safety blocks', 'Ram rests on blocks'],
  ]) {
    await procedure
      .getByLabel('Energy type for Browser press')
      .selectOption(energy);
    await procedure
      .getByLabel('Where to isolate on Browser press')
      .fill(location);
    await procedure.getByLabel('How to isolate on Browser press').fill(method);
    await procedure
      .getByLabel('How to verify on Browser press')
      .fill(verification);
    await procedure
      .getByRole('button', { name: 'Add isolation point' })
      .click();
    await expect(page.getByRole('status')).toContainText(
      'Isolation point added.'
    );
  }
  await expect(procedure).toContainText('2. Gravity - Ram');
  await page
    .getByLabel('Work order title', { exact: true })
    .fill('Change press die');
  await page
    .getByLabel('Related asset')
    .selectOption({ label: 'Browser press' });
  await page.getByRole('button', { name: 'Create work order' }).click();
  await expect(page.getByRole('status')).toContainText('Work order created.');
  // Nothing starts before the press is isolated.
  await page.getByRole('button', { name: 'Start work' }).click();
  await expect(
    page
      .getByRole('alert')
      .filter({ hasText: 'Browser press has an isolation procedure.' })
  ).toBeVisible();
  await page
    .getByText(
      'Permit to work for Change press die: needed before work starts, none issued'
    )
    .click();
  const permit = page
    .locator('details')
    .filter({ hasText: 'Permit to work for Change press die' });
  await permit
    .getByLabel('Permit note for Change press die')
    .fill('Die change, day shift');
  await permit.getByRole('button', { name: 'Issue permit' }).click();
  await expect(page.getByRole('status')).toContainText(
    'PTW-000001 issued for Change press die.'
  );
  await expect(
    page.getByRole('table', { name: 'Permits in force' })
  ).toContainText('0 of 2 isolated - not safe to work');
  await permit
    .getByLabel('Name on the lock for Change press die')
    .fill('Ana Ruiz');
  for (const [position, step] of [
    [1, 'applied'],
    [1, 'verified'],
    [2, 'applied'],
    [2, 'verified'],
  ]) {
    await permit
      .getByRole('button', { name: `Confirm point ${position} ${step}` })
      .click();
    await expect(page.getByRole('status')).toContainText(
      `Point ${position} ${step} on PTW-000001.`
    );
  }
  await expect(permit).toContainText('PTW-000001 in force, isolated');
  await page.getByRole('button', { name: 'Start work' }).click();
  await page.getByRole('button', { name: 'Complete', exact: true }).click();
  await expect(
    page.getByRole('alert').filter({
      hasText: 'close PTW-000001 before completing this work',
    })
  ).toBeVisible();
  const isolatedAudit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(isolatedAudit.violations).toEqual([]);
  for (const position of [2, 1]) {
    await permit
      .getByRole('button', { name: `Confirm point ${position} removed` })
      .click();
    await expect(page.getByRole('status')).toContainText(
      `Point ${position} removed on PTW-000001.`
    );
  }
  await permit.getByRole('button', { name: 'Close PTW-000001' }).click();
  await expect(page.getByRole('status')).toContainText('PTW-000001 closed.');
  await page.getByRole('button', { name: 'Complete', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Reopen' })).toBeVisible();
  await expect(page.getByText('No permits in force.')).toBeVisible();
  // The permit prints with what was recorded and blanks for signatures.
  const printed = await permit
    .getByRole('link', { name: 'Print PTW-000001' })
    .getAttribute('href');
  await page.goto(printed!);
  await expect(
    page.getByRole('heading', { name: 'Permit to work PTW-000001' })
  ).toBeVisible();
  await expect(
    page.getByText(/^Closed by Isolation fixture at /)
  ).toBeVisible();
  await expect(
    page.getByRole('table', {
      name: 'Isolation points, applied in order and removed in reverse',
    })
  ).toContainText('Ana Ruiz');
  await expect(
    page.getByRole('table', { name: 'Signatures' }).getByRole('row')
  ).toHaveCount(5);
  const printAudit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(printAudit.violations).toEqual([]);
});
test('criticality assessments set the class, the risk matrix and the default priority', async ({
  page,
  request,
}) => {
  const email = `criticality-${randomUUID()}@example.test`;
  const password = 'Browser-test-only-password-2026';
  const result = await request.post('/api/v1/auth/register', {
    headers: { Origin: 'http://127.0.0.1:9310' },
    data: {
      name: 'Criticality fixture',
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
  await page.getByLabel('Asset name').fill('Browser boiler');
  await page.getByLabel('Equipment type', { exact: true }).fill('Boiler');
  await page.getByRole('button', { name: 'Register asset' }).click();
  await expect(page.getByRole('status')).toContainText('Asset registered.');
  const matrix = page.getByRole('table', {
    name: 'Risk matrix: assets by likelihood and consequence',
  });
  await expect(
    page.getByRole('region', { name: 'Not assessed' })
  ).toContainText('Browser boiler (Boiler)');
  // A planner scores the boiler: catastrophic for safety, a failure possible.
  await page.getByText('Criticality of Browser boiler: not assessed').click();
  const panel = page
    .locator('details')
    .filter({ hasText: 'Criticality of Browser boiler' });
  await panel
    .getByLabel('Safety consequence for Browser boiler')
    .selectOption('5');
  await panel
    .getByLabel('Production consequence for Browser boiler')
    .selectOption('3');
  await panel
    .getByLabel('Likelihood of failure for Browser boiler')
    .selectOption('3');
  await panel
    .getByLabel('Basis for the scores of Browser boiler')
    .fill('Steam release at the operator panel');
  await panel
    .getByRole('button', { name: 'Save assessment of Browser boiler' })
    .click();
  await expect(page.getByRole('status')).toContainText(
    'Browser boiler assessed as class A (risk 15).'
  );
  await expect(
    page.getByText('Criticality of Browser boiler: class A, risk 15 of 25')
  ).toBeVisible();
  await expect(
    matrix
      .getByRole('row', { name: /^Likelihood 3/ })
      .getByRole('cell')
      .nth(4)
  ).toContainText('1 asset, class A');
  await expect(
    page.getByRole('region', {
      name: 'Class A: risk 15 and above, high priority',
    })
  ).toContainText('Browser boiler (Boiler): risk 15');
  // Work on the boiler without a chosen priority opens at the class's priority.
  await page.getByLabel('Work order title').fill('Check the burner');
  await page
    .getByLabel('Related asset')
    .selectOption({ label: 'Browser boiler' });
  await expect(page.getByLabel('Priority', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Create work order' }).click();
  await expect(page.getByRole('status')).toContainText('Work order created.');
  const order = page
    .getByRole('listitem')
    .filter({ hasText: 'Check the burner' });
  await expect(order).toContainText('Class A');
  await expect(order).toContainText('high priority - open');
  const audit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(audit.violations).toEqual([]);
});
for (const route of [
  '/dashboard/line',
  '/dashboard/planning',
  '/dashboard/account',
  '/dashboard/reporting',
]) {
  test(`accessibility checks ${route}`, async ({ page }) => {
    await page.goto(route);
    if (route.endsWith('/account'))
      await expect(
        page.getByRole('button', { name: 'Sign in', exact: true })
      ).toBeVisible();
    if (route.endsWith('/planning') || route.endsWith('/line'))
      await expect(page.getByRole('table')).toBeVisible();
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(result.violations).toEqual([]);
  });
}

test('dashboard charts and station layout survive client navigation on the upgraded runtime', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/dashboard');
  await expect(
    page.getByRole('heading', { name: 'Dashboard', exact: true })
  ).toBeVisible();
  await expect(
    page.getByText('Production Overview', { exact: true })
  ).toBeVisible();
  await expect(page.locator('.recharts-surface').first()).toBeVisible();
  await page.getByRole('link', { name: 'Plan capacity', exact: true }).click();
  await expect(page.getByRole('table')).toBeVisible();
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await expect(
    page.getByText('Live Production Line', { exact: true })
  ).toBeVisible();
  expect(errors).toEqual([]);
});

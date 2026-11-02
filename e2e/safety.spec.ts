import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';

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

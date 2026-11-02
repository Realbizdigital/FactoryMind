import { test, expect } from '@playwright/test';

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

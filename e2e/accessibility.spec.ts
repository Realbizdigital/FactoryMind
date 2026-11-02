import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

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

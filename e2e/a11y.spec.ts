import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createE2eDbClient, loginViaUi, seedUserWithRoles } from './helpers';

async function expectNoSeriousA11yIssues(page: Page, routeLabel: string): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const severe = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  if (severe.length > 0) {
    const summary = severe
      .map(
        (v) =>
          `[${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} node(s): ${v.nodes
            .slice(0, 3)
            .map((n) => n.target.join(' '))
            .join('; ')})`,
      )
      .join('\n');
    throw new Error(`Accessibility violations on ${routeLabel}:\n${summary}`);
  }
}

test.describe('Phase 2 WCAG 2.2 AA axe-core accessibility verification', () => {
  test('public routes (/, /login, /register including validation error state)', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNoSeriousA11yIssues(page, '/');

    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign in to StoreFront' })).toBeVisible();
    await expectNoSeriousA11yIssues(page, '/login');

    await page.goto('/register');
    await expect(
      page.getByRole('heading', { name: 'Create your StoreFront account' }),
    ).toBeVisible();
    await expectNoSeriousA11yIssues(page, '/register (initial)');

    // Trigger inline password policy validation error state and scan alert/aria-invalid.
    await page.getByLabel('Full name').fill('Test Buyer');
    await page.getByLabel('Email address').fill('short@example.com');
    await page.getByLabel('Password').fill('too short');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expectNoSeriousA11yIssues(page, '/register (validation error)');
  });

  test('customer account routes, vendor application, and forbidden admin guard', async ({
    browser,
  }) => {
    const db = createE2eDbClient();
    await db.connect();
    const customer = await seedUserWithRoles(db, ['CUSTOMER'], 'a11y-cust');
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await loginViaUi(page, customer.email, customer.password);

      await expect(page.getByRole('heading', { name: 'Your Profile' })).toBeVisible();
      await expectNoSeriousA11yIssues(page, '/me');

      await page.goto('/me/sessions');
      await expect(page.getByRole('heading', { name: 'Active Sessions' })).toBeVisible();
      await expectNoSeriousA11yIssues(page, '/me/sessions');

      // Empty addresses state
      await page.goto('/me/addresses');
      await expect(
        page.getByRole('heading', { name: 'Saved Addresses', exact: true }),
      ).toBeVisible();
      await expectNoSeriousA11yIssues(page, '/me/addresses (empty)');

      // Loaded addresses state
      await page.getByLabel('Label').fill('Home');
      await page.getByLabel('Recipient name').fill('Priya Buyer');
      await page.getByLabel('Address line 1').fill('12 MG Road');
      await page.getByLabel('City').fill('Pune');
      await page.getByLabel('6-digit PIN code').fill('411001');
      await page.getByLabel('Indian phone number').fill('+919876543210');
      await page.getByRole('button', { name: 'Save address' }).click();
      await expect(page.getByText('Delivery address saved.')).toBeVisible();
      await expectNoSeriousA11yIssues(page, '/me/addresses (loaded)');

      await page.goto('/vendor/apply');
      await expect(page.getByRole('heading', { name: 'Become a StoreFront Vendor' })).toBeVisible();
      await expectNoSeriousA11yIssues(page, '/vendor/apply');

      // Submit a vendor application so admin review modal has a live PENDING row to test.
      await page.getByLabel('Proposed store name').fill(`A11y Clay Studio ${Date.now()}`);
      await page.getByLabel('Business contact email').fill('clay-a11y@example.com');
      await page
        .getByLabel('Store description')
        .fill('Handcrafted ceramic bowls and kettles produced in Pune for testing.');
      await page.getByRole('button', { name: 'Submit application' }).click();
      await expect(page.getByText('Vendor application submitted for admin review.')).toBeVisible();

      // Forbidden state: CUSTOMER attempting admin route.
      await page.goto('/admin/applications');
      await expect(page.getByRole('heading', { name: 'Access Denied' })).toBeVisible();
      await expectNoSeriousA11yIssues(page, '/admin/applications (forbidden)');
    } finally {
      await context.close();
      await db.end();
    }
  });

  test('admin governance routes and modal open states', async ({ browser }) => {
    const db = createE2eDbClient();
    await db.connect();
    const admin = await seedUserWithRoles(db, ['CUSTOMER', 'SUPER_ADMIN'], 'a11y-admin');
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await loginViaUi(page, admin.email, admin.password);

      await page.goto('/admin/applications');
      await expect(
        page.getByRole('heading', { name: 'Vendor Applications', exact: true }),
      ).toBeVisible();
      await expectNoSeriousA11yIssues(page, '/admin/applications (loaded)');

      const approveBtn = page.getByRole('button', { name: 'Approve' }).first();
      if (await approveBtn.isVisible()) {
        await approveBtn.click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await expectNoSeriousA11yIssues(page, '/admin/applications (modal open)');
        await page.getByRole('button', { name: 'Cancel' }).click();
      }

      await page.goto('/admin/users');
      await expect(page.getByRole('heading', { name: 'Users & Roles', exact: true })).toBeVisible();
      await expectNoSeriousA11yIssues(page, '/admin/users (loaded)');

      const roleBtn = page.getByRole('button', { name: /ADMIN_OPS/ }).first();
      if (await roleBtn.isVisible()) {
        await roleBtn.click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await expectNoSeriousA11yIssues(page, '/admin/users (modal open)');
        await page.getByRole('button', { name: 'Cancel' }).click();
      }

      await page.goto('/admin/audit-logs');
      await expect(page.getByRole('heading', { name: 'Audit Logs', exact: true })).toBeVisible();
      await expectNoSeriousA11yIssues(page, '/admin/audit-logs (loaded)');
    } finally {
      await context.close();
      await db.end();
    }
  });
});

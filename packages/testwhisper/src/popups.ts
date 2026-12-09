import type { Page } from '@playwright/test';
import type { ResolvedConfig } from './config';
import { whyBlocked } from './guardrails';

/**
 * Healing layer 2: cookie banners and "Got it" popups are closed by themselves, before any step, without the AI.
 * The buttons are listed in ai.config (dismissButtons). A button the guardrails block is never clicked.
 */
export async function closePopups(page: Page, config: ResolvedConfig) {
  for (const name of config.dismissButtons) {
    if (whyBlocked(name, config)) continue;
    const button = page.getByRole('button', { name, exact: true }).first();
    await page
      .addLocatorHandler(button, async () => {
        await button.click({ timeout: 2000 }).catch(() => {});
      }, { noWaitAfter: true })
      .catch(() => {});
  }
}

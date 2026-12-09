// @ts-check
import { expect } from '@playwright/test';

/** One class per page: the locators and actions of that page live here, not in the tests. */
export class HomePage {
  /** @param {import('@playwright/test').Page} page */
  constructor(page) {
    this.page = page;
  }

  async open() {
    const response = await this.page.goto('/');
    expect(response?.ok(), `The home page answered with ${response?.status()}`).toBe(true);
  }

  get title() {
    return this.page.title();
  }
}

import type { Frame, Locator } from '@playwright/test';
import type { ResolvedConfig } from './config';
import { isAllowedUrl, isSensitiveField, submitHint, whyBlocked } from './guardrails';
import { describeElements, describeFields, describeFocus } from './page-scripts';

/**
 * The AI's "hands". Each tool returns text that the AI reads before choosing its next step.
 * A guardrail stops the whole instruction by throwing BlockedError; every other problem is reported as FAILED.
 */

/** Tool inputs: 'string', 'number', 'boolean', or a list of allowed words. */
export type ToolInput = 'string' | 'number' | 'boolean' | readonly string[];
export type ToolArgs = Record<string, any>;

export type Tool = {
  description: string;
  input: Record<string, ToolInput>;
  run: (args: ToolArgs) => Promise<string | void>;
};

/** A tool you add in ai.config.ts. Return a short sentence that tells the AI what happened. */
export type CustomTool = {
  description: string;
  input?: Record<string, ToolInput>;
  run: (args: ToolArgs, context: { frame: Frame; page: ReturnType<Frame['page']> }) => Promise<string | void>;
};

export const TOOL_NAMES = [
  'openWebsite', 'getPageElements', 'clickElement', 'typeText', 'selectOption', 'setCheckbox', 'hoverElement',
  'pressKey', 'scrollPage', 'goBack', 'waitForText', 'readPageText', 'takeScreenshot',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export class BlockedError extends Error {}

export type ToolContext = {
  // The main frame of the page under test
  frame: Frame;
  config: ResolvedConfig;
  saveScreenshot: (name: string, image: Buffer) => Promise<void>;
};

const TIMEOUT = 5000;
const CLICKABLE = ['button', 'link', 'tab', 'menuitem', 'combobox', 'option'] as const;
const MOVE_KEYS = ['Tab', 'Shift+Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'];
const PRESS_KEYS = ['Enter', 'Space'];

/** Whole name, ignoring upper/lower case and spacing. CSS can show "Log in" as "LOG IN". */
export function wholeName(label: string): RegExp {
  const escaped = label.trim().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`^\\s*${escaped}\\s*$`, 'i');
}

export function createTools({ frame, config, saveScreenshot }: ToolContext): Record<string, Tool> {
  const page = frame.page();

  function checkSite(url = frame.url()) {
    if (!isAllowedUrl(url, config)) {
      throw new BlockedError(`${url} is not an allowed site. Allowed: ${config.allowedHosts.join(', ') || config.baseURL}`);
    }
  }

  // Exact name first ("Name"), then a name that contains it ("Name *")
  async function find(locate: (name: string | RegExp) => Locator, name: string): Promise<Locator> {
    const exact = locate(wholeName(name));
    const partial = locate(name);
    await exact.or(partial).first().waitFor({ state: 'attached', timeout: TIMEOUT });
    return (await exact.count()) ? exact.first() : partial.first();
  }

  const findClickable = (label: string) =>
    find(
      (name) =>
        CLICKABLE.map((role) => frame.getByRole(role, { name }))
          .reduce((all, next) => all.or(next))
          // Skip hidden copies, such as a closed mobile menu
          .filter({ visible: true }),
      label,
    );

  // Check what the element REALLY is, not only what the AI called it
  async function checkClick(target: Locator, label: string) {
    const [{ name, sendsForm }] = await target.evaluateAll(describeElements);
    const reason = whyBlocked(label, config) ?? whyBlocked(name, config);
    if (reason) throw new BlockedError(reason);
    if (sendsForm && !config.allowFormSubmit) throw new BlockedError(submitHint(name || label));
  }

  async function findField(field: string) {
    const inputs = frame.locator('input, textarea, [contenteditable="true"]').filter({ visible: true });
    const target = await find((name) => inputs.and(frame.getByLabel(name).or(frame.getByPlaceholder(name))), field);
    const hints = await target.evaluate((element) =>
      ['type', 'name', 'id', 'autocomplete', 'placeholder', 'aria-label'].map((key) => element.getAttribute(key) ?? '').join(' '),
    );
    return { target, hints: `${field} ${hints}`, isPassword: (await target.getAttribute('type')) === 'password' };
  }

  async function settle() {
    // Give the page a moment to react, so the AI is told the new address
    await frame.waitForTimeout(500);
    await frame.waitForLoadState('domcontentloaded').catch(() => {});
  }

  const tools: Record<string, Tool> = {
    openWebsite: {
      description: `Opens a page. Use a full address, or a path such as "/login" on ${config.baseURL}`,
      input: { url: 'string' },
      run: async ({ url }) => {
        const address = new URL(url, config.baseURL).href;
        checkSite(address);
        await frame.goto(address, { waitUntil: 'domcontentloaded' });
        return `Page title: "${await frame.title()}"`;
      },
    },
    getPageElements: {
      description: 'Lists the visible buttons, links and form fields, so you know the exact names to use',
      input: {},
      run: async () => {
        checkSite();
        const names = async (role: 'button' | 'link' | 'tab') => {
          const found = await frame.getByRole(role).filter({ visible: true }).evaluateAll(describeElements);
          return [...new Set(found.map((e) => e.name).filter((n) => n && n.length <= 80))].slice(0, 40);
        };
        const fields = await frame.locator('input:not([type="hidden"]), textarea, select').filter({ visible: true }).evaluateAll(describeFields);
        return JSON.stringify({ buttons: await names('button'), links: await names('link'), tabs: await names('tab'), fields });
      },
    },
    clickElement: {
      description: 'Clicks a visible button, link, tab or menu item by its text',
      input: { label: 'string' },
      run: async ({ label }) => {
        checkSite();
        const target = await findClickable(label);
        await checkClick(target, label);
        await target.click({ timeout: TIMEOUT });
        await settle();
      },
    },
    typeText: {
      description: 'Types text into a field, found by its label or placeholder. Replaces the old text. Dates: YYYY-MM-DD',
      input: { field: 'string', text: 'string' },
      run: async ({ field, text }) => {
        checkSite();
        const { target, hints } = await findField(field);
        if (isSensitiveField(hints)) {
          throw new BlockedError(`"${field}" is a password or card field. For a test password, add its .env name to "secrets" in ai.config.`);
        }
        await target.fill(text, { timeout: TIMEOUT });
      },
    },
    selectOption: {
      description: 'Chooses an option in a dropdown by its visible text',
      input: { dropdown: 'string', option: 'string' },
      run: async ({ dropdown, option }) => {
        checkSite();
        const target = await find((name) => frame.locator('select').and(frame.getByLabel(name)), dropdown);
        await target.selectOption({ label: option }, { timeout: TIMEOUT });
      },
    },
    setCheckbox: {
      description: 'Ticks or unticks a checkbox or switch, or selects a radio button (checked: true)',
      input: { label: 'string', checked: 'boolean' },
      run: async ({ label, checked }) => {
        checkSite();
        const target = await find(
          (name) => frame.getByRole('checkbox', { name }).or(frame.getByRole('radio', { name })).or(frame.getByRole('switch', { name })),
          label,
        );
        await target.setChecked(checked, { timeout: TIMEOUT });
      },
    },
    hoverElement: {
      description: 'Moves the mouse over a button or link, for example to open a menu',
      input: { label: 'string' },
      run: async ({ label }) => {
        checkSite();
        await (await findClickable(label)).hover({ timeout: TIMEOUT });
      },
    },
    pressKey: {
      description: 'Presses one keyboard key',
      input: { key: [...MOVE_KEYS, ...PRESS_KEYS] },
      run: async ({ key }) => {
        checkSite();
        if (PRESS_KEYS.includes(key)) {
          // Enter and Space can press a button or send a form, so they follow the same rules as a click
          const focus = await frame.evaluate(describeFocus);
          const reason = whyBlocked(focus.name, config);
          if (reason) throw new BlockedError(reason);
          if (focus.inForm && !config.allowFormSubmit) throw new BlockedError(submitHint(focus.name || key));
        }
        await page.keyboard.press(key);
        await settle();
      },
    },
    scrollPage: {
      description: 'Scrolls the page up or down by about one screen',
      input: { direction: ['up', 'down'] },
      run: async ({ direction }) => {
        checkSite();
        const position = await frame.evaluate((down) => {
          window.scrollBy({ top: (down ? 0.8 : -0.8) * window.innerHeight, behavior: 'instant' });
          return Math.round((100 * window.scrollY) / Math.max(1, document.documentElement.scrollHeight - window.innerHeight));
        }, direction === 'down');
        return `The page is now at ${position}%`;
      },
    },
    goBack: {
      description: 'Goes back to the previous page',
      input: {},
      // No checkSite: going back is how the AI returns from another site
      run: async () => {
        await frame.evaluate(() => history.back());
        await settle();
      },
    },
    waitForText: {
      description: 'Waits up to 10 seconds for text to appear. Use it to check a message or result',
      input: { text: 'string' },
      run: async ({ text }) => {
        checkSite();
        await frame.getByText(text).filter({ visible: true }).first().waitFor({ timeout: 10_000 });
        return `The text "${text}" is visible`;
      },
    },
    readPageText: {
      description: 'Reads the visible text of the page, for example to check a price or message',
      input: {},
      run: async () => {
        checkSite();
        return (await frame.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 4000);
      },
    },
    takeScreenshot: {
      description: 'Saves a screenshot to the test report',
      input: { name: 'string' },
      run: async ({ name }) => {
        checkSite();
        await saveScreenshot(name, await page.screenshot());
      },
    },
  };

  for (const name of config.disabledTools) delete tools[name];

  // Only offered when the project has secrets. The AI knows the name, never the value.
  if (config.secrets.length) {
    tools.typeSecret = {
      description: 'Types a saved secret into a password field. You only know its name, never its value',
      input: { field: 'string', secretName: config.secrets },
      run: async ({ field, secretName }) => {
        checkSite();
        const value = process.env[secretName];
        if (!value) throw new BlockedError(`The secret ${secretName} is empty. Set it in .env (or as a CI secret).`);
        const { target, isPassword } = await findField(field);
        // In a normal field the value would be readable on the page
        if (!isPassword) throw new BlockedError(`"${field}" is not a password field, so a secret may not be typed there.`);
        await target.fill(value, { timeout: TIMEOUT }).catch(() => {
          // Playwright errors can contain the typed value
          throw new Error(`Could not type into "${field}"`);
        });
      },
    };
  }

  for (const [name, custom] of Object.entries(config.tools)) {
    tools[name] = {
      description: custom.description,
      input: custom.input ?? {},
      run: async (args) => {
        checkSite();
        return custom.run(args, { frame, page });
      },
    };
  }
  return tools;
}

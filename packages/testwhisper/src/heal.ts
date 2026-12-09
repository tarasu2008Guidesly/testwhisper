import type { Frame } from '@playwright/test';
import type { ResolvedConfig } from './config';
import { isAllowedUrl, whyBlocked } from './guardrails';
import { askModel } from './llm';
import { describeElements } from './page-scripts';

const CLICKABLE = 'button, a[href], [role="button"], [role="link"], [role="tab"], [role="menuitem"], input[type="submit"], input[type="button"]';

/** The AI gets a numbered list of what is really on the page and answers with numbers, so it cannot invent an element. */
async function choose(config: ResolvedConfig, names: string[], question: string): Promise<string[]> {
  if (!names.length) return [];
  const list = names.map((name, index) => `${index + 1}. ${name}`).join('\n');
  const reply = await askModel(config, [{ role: 'user', content: `${question}\n\nElements on the page:\n${list}` }]);
  const numbers = (reply.content.match(/\d+/g) ?? []).map(Number);
  return [...new Set(numbers.map((number) => names[number - 1]).filter(Boolean))];
}

async function readClickables(frame: Frame, config: ResolvedConfig) {
  if (!isAllowedUrl(frame.url(), config)) throw new Error(`${frame.url()} is not an allowed site.`);
  const all = frame.locator(CLICKABLE).filter({ visible: true });
  return { all, found: await all.evaluateAll(describeElements) };
}

const uniqueNames = (names: string[]) => [...new Set(names)].filter((name) => name && name.length <= 80).slice(0, 80);

/** A click failed: find the renamed element and click it. Unsafe elements are not offered. Returns its name, or null. */
export async function healClickOn(frame: Frame, brokenLocator: string, config: ResolvedConfig): Promise<string | null> {
  const { all, found } = await readClickables(frame, config);
  const safe = found.filter((e) => !whyBlocked(e.name, config) && (config.allowFormSubmit || !e.sendsForm)).map((e) => e.name);
  const [choice] = await choose(
    config,
    uniqueNames(safe),
    `A UI test could not find this element to click: ${brokenLocator}
It was probably renamed. Which element below is the same one with a new name?
Reply with ONLY its number, or 0 if none of them clearly matches.`,
  );
  if (!choice) return null;
  await all.nth(found.findIndex((e) => e.name === choice)).click({ timeout: 5000 });
  return choice;
}

/** Find buttons and links that match a description. Nothing is clicked. */
export async function observe(frame: Frame, description: string, config: ResolvedConfig): Promise<string[]> {
  const { found } = await readClickables(frame, config);
  return choose(
    config,
    uniqueNames(found.map((e) => e.name)),
    `Which elements below match this description: ${description}\nReply with ONLY their numbers, separated by commas, or 0 if none match.`,
  );
}

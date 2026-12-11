/**
 * Simple steps that need no AI: one action, and what to act on is clear from the words.
 *
 *   Click "Continue"            Click the Sign in button        Tap "Menu"
 *   Hover over "More"           Move the mouse over "Products"
 *   Type "Sam Lee" in Full Name Enter "lamp" into the "Search" field    Fill Email with "a@b.c"
 *   Choose "Boat trip" in Trip  Select "India" from the Country dropdown
 *   Tick "I need a guide"       Untick "Newsletter"
 *   Press Enter                 Press the Escape key
 *
 * The runner gives these to the same browser tool the AI would use (same guardrails, same generated code),
 * without asking the AI. When the element is not found, the AI takes over as before.
 * Anything with more in it ("…and press Enter", "…10 times", "the first product", a secret) goes to the AI.
 */

export type DirectAction = { tool: 'clickElement' | 'hoverElement' | 'typeText' | 'selectOption' | 'setCheckbox' | 'pressKey'; args: Record<string, string | boolean> };

const Q = `["“]([^"”]+)["”]`;
/** An unquoted name: 1 to 4 words, none that makes it a description rather than a name */
const NAME = `([\\p{L}\\p{N}][\\p{L}\\p{N}'’&.+-]*(?:\\s+[\\p{L}\\p{N}'’&.+-]+){0,3}?)`;
// Words like "in" and "to" are allowed: buttons are called "Sign in" and "Add to cart"
const NOT_A_NAME = /\b(and|then|if|until|again|times?|first|second|third|last|next|any|every|each|all|some|that|which|or|it|them|while|secret|random|another)\b/i;
const KINDS = `(?:\\s+(?:button|link|tab|menu item|menu|icon|option|item))?`;
const FIELD_KINDS = `(?:\\s+(?:field|box|input|text ?box|area|dropdown|list|select|menu))?`;
const KEYS: Record<string, string> = { enter: 'Enter', return: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape', space: 'Space', 'arrow up': 'ArrowUp', 'arrow down': 'ArrowDown', 'arrow left': 'ArrowLeft', 'arrow right': 'ArrowRight', 'page up': 'PageUp', 'page down': 'PageDown', home: 'Home', end: 'End' };

const target = (quoted?: string, plain?: string): string | null => {
  if (quoted) return quoted.trim();
  if (!plain || NOT_A_NAME.test(plain)) return null;
  return plain.trim();
};

const rx = (source: string) => new RegExp(`^${source}\\.?$`, 'iu');

const CLICK = rx(`(?:click|tap|press)\\s+(?:on\\s+)?(?:the\\s+)?(?:${Q}|${NAME})${KINDS}`);
const HOVER = rx(`(?:hover|mouse)\\s+(?:over|on)\\s+(?:the\\s+)?(?:${Q}|${NAME})${KINDS}|move the mouse (?:over|to|onto) (?:the\\s+)?(?:${Q}|${NAME})${KINDS}`);
const TYPE = rx(`(?:type|enter|write|fill in)\\s+${Q}\\s+(?:in|into)\\s+(?:the\\s+)?(?:${Q}|${NAME})${FIELD_KINDS}`);
const FILL = rx(`fill\\s+(?:in\\s+)?(?:the\\s+)?(?:${Q}|${NAME})${FIELD_KINDS}\\s+with\\s+${Q}`);
const CHOOSE = rx(`(?:choose|select|pick)\\s+${Q}\\s+(?:in|from)\\s+(?:the\\s+)?(?:${Q}|${NAME})${FIELD_KINDS}`);
const TICK = rx(`(tick|untick|uncheck)\\s+(?:the\\s+)?(?:${Q}|${NAME})(?:\\s+(?:box|checkbox|option|switch))?`);
const KEY = rx(`press\\s+(?:the\\s+)?(enter|return|tab|escape|esc|space|arrow up|arrow down|arrow left|arrow right|page up|page down|home|end)(?:\\s+key)?`);

/** The action of a simple step, or null when the AI should do it. */
export function directAction(line: string): DirectAction | null {
  const text = line.trim();
  // Checks are done elsewhere, and "Check the box" is ambiguous with them
  if (/^(check|verify|expect|assert|ensure|confirm|make sure|see)\b/i.test(text)) return null;
  let m: RegExpMatchArray | null;

  if ((m = text.match(KEY))) return { tool: 'pressKey', args: { key: KEYS[m[1].toLowerCase()] } };

  if ((m = text.match(CLICK))) {
    const label = target(m[1], m[2]);
    return label ? { tool: 'clickElement', args: { label } } : null;
  }
  if ((m = text.match(HOVER))) {
    const label = target(m[1] ?? m[3], m[2] ?? m[4]);
    return label ? { tool: 'hoverElement', args: { label } } : null;
  }
  if ((m = text.match(TYPE))) {
    const field = target(m[2], m[3]);
    return field ? { tool: 'typeText', args: { field, text: m[1] } } : null;
  }
  if ((m = text.match(FILL))) {
    const field = target(m[1], m[2]);
    return field ? { tool: 'typeText', args: { field, text: m[3] } } : null;
  }
  if ((m = text.match(CHOOSE))) {
    const dropdown = target(m[2], m[3]);
    return dropdown ? { tool: 'selectOption', args: { dropdown, option: m[1] } } : null;
  }
  if ((m = text.match(TICK))) {
    const label = target(m[2], m[3]);
    return label ? { tool: 'setCheckbox', args: { label, checked: m[1].toLowerCase() === 'tick' } } : null;
  }
  return null;
}

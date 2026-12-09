import type { ResolvedConfig } from './config';

/**
 * What the AI may never do, whatever the test or the web page says.
 * The rules are checked on the REAL element, inside the tools, so the AI cannot talk its way around them.
 */

// Never allowed: money, deleting an account
const ALWAYS_BLOCKED = /\b(pay|pays|paying|payment|payments|paypal|credit card|debit card)\b|\b(delete|close|deactivate)\b.*\baccount\b/i;

// Allowed only with allowOrders
const ORDER =
  /\badd(ed|ing)?\b.*\bto (the |my )?(cart|basket|bag)\b|\bcheck\s?out\b|\b(buy|purchase)\b|\b(place|submit|complete|confirm)\b.*\b(order|booking|reservation)\b|\b(book|order|reserve)\b.*\bnow\b/i;

// Allowed only with allowFormSubmit. Form buttons with other names are caught by checking the element itself.
const SUBMIT = /^\s*(submit|send|send (message|request|enquiry|inquiry)|subscribe)\s*$/i;

// Never typed by the AI. Passwords go through typeSecret instead.
const SENSITIVE_FIELD = /pass(word|code)|\bcard\b.*\b(number|no)\b|credit card|debit card|\bcvv\b|\bcvc\b|security code|\bcc-/i;

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Returns why the action is blocked, or null when it is fine. */
export function whyBlocked(label: string, config: ResolvedConfig): string | null {
  const text = flat(label);
  if (ALWAYS_BLOCKED.test(text)) return `"${text}" looks like a payment or account deletion, which the AI may never do.`;
  const custom = config.blockedActions.find((word) => text.toLowerCase().includes(word.toLowerCase()));
  if (custom) return `"${text}" is in blockedActions.`;
  if (!config.allowOrders && ORDER.test(text)) return `"${text}" looks like an order. If this is a test site, set allowOrders: true.`;
  if (!config.allowFormSubmit && SUBMIT.test(text)) return submitHint(text);
  return null;
}

export const submitHint = (label: string) =>
  `"${flat(label)}" would send a form. If this is a test site, set allowFormSubmit: true.`;

export function isSensitiveField(hints: string): boolean {
  return SENSITIVE_FIELD.test(hints);
}

/** True only for pages on the allowed sites. */
export function isAllowedUrl(url: string, config: ResolvedConfig): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  // Local files: only the exact page the test is about, never the rest of the computer
  if (parsed.protocol === 'file:') {
    const base = new URL(config.baseURL);
    return base.protocol === 'file:' && base.pathname === parsed.pathname;
  }
  if (!/^https?:$/.test(parsed.protocol)) return false;
  return config.allowedHosts.some((allowed) => {
    if (allowed.startsWith('*.')) return parsed.hostname.endsWith(allowed.slice(1));
    // "localhost:3000" must match the port; "example.com" matches any port
    return allowed.includes(':') ? parsed.host === allowed : parsed.hostname === allowed;
  });
}

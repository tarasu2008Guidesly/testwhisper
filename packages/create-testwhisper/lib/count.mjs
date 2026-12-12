// The install count. Asked once at the end of the setup, and only sent if the user answers yes.
// What is sent: the tool name, its version and whether it was a new project or added to one. Nothing else:
// no name, email, folder, website, AI settings or code. The default answer is no, and nothing is ever saved on the computer.

export const COUNT_URL = 'https://www.whisperstudio.pro/api/count';
export const UPDATES_URL = 'https://www.whisperstudio.pro/updates';

/** Ask only a person at a keyboard: never in CI, with --yes, or when the user switched counting off. */
export function shouldAsk({ interactive, env = process.env }) {
  if (!interactive) return false;
  if (env.CI || env.GITHUB_ACTIONS) return false;
  if (env.DO_NOT_TRACK === '1' || env.TESTWHISPER_NO_COUNT === '1') return false;
  return true;
}

/** The whole message. Easy to read, so anyone can check what leaves the computer. */
export function countMessage(version, kind) {
  return { tool: 'testwhisper', version, kind: kind === 'add' ? 'add' : 'new' };
}

/**
 * Sends the count. Never stops or slows the setup: it waits at most 3 seconds and ignores every error.
 * Returns true if the count arrived.
 */
export async function sendCount(message, { url = COUNT_URL, fetchFn = globalThis.fetch, timeoutMs = 3000 } = {}) {
  try {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** The question at the end of the setup. yesNo is the setup's own y/n question (default: no). */
export async function askToCount({ yesNo, interactive, version, kind, env, send = sendCount }) {
  if (!shouldAsk({ interactive, env })) return false;
  console.log('\n📊 Help us see how many people use testwhisper?');
  console.log('   Sends only: "testwhisper", the version and "new project" or "added". No name, email, code or website.');
  if (!(await yesNo('   Count this install', false))) {
    console.log('   OK, nothing was sent.');
    return false;
  }
  const sent = await send(countMessage(version, kind));
  console.log(sent ? '   Thank you! Counted.' : '   Could not reach the counter. No problem, the setup is not affected.');
  return sent;
}

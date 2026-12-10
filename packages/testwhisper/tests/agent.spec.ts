import { readCpuNotes, writeCpuNotes } from '../dist/llm';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import { runInstruction } from '../dist/agent';
import { resolveConfig, type AiConfig } from '../dist/config';
import { extract } from '../dist/extract';
import { observe } from '../dist/heal';
import { startFakeAi, type FakeReply } from './fake-ai';

const FORM = pathToFileURL(path.join(__dirname, '../practice/form.html')).href;
const PASS: FakeReply = ['finish', { passed: true, summary: 'ok' }];

async function run(page: Page, replies: FakeReply[], config: Partial<AiConfig> = {}) {
  const ai = await startFakeAi(replies);
  const shots: string[] = [];
  try {
    const result = await runInstruction('Do the steps', {
      frame: page.mainFrame(),
      config: resolveConfig({ baseURL: FORM, apiURL: ai.url, ...config }),
      savedStepsDir: test.info().outputPath('saved'),
      saveScreenshot: async (name) => void shots.push(name),
    });
    return { ...result, requests: ai.requests, shots, last: result.steps.at(-1)?.result ?? '' };
  } finally {
    await ai.stop();
  }
}

test('all 13 tools work together', async ({ page }) => {
  const { passed, steps, shots, requests } = await run(
    page,
    [
      ['openWebsite', { url: FORM }],
      ['getPageElements'],
      ['typeText', { field: 'Full Name', text: 'Sam Lee' }],
      ['typeText', { field: 'Email address', text: 'sam@example.com' }],
      ['typeText', { field: 'Date', text: '2030-01-31' }],
      ['selectOption', { dropdown: 'Trip', option: 'City tour' }],
      ['setCheckbox', { label: 'Expert', checked: true }],
      // Small models often send "true" as text
      ['setCheckbox', { label: 'I need a guide', checked: 'true' }],
      ['hoverElement', { label: 'More' }],
      ['clickElement', { label: 'HELP' }],
      ['goBack'],
      ['scrollPage', { direction: 'down' }],
      ['pressKey', { key: 'Tab' }],
      ['readPageText'],
      ['takeScreenshot', { name: 'form' }],
      ['clickElement', { label: 'Continue' }],
      ['waitForText', { text: 'Thank you, Sam Lee' }],
      PASS,
    ],
    { allowFormSubmit: true },
  );
  expect(steps.filter((step) => !step.result.startsWith('SUCCESS'))).toEqual([]);
  expect(passed).toBe(true);
  expect(shots).toEqual(['form']);
  await expect(page.getByRole('status')).toHaveText('Thank you, Sam Lee! Trip: City tour');
  await expect(page.getByPlaceholder('Email address')).toHaveValue('sam@example.com');
  await expect(page.getByLabel('Date')).toHaveValue('2030-01-31');
  await expect(page.getByLabel('Expert')).toBeChecked();
  await expect(page.getByLabel('I need a guide')).toBeChecked();

  const elements = JSON.parse(steps[1].result.match(/\{.*\}/)![0]);
  expect(elements.buttons).toContain('Continue');
  expect(elements.fields).toContainEqual({ field: 'Trip', type: 'select-one', options: ['Choose a trip', 'City tour', 'Boat trip'] });
  // What was typed is not sent back to the AI in the field list
  expect(JSON.stringify(elements)).not.toContain('Sam Lee');
  // Only the newest long page reading stays in the conversation
  expect(JSON.stringify(requests.at(-1).messages)).toContain('old page content removed');
});

test.describe('guardrails', () => {
  test.beforeEach(({ page }) => page.goto(FORM));

  test('a form is not sent unless allowed, even if the button has a harmless name', async ({ page }) => {
    const result = await run(page, [['clickElement', { label: 'Continue' }], PASS]);
    expect(result.passed).toBe(false);
    expect(result.summary).toContain('allowFormSubmit');
    await expect(page.getByRole('status')).toBeEmpty();
  });

  test('Enter follows the same rule', async ({ page }) => {
    await page.getByLabel('Full Name').fill('x');
    const result = await run(page, [['pressKey', { key: 'Enter' }], PASS]);
    expect(result.summary).toContain('allowFormSubmit');
    await expect(page.getByRole('status')).toBeEmpty();
  });

  test('the real button name is checked, not only what the AI calls it', async ({ page }) => {
    await page.setContent(`<button onclick="document.title='BOUGHT'">Add to cart</button>`);
    await page.evaluate(() => history.replaceState(null, '', location.href)).catch(() => {});
    const result = await run(page, [['clickElement', { label: 'Add' }], PASS]);
    expect(result.passed).toBe(false);
    expect(result.summary).toContain('allowOrders');
    await expect(page).not.toHaveTitle('BOUGHT');
  });

  test('payments stay blocked even when orders and forms are allowed', async ({ page }) => {
    await page.setContent('<button>Pay now</button>');
    const result = await run(page, [['clickElement', { label: 'Pay now' }], PASS], { allowOrders: true, allowFormSubmit: true });
    expect(result.summary).toContain('payment');
  });

  test('passwords and card numbers are never typed by the AI', async ({ page }) => {
    for (const field of ['Password', 'Card number']) {
      const result = await run(page, [['typeText', { field, text: 'x' }], PASS]);
      expect(result.summary).toContain('password or card field');
    }
  });

  test('other sites and local files are blocked', async ({ page }) => {
    for (const url of ['https://example.com/', 'file:///etc/passwd', 'javascript:alert(1)']) {
      const result = await run(page, [['openWebsite', { url }], PASS]);
      expect(result.summary, url).toContain('not an allowed site');
    }
  });

  test('a secret is typed, but the AI never sees it', async ({ page }) => {
    process.env.TEST_PASSWORD = 'hunter2-very-secret';
    const result = await run(page, [['typeSecret', { field: 'Password', secretName: 'TEST_PASSWORD' }], ['getPageElements'], ['readPageText'], PASS], { secrets: ['TEST_PASSWORD'] });
    expect(result.passed).toBe(true);
    await expect(page.getByLabel('Password')).toHaveValue('hunter2-very-secret');
    expect(JSON.stringify(result.requests) + JSON.stringify(result.steps)).not.toContain('hunter2');
    const visible = await run(page, [['typeSecret', { field: 'Full Name', secretName: 'TEST_PASSWORD' }], PASS], { secrets: ['TEST_PASSWORD'] });
    expect(visible.summary).toContain('not a password field');
  });
});

test.describe('an unreliable AI cannot make a test pass', () => {
  test.beforeEach(({ page }) => page.goto(FORM));

  test('"passed" without doing anything fails', async ({ page }) => {
    expect((await run(page, [PASS])).passed).toBe(false);
  });
  test('"passed" sent together with a failing step does not count', async ({ page }) => {
    const batch: FakeReply = { batch: [['typeText', { field: 'Full Name', text: 'Sam' }], ['clickElement', { label: 'Nope' }], ['typeText', { field: 'Message', text: 'x' }], PASS as any] };
    const result = await run(page, [batch, ['finish', { passed: false, summary: 'No such button' }]]);
    expect(result).toMatchObject({ passed: false, summary: 'No such button' });
    expect(result.steps).toHaveLength(2);
    await expect(page.getByLabel('Message')).toHaveValue('');
    expect(result.requests[1].messages.filter((message: any) => message.content?.startsWith('SKIPPED'))).toHaveLength(2);
  });
  test('reporting a failure fails', async ({ page }) => {
    const result = await run(page, [['readPageText'], ['finish', { passed: false, summary: 'Price is wrong' }]]);
    expect(result).toMatchObject({ passed: false, summary: 'Price is wrong' });
  });
  test('talking instead of acting gets a reminder, then fails', async ({ page }) => {
    expect((await run(page, ['Sure!', ['readPageText'], PASS])).passed).toBe(true);
    expect((await run(page, ['I think it works.'])).passed).toBe(false);
  });
  test('repeating the same step stops early', async ({ page }) => {
    const result = await run(page, [['clickElement', { label: 'Nope' }]]);
    expect(result.summary).toContain('stuck');
    expect(result.steps).toHaveLength(4);
  });
  test('wrong tool names and inputs are explained to the AI', async ({ page }) => {
    const result = await run(page, [['flyToMoon'], ['clickElement'], ['scrollPage', { direction: 'sideways' }], ['readPageText'], PASS]);
    expect(result.steps.slice(0, 3).every((step) => step.result.startsWith('FAILED'))).toBe(true);
    expect(result.passed).toBe(true);
  });
});

test.describe('saved steps', () => {
  test.beforeEach(({ page }) => page.goto(FORM));
  const steps: FakeReply[] = [['getPageElements'], ['typeText', { field: 'Full Name', text: 'Sam' }], ['clickElement', { label: 'Continue' }], ['waitForText', { text: 'Thank you, Sam' }], PASS];
  const config = { saveSteps: true, allowFormSubmit: true };

  test('the second run needs no AI', async ({ page }) => {
    expect((await run(page, steps, config)).requests).toHaveLength(5);
    await page.reload();
    const second = await run(page, steps, config);
    expect(second).toMatchObject({ passed: true, requests: [] });
    await expect(page.getByRole('status')).toContainText('Thank you, Sam');
  });

  test('when a saved step breaks, the AI takes over and saves the new steps', async ({ page }) => {
    await run(page, steps, config);
    const rename = () => page.reload().then(() => page.getByRole('button', { name: 'Continue' }).evaluate((button) => (button.textContent = 'Next')));
    await rename();
    const repaired = await run(page, [['clickElement', { label: 'Next' }], ['waitForText', { text: 'Thank you, Sam' }], PASS], config);
    expect(repaired.passed, repaired.summary).toBe(true);
    expect(repaired.requests[0].messages.at(-1).content).toContain('already done');
    await rename();
    expect((await run(page, steps, config)).requests).toHaveLength(0);
  });

  test('guardrails also apply to saved steps', async ({ page }) => {
    await run(page, steps, config);
    await page.reload();
    const result = await run(page, steps, { saveSteps: true });
    expect(result.summary).toContain('allowFormSubmit');
    await expect(page.getByRole('status')).toBeEmpty();
  });

  test('steps where the AI judged the text are not saved', async ({ page }) => {
    const reading: FakeReply[] = [['readPageText'], PASS];
    await run(page, reading, config);
    expect((await run(page, reading, config)).requests).toHaveLength(2);
  });
});

test.describe('extract and observe', () => {
  const ask = async (page: Page, reply: string, call: (config: ReturnType<typeof resolveConfig>) => Promise<unknown>) => {
    await page.goto(FORM);
    await page.locator('body').evaluate((body) => (body.innerHTML = '<h1>Boat  trip</h1><p>Total: $1,250.50</p><button>Save</button><button>Cancel</button>'));
    const ai = await startFakeAi([reply]);
    return call(resolveConfig({ baseURL: FORM })).finally(ai.stop);
  };

  test('values are typed and must be on the page', async ({ page }) => {
    const shape = { name: 'string', price: 'number' } as const;
    const read = (reply: string) => ask(page, reply, (config) => extract(page.mainFrame(), 'the trip', shape, config));
    expect(await read('```json\n{"name":"Boat trip","price":"1250.50"}\n```')).toEqual({ name: 'Boat trip', price: 1250.5 });
    await expect(read('{"name":"Boat trip","price":999}')).rejects.toThrow('"price" was not found on the page');
    await expect(read('{"name":null,"price":1250.5}')).rejects.toThrow('"name" was not found');
    await expect(read('Sorry')).rejects.toThrow('did not return readable data');
  });

  test('observe returns only real elements', async ({ page }) => {
    expect(await ask(page, '2, 99', (config) => observe(page.mainFrame(), 'ways to stop', config))).toEqual(['Cancel']);
    expect(await ask(page, '0', (config) => observe(page.mainFrame(), 'x', config))).toEqual([]);
  });
});

test.describe('settings', () => {
  test.beforeEach(({ page }) => page.goto(FORM));

  test('tools can be switched off and added', async ({ page }) => {
    const { requests, steps } = await run(page, [['countFields'], PASS], {
      disabledTools: ['hoverElement'],
      tools: { countFields: { description: 'Counts fields', run: async (_args, { frame }) => `${await frame.locator('input').count()} inputs` } },
    });
    const names = requests[0].tools.map((tool: any) => tool.function.name);
    expect(names).toContain('countFields');
    expect(names).not.toContain('hoverElement');
    expect(steps[0].result).toContain('inputs');
  });

  test('allowed hosts', async () => {
    const { isAllowedUrl } = await import('../dist/guardrails.js');
    const config = resolveConfig({ baseURL: 'http://localhost:3000/app', allowedHosts: ['localhost:3000', '*.example.com'] });
    expect(isAllowedUrl('http://localhost:3000/login', config)).toBe(true);
    expect(isAllowedUrl('http://localhost:9999/', config)).toBe(false);
    expect(isAllowedUrl('https://staging.example.com/', config)).toBe(true);
    expect(isAllowedUrl('https://example.com.evil.test/', config)).toBe(false);
    expect(isAllowedUrl('https://evilexample.com/', config)).toBe(false);
    // Switching the site for one test drops the old site
    const other = resolveConfig({ baseURL: 'https://a.test', allowedHosts: ['a.test'] }, { baseURL: 'https://b.test' });
    expect(other.allowedHosts).toEqual(['b.test']);
  });
});

test.describe('AI service problems', () => {
  test.beforeEach(({ page }) => page.goto(FORM));

  test('Ollama: a crash on the graphics card is retried on the CPU', async ({ page }) => {
    const result = await run(page, [{ status: 500, body: { error: 'connection closed' } }, ['readPageText'], PASS], { model: 'crash-model' });
    expect(result.passed).toBe(true);
    expect(result.requests[0].options.num_gpu).toBeUndefined();
    expect(result.requests.slice(1).every((request) => request.options.num_gpu === 0)).toBe(true);
    // Remembered on this computer: the next runs start on the CPU, with no crash first
    expect(readCpuNotes()['crash-model']).toMatchObject({ reason: 'connection closed' });
    writeCpuNotes({});
    expect(readCpuNotes()).toEqual({});
  });
  test('Ollama: a missing model says how to get it', async ({ page }) => {
    await expect(run(page, [{ status: 404 }], { model: 'abc' })).rejects.toThrow('ollama pull abc');
  });
  test('every other service: the key is sent, and Gemini gets its extra fields back', async ({ page }) => {
    for (const [provider, keyName, model] of [['openai', 'OPENAI_API_KEY'], ['gemini', 'GEMINI_API_KEY'], ['anthropic', 'ANTHROPIC_API_KEY'], ['openrouter', 'OPENROUTER_API_KEY', 'a/b'], ['custom', 'AI_API_KEY', 'local']] as const) {
      process.env[keyName] = 'test';
      const result = await run(page, [['readPageText'], PASS], { provider, model });
      expect(result.passed, provider).toBe(true);
      expect(result.requests[1].messages.at(-2).tool_calls[0].id).toBe('id1');
    }
    expect(() => resolveConfig({ baseURL: 'https://a.test', provider: 'openrouter' })).toThrow('model');
    expect(() => resolveConfig({ baseURL: 'https://a.test', provider: 'custom', model: 'x' })).toThrow('apiURL');
  });
  test('Groq: works, waits when the limit is reached, and needs a key', async ({ page }) => {
    delete process.env.GROQ_API_KEY;
    await expect(run(page, [PASS], { provider: 'groq' })).rejects.toThrow('GROQ_API_KEY');
    process.env.GROQ_API_KEY = 'test';
    const result = await run(page, [{ status: 429, headers: { 'retry-after': '1' } }, ['readPageText'], PASS], { provider: 'groq' });
    expect(result.passed).toBe(true);
    expect(result.requests.at(-1).messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'id2' });
  });
});

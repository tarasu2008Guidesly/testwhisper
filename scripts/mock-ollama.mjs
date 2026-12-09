// A fake Ollama that always plays the same steps. It lets CI test every template without a real AI model.
// Usage: node scripts/mock-ollama.mjs [port]      then set OLLAMA_HOST=127.0.0.1:<port>
import http from 'node:http';

const PRACTICE_STEPS = [
  ['getPageElements', {}],
  ['typeText', { field: 'Full Name', text: 'Sam Lee' }],
  ['selectOption', { dropdown: 'Trip', option: 'City tour' }],
  ['setCheckbox', { label: 'I need a guide', checked: true }],
  ['clickElement', { label: 'Continue' }],
  ['waitForText', { text: 'Thank you, Sam Lee' }],
  ['finish', { passed: true, summary: 'The form was sent.' }],
];
const READ_STEPS = [['readPageText', {}], ['finish', { passed: true, summary: 'The page shows content.' }]];

const done = { passed: true, summary: 'Done.' };
// One line of a test case file is one instruction: tests/cases/practice.md
const LINES = [
  [/^Type "(.+)" in Full Name$/, (name) => [['typeText', { field: 'Full Name', text: name }]]],
  [/^Choose "(.+)" in Trip$/, (trip) => [['selectOption', { dropdown: 'Trip', option: trip }]]],
  [/^Tick "(.+)"$/, (label) => [['setCheckbox', { label, checked: true }]]],
  [/^Choose (Expert|Beginner)$/, (label) => [['setCheckbox', { label, checked: true }]]],
  [/^Click Continue$/, () => [['clickElement', { label: 'Continue' }]]],
];

function stepsFor(instruction) {
  const text = instruction.split('Instruction:\n').pop().trim();
  for (const [pattern, steps] of LINES) {
    const match = text.match(pattern);
    if (match) return [...steps(match[1]), ['finish', done]];
  }
  return /Full Name/.test(text) ? PRACTICE_STEPS : READ_STEPS;
}

const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const reply = (data) => res.setHeader('content-type', 'application/json').end(JSON.stringify(data));
  if (req.url === '/api/tags') return reply({ models: [{ name: 'llama3.2:3b', capabilities: ['tools'] }] });
  const { messages = [], tools = [] } = body ? JSON.parse(body) : {};
  // The doctor offers one tool; a healing question offers none
  if (tools.length === 1) return reply({ message: { tool_calls: [{ function: { name: 'clickElement', arguments: { label: 'Save' } } }] } });
  if (!tools.length) {
    const line = messages.at(-1).content.split('\n').find((text) => /^\d+\. Continue$/.test(text));
    return reply({ message: { content: line ? line.split('.')[0] : '0' } });
  }
  const steps = stepsFor(messages[1].content);
  const [name, args] = steps[Math.min(messages.filter((m) => m.role === 'assistant').length, steps.length - 1)];
  reply({ message: { content: '', tool_calls: [{ function: { name, arguments: args } }] } });
});
const port = Number(process.argv[2] ?? 11999);
server.listen(port, '127.0.0.1', () => console.log(`Fake Ollama on 127.0.0.1:${port}`));

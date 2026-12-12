// Stops a release that contains anything personal. Runs automatically before "npm publish".
//   - keys and .env / .auth files
//   - email addresses, GitHub profiles and personal folders
//   - websites that are not on the list below
//   - files of the private version (other languages)
//   - your own words from .release-private.txt (one per line: your name, company, test website). That file is never committed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Official pages that users need, and reserved example names
const ALLOWED_HOSTS = [
  'github.com',
  'localhost', '127.0.0.1', 'example.com', 'staging.example.com', 'playwright.dev',
  // Reserved names used by the security checks: a fake origin for the CORS check, and the cloud metadata address of the SSRF test case
  'example.org', 'testwhisper.invalid', '169.254.169.254',
  'api.groq.com', 'console.groq.com', 'api.openai.com', 'platform.openai.com', 'generativelanguage.googleapis.com', 'aistudio.google.com',
  'api.anthropic.com', 'console.anthropic.com', 'openrouter.ai', 'ollama.com', 'nodejs.org',
  // The project's own website: the opt-in install count and the email updates page
  'www.whisperstudio.pro',
];

// The other languages are private. Once published under the MIT licence, they could not be taken back.
const PRIVATE_FILES = /\.(java|cs|csproj|py|go)$|(^|\/)(pom\.xml|go\.mod.*|remote\.js|cypress[^/]*)(\/|$)/;

const RULES = [
  ['a key', /\b(gsk_|sk-|gh[pousr]_|github_pat_|npm_|AIza|AKIA)[A-Za-z0-9_-]{16,}/],
  ['an email address', /[\w.+-]+@(?!example\.(com|org))[\w-]+\.(com|org|net|io|in|co|dev|ai)\b/i],
  // Only the project's own repository may be linked
  ['a GitHub profile or repository', /github\.com\/(?!tarasu2008Guidesly\/testwhisper(?![\w-]))[\w-]+/i],
  ['a personal folder', /([A-Z]:\\Users\\|\/Users\/|\/home\/)\w+/],
];

export const isPrivateFile = (file) => PRIVATE_FILES.test(file);

export function checkText(text, privateWords = []) {
  const problems = [];
  text.split('\n').forEach((line, index) => {
    const add = (what) => problems.push({ line: index + 1, what });
    for (const [what, pattern] of RULES) if (pattern.test(line)) add(what);
    for (const [, host] of line.matchAll(/https?:\/\/([\w.-]+)/g)) if (!ALLOWED_HOSTS.includes(host)) add(`the website ${host}`);
    // The project's own repository link is allowed, even though it contains the owner's name
    const rest = line.replace(/github\.com\/tarasu2008Guidesly\/testwhisper(?![\w-])/gi, '');
    for (const word of privateWords) if (rest.toLowerCase().includes(word.toLowerCase())) add('a word from .release-private.txt');
  });
  return problems;
}

export function checkRelease() {
  const privateFile = path.join(ROOT, '.release-private.txt');
  const privateWords = fs.existsSync(privateFile) ? fs.readFileSync(privateFile, 'utf8').split(/\r?\n/).map((word) => word.trim()).filter((word) => word.length > 2) : [];
  let count = 0;
  const report = (text) => (count++, console.log(`❌ ${text}`));

  for (const name of fs.readdirSync(path.join(ROOT, 'packages'))) {
    const dir = path.join(ROOT, 'packages', name);
    // Exactly the files npm would publish. Scripts are off, so this does not start itself again.
    const packed = spawnSync('npm pack --dry-run --json --ignore-scripts', { cwd: dir, shell: true, encoding: 'utf8' });
    const result = JSON.parse(packed.stdout);
    const files = (Array.isArray(result) ? result[0] : Object.values(result)[0]).files.map((file) => file.path);
    if (name === 'testwhisper' && !files.includes('dist/cli.js')) report(`${name} is not built. Run: npm run build`);
    for (const file of files) {
      if (isPrivateFile(file)) report(`${name}/${file} belongs to the private version`);
      if (/(^|\/)(\.env(\..+)?|\.auth)(\/|$)/.test(file)) report(`${name}/${file} must not be published`);
      for (const { line, what } of checkText(fs.readFileSync(path.join(dir, file), 'utf8'), privateWords)) report(`${name}/${file}:${line} contains ${what}`);
    }
    console.log(`Checked ${files.length} files of ${name}`);
  }
  if (!privateWords.length) console.log('ℹ️ Tip: put your name, company and test website in .release-private.txt, so they are checked too.');
  return count;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const count = checkRelease();
  console.log(count ? `\n${count} problem(s). Remove them before you publish.` : '\n✅ Nothing personal found. Safe to publish.');
  process.exitCode = count ? 1 : 0;
}

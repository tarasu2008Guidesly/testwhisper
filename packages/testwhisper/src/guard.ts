import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Keeps secrets out of git: .env files, saved logins (.auth) and API keys written in code.
 * Runs before every commit and in CI.
 */

const IGNORE_LINES = ['.env', '.env.*', '!.env.example', '.auth/'];

const KEY_PATTERNS: [string, RegExp][] = [
  ['Groq key', /\bgsk_[A-Za-z0-9]{20,}/],
  ['OpenAI or Anthropic key', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ['npm token', /\bnpm_[A-Za-z0-9]{30,}/],
  ['Google key', /\bAIza[A-Za-z0-9_-]{30,}/],
  ['AWS key', /\bAKIA[A-Z0-9]{16}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

export type GuardResult = {
  /** Secret files that git has, or would add. */
  secretFiles: string[];
  /** Places in normal files that contain a key. The key itself is never printed. */
  keys: { file: string; line: number; kind: string }[];
  isGitRepo: boolean;
};

const git = (dir: string, ...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

export function isSecretFile(file: string): boolean {
  const parts = file.split(/[\\/]/);
  const name = parts.at(-1)!;
  if (parts.slice(0, -1).includes('.auth') || name === '.auth') return true;
  return (name === '.env' || name.startsWith('.env.')) && !/^\.env\.(example|sample|template)$/.test(name);
}

export function checkSecrets(dir: string): GuardResult {
  // Tracked files, plus new files that are not ignored: everything a commit could contain
  const listed = git(dir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard');
  const isGitRepo = listed.status === 0;
  const files = isGitRepo ? [...new Set(listed.stdout.split('\0').filter(Boolean))] : [];

  const result: GuardResult = { secretFiles: files.filter(isSecretFile), keys: [], isGitRepo };
  for (const file of files) {
    const full = path.join(dir, file);
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (isSecretFile(file) || !stat?.isFile() || stat.size > 1_000_000) continue;
    const text = fs.readFileSync(full, 'utf8');
    if (text.includes('\0')) continue;
    text.split('\n').forEach((line, index) => {
      const match = KEY_PATTERNS.find(([, pattern]) => pattern.test(line));
      if (match) result.keys.push({ file, line: index + 1, kind: match[0] });
    });
  }
  return result;
}

/** Adds the missing .gitignore lines and takes secret files out of git. The files stay on the computer. */
export function fixSecrets(dir: string, result: GuardResult) {
  const file = path.join(dir, '.gitignore');
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = current.split(/\r?\n/).map((line) => line.trim());
  const missing = IGNORE_LINES.filter((line) => !lines.includes(line));
  if (missing.length) fs.writeFileSync(file, `${current}${current && !current.endsWith('\n') ? '\n' : ''}\n# Secrets and saved logins\n${missing.join('\n')}\n`);
  if (result.isGitRepo && result.secretFiles.length) {
    git(dir, 'rm', '--cached', '--quiet', '--ignore-unmatch', '--', ...result.secretFiles);
    git(dir, 'add', '--', '.gitignore');
  }
}

const HOOK_MARK = '# testwhisper guard';

/** Runs the guard before every commit. Never replaces a hook the project already has. */
export function installHook(dir: string): 'installed' | 'exists' | 'other-hook' | 'no-git' {
  const hooks = git(dir, 'rev-parse', '--git-path', 'hooks');
  const root = git(dir, 'rev-parse', '--show-prefix');
  if (hooks.status !== 0) return 'no-git';
  const file = path.resolve(dir, hooks.stdout.trim(), 'pre-commit');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').includes(HOOK_MARK) ? 'exists' : 'other-hook';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const folder = root.stdout.trim() || '.';
  fs.writeFileSync(
    file,
    `#!/bin/sh\n${HOOK_MARK}\ncd "${folder}" || exit 1\n[ -f node_modules/testwhisper/dist/cli.js ] || exit 0\nexec node node_modules/testwhisper/dist/cli.js guard --fix\n`,
    { mode: 0o755 },
  );
  return 'installed';
}

/** Returns the exit code: 1 when something was found, even if it was fixed, so the commit can be checked again. */
export function runGuard(dir: string, { fix = false } = {}): number {
  const result = checkSecrets(dir);
  if (!result.isGitRepo) {
    console.log('ℹ️ This is not a git folder, so there is nothing to check.');
    return 0;
  }
  if (fix) fixSecrets(dir, result);
  for (const file of result.secretFiles) {
    console.log(fix ? `🧹 ${file} was removed from git and added to .gitignore. Your local file was kept.` : `❌ ${file} must not be in git.`);
  }
  for (const { file, line, kind } of result.keys) console.log(`❌ ${file}:${line} contains a ${kind}. Move it to .env.`);

  if (!result.secretFiles.length && !result.keys.length) {
    console.log('✅ No secrets found.');
    return 0;
  }
  if (!fix && result.secretFiles.length) console.log('\nTo fix this, run: npx testwhisper guard --fix');
  if (fix && !result.keys.length) console.log('\nFixed. Please commit again.');
  console.log('If a secret was already pushed, create a new one: old commits still contain it.');
  return 1;
}

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { checkSecrets, fixSecrets, installHook, isSecretFile } from '../dist/guard';

const CLI = path.join(__dirname, '../dist/cli.js');
let dir: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};

test.beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
});
test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('knows which files are secret', () => {
  for (const file of ['.env', 'app/.env.local', '.auth/user.json', 'playwright/.auth/a.json']) expect(isSecretFile(file), file).toBe(true);
  for (const file of ['.env.example', 'src/env.ts', 'auth/login.ts']) expect(isSecretFile(file), file).toBe(false);
});

test('takes committed secrets out of git but keeps the files', () => {
  write('.env', 'GROQ_API_KEY=abc');
  write('.auth/user.json', '{}');
  write('test.ts', '// fine');
  git('add', '-A');
  git('commit', '-qm', 'oops');
  const found = checkSecrets(dir);
  expect(found.secretFiles.sort()).toEqual(['.auth/user.json', '.env']);
  fixSecrets(dir, found);
  expect(checkSecrets(dir).secretFiles).toEqual([]);
  expect(git('ls-files')).not.toContain('.env');
  expect(fs.existsSync(path.join(dir, '.env'))).toBe(true);
  expect(fs.existsSync(path.join(dir, '.auth/user.json'))).toBe(true);
  expect(git('check-ignore', '.env', '.auth/user.json').trim().split('\n')).toHaveLength(2);
});

test('finds keys in code without printing them', () => {
  const key = `gsk_${'a1B2'.repeat(10)}`;
  write('config.ts', `const a = 1;\nconst key = '${key}';`);
  expect(checkSecrets(dir).keys).toEqual([{ file: 'config.ts', line: 2, kind: 'Groq key' }]);
  const { status, stdout } = spawnSync('node', [CLI, 'guard'], { cwd: dir, encoding: 'utf8' });
  expect(status).toBe(1);
  expect(stdout).toContain('config.ts:2');
  expect(stdout).not.toContain(key);
});

test('the hook stops a commit with a secret, then lets the fixed commit through', () => {
  fs.mkdirSync(path.join(dir, 'node_modules/testwhisper/dist'), { recursive: true });
  fs.cpSync(path.dirname(CLI), path.join(dir, 'node_modules/testwhisper/dist'), { recursive: true });
  write('.gitignore', 'node_modules/\n');
  expect(installHook(dir)).toBe('installed');
  expect(installHook(dir)).toBe('exists');
  write('.env', 'X=1');
  git('add', '-A', '-f', '.env', '.gitignore');
  expect(spawnSync('git', ['commit', '-qm', 'one'], { cwd: dir }).status).not.toBe(0);
  expect(spawnSync('git', ['commit', '-qm', 'two'], { cwd: dir }).status).toBe(0);
  expect(git('ls-files').trim()).toBe('.gitignore');
});

test("another tool's hook is not replaced", () => {
  write('.git/hooks/pre-commit', '#!/bin/sh\necho mine\n');
  expect(installHook(dir)).toBe('other-hook');
  expect(fs.readFileSync(path.join(dir, '.git/hooks/pre-commit'), 'utf8')).toContain('mine');
});

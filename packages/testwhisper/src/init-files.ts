import fs from 'node:fs';
import path from 'node:path';

/**
 * Where "secure init" and "perf init" put their Playwright spec.
 * Projects made by create-testwhisper only run tests in tests/ui, tests/ai and generated (playwright.config projects),
 * so the spec goes into tests/ui and the npm script picks it by its tag (@security, @performance).
 */
export function specFile(dir: string, name: string): { file: string; ts: boolean } {
  const ts = fs.existsSync(path.join(dir, 'tsconfig.json')) || fs.existsSync(path.join(dir, 'playwright.config.ts'));
  const ext = ts ? 'ts' : 'js';
  const folder = fs.existsSync(path.join(dir, 'tests', 'ui')) ? path.join(dir, 'tests', 'ui') : path.join(dir, 'tests', name);
  return { file: path.join(folder, `${name}.spec.${ext}`), ts };
}

/** Adds npm scripts that are missing. A script that still has an old value of ours is updated; one you changed is kept. */
export function addScripts(dir: string, scripts: Record<string, string>, oldValues: Record<string, string> = {}): string[] {
  const file = path.join(dir, 'package.json');
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  const pkg = JSON.parse(text);
  pkg.scripts ??= {};
  const changed: string[] = [];
  for (const [key, value] of Object.entries(scripts)) {
    if (!pkg.scripts[key] || pkg.scripts[key] === oldValues[key]) {
      if (pkg.scripts[key] !== value) changed.push(key);
      pkg.scripts[key] = value;
    }
  }
  if (changed.length) {
    const indent = text.match(/^\s+(?=")/m)?.[0] ?? '  ';
    fs.writeFileSync(file, `${JSON.stringify(pkg, null, indent)}\n`);
  }
  return changed;
}

/** Keeps a report folder out of git. */
export function ignoreFolder(dir: string, folder: string) {
  const file = path.join(dir, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (new RegExp(`^/?${folder}/?\\s*$`, 'm').test(text)) return;
  fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${folder}/\n`);
}

/** Where a report goes: reports/<name> in projects that keep every result in reports/, else <name>-report */
export function reportFolder(dir: string, name: 'security' | 'perf'): string {
  const config = ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  const usesReports = fs.existsSync(path.join(dir, 'reports')) || (config ? /['"]reports\//.test(fs.readFileSync(config, 'utf8')) : false);
  return usesReports ? path.join('reports', name) : `${name}-report`;
}

/** True when the project already ignores the whole reports/ folder */
export function reportsIgnored(dir: string): boolean {
  const file = path.join(dir, '.gitignore');
  return fs.existsSync(file) && /^\/?reports\/?\s*$/m.test(fs.readFileSync(file, 'utf8'));
}

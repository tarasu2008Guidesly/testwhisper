import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../config';
import { runChecks, type SecureOptions, type SecurityReport } from './checks';

/**
 * testwhisper/security: passive security checks and security test cases for QA.
 *
 *   import { checkSite, SECURITY_CHECKS } from 'testwhisper/security';
 */

export { runChecks, SECURITY_CHECKS, OWASP, NOT_COVERED, looksLikeProduction, hostAllowed, oldLibrary } from './checks';
export type { Finding, Owasp, Status, CheckInfo, SecureOptions, SecurityReport } from './checks';
export { printReport, writeReport, reportHtml } from './report';
export { ruleCases, parseAiCases, formatCases, writeSecurityCases, type AbuseCase } from './cases';

/** Checks the site in ai.config (baseURL and allowedHosts). Options given here win. */
export async function checkSite(options: Partial<SecureOptions> & { projectDir?: string } = {}): Promise<SecurityReport> {
  const { projectDir = process.cwd(), ...rest } = options;
  let baseURL = rest.baseURL ?? process.env.BASE_URL;
  let allowedHosts = rest.allowedHosts;
  if (!baseURL || !allowedHosts) {
    const config = loadConfig(projectDir, baseURL ? { baseURL } : {});
    baseURL ??= config.baseURL;
    allowedHosts ??= config.allowedHosts;
  }
  return runChecks({ ...rest, baseURL, allowedHosts });
}

/**
 * Like checkSite, but the result is reused for a short time. Playwright starts a new worker after a failed test,
 * and each worker runs beforeAll again: with this, the site is checked once per run, not once per failure.
 */
export async function checkSiteOnce(options: Partial<SecureOptions> & { projectDir?: string; reuseSeconds?: number } = {}): Promise<SecurityReport> {
  const { reuseSeconds = 120, ...rest } = options;
  const key = crypto.createHash('sha1').update(JSON.stringify([rest.projectDir ?? process.cwd(), rest.baseURL ?? process.env.BASE_URL ?? '', rest.paths ?? [], rest.allowedHosts ?? []])).digest('hex').slice(0, 16);
  const file = path.join(os.tmpdir(), `testwhisper-secure-${key}.json`);
  try {
    if (Date.now() - fs.statSync(file).mtimeMs < reuseSeconds * 1000) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // No recent result
  }
  const report = await checkSite(rest);
  fs.writeFileSync(file, JSON.stringify(report));
  return report;
}

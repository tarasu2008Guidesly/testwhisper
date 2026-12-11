import { loadConfig } from '../config';
import { loadBudgets } from './measure';
import { runPerf, type PerfOptions, type PerfReport } from './run';

/**
 * testwhisper/performance: page speed (Core Web Vitals) for QA.
 *
 *   import { measurePage, checkBudgets, loadBudgets } from 'testwhisper/performance';
 *   const metrics = await measurePage(page, '/checkout');
 */

export { measurePage, measureVisits, median, checkBudgets, loadBudgets, clsFromShifts, tbtFromTasks, show, LIMITS, MOBILE, DESKTOP } from './measure';
export type { PageMetrics, MeasureOptions, Device, Rating, Budget, Budgets, Check, SlowRequest } from './measure';
export { runPerf, printPerf, writePerfReport, perfHtml, PERF_NOT_COVERED } from './run';
export type { PerfReport, PerfResult, PerfOptions } from './run';

/** Measures the site in ai.config, with perf.budget.json if there is one. Options given here win. */
export async function checkSpeed(options: Partial<PerfOptions> & { projectDir?: string } = {}): Promise<PerfReport> {
  const { projectDir = process.cwd(), ...rest } = options;
  let baseURL = rest.baseURL ?? process.env.BASE_URL;
  let allowedHosts = rest.allowedHosts;
  if (!baseURL || !allowedHosts) {
    const config = loadConfig(projectDir, baseURL ? { baseURL } : {});
    baseURL ??= config.baseURL;
    allowedHosts ??= config.allowedHosts;
  }
  return runPerf({ ...rest, baseURL, allowedHosts, budgets: rest.budgets ?? loadBudgets(projectDir) });
}

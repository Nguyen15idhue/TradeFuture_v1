/**
 * Live horizon-fit matrix (Direction A).
 *
 * For each requested horizon (2/4/8/12/24/48h), scan the data universe, take
 * the top candidates, and evaluate them with relaxed mode. A returned ticket
 * must pass reach/rr and must use the horizon it reports (auto-adjusted from the
 * requested one when the structural stop/TP do not fit).
 *
 *   npx tsx scripts/horizon-matrix.mjs
 *   HORIZONS=2,4,8,12,24,48 DEEP=6 npx tsx scripts/horizon-matrix.mjs
 */
import { config } from '../src/config.js';
import { clientFor } from '../src/binance.js';
import { UniverseService, classifyUniverse } from '../src/universe.js';
import { FactPackService } from '../src/factpack.js';
import { UniverseScanner } from '../src/commands/scan.js';
import { evaluatePlan } from '../src/rules/plan.js';
import { checkpointHours } from '../src/execution/exits.js';
import { writeFile, mkdir } from 'node:fs/promises';

const horizons = (process.env.HORIZONS ?? '2,4,8,12,24,48')
  .split(',')
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isFinite(value) && value >= 2 && value <= 48);
const deep = Math.max(1, Math.min(12, Number(process.env.DEEP ?? 6)));
const equity = Number(process.env.EQUITY ?? 4855);

const dataClient = clientFor(config.dataEnv);
const execClient = clientFor(config.execEnv);
const universe = new UniverseService({
  clients: { [config.dataEnv]: dataClient, [config.execEnv]: execClient },
  dataEnv: config.dataEnv,
  execEnv: config.execEnv,
  ttlMs: config.universeRefreshMs,
  minQuoteVolume: config.minQuoteVolume,
  minAgeDays: config.universeMinAgeDays
});
const factPack = new FactPackService({
  client: dataClient,
  dataEnv: config.dataEnv,
  execEnv: config.execEnv,
  universe,
  news: { status: () => 'ok', isRisk: () => false, snapshot: () => [] }
});
const scanner = new UniverseScanner(dataClient, Date.now);
const snapshot = await universe.get(config.dataEnv);
const both = await universe.getBoth();
const presence = classifyUniverse(both.data.entries, both.exec.entries);
const packCache = new Map();
const rows = [];
const summary = [];

console.log('universe', snapshot.entries.length, JSON.stringify(snapshot.counts), 'relaxed', config.relaxedTrades);

for (const hours of horizons) {
  const scanRows = await scanner.scan(snapshot.entries, { limit: 300, concurrency: 16, hours });
  const candidates = scanRows.filter((row) => row.side !== 'NONE' && row.pass >= 5).slice(0, deep);
  const horizonRows = [];
  for (const row of candidates) {
    try {
      let pack = packCache.get(row.symbol);
      if (!pack) {
        pack = await factPack.build(row.symbol);
        packCache.set(row.symbol, pack);
      }
      const side = row.side === 'SHORT' ? -1 : 1;
      const env = {
        symbol: row.symbol,
        dataEnv: config.dataEnv,
        execEnv: config.execEnv,
        execEntries: both.exec.entries,
        dataEntries: both.data.entries,
        presence,
        filtersAt: both.exec.at
      };
      const result = evaluatePlan({
        pack,
        side,
        horizonHours: hours,
        equity,
        env,
        relaxed: config.relaxedTrades,
        relaxedMinGates: config.relaxedMinGates
      });
      const plan = result.plan;
      const reachPass = result.gates.find((gate) => gate.id === 'reach')?.pass ?? null;
      const rrPass = result.gates.find((gate) => gate.id === 'rr')?.pass ?? null;
      const entry = {
        symbol: row.symbol,
        side: row.side,
        requestedHours: hours,
        scanPass: row.pass,
        valid: result.valid,
        forced: result.forced,
        tier: result.tier,
        planHours: plan?.horizonHours ?? null,
        adjustedFrom: plan?.horizonAdjustedFrom ?? null,
        timeStopHours: plan ? Number(((plan.timeStop - pack.ts) / 3_600_000).toFixed(2)) : null,
        checkpointHours: plan ? checkpointHours(plan) : null,
        stopPct: plan ? Number(plan.stopPct.toFixed(2)) : null,
        tp1Pct: plan ? Number((Math.abs(plan.tp1 - plan.entry) / plan.entry * 100).toFixed(2)) : null,
        tp2Pct: plan ? Number((Math.abs(plan.tp2 - plan.entry) / plan.entry * 100).toFixed(2)) : null,
        riskPct: plan ? Number(plan.riskPct.toFixed(2)) : null,
        reachPass,
        rrPass,
        reasons: result.reasons.filter((reason) => reason.startsWith('HORIZON_FIT') || reason.startsWith('FORCED_')).slice(0, 4)
      };
      horizonRows.push(entry);
      rows.push(entry);
    } catch (error) {
      console.log('ERR', hours, row.symbol, error instanceof Error ? error.message : String(error));
    }
  }
  const valid = horizonRows.filter((row) => row.valid);
  const adjusted = valid.filter((row) => row.adjustedFrom !== null);
  const violations = valid.filter((row) => row.reachPass !== true || row.rrPass !== true || row.planHours !== row.timeStopHours);
  summary.push({
    requestedHours: hours,
    candidates: candidates.length,
    evaluated: horizonRows.length,
    valid: valid.length,
    forced: valid.filter((row) => row.forced).length,
    adjusted: adjusted.length,
    violations: violations.length,
    avgStopPct: valid.length ? Number((valid.reduce((sum, row) => sum + (row.stopPct ?? 0), 0) / valid.length).toFixed(2)) : null,
    avgTp1Pct: valid.length ? Number((valid.reduce((sum, row) => sum + (row.tp1Pct ?? 0), 0) / valid.length).toFixed(2)) : null,
    maxStopPct: valid.length ? Math.max(...valid.map((row) => row.stopPct ?? 0)) : null,
    examples: valid.slice(0, 3)
  });
  console.log(JSON.stringify(summary.at(-1)));
}

await mkdir('out', { recursive: true });
const path = `out/horizon-matrix-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
await writeFile(path, JSON.stringify({ at: Date.now(), config: { dataEnv: config.dataEnv, execEnv: config.execEnv, relaxed: config.relaxedTrades, minGates: config.relaxedMinGates }, summary, rows }, null, 2), 'utf8');
console.log('WROTE', path);
console.log(JSON.stringify(summary, null, 2));

import { config } from '../src/config.js';
import { clientFor } from '../src/binance.js';
import { UniverseService, classifyUniverse } from '../src/universe.js';
import { FactPackService } from '../src/factpack.js';
import { UniverseScanner } from '../src/commands/scan.js';
import { evaluatePlan } from '../src/rules/plan.js';

const hours = Number(process.env.HOURS ?? 12);
const deep = Number(process.env.DEEP ?? 40);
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
  // The app's NewsService currently reports newsRisk=false; the standalone
  // script must mirror that instead of defaulting to true when news is absent.
  news: { status: () => 'ok', isRisk: () => false, snapshot: () => [] }
});
const scanner = new UniverseScanner(dataClient, Date.now);

const snapshot = await universe.get(config.dataEnv);
console.log('universe', snapshot.entries.length, JSON.stringify(snapshot.counts), 'env', config.dataEnv, '->', config.execEnv);
const rows = await scanner.scan(snapshot.entries, { limit: 300, concurrency: 16, hours });
const filtered = rows.filter((row) => row.side !== 'NONE' && row.pass >= 5);
console.log('scanned', rows.length, 'candidates>=5', filtered.length, 'deep', deep);

const both = await universe.getBoth();
const presence = classifyUniverse(both.data.entries, both.exec.entries);
const results = [];
for (const row of filtered.slice(0, deep)) {
  try {
    const pack = await factPack.build(row.symbol);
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
    const result = evaluatePlan({ pack, side, horizonHours: hours, equity, env });
    const entry = {
      symbol: row.symbol,
      side: row.side,
      pass: row.pass,
      tier: result.tier,
      valid: result.valid,
      corePass: result.corePass,
      riskPct: result.plan?.riskPct ?? null,
      stopPct: result.plan?.stopPct ?? null,
      entry: result.plan?.entry ?? null,
      sl: result.plan?.sl ?? null,
      tp1: result.plan?.tp1 ?? null,
      tp2: result.plan?.tp2 ?? null,
      hard: result.hardFails.map((gate) => gate.id),
      soft: result.softFails.map((gate) => gate.id),
      reasons: result.reasons.slice(0, 4)
    };
    results.push(entry);
    console.log(JSON.stringify(entry));
  } catch (error) {
    console.log('ERR', row.symbol, error instanceof Error ? error.message : String(error));
  }
}

const rank = { FULL: 0, PROBE: 1, MICRO: 2, NO_TRADE: 3 };
results.sort((left, right) => {
  const byValid = Number(right.valid) - Number(left.valid);
  if (byValid !== 0) return byValid;
  const byTier = (rank[left.tier] ?? 9) - (rank[right.tier] ?? 9);
  if (byTier !== 0) return byTier;
  return right.corePass - left.corePass;
});
console.log('--- TOP ---');
console.log(JSON.stringify(results.slice(0, 15), null, 2));

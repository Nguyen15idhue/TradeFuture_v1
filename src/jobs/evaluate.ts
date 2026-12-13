import { assertConfig, config, type EnvName } from '../config.js';
import { clientFor } from '../binance.js';
import { UniverseService, classifyUniverse } from '../universe.js';
import { FactPackService } from '../factpack.js';
import { evaluatePlan } from '../rules/plan.js';
import { RULES, RULES_HASH } from '../rules/config.js';
import { closeDb } from '../db.js';

async function main(): Promise<void> {
  assertConfig();
  const [symbolArg = 'BTCUSDT', sideArg = 'long', hoursArg = '8'] = process.argv.slice(2);
  const symbol = symbolArg.toUpperCase();
  const side = sideArg === 'short' ? -1 : 1;
  const hours = Number(hoursArg);

  const clients = {
    [config.dataEnv]: clientFor(config.dataEnv),
    [config.execEnv]: clientFor(config.execEnv)
  } as Record<EnvName, ReturnType<typeof clientFor>>;
  const universe = new UniverseService({
    clients,
    dataEnv: config.dataEnv,
    execEnv: config.execEnv,
    ttlMs: config.universeRefreshMs,
    minQuoteVolume: config.minQuoteVolume,
    minAgeDays: config.universeMinAgeDays
  });
  const service = new FactPackService({ client: clients[config.dataEnv], dataEnv: config.dataEnv, execEnv: config.execEnv, universe });
  const pack = await service.build(symbol);
  const [execSnapshot, dataSnapshot] = await Promise.all([
    universe.get(config.execEnv),
    universe.get(config.dataEnv)
  ]);
  const result = evaluatePlan({
    pack, side, horizonHours: hours, equity: 4855,
    disabledBuckets: config.disabledBuckets,
    env: {
      symbol,
      execEnv: config.execEnv,
      dataEnv: config.dataEnv,
      execEntries: execSnapshot.entries,
      dataEntries: dataSnapshot.entries,
      presence: classifyUniverse(dataSnapshot.entries, execSnapshot.entries),
      filtersAt: execSnapshot.at
    }
  });

  console.log(JSON.stringify({
    symbol,
    side: side === 1 ? 'LONG' : 'SHORT',
    hours,
    valid: result.valid,
    corePass: result.corePass,
    probe: result.probe,
    env: result.env ? { code: result.env.code, suggestion: result.env.suggestion, calibrated: result.env.calibrated } : null,
    ruleVersion: RULES.version,
    ruleHash: RULES_HASH,
    plan: result.plan
      ? {
          entry: result.plan.entry,
          sl: result.plan.sl,
          tp1: result.plan.tp1,
          tp2: result.plan.tp2,
          qty: result.plan.qty,
          stopPct: +result.plan.stopPct.toFixed(2),
          feeR: +result.plan.feeR.toFixed(3),
          riskPct: +result.plan.riskPct.toFixed(2),
          notional: Math.round(result.plan.notional),
          margin: Math.round(result.plan.margin)
        }
      : null,
    gates: result.gates.map((gate) => ({ id: gate.id, pass: gate.pass, reason: gate.reason })),
    reasons: result.reasons.slice(0, 8)
  }, null, 2));
}

main()
  .then(closeDb)
  .catch(async (error: unknown) => {
    console.error('[evaluate] failed', error);
    await closeDb();
    process.exitCode = 1;
  });

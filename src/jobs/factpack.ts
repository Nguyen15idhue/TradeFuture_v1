import { assertConfig, config, type EnvName } from '../config.js';
import { clientFor } from '../binance.js';
import { UniverseService } from '../universe.js';
import { FactPackService } from '../factpack.js';
import { closeDb } from '../db.js';

async function main(): Promise<void> {
  assertConfig();
  const symbol = (process.argv[2] ?? 'BTCUSDT').toUpperCase();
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

  const started = Date.now();
  const pack = await service.build(symbol);
  console.log(JSON.stringify({
    symbol,
    ms: Date.now() - started,
    valid: pack.valid,
    missing: pack.missing,
    hash: pack.hash.slice(0, 12),
    price: pack.price.last,
    session: pack.context.session.session,
    taker3: pack.flow.taker3,
    atr1hPct: pack.structure.atr1hPct,
    spreadPct: pack.liquidity?.spreadPct ?? null
  }));
}

main()
  .then(closeDb)
  .catch(async (error: unknown) => {
    console.error('[factpack] failed', error);
    await closeDb();
    process.exitCode = 1;
  });

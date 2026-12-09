import { assertConfig, config } from '../config.js';
import { clientFor } from '../binance.js';
import { collectKlines, findGaps, TF_MS, type Interval } from '../collectors/klines.js';
import { saveCandles } from '../store/candles.js';
import { closeDb } from '../db.js';

async function main(): Promise<void> {
  assertConfig();
  const [symbol = 'BTCUSDT', tf = '1h', days = '30'] = process.argv.slice(2);
  const interval = tf as Interval;
  if (!(interval in TF_MS)) throw new Error(`tf không hợp lệ: ${tf}`);
  const dayCount = Number(days);
  if (!Number.isFinite(dayCount) || dayCount <= 0) throw new Error(`số ngày không hợp lệ: ${days}`);
  const client = clientFor(config.dataEnv);
  const bars = await collectKlines(client, symbol, interval, dayCount);
  const saved = await saveCandles(config.dataEnv, symbol, interval, bars);
  console.log(JSON.stringify({
    env: config.dataEnv,
    symbol,
    tf,
    bars: bars.length,
    saved,
    gaps: findGaps(bars, TF_MS[interval]).length,
    first: bars[0]?.t ?? null,
    last: bars.at(-1)?.t ?? null
  }));
}

main()
  .then(closeDb)
  .catch(async (error: unknown) => {
    console.error('[klines] failed', error);
    await closeDb();
    process.exitCode = 1;
  });

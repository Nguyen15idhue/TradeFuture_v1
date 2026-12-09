import { pool } from '../db.js';
import type { EnvName } from '../config.js';
import type { Bar, Interval } from '../collectors/klines.js';

const COLUMNS = 14;

export async function saveCandles(env: EnvName, symbol: string, tf: Interval, bars: Bar[]): Promise<number> {
  if (bars.length === 0) return 0;
  for (let index = 0; index < bars.length; index += 500) {
    const chunk = bars.slice(index, index + 500);
    const values = chunk.map((bar) => [
      env, symbol, tf, bar.t, bar.closeTime, bar.o, bar.h, bar.l, bar.c,
      bar.v, bar.qv, bar.trades, bar.takerBuyBase, bar.takerBuyQuote
    ]);
    const placeholders = values.map(() => `(${Array.from({ length: COLUMNS }, () => '?').join(',')})`).join(',');
    await pool.query(
      `INSERT INTO candles (env, symbol, tf, open_time, close_time, open, high, low, close, volume, quote_volume, trades, taker_buy_base, taker_buy_quote)
       VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE close_time=VALUES(close_time), open=VALUES(open), high=VALUES(high), low=VALUES(low),
         close=VALUES(close), volume=VALUES(volume), quote_volume=VALUES(quote_volume), trades=VALUES(trades),
         taker_buy_base=VALUES(taker_buy_base), taker_buy_quote=VALUES(taker_buy_quote)`,
      values.flat()
    );
  }
  return bars.length;
}

export async function loadCandles(env: EnvName, symbol: string, tf: Interval, limit = 500): Promise<Bar[]> {
  const [rows] = await pool.query(
    `SELECT open_time AS t, close_time AS closeTime, open AS o, high AS h, low AS l, close AS c,
       volume AS v, quote_volume AS qv, trades, taker_buy_base AS takerBuyBase, taker_buy_quote AS takerBuyQuote
     FROM candles WHERE env = ? AND symbol = ? AND tf = ? ORDER BY open_time DESC LIMIT ?`,
    [env, symbol, tf, limit]
  );
  return (rows as Array<Record<string, unknown>>)
    .map((row) => ({
      t: Number(row.t), closeTime: Number(row.closeTime), o: Number(row.o), h: Number(row.h),
      l: Number(row.l), c: Number(row.c), v: Number(row.v), qv: Number(row.qv),
      trades: Number(row.trades), takerBuyBase: Number(row.takerBuyBase), takerBuyQuote: Number(row.takerBuyQuote)
    }))
    .reverse();
}

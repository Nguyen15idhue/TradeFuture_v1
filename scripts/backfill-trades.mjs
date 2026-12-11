import { pool, closeDb } from '../src/db.js';
import { config } from '../src/config.js';
import { Journal } from '../src/journal.js';
import { privateClientFromEnv } from '../src/exchange/private.js';
import { recordTradeClosed } from '../src/execution/tradeRecord.js';

const client = privateClientFromEnv();
if (!client) {
  console.log('missing Binance API key');
  process.exit(2);
}

const journal = new Journal();
const positionRows = await client.getPositions();
const openSymbols = new Set(positionRows.map((row) => row.symbol));
const [rows] = await pool.query(
  `SELECT id, payload FROM plans WHERE env = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 50`,
  [config.execEnv, Date.now() - 7 * 86_400_000]
);

for (const row of rows) {
  let stored = null;
  try {
    stored = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
  } catch {
    continue;
  }
  if (!stored?.id || !stored?.plan?.symbol || !stored.enteredAt) continue;
  if (openSymbols.has(stored.plan.symbol)) {
    console.log(`SKIP open ${stored.plan.symbol} ${stored.id}`);
    continue;
  }
  const prior = await journal.list({ kind: 'trade_closed', refId: stored.id, limit: 20 });
  const rich = prior.some((entry) => Number(entry.payload.recordVersion ?? 0) >= 2
    && Number(entry.payload.fillCount ?? 0) > 0
    && entry.payload.pnlUsdt !== null && entry.payload.pnlUsdt !== undefined
    && Number(entry.payload.entryFillCount ?? 0) > 0);
  if (rich) {
    console.log(`SKIP recorded ${stored.plan.symbol} ${stored.id}`);
    continue;
  }
  const priorReason = prior
    .map((entry) => String(entry.payload.reason ?? ''))
    .find((value) => value && value !== 'POSITION_CLOSED' && value !== 'EXTERNAL_CLOSE' && value !== 'UNKNOWN');
  const reason = priorReason ?? (stored.result === 'CLOSED_MANUAL' ? 'CLOSED_MANUAL' : 'AUTO');
  const payload = await recordTradeClosed({
    journal,
    client,
    stored,
    reason,
    source: 'backfill',
    force: true
  });
  console.log(`BACKFILL ${stored.plan.symbol} ${stored.id}`, JSON.stringify({
    reason: payload.reason,
    exit: payload.exit,
    qty: payload.qty,
    r: payload.r,
    pnlUsdt: payload.pnlUsdt,
    feesUsdt: payload.feesUsdt,
    fundingUsdt: payload.fundingUsdt,
    netPnlUsdt: payload.netPnlUsdt,
    fillCount: payload.fillCount,
    closedAt: payload.closedAt
  }));
}

await closeDb();

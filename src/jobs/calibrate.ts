import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Journal } from '../journal.js';
import { tradesFromJournal } from '../analytics/metrics.js';
import { calibrate } from '../analytics/calibration.js';
import { AlertBus } from '../alerts.js';
import { pool, closeDb } from '../db.js';
import { RULES } from '../rules/config.js';

async function main(): Promise<void> {
  const journal = new Journal();
  const entries = await journal.list({ kind: 'trade_closed', limit: 100_000 });
  const trades = tradesFromJournal(entries);
  const { cells, alerts } = calibrate(trades);
  const now = Date.now();
  const month = new Date(now).toISOString().slice(0, 7);

  for (const cell of cells) {
    await pool.execute(
      'INSERT INTO calibrations (ts, class, playbook, horizon, n, metrics, rule_version) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [now, cell.class, cell.playbook, cell.horizon, cell.n, JSON.stringify({ ...cell.metrics, volBucket: cell.volBucket, disabled: cell.disabled, reason: cell.reason }), RULES.version]
    );
  }

  const bus = new AlertBus();
  for (const cell of cells.filter((row) => row.disabled)) {
    await bus.raise({
      severity: 'warn',
      kind: 'CALIBRATION_DISABLED',
      message: cell.reason ?? `tắt ${cell.playbook} ${cell.horizon}`,
      payload: { class: cell.class, playbook: cell.playbook, horizon: cell.horizon, volBucket: cell.volBucket, n: cell.n, tp1HitRate: cell.metrics.tp1HitRate }
    });
  }

  const dir = path.resolve(process.cwd(), 'out');
  await mkdir(dir, { recursive: true });
  const reportPath = path.join(dir, `calibration-${month}.json`);
  await writeFile(reportPath, JSON.stringify({ at: now, month, ruleVersion: RULES.version, trades: trades.length, cells, alerts }, null, 2), 'utf8');

  console.log(JSON.stringify({
    trades: trades.length,
    cells: cells.length,
    disabled: cells.filter((cell) => cell.disabled).length,
    alerts,
    ruleVersion: RULES.version,
    report: path.relative(process.cwd(), reportPath)
  }));
}

main()
  .then(closeDb)
  .catch(async (error: unknown) => {
    console.error('[calibrate] failed', error);
    await closeDb();
    process.exitCode = 1;
  });

/**
 * Watch the live monitor while positions are open.
 * Verifies: tick cadence, position/algo parity, R per plan, new alerts,
 * journal events, and SSE frame cadence. Exits non-zero on a hard failure.
 */
const token = process.env.CONTROL_TOKEN ?? '';
const base = 'http://127.0.0.1:8787';
const minutes = Number(process.env.WATCH_MINUTES ?? 5);
const headers = { 'x-control-token': token };
const get = async (path) => (await fetch(base + path, { headers })).json();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const start = Date.now();
const startAlerts = new Set(((await get('/api/alerts?limit=50')).alerts ?? []).map((a) => a.id));
const rounds = [];
const problems = [];
let lastTick = 0;

for (let i = 0; i < Math.max(1, Math.round((minutes * 60) / 20)); i += 1) {
  const [monitor, status, alerts] = await Promise.all([
    get('/api/ops/monitor'), get('/api/status'), get('/api/alerts?limit=50')
  ]);
  const positions = status.data?.positions ?? [];
  const algos = status.data?.algos ?? [];
  const plans = (status.data?.plans ?? []).filter((p) => p.status === 'ENTERED_LIVE');
  const rows = plans.map((plan) => {
    const position = positions.find((p) => p.symbol === plan.plan.symbol);
    const mark = Number(position?.markPrice ?? 0);
    const entry = Number(plan.plan.entry);
    const dist = Math.abs(entry - Number(plan.plan.sl));
    const r = dist > 0 && mark > 0 ? (plan.plan.side === 1 ? mark - entry : entry - mark) / dist : 0;
    return {
      symbol: plan.plan.symbol,
      side: plan.plan.side === 1 ? 'LONG' : 'SHORT',
      mark,
      r: Number(r.toFixed(3)),
      pnl: Number(position?.unRealizedProfit ?? 0),
      algos: algos.filter((a) => a.symbol === plan.plan.symbol).length,
      timeStop: new Date(plan.plan.timeStop).toISOString()
    };
  });
  const newAlerts = (alerts.alerts ?? []).filter((a) => !startAlerts.has(a.id));
  const tick = monitor.monitor?.lastTickAt ?? 0;
  if (tick === lastTick) problems.push(`tick stalled at ${new Date(tick).toISOString()}`);
  if (lastTick && tick - lastTick > 45_000) problems.push(`tick gap ${Math.round((tick - lastTick) / 1000)}s`);
  lastTick = tick;
  for (const row of rows) if (row.algos < 3) problems.push(`${row.symbol} has ${row.algos}/3 algos`);
  for (const plan of plans) {
    if (!positions.some((p) => p.symbol === plan.plan.symbol)) problems.push(`${plan.plan.symbol} plan without position`);
  }
  for (const alert of newAlerts) {
    if (['critical', 'warn'].includes(alert.severity) && !['SWEEP_RECLAIM', 'MIXED'].includes(alert.kind)) {
      problems.push(`alert ${alert.kind}: ${alert.message}`);
    }
  }
  rounds.push({
    at: new Date().toISOString(),
    tick: new Date(tick).toISOString(),
    running: monitor.monitor?.running,
    plans: rows,
    newAlerts: newAlerts.map((a) => `${a.kind}${a.symbol ? ':' + a.symbol : ''}`)
  });
  console.log(JSON.stringify(rounds.at(-1)));
  await sleep(20_000);
}

// SSE cadence: a healthy hub emits snapshot/heartbeat about once a second.
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 6000);
let frames = 0;
try {
  const response = await fetch(`${base}/api/stream?token=${encodeURIComponent(token)}`, { signal: controller.signal });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    frames = (buffer.match(/\nevent: /g) ?? []).length;
  }
} catch { /* abort is expected */ } finally { clearTimeout(timer); }
if (frames < 3) problems.push(`SSE only ${frames} frames in 6s`);

const journal = await get('/api/journal?limit=40');
const events = (journal.entries ?? []).filter((e) => e.kind === 'monitor_event' || e.kind === 'trade_closed' || e.kind === 'partial_checkpoint');

const summary = {
  watchedMinutes: minutes,
  rounds: rounds.length,
  sseFrames6s: frames,
  lastTick: new Date(lastTick).toISOString(),
  plans: rounds.at(-1)?.plans ?? [],
  journalEvents: events.length,
  problems
};
console.log(JSON.stringify({ summary }, null, 2));
if (problems.length) process.exit(1);

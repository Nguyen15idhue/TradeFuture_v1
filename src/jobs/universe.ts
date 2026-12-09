import { assertConfig, config, type EnvName } from '../config.js';
import { clientFor } from '../binance.js';
import { UniverseService, type EnvDiff } from '../universe.js';
import { upsertPresence, writeEnvDiffAlerts } from '../registry.js';
import { audit } from '../audit.js';
import { logger } from '../util/logger.js';
import { closeDb } from '../db.js';

export interface UniverseSyncResult {
  dataEnv: EnvName;
  execEnv: EnvName;
  data: { total: number; crypto: number; tradfi: number; hash: string };
  exec: { total: number; crypto: number; tradfi: number; hash: string };
  diff: EnvDiff;
  alerts: number;
}

export async function syncUniverse(): Promise<UniverseSyncResult> {
  assertConfig();
  const clients = {
    [config.dataEnv]: clientFor(config.dataEnv),
    [config.execEnv]: clientFor(config.execEnv)
  } as Record<EnvName, ReturnType<typeof clientFor>>;

  const service = new UniverseService({
    clients,
    dataEnv: config.dataEnv,
    execEnv: config.execEnv,
    ttlMs: config.universeRefreshMs,
    minQuoteVolume: config.minQuoteVolume,
    minAgeDays: config.universeMinAgeDays
  });

  const { data, exec, diff } = await service.getBoth(true);
  await upsertPresence(config.dataEnv, data.entries);
  await upsertPresence(config.execEnv, exec.entries);
  const alerts = await writeEnvDiffAlerts(config.execEnv, diff);

  const result: UniverseSyncResult = {
    dataEnv: config.dataEnv,
    execEnv: config.execEnv,
    data: { ...data.counts, hash: data.universeHash },
    exec: { ...exec.counts, hash: exec.universeHash },
    diff,
    alerts
  };

  logger.info('universe_sync', {
    dataEnv: config.dataEnv,
    execEnv: config.execEnv,
    data: data.counts,
    exec: exec.counts,
    missingInExec: diff.missingInExec.length,
    missingInData: diff.missingInData.length,
    filterChanged: diff.filterChanged.length,
    contractTypeChanged: diff.contractTypeChanged.length,
    alerts
  });
  await audit('universe_sync', {
    dataEnv: config.dataEnv,
    execEnv: config.execEnv,
    data: data.counts,
    exec: exec.counts,
    diff: {
      missingInExec: diff.missingInExec.length,
      missingInData: diff.missingInData.length,
      filterChanged: diff.filterChanged.length,
      contractTypeChanged: diff.contractTypeChanged.length
    },
    alerts
  });
  return result;
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('/src/jobs/universe.ts');
if (isMain) {
  syncUniverse()
    .then(async (result) => {
      const summary = {
        dataEnv: result.dataEnv,
        execEnv: result.execEnv,
        data: result.data,
        exec: result.exec,
        diff: Object.fromEntries(Object.entries(result.diff).map(([key, value]) => [key, value.length])),
        alerts: result.alerts
      };
      console.log(JSON.stringify(summary, null, 2));
      await closeDb();
    })
    .catch(async (error: unknown) => {
      console.error('[universe] failed', error);
      await closeDb();
      process.exitCode = 1;
    });
}

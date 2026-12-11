import { config } from '../src/config.js';
console.log(JSON.stringify({
  dataEnv: config.dataEnv,
  execEnv: config.execEnv,
  minQuoteVolume: config.minQuoteVolume,
  minAgeDays: config.universeMinAgeDays,
  equity: config.equity,
  universeMode: config.universeMode
}, null, 2));

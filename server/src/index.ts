import mongoose from 'mongoose';
import { loadConfig } from './config.js';
import { createApp } from './app.js';
import { ensureStorageDirs } from './storage/paths.js';
import { runJanitor } from './jobs/janitor.js';
// Register ALL models so syncIndexes() builds every index from ARCHITECTURE §2.
import './models/index.js';

const JANITOR_INTERVAL_MS = 60 * 60 * 1000;

async function main() {
  const config = loadConfig();
  await mongoose.connect(config.mongoUri);
  await mongoose.syncIndexes();
  await ensureStorageDirs(config.storageDir);

  const app = createApp({
    sessionSecret: config.sessionSecret,
    storageDir: config.storageDir,
    isProduction: config.isProduction,
  });

  app.listen(config.port, () => {
    console.log(`API listening on http://localhost:${config.port}`);
  });

  // Hourly housekeeping (not started in tests; tests call runJanitor directly with a fake clock).
  const janitor = async () => {
    try {
      const r = await runJanitor({ storageDir: config.storageDir });
      if (r.purged || r.resumed || r.orphansRemoved) console.log('janitor:', r);
    } catch (err) {
      console.error('janitor failed:', err);
    }
  };
  void janitor();
  setInterval(janitor, JANITOR_INTERVAL_MS);
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

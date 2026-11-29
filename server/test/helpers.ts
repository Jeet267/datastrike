import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../src/app.js';
import { ensureStorageDirs } from '../src/storage/paths.js';
import '../src/models/index.js';

export interface TestEnv {
  app: ReturnType<typeof createApp>;
  storageDir: string;
  stop: () => Promise<void>;
}

export async function startTestEnv(): Promise<TestEnv> {
  const mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await mongoose.syncIndexes();

  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'datastride-test-'));
  await ensureStorageDirs(storageDir);

  const app = createApp({ sessionSecret: 'test-secret', storageDir });

  return {
    app,
    storageDir,
    stop: async () => {
      await mongoose.disconnect();
      await mongo.stop();
      await fs.rm(storageDir, { recursive: true, force: true });
    },
  };
}

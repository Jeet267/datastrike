import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(serverRoot, '..');

// .env lives at the repo root (copied from .env.example).
dotenv.config({ path: path.join(repoRoot, '.env') });

export interface AppConfig {
  port: number;
  mongoUri: string;
  sessionSecret: string;
  /** Absolute path. A relative STORAGE_DIR is resolved against /server. */
  storageDir: string;
  isProduction: boolean;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name} (see .env.example)`);
  return value;
}

export function loadConfig(): AppConfig {
  return {
    port: Number(process.env.PORT ?? 4000),
    mongoUri: required('MONGO_URI'),
    sessionSecret: required('SESSION_SECRET'),
    storageDir: path.resolve(serverRoot, process.env.STORAGE_DIR ?? './storage'),
    isProduction: process.env.NODE_ENV === 'production',
  };
}

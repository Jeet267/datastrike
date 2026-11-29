import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import { loadConfig } from './config.js';
import { User, type Role } from './models/index.js';

// Demo credentials (documented in README; not secrets).
export const DEMO_PASSWORD = 'Password123!';

export const DEMO_USERS: { username: string; displayName: string; role: Role }[] = [
  { username: 'alice', displayName: 'Alice', role: 'admin' },
  { username: 'bob', displayName: 'Bob', role: 'editor' },
  { username: 'charlie', displayName: 'Charlie', role: 'editor' },
  { username: 'david', displayName: 'David', role: 'viewer' },
];

/** Idempotent: upserts by username and resets role + password to the demo values. */
export async function seedUsers(): Promise<void> {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  for (const u of DEMO_USERS) {
    await User.updateOne(
      { username: u.username },
      { $set: { displayName: u.displayName, role: u.role, passwordHash }, $setOnInsert: { groupIds: [] } },
      { upsert: true },
    );
  }
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const config = loadConfig();
  mongoose
    .connect(config.mongoUri)
    .then(() => mongoose.syncIndexes())
    .then(seedUsers)
    .then(async () => {
      const users = await User.find().select({ username: 1, role: 1 }).sort({ username: 1 }).lean();
      console.log('Seeded users:');
      for (const u of users) console.log(`  ${u.username.padEnd(8)} ${u.role}`);
      console.log(`Password for all: ${DEMO_PASSWORD}`);
    })
    .then(() => mongoose.disconnect())
    .catch(async (err) => {
      console.error('Seed failed:', err);
      await mongoose.disconnect();
      process.exit(1);
    });
}

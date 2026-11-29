import express from 'express';
import session from 'express-session';
import { authRouter } from './routes/auth.js';
import { createDocsRouter } from './routes/docs.js';
import { createAdminRouter } from './routes/admin.js';
import { createPublicRouter } from './routes/public.js';
import { errorHandler } from './middleware/errorHandler.js';

export interface AppOptions {
  sessionSecret: string;
  storageDir: string;
  isProduction?: boolean;
}

/** Builds the Express app without listening, so tests can drive it with Supertest. */
export function createApp(opts: AppOptions) {
  const app = express();
  app.disable('x-powered-by');
  if (opts.isProduction) app.set('trust proxy', 1);

  app.use(express.json({ limit: '100kb' }));

  // Public link routes are session-less: mounted BEFORE the session middleware.
  app.use('/api', createPublicRouter({ storageDir: opts.storageDir }));

  // MVP: default in-memory store (ARCHITECTURE §9 explains why this breaks with several instances).
  app.use(
    session({
      name: 'sid',
      secret: opts.sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: Boolean(opts.isProduction),
        maxAge: 8 * 60 * 60 * 1000,
      },
    }),
  );

  app.use('/api', authRouter);
  app.use('/api', createDocsRouter({ storageDir: opts.storageDir }));
  app.use('/api', createAdminRouter());

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use(errorHandler);

  return app;
}

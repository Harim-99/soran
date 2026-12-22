export default () => ({
  port: parseInt(process.env.PORT ?? '3040', 10),
  databasePath: process.env.DATABASE_PATH ?? './data/mentions.db',
  corsOrigin: (process.env.CORS_ORIGIN ?? 'http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  scrape: {
    intervalSec: parseInt(process.env.SCRAPE_INTERVAL_SEC ?? '60', 10),
    concurrency: parseInt(process.env.SCRAPE_CONCURRENCY ?? '5', 10),
    pages: parseInt(process.env.SCRAPE_PAGES ?? '1', 10),
  },
  dexThrottleMs: parseInt(process.env.DEX_THROTTLE_MS ?? '300', 10),
});

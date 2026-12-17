import cron from 'node-cron';
import { config } from './config.js';
import { prisma } from './db.js';
import { createApp } from './app.js';
import { runBilling } from './services/billing.js';
import { runAutomaticReminders } from './services/reminders.js';
import { ensureChart } from './services/accounts/chart.js';
import { syncLedger } from './services/accounts/sync.js';
import { sealPending } from './services/auditChain.js';

async function main() {
  await prisma.$connect();
  await ensureChart();
  const app = createApp();
  const server = app.listen(config.port, () => console.log(`Leadway Estate API on http://localhost:${config.port}`));

  if (config.enableScheduler) {
    const bill = (why) =>
      runBilling()
        .then((r) => console.log(`[billing:${why}] created ${r.created}, skipped ${r.skipped}`))
        .catch((err) => console.error(`[billing:${why}]`, err));
    bill('boot');
    // Nightly at 00:10 Lagos time. Idempotent, so it also catches anyone missed.
    cron.schedule('10 0 * * *', () => bill('nightly'), { timezone: config.timezone });
    // Weekly reminders to members who owe, if switched on (Reminders page). Checked daily at 09:05.
    cron.schedule('5 9 * * *', () =>
      runAutomaticReminders()
        .then((r) => r && console.log(`[reminders] sent ${r.reminded}`))
        .catch((err) => console.error('[reminders]', err)), { timezone: config.timezone });
  }

  if (config.enableScheduler) {
    // Keep the books up to date: shortly after start, then every 10 minutes.
    const sync = () => syncLedger().catch((err) => console.error('[accounts]', err));
    setTimeout(sync, 60_000);
    cron.schedule('*/10 * * * *', sync, { timezone: config.timezone });
  }

  // Seal audit entries into the tamper-evident chain: at start, then every minute
  // (entries written inside a transaction are sealed here).
  const seal = () => sealPending().catch((err) => console.error('[audit]', err));
  seal();
  cron.schedule('* * * * *', seal, { timezone: config.timezone });

  const shutdown = async () => {
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

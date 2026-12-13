import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { migrate, seed } from './db/setup.js';
import { expireAbandonedBookings } from './services/bookingService.js';

await migrate();
await seed();

const server = createApp().listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}`);
});

const expiryTimer = setInterval(async () => {
  try {
    const expired = await expireAbandonedBookings();
    if (expired > 0) console.log(`Expired ${expired} abandoned booking(s).`);
  } catch (error) {
    console.error('Failed to expire abandoned bookings', error);
  }
}, config.expirySweepSeconds * 1000);

function shutdown() {
  clearInterval(expiryTimer);
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

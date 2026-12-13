import { pool } from './pool.js';
import { resetDatabase } from './setup.js';

await resetDatabase();
console.log('Database reset and seeded.');
await pool.end();

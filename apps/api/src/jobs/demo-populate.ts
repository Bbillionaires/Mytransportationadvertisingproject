/** Staging copy only: fill an empty database with demo content (needs DEMO_MODE=true). The worker also runs this on start. */
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { populateDemo } from '../modules/platform/demo.js';

const config = loadConfig();
const db = createPool(config.DATABASE_URL);
try {
  const r = await populateDemo(db, config, (o) => console.log(JSON.stringify(o)));
  if (!r.created) console.log('demo content already present; nothing to do');
} finally {
  await db.end();
}

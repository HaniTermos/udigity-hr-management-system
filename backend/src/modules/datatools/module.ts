/** MOD-datatools module definition (2026-11-24): export / import / bulk actions / automatic records for the Owner. */
import type { ModuleDefinition } from '../../shared/module.js';
import { registerJob } from '../../shared/platform.js';
import router from './routes.js';
import { runDueRules } from './recurring.js';
import './schemas.js';

const definition: ModuleDefinition = {
  name: 'datatools',
  archId: 'MOD-datatools',
  owner: 'BE5',
  mounts: [{ path: '/api/data', router }],
  init() {
    // Hourly: creates the records of every due recurring rule (company date), at most once per rule and date.
    registerJob({
      kind: 'datatools.recurring',
      schedule: { spec: 'every:3600' },
      maxAttempts: 3,
      leaseSeconds: 300,
      async run(ctx) {
        const s = await runDueRules(ctx);
        if (s.created || s.failed) console.info(`[datatools] recurring rules: ${s.created} created, ${s.skipped} skipped, ${s.failed} failed`);
      },
    });
  },
};

export default definition;

/** MOD-activity module definition (2026-11-24): own counters for everyone, per-employee counters for the Owner. */
import type { ModuleDefinition } from '../../shared/module.js';
import router from './routes.js';

const definition: ModuleDefinition = {
  name: 'activity',
  archId: 'MOD-activity',
  owner: 'BE5',
  mounts: [{ path: '/api/activity', router }],
};

export default definition;

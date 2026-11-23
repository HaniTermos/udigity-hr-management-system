/** MOD-datatools module definition (2026-11-24): export / import / bulk actions for the Owner. */
import type { ModuleDefinition } from '../../shared/module.js';
import router from './routes.js';
import './schemas.js';

const definition: ModuleDefinition = {
  name: 'datatools',
  archId: 'MOD-datatools',
  owner: 'BE5',
  mounts: [{ path: '/api/data', router }],
};

export default definition;

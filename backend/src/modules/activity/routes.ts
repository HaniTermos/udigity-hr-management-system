/** MOD-activity routes, mounted at /api/activity (2026-11-24). */
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { authenticate } from '../../middleware/auth.js';
import { requireAction } from '../../shared/access.js';
import { employeesActivity, myActivity } from './service.js';

const router = Router();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const EmployeesQuery = z
  .object({ period: z.enum(['today', 'week', 'month']).optional(), from: day.optional(), to: day.optional() })
  .strict()
  .refine((q) => Boolean(q.from) === Boolean(q.to), { message: 'Send both from and to', path: ['to'] });

// Own counters, every role (profile.read is held by all roles).
router.get('/me', authenticate, requireAction('profile.read'), async (req, res, next) => {
  try {
    res.json(await myActivity(pool, req.user!.id));
  } catch (err) {
    next(err);
  }
});

// Per-employee counters, Owner only (the directory action).
router.get('/employees', authenticate, requireAction('employee.list'), async (req, res, next) => {
  try {
    res.json(await employeesActivity(pool, EmployeesQuery.parse(req.query)));
  } catch (err) {
    next(err);
  }
});

export default router;

/**
 * Multi-role (999_staff_roles_multi) unit tests, no DB: route checks, capability union, role precedence and the
 * engine union over scripted fact rows. SQL behaviour (employee_roles, lookups by role) needs the test DB.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import type { Role } from '../../middleware/auth.js';
import { can, getActionPolicy, hasRole, orderedRoles, requireAction, roleHoldsAction, type Action, type Principal } from '../../shared/access.js';
import { loadPolicyFlags } from '../../shared/flags.js';
import { SqlParams } from '../../shared/sql.js';
import { holdsAnyRoleSql, holdsRoleSql } from '../../shared/roleSql.js';
import { FakeDb } from '../../tests/helpers/fakeDb.js';
import { AUTHZ_MATRIX, defineMatrixActions } from './matrix.js';
import { createAccessEngine } from './service.js';
import type { RuleFlags } from './rules.js';

const U = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const p = (roles: Role[]): Principal => ({ employeeId: U, role: roles[0], roles, sessionState: 'active' });

function run(action: string, roles: Role[]): { nexted: boolean; status?: number; ranAs?: Role } {
  const out: { nexted: boolean; status?: number; ranAs?: Role } = { nexted: false };
  const user = { id: U, role: roles[0], roles, sessionState: 'active', sessionId: 's' };
  const req = { user, requestId: 'r' } as unknown as Request;
  const res = {
    status(code: number) {
      out.status = code;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;
  requireAction(action as Action)(req, res, () => {
    out.nexted = true;
    out.ranAs = user.role as Role;
  });
  return out;
}

beforeAll(() => {
  defineMatrixActions(Object.keys(AUTHZ_MATRIX).filter((a) => !getActionPolicy(a as Action)));
});

describe('multi-role: route checks and capabilities are the union', () => {
  it('Call Center + Data Entry may log calls AND create businesses; a single role may not do both', () => {
    expect(run('call.log_attempt', ['data_entry', 'call_center']).nexted).toBe(true);
    expect(run('business.create', ['call_center', 'data_entry']).nexted).toBe(true);
    expect(run('call.log_attempt', ['data_entry']).status).toBe(403);
    expect(run('business.create', ['call_center']).status).toBe(403);
  });

  it('the request runs as the role that allows the action (precedence Data Entry > Call Center > Developer)', () => {
    expect(run('call.log_attempt', ['data_entry', 'call_center']).ranAs).toBe('call_center');
    expect(run('business.read', ['developer', 'call_center', 'data_entry']).ranAs).toBe('data_entry');
    expect(run('project.read', ['call_center', 'developer']).ranAs).toBe('developer');
  });

  it('an action none of the roles holds is still 403', () => {
    expect(run('settings.update', ['data_entry', 'call_center']).status).toBe(403);
  });

  it('can() and roleHoldsAction()', () => {
    expect(can(p(['call_center', 'developer']), 'project.read' as Action)).toBe(true);
    expect(can(p(['call_center', 'developer']), 'business.create' as Action)).toBe(false);
    expect(roleHoldsAction('developer', 'project.read' as Action)).toBe(true);
    expect(roleHoldsAction('call_center', 'project.read' as Action)).toBe(false);
  });

  it('helpers: hasRole / orderedRoles; absent roles = the single role', () => {
    expect(hasRole({ role: 'developer' }, 'developer')).toBe(true);
    expect(hasRole(p(['developer', 'call_center']), 'call_center')).toBe(true);
    expect(orderedRoles(p(['marketer', 'developer', 'data_entry']))).toEqual(['data_entry', 'developer', 'marketer']);
  });
});

describe('multi-role: the engine merges per-role decisions', () => {
  const flags = (): RuleFlags => ({ ...loadPolicyFlags({}) });
  const engine = createAccessEngine({ now: () => new Date('2026-10-23T12:00:00Z'), flags });

  it('allowed by one held role → allowed (the broadest level wins)', async () => {
    // Every per-role query returns the same scripted row; the row is "in scope" so each role allows it.
    const db = new FakeDb().on(/FROM access_facts af/, [
      { business_id: B, live: true, in_scope: true, related: true, in_window: true, r1: false, r2: false, r3: false, r4: false, r5: false, r6: false },
    ]);
    const d = await engine.check(db, p(['developer', 'data_entry']), 'business.read' as Action, { type: 'business', id: B });
    expect(d.allowed).toBe(true);
  });

  it('scopeFilter ORs the predicates of the roles holding the action', () => {
    const params = new SqlParams();
    const sql = engine.scopeFilter(p(['call_center', 'developer']), 'business.list' as Action, 'business', { alias: 'b', params });
    expect(sql.startsWith('(')).toBe(true);
    expect(sql).toContain(' OR ');
    // Every placeholder that was added is referenced (Postgres rejects unreferenced parameters).
    for (let i = 1; i <= params.values.length; i++) expect(sql).toContain(`$${i}`);
  });

  it('a single held role gives exactly the single-role filter', () => {
    const a = new SqlParams();
    const b = new SqlParams();
    const one = engine.scopeFilter(p(['call_center']), 'business.list' as Action, 'business', { alias: 'b', params: a });
    const plain = engine.scopeFilter({ employeeId: U, role: 'call_center', sessionState: 'active' }, 'business.list' as Action, 'business', { alias: 'b', params: b });
    expect(one).toBe(plain);
  });
});

describe('roleSql', () => {
  it('matches the primary or an additional role', () => {
    expect(holdsRoleSql('e', "'developer'")).toBe(
      "(e.role = 'developer' OR EXISTS (SELECT 1 FROM employee_roles er WHERE er.employee_id = e.id AND er.role_id = 'developer'))"
    );
    expect(holdsAnyRoleSql('e', '$1::text[]')).toContain('er.role_id = ANY($1::text[])');
    expect(() => holdsRoleSql('e; DROP', '$1')).toThrow();
  });
});

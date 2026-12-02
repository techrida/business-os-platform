// Unit tests of the handover, project and budget routes, with the services mocked: each route's verb, path and
// permission, the parsed body reaches the right service method (with the Idempotency-Key where the command is
// idempotent), a missing key or a bad body is a 400 before the service is reached, and every id carries a UUID pipe.
// The rules are in handovers/projects-lifecycle/budgets integration tests.
import 'reflect-metadata';

import { BadRequestException, ParseUUIDPipe, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { CAN_KEY } from '../../platform/authz/decorators';
import { findUnmarkedRoutes } from '../../platform/authz/route-policy.check';
import { BudgetsController } from './budgets.controller';
import { BudgetsService } from './budgets.service';
import { HandoversController } from './handovers.controller';
import { HandoversService } from './handovers.service';
import { ProjectsController } from './projects.controller';
import { ProjectsLifecycleService } from './projects-lifecycle.service';

const ID = '4f6c7a5e-0d52-4d1e-9d8a-3f1d2c3b4a5f';
const VID = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const V1 = { expectedVersion: 1 };
const WITH_REASON = { expectedVersion: 1, reason: '  Waiting on site access  ' };
const REASON_PARSED = { expectedVersion: 1, reason: 'Waiting on site access' };
const NPR_DRAFT = {
  currency: 'NPR',
  lines: [{ category: 'labour', description: 'Install', amount: '10.00', nprEquivalent: '10.00' }],
  total: '10.00',
  totalNpr: '10.00',
};

function mocks() {
  const dto = { id: ID };
  const fn = () => vi.fn().mockResolvedValue(dto);
  return {
    handovers: {
      list: vi.fn().mockResolvedValue({ items: [dto], total: 7 }),
      create: fn(),
      get: fn(),
      save: fn(),
      submit: fn(),
      decide: fn(),
      reassignProjectManager: fn(),
    },
    lifecycle: {
      list: vi.fn().mockResolvedValue({ items: [dto], total: 7 }),
      createManual: fn(),
      get: fn(),
      markPlanned: fn(),
      updatePlan: fn(),
      activate: fn(),
      hold: fn(),
      resume: fn(),
      awaitCustomer: fn(),
      resumeFromCustomer: fn(),
      moveToUat: fn(),
      revertFromUat: fn(),
      complete: fn(),
      completeClosureItem: fn(),
      reassignProjectManager: fn(),
      requestCancellation: fn(),
    },
    budgets: {
      list: vi.fn().mockResolvedValue([dto, dto]),
      create: fn(),
      get: fn(),
      update: fn(),
      submit: fn(),
    },
  };
}

async function setup() {
  const services = mocks();
  const moduleRef = await Test.createTestingModule({
    controllers: [HandoversController, ProjectsController, BudgetsController],
    providers: [
      { provide: HandoversService, useValue: services.handovers },
      { provide: ProjectsLifecycleService, useValue: services.lifecycle },
      { provide: BudgetsService, useValue: services.budgets },
    ],
  }).compile();
  return {
    ...services,
    moduleRef,
    handoversController: moduleRef.get(HandoversController),
    projectsController: moduleRef.get(ProjectsController),
    budgetsController: moduleRef.get(BudgetsController),
  };
}

type Ctx = Awaited<ReturnType<typeof setup>>;
type ControllerClass =
  typeof HandoversController | typeof ProjectsController | typeof BudgetsController;

/** [controller, handler, verb, path, permission]: the routes table of P5-U3. */
const ROUTES: [ControllerClass, string, RequestMethod, string, string][] = [
  [HandoversController, 'list', RequestMethod.GET, '/', 'project.handover.read'],
  [HandoversController, 'create', RequestMethod.POST, '/', 'project.handover.write'],
  [HandoversController, 'detail', RequestMethod.GET, ':id', 'project.handover.read'],
  [HandoversController, 'save', RequestMethod.PUT, ':id', 'project.handover.write'],
  [HandoversController, 'submit', RequestMethod.POST, ':id/submit', 'project.handover.submit'],
  [HandoversController, 'decide', RequestMethod.POST, ':id/decision', 'project.handover.decide'],
  [
    HandoversController,
    'reassignProjectManager',
    RequestMethod.POST,
    ':id/project-manager',
    'project.reassign_pm',
  ],
  [ProjectsController, 'list', RequestMethod.GET, '/', 'project.read'],
  [ProjectsController, 'createManual', RequestMethod.POST, '/', 'project.create'],
  [ProjectsController, 'detail', RequestMethod.GET, ':id', 'project.read'],
  [ProjectsController, 'markPlanned', RequestMethod.POST, ':id/plan', 'project.write'],
  [ProjectsController, 'updatePlan', RequestMethod.PATCH, ':id/plan', 'project.write'],
  [ProjectsController, 'activate', RequestMethod.POST, ':id/activate', 'project.activate'],
  [ProjectsController, 'hold', RequestMethod.POST, ':id/hold', 'project.hold'],
  [ProjectsController, 'resume', RequestMethod.POST, ':id/resume', 'project.hold'],
  [ProjectsController, 'awaitCustomer', RequestMethod.POST, ':id/await-customer', 'project.hold'],
  [
    ProjectsController,
    'resumeFromCustomer',
    RequestMethod.POST,
    ':id/resume-from-customer',
    'project.hold',
  ],
  [ProjectsController, 'moveToUat', RequestMethod.POST, ':id/uat', 'project.write'],
  [ProjectsController, 'revertFromUat', RequestMethod.POST, ':id/uat/revert', 'project.write'],
  [ProjectsController, 'complete', RequestMethod.POST, ':id/complete', 'project.close'],
  [
    ProjectsController,
    'completeClosureItem',
    RequestMethod.POST,
    ':id/closure-items',
    'project.close',
  ],
  [
    ProjectsController,
    'reassignProjectManager',
    RequestMethod.POST,
    ':id/project-manager',
    'project.reassign_pm',
  ],
  [
    ProjectsController,
    'requestCancellation',
    RequestMethod.POST,
    ':id/cancellation-request',
    'project.hold',
  ],
  [
    BudgetsController,
    'list',
    RequestMethod.GET,
    'projects/:projectId/budgets',
    'project.budget.read',
  ],
  [
    BudgetsController,
    'create',
    RequestMethod.POST,
    'projects/:projectId/budgets',
    'project.budget.write',
  ],
  [BudgetsController, 'detail', RequestMethod.GET, 'project-budgets/:id', 'project.budget.read'],
  [BudgetsController, 'update', RequestMethod.PUT, 'project-budgets/:id', 'project.budget.write'],
  [
    BudgetsController,
    'submit',
    RequestMethod.POST,
    'project-budgets/:id/submit',
    'project.budget.submit',
  ],
];

/**
 * [name, call with a good body, service, method, expected args, bad bodies]. The good call passes key 'key-1'
 * where the route takes one; expected args are what the service must receive after parsing.
 */
type CommandRow = [
  string,
  (c: Ctx, body: unknown, key: string | undefined) => unknown,
  unknown,
  (c: Ctx) => ReturnType<typeof vi.fn>,
  unknown[],
  unknown[],
];

const COMMANDS: CommandRow[] = [
  [
    'handover create',
    (c, b) => c.handoversController.create(b),
    { salesOrderId: VID },
    (c) => c.handovers.create,
    [{ salesOrderId: VID }],
    [{}, { salesOrderId: 'nope' }, { salesOrderId: VID, customerId: VID }, null],
  ],
  [
    'handover save',
    (c, b) => c.handoversController.save(ID, b),
    { expectedVersion: 2, checklist: [{ item: 'scope', content: 'Install 10 units' }] },
    (c) => c.handovers.save,
    [
      ID,
      {
        expectedVersion: 2,
        checklist: [{ item: 'scope', content: 'Install 10 units', documentIds: [] }],
      },
    ],
    [
      { checklist: [] },
      { expectedVersion: 1, checklist: [{ item: 'nope', content: 'x' }] },
      {
        expectedVersion: 1,
        checklist: [
          { item: 'scope', content: 'a' },
          { item: 'scope', content: 'b' },
        ],
      },
    ],
  ],
  [
    'handover submit',
    (c, b) => c.handoversController.submit(ID, b),
    V1,
    (c) => c.handovers.submit,
    [ID, V1],
    [{}, { expectedVersion: 0 }, { expectedVersion: 1, extra: true }],
  ],
  [
    'handover decide',
    (c, b, k) => c.handoversController.decide(ID, k, b),
    { decision: 'return', ...WITH_REASON },
    (c) => c.handovers.decide,
    [ID, { decision: 'return', ...REASON_PARSED }, 'key-1'],
    [{ decision: 'return', expectedVersion: 1 }, { decision: 'maybe', expectedVersion: 1 }, {}],
  ],
  [
    'handover reassign',
    (c, b) => c.handoversController.reassignProjectManager(ID, b),
    { projectManagerUserId: VID, ...WITH_REASON },
    (c) => c.handovers.reassignProjectManager,
    [ID, { projectManagerUserId: VID, ...REASON_PARSED }],
    [{ ...REASON_PARSED }, { projectManagerUserId: 'nope', ...REASON_PARSED }],
  ],
  [
    'project createManual',
    (c, b, k) => c.projectsController.createManual(k, b),
    {
      name: ' Site upgrade ',
      type: 'service',
      customerPartyId: VID,
      projectManagerUserId: VID,
      reason: 'No sales order',
    },
    (c) => c.lifecycle.createManual,
    [
      {
        name: 'Site upgrade',
        type: 'service',
        customerPartyId: VID,
        projectManagerUserId: VID,
        reason: 'No sales order',
      },
      'key-1',
    ],
    [
      { name: 'X', type: 'service', customerPartyId: VID, projectManagerUserId: VID },
      { name: 'X', type: 'boat', customerPartyId: VID, projectManagerUserId: VID, reason: 'r' },
    ],
  ],
  ...(
    [
      ['markPlanned', V1, V1],
      ['activate', V1, V1],
      ['hold', WITH_REASON, REASON_PARSED],
      ['resume', V1, V1],
      ['awaitCustomer', WITH_REASON, REASON_PARSED],
      ['resumeFromCustomer', V1, V1],
      ['moveToUat', V1, V1],
      ['revertFromUat', WITH_REASON, REASON_PARSED],
      ['complete', V1, V1],
      [
        'completeClosureItem',
        { expectedVersion: 1, item: 'billing_complete' },
        { expectedVersion: 1, item: 'billing_complete' },
      ],
      [
        'reassignProjectManager',
        { projectManagerUserId: VID, ...WITH_REASON },
        { projectManagerUserId: VID, ...REASON_PARSED },
      ],
    ] as const
  ).map(([method, body, parsed]): CommandRow => [
    `project ${method}`,
    (c: Ctx, b: unknown) =>
      (c.projectsController[method] as (id: string, b: unknown) => unknown).call(
        c.projectsController,
        ID,
        b,
      ),
    body,
    (c: Ctx) => c.lifecycle[method],
    [ID, parsed],
    // A missing version, a reason where none is read or a blank one, and an unknown key.
    [{}, { ...body, expectedVersion: 0 }, { ...body, extra: true }],
  ]),
  [
    'project updatePlan',
    (c, b) => c.projectsController.updatePlan(ID, b),
    {
      expectedVersion: 2,
      name: ' Site upgrade ',
      plannedStart: '2026-12-01',
      plannedEnd: '2027-01-31',
      team: [{ userId: VID, projectRole: 'Engineer', joinedOn: '2026-12-01' }],
    },
    (c) => c.lifecycle.updatePlan,
    [
      ID,
      {
        expectedVersion: 2,
        name: 'Site upgrade',
        plannedStart: '2026-12-01',
        plannedEnd: '2027-01-31',
        team: [{ userId: VID, projectRole: 'Engineer', joinedOn: '2026-12-01' }],
      },
    ],
    // A missing version, an end before the start, a bad date, a person twice and an unknown key.
    [
      { plannedStart: '2026-12-01' },
      { expectedVersion: 1, plannedStart: '2027-01-31', plannedEnd: '2026-12-01' },
      { expectedVersion: 1, plannedEnd: '31/01/2027' },
      {
        expectedVersion: 1,
        team: [
          { userId: VID, projectRole: 'Engineer', joinedOn: '2026-12-01' },
          { userId: VID, projectRole: 'Lead', joinedOn: '2026-12-01' },
        ],
      },
      { expectedVersion: 1, plannedStatus: 'active' },
    ],
  ],
  [
    'project requestCancellation',
    (c, b, k) => c.projectsController.requestCancellation(ID, k, b),
    WITH_REASON,
    (c) => c.lifecycle.requestCancellation,
    [ID, REASON_PARSED, 'key-1'],
    [V1, { expectedVersion: 1, reason: '   ' }],
  ],
  [
    'budget create',
    (c, b) => c.budgetsController.create(ID, b),
    { kind: 'baseline', budget: NPR_DRAFT },
    (c) => c.budgets.create,
    [ID, { kind: 'baseline', budget: NPR_DRAFT }],
    [
      { kind: 'baseline' },
      { kind: 'baseline', budget: { ...NPR_DRAFT, total: '11.00' } },
      { kind: 'forecast', budget: NPR_DRAFT },
    ],
  ],
  [
    'budget update',
    (c, b) => c.budgetsController.update(ID, b),
    { expectedVersion: 3, budget: NPR_DRAFT },
    (c) => c.budgets.update,
    [ID, { expectedVersion: 3, budget: NPR_DRAFT }],
    [{ budget: NPR_DRAFT }, { expectedVersion: 3, budget: { ...NPR_DRAFT, lines: [] } }],
  ],
  [
    'budget submit',
    (c, b, k) => c.budgetsController.submit(ID, k, b),
    V1,
    (c) => c.budgets.submit,
    [ID, V1, 'key-1'],
    [{}, { expectedVersion: 1, kind: 'baseline' }],
  ],
];

/** The routes whose service method takes an Idempotency-Key. */
const KEYED = [
  'handover decide',
  'project createManual',
  'project requestCancellation',
  'budget submit',
];

describe('projects controllers', () => {
  it('has no route without a permission marker across the three controllers', async () => {
    const { moduleRef } = await setup();
    expect(findUnmarkedRoutes(moduleRef)).toEqual([]);
    await moduleRef.close();
  });

  it.each(ROUTES)('%o.%s is %s %s under %s', (controller, handler, verb, path, permission) => {
    const fn = (controller.prototype as unknown as Record<string, object>)[handler] as object;
    expect(fn, handler).toBeTypeOf('function');
    expect(Reflect.getMetadata(METHOD_METADATA, fn)).toBe(verb);
    expect(Reflect.getMetadata(PATH_METADATA, fn)).toBe(path);
    expect(Reflect.getMetadata(CAN_KEY, fn)).toBe(permission);
  });

  it('mounts handovers, projects and budgets at their prefixes', () => {
    expect(Reflect.getMetadata(PATH_METADATA, HandoversController)).toBe('v1/handovers');
    expect(Reflect.getMetadata(PATH_METADATA, ProjectsController)).toBe('v1/projects');
    expect(Reflect.getMetadata(PATH_METADATA, BudgetsController)).toBe('v1');
  });

  it('declares every handover route without an id before the :id routes', () => {
    const names = Object.getOwnPropertyNames(HandoversController.prototype);
    expect(names.indexOf('list')).toBeLessThan(names.indexOf('detail'));
    expect(names.indexOf('create')).toBeLessThan(names.indexOf('detail'));
    const projectNames = Object.getOwnPropertyNames(ProjectsController.prototype);
    expect(projectNames.indexOf('createManual')).toBeLessThan(projectNames.indexOf('detail'));
  });

  it.each(COMMANDS)(
    '%s passes the parsed body (and key) to the service',
    async (_name, call, body, method, expected) => {
      const c = await setup();
      await expect(call(c, body, 'key-1')).resolves.toEqual({ id: ID });
      expect(method(c)).toHaveBeenCalledTimes(1);
      expect(method(c)).toHaveBeenCalledWith(...expected);
    },
  );

  it.each(COMMANDS)(
    '%s answers 400 to a bad body without calling the service',
    async (_name, call, _body, method, _expected, badBodies) => {
      const c = await setup();
      for (const bad of [...badBodies, null, 'text']) {
        expect(() => call(c, bad, 'key-1'), JSON.stringify(bad)).toThrow(BadRequestException);
      }
      expect(method(c)).not.toHaveBeenCalled();
    },
  );

  it.each(COMMANDS.filter(([name]) => KEYED.includes(name)))(
    '%s answers 400 without an Idempotency-Key',
    async (_name, call, body, method) => {
      const c = await setup();
      expect(() => call(c, body, undefined)).toThrow(/Idempotency-Key/);
      expect(method(c)).not.toHaveBeenCalled();
    },
  );

  it('names every keyed command in the table', () => {
    expect(COMMANDS.filter(([name]) => KEYED.includes(name))).toHaveLength(KEYED.length);
  });

  it('reads a handover, a project and a budget version by id', async () => {
    const c = await setup();
    await c.handoversController.detail(ID);
    await c.projectsController.detail(ID);
    await c.budgetsController.detail(ID);
    expect(c.handovers.get).toHaveBeenCalledWith(ID);
    expect(c.lifecycle.get).toHaveBeenCalledWith(ID);
    expect(c.budgets.get).toHaveBeenCalledWith(ID);
  });

  it('lists projects with combined status values and the standard total header', async () => {
    const c = await setup();
    const res = { setHeader: vi.fn() } as unknown as Response;
    await expect(
      c.projectsController.list(
        {
          status: ['draft,planned', 'active'],
          projectManagerUserId: ID,
          customerPartyId: VID,
          q: '  Website  ',
          limit: '10',
          offset: '20',
        },
        res,
      ),
    ).resolves.toEqual([{ id: ID }]);
    expect(c.lifecycle.list).toHaveBeenCalledWith({
      status: ['draft', 'planned', 'active'],
      projectManagerUserId: ID,
      customerPartyId: VID,
      q: 'Website',
      limit: 10,
      offset: 20,
    });
    expect(res.setHeader).toHaveBeenCalledWith('X-Total-Count', '7');
    for (const query of [
      { status: 'bad' },
      { projectManagerUserId: 'bad' },
      { customerPartyId: 'bad' },
      { limit: '0' },
      { q: ['x', 'y'] },
      { unknown: 'x' },
    ]) {
      await expect(c.projectsController.list(query, res)).rejects.toThrow(BadRequestException);
    }
    expect(c.lifecycle.list).toHaveBeenCalledTimes(1);
  });

  it('lists handovers with the parsed filter, answers a bare array and sets the total header', async () => {
    const c = await setup();
    const res = { setHeader: vi.fn() };
    await expect(
      c.handoversController.list(
        { status: 'submitted', salesOrderId: VID, limit: '10', offset: '20' },
        res as unknown as Response,
      ),
    ).resolves.toEqual([{ id: ID }]);
    expect(c.handovers.list).toHaveBeenCalledWith({
      status: 'submitted',
      salesOrderId: VID,
      limit: 10,
      offset: 20,
    });
    expect(res.setHeader).toHaveBeenCalledWith('X-Total-Count', '7');
    for (const query of [
      { status: 'open' },
      { salesOrderId: 'nope' },
      { x: '1' },
      { limit: '0' },
    ]) {
      await expect(
        c.handoversController.list(query, res as unknown as Response),
        JSON.stringify(query),
      ).rejects.toThrow(BadRequestException);
    }
    expect(c.handovers.list).toHaveBeenCalledTimes(1);
  });

  it("lists a project's budget versions with their number as the total header", async () => {
    const c = await setup();
    const res = { setHeader: vi.fn() };
    await expect(c.budgetsController.list(ID, res as unknown as Response)).resolves.toHaveLength(2);
    expect(c.budgets.list).toHaveBeenCalledWith(ID);
    expect(res.setHeader).toHaveBeenCalledWith('X-Total-Count', '2');
  });

  it('puts a UUID pipe on every id, so a bad id is a 400 before the handler runs', () => {
    const pipedIndexes = (controller: ControllerClass, method: string) =>
      Object.values(
        Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, method) as Record<
          string,
          { index: number; pipes: unknown[] }
        >,
      )
        .filter((arg) => arg.pipes.some((pipe) => pipe === ParseUUIDPipe))
        .map((arg) => arg.index);
    for (const [controller, handler, , path] of ROUTES) {
      const ids = path.includes(':id') || path.includes(':projectId') ? [0] : [];
      expect(pipedIndexes(controller, handler), `${controller.name}.${handler}`).toEqual(ids);
    }
  });
});

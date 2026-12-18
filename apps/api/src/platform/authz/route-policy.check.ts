// Boot-time route-policy sweep (review finding D33). Authorization is deny-by-default: an
// undecorated route boots fine and then answers 403 to everyone, which hides the mistake until
// someone calls it. This check turns the mistake into a failed boot instead.
//
// Every route handler must carry @Can, @AnyAuthenticated or @Public, on the method or on its
// controller class. The e2e route sweep checks the same thing against a live app, but it needs
// containers; this one runs in every process that boots `main.ts`.
import 'reflect-metadata';

import { RequestMethod, type INestApplicationContext } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';

import { IS_PUBLIC_KEY } from '../auth/public.decorator';
import { ANY_AUTHENTICATED_KEY, CAN_KEY } from './decorators';

const asArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(String) : typeof value === 'string' ? [value] : [''];

const join = (a: string, b: string): string =>
  '/' +
  [a, b]
    .flatMap((part) => part.split('/'))
    .filter((part) => part.length > 0)
    .join('/');

/** `public`: @Public. `can`: @Can (wins over @AnyAuthenticated, as in the interceptor). `none`: unmarked. */
export type RouteKind = 'public' | 'can' | 'any' | 'none';

export interface DiscoveredRoute {
  method: string;
  template: string;
  controller: string;
  handler: string;
  targets: Parameters<Reflector['getAllAndOverride']>[1];
  kind: RouteKind;
}

/**
 * Walks every controller and route handler registered in `app`, deduplicated by `"METHOD template"`.
 * Builds DiscoveryService from `ModulesContainer` directly so AppModule need not import DiscoveryModule.
 */
export function discoverRoutes(app: INestApplicationContext): DiscoveredRoute[] {
  const discovery = new DiscoveryService(app.get(ModulesContainer, { strict: false }));
  const scanner = new MetadataScanner();
  const reflector = new Reflector();
  const found = new Map<string, DiscoveredRoute>();

  for (const wrapper of discovery.getControllers()) {
    const controller = wrapper.metatype;
    if (typeof controller !== 'function') continue;
    const prototype = controller.prototype as Record<string, unknown>;
    const controllerPaths = asArray(Reflect.getMetadata(PATH_METADATA, controller));

    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = prototype[name];
      if (typeof handler !== 'function') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (method === undefined) continue; // not a route handler

      // Method metadata wins over class metadata, read the same way the guard and interceptor do.
      const targets: Parameters<Reflector['getAllAndOverride']>[1] = [handler, controller];
      const read = (key: string): unknown => reflector.getAllAndOverride<unknown>(key, targets);
      const kind: RouteKind =
        read(IS_PUBLIC_KEY) === true
          ? 'public'
          : read(CAN_KEY) !== undefined
            ? 'can'
            : read(ANY_AUTHENTICATED_KEY) === true
              ? 'any'
              : 'none';
      const verb = RequestMethod[method] ?? String(method);

      for (const base of controllerPaths) {
        for (const sub of asArray(Reflect.getMetadata(PATH_METADATA, handler))) {
          const template = join(base, sub);
          found.set(`${verb} ${template} (${controller.name}.${name})`, {
            method: verb,
            template,
            controller: controller.name,
            handler: name,
            targets,
            kind,
          });
        }
      }
    }
  }
  return [...found.values()];
}

/**
 * Returns one line per route handler that has none of the three markers, for example
 * `GET /open (OpenController.list)`. Empty when every route is marked.
 */
export function findUnmarkedRoutes(app: INestApplicationContext): string[] {
  return discoverRoutes(app)
    .filter((route) => route.kind === 'none')
    .map((route) => `${route.method} ${route.template} (${route.controller}.${route.handler})`);
}

/** Throws one error listing every route that lacks @Can, @AnyAuthenticated or @Public. */
export function assertRoutePolicy(app: INestApplicationContext): void {
  const offenders = findUnmarkedRoutes(app);
  if (offenders.length === 0) return;
  throw new Error(
    `Route policy: ${offenders.length} route(s) carry none of @Can, @AnyAuthenticated or @Public, ` +
      `so they would answer 403 to everyone:\n  ${offenders.join('\n  ')}`,
  );
}

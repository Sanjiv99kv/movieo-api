import type { ZodType } from "zod";

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

export interface ResponseDoc {
  description: string;
  schema?: ZodType;
}

export interface RouteDoc {
  method: HttpMethod;
  /** Express-style path (`/movies/:movieId`); converted to OpenAPI `{movieId}`. */
  path: string;
  tags: string[];
  summary: string;
  description?: string;
  request?: {
    params?: ZodType;
    query?: ZodType;
    body?: ZodType;
    bodyDescription?: string;
  };
  responses: Record<number, ResponseDoc>;
  /** Requires a bearer token. Lands with the auth module. */
  secured?: boolean;
}

const routes: RouteDoc[] = [];
const namedSchemas = new Map<ZodType, string>();

/**
 * Routes register themselves next to where they are mounted, so a handler and
 * its documentation cannot drift apart in separate files.
 */
export function registerRoute(doc: RouteDoc): void {
  routes.push(doc);
}

/**
 * Names a schema so the spec emits a `$ref` to `#/components/schemas/<name>`
 * instead of inlining the same object everywhere. Returns the schema unchanged,
 * so it can wrap a declaration inline.
 */
export function registerSchema<T extends ZodType>(name: string, schema: T): T {
  namedSchemas.set(schema, name);
  return schema;
}

export function getRoutes(): readonly RouteDoc[] {
  return routes;
}

export function getSchemaName(schema: ZodType): string | undefined {
  return namedSchemas.get(schema);
}

export function getNamedSchemas(): ReadonlyMap<ZodType, string> {
  return namedSchemas;
}

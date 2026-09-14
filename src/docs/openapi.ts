import { z, type ZodType } from "zod";

import { env } from "../config/env.js";
import { getNamedSchemas, getRoutes, getSchemaName, type RouteDoc } from "./registry.js";

type JsonSchema = Record<string, unknown>;

const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const MIN_SAFE = Number.MIN_SAFE_INTEGER;

/**
 * Zod stamps `$schema` on every conversion and expands `z.number().int()` into
 * explicit safe-integer bounds. Neither belongs in a spec a human reads.
 */
function tidy(schema: JsonSchema): JsonSchema {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== "object") return node;

    const entries = Object.entries(node as JsonSchema).filter(([key, value]) => {
      if (key === "$schema") return false;
      if (key === "minimum" && value === MIN_SAFE) return false;
      if (key === "maximum" && value === MAX_SAFE) return false;
      return true;
    });

    return Object.fromEntries(entries.map(([key, value]) => [key, walk(value)]));
  };

  return walk(schema) as JsonSchema;
}

function toJsonSchema(schema: ZodType, io: "input" | "output"): JsonSchema {
  return tidy(z.toJSONSchema(schema, { target: "draft-2020-12", io }));
}

/** A named schema becomes a `$ref`; anything else is inlined. */
function toSchemaObject(schema: ZodType, io: "input" | "output"): JsonSchema {
  const name = getSchemaName(schema);
  if (name) return { $ref: `#/components/schemas/${name}` };
  return toJsonSchema(schema, io);
}

/** `/movies/:movieId/showtimes` -> `/movies/{movieId}/showtimes` */
function toOpenApiPath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

/**
 * Path and query schemas are declared as one Zod object each; OpenAPI wants
 * them flattened into individual parameter entries.
 */
function toParameters(schema: ZodType, location: "path" | "query"): JsonSchema[] {
  const json = toJsonSchema(schema, "input");
  const properties = (json.properties ?? {}) as Record<string, JsonSchema>;
  const required = new Set((json.required as string[] | undefined) ?? []);

  return Object.entries(properties).map(([name, propertySchema]) => {
    const { description, ...rest } = propertySchema;
    return {
      name,
      in: location,
      // Path parameters are required by definition in OpenAPI.
      required: location === "path" ? true : required.has(name),
      ...(description === undefined ? {} : { description }),
      schema: rest,
    };
  });
}

function toOperation(route: RouteDoc): JsonSchema {
  const parameters = [
    ...(route.request?.params ? toParameters(route.request.params, "path") : []),
    ...(route.request?.query ? toParameters(route.request.query, "query") : []),
  ];

  const responses = Object.fromEntries(
    Object.entries(route.responses).map(([status, response]) => [
      status,
      {
        description: response.description,
        ...(response.schema
          ? {
              content: {
                "application/json": {
                  schema: toSchemaObject(response.schema, "output"),
                },
              },
            }
          : {}),
      },
    ]),
  );

  return {
    tags: route.tags,
    summary: route.summary,
    ...(route.description === undefined ? {} : { description: route.description }),
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(route.request?.body
      ? {
          requestBody: {
            required: true,
            ...(route.request.bodyDescription === undefined
              ? {}
              : { description: route.request.bodyDescription }),
            content: {
              "application/json": {
                schema: toSchemaObject(route.request.body, "input"),
              },
            },
          },
        }
      : {}),
    responses,
    ...(route.secured ? { security: [{ bearerAuth: [] }] } : {}),
  };
}

/**
 * Assembles the spec from whatever routes have registered themselves. Called
 * lazily so every module has been imported and had its chance to register.
 */
export function buildOpenApiDocument(): JsonSchema {
  const paths: Record<string, JsonSchema> = {};

  for (const route of getRoutes()) {
    const path = toOpenApiPath(route.path);
    paths[path] ??= {};
    paths[path][route.method] = toOperation(route);
  }

  const schemas = Object.fromEntries(
    [...getNamedSchemas()].map(([schema, name]) => [name, toJsonSchema(schema, "output")]),
  );

  return {
    openapi: "3.1.0",
    info: {
      title: "MOVIEO API",
      version: "1.0.0",
      description:
        "Backend for MOVIEO — movie discovery and cinema ticket booking.\n\n" +
        "Every failure shares one envelope (see `ErrorResponse`) and carries an " +
        "`x-request-id` header that also appears in the server logs.",
      license: { name: "MIT" },
    },
    servers: [{ url: `http://localhost:${String(env.PORT)}/api/v1`, description: "Local" }],
    tags: [
      { name: "Health", description: "Liveness and readiness probes" },
      { name: "Meta", description: "Service description" },
    ],
    components: {
      schemas,
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description: "Access token issued by the auth module (not yet implemented).",
        },
      },
    },
    paths,
  };
}

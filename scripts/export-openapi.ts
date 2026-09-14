/**
 * Writes the OpenAPI document to disk so the front end can generate a typed
 * client from it. Separate repos mean no shared types, so this file is the
 * contract between them — regenerate it whenever routes change.
 *
 *   npm run openapi:export
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

// Importing the router tree is what makes every module register its routes.
import "../src/routes/index.js";
import { buildOpenApiDocument } from "../src/docs/openapi.js";

const outputPath = path.resolve(process.cwd(), "openapi.json");
const document = buildOpenApiDocument();

mkdirSync(path.dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");

const pathCount = Object.keys(document.paths as Record<string, unknown>).length;
console.warn(`Wrote ${outputPath} (${String(pathCount)} paths)`);

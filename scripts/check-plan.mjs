import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const read = (name) => readFileSync(name, "utf8");
const plan = read("docs/PLAN.md");
const groups = {
  5: 7,
  6: 9,
  "6I": 5,
  "7P": 6,
  "7F": 3,
  "7T": 4,
  "7M": 7,
  "7V": 6,
  "7R": 1,
  "7N": 5,
  "7A": 1,
  "7C": 6,
  "7L": 7,
  "7D": 4,
  "8G": 1,
  "8S": 5,
  "8A": 10,
  9: 4,
  10: 6,
};
const ids = new Set();
for (const line of plan.split(/\r?\n/)) {
  if (!/^- \[[ xX]\]/.test(line)) continue;
  const match = line.match(/^- \[x\] \*\*(\d+[A-Z]?\.\d+)\*\* (.+)$/);
  assert(match, "Invalid checkbox: " + line);
  const [, id, row] = match;
  assert(!ids.has(id), "Duplicate " + id);
  const cells = row.split(" | ");
  assert.equal(
    cells.length,
    4,
    id + " requires file, data, operation and behaviour",
  );
  assert(
    cells.every((s) => s.trim() && !/^(TBD|TODO|-)$/.test(s.trim())),
    id,
  );
  assert(/\.(tsx?|md)\b/.test(cells[0]), id + " missing file");
  ids.add(id);
}
const expected = Object.entries(groups).flatMap(([group, n]) =>
  Array.from({ length: n }, (_, i) => group + "." + (i + 1)),
);
assert.deepEqual(ids, new Set(expected));
for (const section of [5, 6, 7, 8, 9, 10]) {
  const count = expected.filter((id) => parseInt(id, 10) === section).length;
  console.log("Section " + section + " mapped " + count + "/" + count);
}
console.log("PASS " + ids.size + " unique requirements, 4 fields each");

const inventory = [];
const source = [];
const spec = [];
for (const [, verbs, path] of plan.matchAll(
  /^([A-Z,]+) (\S+) -> (?:routes|jobs)\/[\w-]+\.ts\b/gm,
)) {
  for (const verb of verbs.split(",")) inventory.push(verb + " " + path);
}
const files = readdirSync("app/api", { recursive: true })
  .map((path) => path.replaceAll("\\", "/"))
  .filter((path) => path.endsWith("/route.ts"));
for (const file of files) {
  const path = file.slice(0, -"/route.ts".length);
  for (const [, verb] of read(join("app/api", file)).matchAll(
    /^export (?:async )?function (GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/gm,
  )) {
    source.push(verb + " " + path);
  }
}
assert.equal(files.length, 58);
assert.equal(source.length, 65);
assert.deepEqual(inventory.sort(), source.sort());
let route;
for (const line of read("docs/openapi.yaml").split(/\r?\n/)) {
  const path = line.match(/^  \/api\/(v1\/\S+):$/);
  if (path) route = path[1].replace(/\{(\w+)\}/g, "[$1]");
  const verb = line.match(/^    (get|post|put|patch|delete|options|head):$/);
  if (verb) spec.push(verb[1].toUpperCase() + " " + route);
}
assert.equal(spec.length, 7);
assert.deepEqual(
  source.filter((op) => op.includes(" v1/")),
  spec.sort(),
);
console.log(
  "PASS 58 route files, 65 operations, 7 existing OpenAPI operations match",
);
const names = read(".env.example").trim().split(/\r?\n/);
assert(names.every((s) => /^[A-Z][A-Z0-9_]*=$/.test(s)));
assert.equal(new Set(names).size, names.length);
for (const file of ["PLAN", "DECISIONS", "TONYS_STEPS", "PROVIDER_CHECKS"]) {
  assert.doesNotMatch(read("docs/" + file + ".md"), /[\u2013\u2014]/);
}
console.log("PASS names-only .env.example and Stage 0 document punctuation");

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL("..", import.meta.url)));
function cli(...args) {
  const r = execFileSync(
    process.execPath,
    ["node_modules/cf/bin/cf", ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  return JSON.parse(r);
}
const db = cli("d1", "list").find((db) => db.name === "bondcircle-staging");
if (!db?.uuid) throw Error("Missing staging database");
function query(sql) {
  const r = cli("d1", "query", db.uuid, "--sql=" + sql);
  if (!r.length || r.some((row) => !row.success))
    throw Error("D1 query failed");
  return r.at(-1).results;
}
const done = query(
  "CREATE TABLE IF NOT EXISTS stage_migrations(name TEXT PRIMARY KEY, digest TEXT NOT NULL);SELECT name,digest FROM stage_migrations;",
);
for (const name of readdirSync("migrations")
  .filter((n) => /^\d+_\w+\.sql$/.test(n))
  .sort()) {
  const sql = readFileSync("migrations/" + name, "utf8").replaceAll(
    "\r\n",
    "\n",
  );
  const digest = createHash("sha256").update(sql).digest("hex");
  const existing = done.find((m) => m.name === name);
  if (existing) {
    if (existing.digest !== digest)
      throw Error("Applied migration changed " + name);
    continue;
  }
  query(
    sql +
      "\nINSERT INTO stage_migrations VALUES('" +
      name +
      "','" +
      digest +
      "');",
  );
  console.log("Applied", name);
}
console.log(
  query(
    "SELECT (SELECT COUNT(*) FROM stage_migrations) migrations,(SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%') tables,(SELECT COUNT(*) FROM users) users,(SELECT COUNT(*) FROM circles) circles",
  ),
);
if (query("PRAGMA foreign_key_check").length)
  throw Error("Invalid foreign keys");
console.log("No foreign key violations");

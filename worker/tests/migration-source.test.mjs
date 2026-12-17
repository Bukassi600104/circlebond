import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fields, readCopy } from "../../scripts/migration/firebase.mjs";
import { mapCopy } from "../../scripts/migration/map.mjs";

test("The read-only export selections exist in the checked-in Firebase schema", async () => {
  const schema = (
    await Promise.all(
      ["schema", "account-privacy"].map((name) =>
        readFile(
          new URL("../../dataconnect/schema/" + name + ".gql", import.meta.url),
          "utf8",
        ),
      ),
    )
  ).join("\n");
  for (const [name, selection] of Object.entries(fields)) {
    const type = name[0].toUpperCase() + name.slice(1, -1);
    const block = schema.match(
      new RegExp("type " + type + " @table[^\\n]*\\{([^]*?)\\n\\}"),
    );
    assert.ok(block, type);
    const columns = new Set(
      [...block[1].matchAll(/^\s*(\w+):/gm)].map((match) => match[1]),
    );
    for (const field of selection
      .replaceAll(/\{\s*id\s*\}/g, "")
      .split(/\s+/)
      .filter(Boolean)) {
      assert.ok(columns.has(field), type + "." + field);
    }
  }
});
test("Missing bucket is explicit with zero file references. Partial pages are never a successful export", async () => {
  const auth = { listUsers: async () => ({ users: [] }) };
  const sql = {
    executeGraphqlRead: async () => ({
      data: Object.fromEntries(Object.keys(fields).map((k) => [k, []])),
    }),
  };
  const bucket = { name: "test-copy.appspot.com", exists: async () => [false] };
  await assert.rejects(readCopy({ auth, sql, bucket, limit: 0 }), /page size/);
  await assert.rejects(
    readCopy({
      auth,
      sql: {
        executeGraphqlRead: async () => ({ data: { users: [{ id: "same" }] } }),
      },
      limit: 1,
    }),
    /pagination/,
  );
  const copy = await readCopy({ auth, sql, bucket });
  assert.equal(copy.storage, "absent");
  assert.deepEqual((await mapCopy(copy)).rows.uploads, []);
  await assert.rejects(
    readCopy({
      auth,
      sql: {
        executeGraphqlRead: async () => ({ data: { users: [] }, errors: [{}] }),
      },
    }),
    /SQL Connect/,
  );
  await assert.rejects(
    readCopy({
      auth: { listUsers: async () => ({ users: [], pageToken: "same" }) },
      sql,
    }),
    /pagination/,
  );
  await assert.rejects(
    readCopy({
      auth,
      sql,
      bucket: {
        exists: async () => {
          throw Object.assign(Error("Forbidden"), { code: 403 });
        },
      },
    }),
    /Forbidden/,
  );
});

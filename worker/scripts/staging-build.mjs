import {
  writeRootConfig,
  writeWorkerConfig,
  getWorkerBundleDir,
} from "@cloudflare/build-output-utils";
import { mkdir, writeFile } from "node:fs/promises";
import { bundle } from "./build.mjs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
const root = fileURLToPath(new URL("..", import.meta.url));
process.chdir(root);
const db = JSON.parse(
  execFileSync(process.execPath, ["node_modules/cf/bin/cf", "d1", "list"], {
    encoding: "utf8",
  }),
).find((d) => d.name === "bondcircle-staging");
if (!db?.uuid) throw Error("Provision the staging database first");
process.env.STAGING_D1_ID = db.uuid;
const {
  default: { worker: config },
} = await import("../cloudflare.config.ts");
const dir = getWorkerBundleDir(root);
await mkdir(dir, { recursive: true });
await writeFile(dir + "/index.mjs", await bundle());
await writeRootConfig({
  root,
  buildContext: { isPreview: false, mode: "staging" },
});
await writeWorkerConfig({
  root,
  config,
  manifest: {
    type: "complete",
    mainModule: "index.mjs",
    modules: { "index.mjs": { type: "esm" } },
  },
});
console.log("Prepared staging Worker in", dir);

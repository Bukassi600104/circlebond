import { build } from "esbuild";
import { fileURLToPath } from "node:url";
export async function bundle(write = false, testSource) {
  const result = await build({
    absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
    ...(testSource && !write
      ? {
          stdin: {
            contents: testSource,
            loader: "ts",
            resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
          },
        }
      : { entryPoints: ["src/index.ts"] }),
    outfile: "dist/index.mjs",
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    conditions: ["workerd", "worker", "browser"],
    external: ["node:*", "cloudflare:*"],
    target: "es2022",
    minify: true,
    write,
  });
  return result.outputFiles?.[0].text;
}
if (import.meta.main) await bundle(true);

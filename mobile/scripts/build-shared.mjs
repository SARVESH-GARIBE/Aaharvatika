// Builds ../shared (the API contracts) with THIS project's TypeScript and zod. Used by `npm run shared:build`
// (typecheck/tests) and by EAS Build ("eas-build-post-install"), where only mobile/ is installed.
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const mobile = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const shared = resolve(mobile, "../shared");
const tsc = join(mobile, "node_modules/typescript/bin/tsc");
if (!existsSync(tsc)) throw new Error("typescript is not installed in mobile/. Run `npm install` in mobile/ first.");

// shared/src imports "zod". Without a repo-root install nothing provides it next to shared/, so lend it this project's copy.
const sharedZod = join(shared, "node_modules/zod");
if (!existsSync(sharedZod) && !existsSync(join(shared, "../node_modules/zod"))) {
  mkdirSync(join(shared, "node_modules"), { recursive: true });
  symlinkSync(join(mobile, "node_modules/zod"), sharedZod, "dir");
}

const run = spawnSync(process.execPath, [tsc, "-p", join(shared, "tsconfig.json")], { stdio: "inherit" });
if (run.status !== 0) process.exit(run.status ?? 1);
if (!existsSync(join(shared, "dist/index.js"))) throw new Error("shared/dist/index.js was not produced.");
console.log("shared built");

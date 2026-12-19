// Usage: npm run pull:local
// Replaces the LOCAL D1 database with a copy of the remote one. Only reads from remote.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const d1 = (...args) => execFileSync("npx", ["wrangler", "d1", ...args], { stdio: "inherit" });

const dir = mkdtempSync(join(tmpdir(), "rains-or-gains-pull-"));
const file = join(dir, "remote.sql");
try {
  d1("export", "rain-or-gains", "--remote", "--output", file);
  // The dump carries its own CREATE TABLEs and d1_migrations, so it needs an empty local database.
  rmSync(".wrangler/state/v3/d1", { recursive: true, force: true });
  d1("execute", "rain-or-gains", "--local", "--file", file);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("local database now mirrors remote");

import { defineConfig } from "tsup";

// Bundles the server, cron and migration entry points into dist/server.
// node_modules stay external and are installed on the Velocity app as usual.
export default defineConfig({
  entry: {
    index: "src/server/index.ts",
    cron: "src/server/cron.ts",
    migrate: "src/server/migrate.ts",
  },
  outDir: "dist/server",
  format: ["esm"],
  platform: "node",
  target: "node22",
  sourcemap: true,
  clean: true,
  tsconfig: "tsconfig.server.json",
});

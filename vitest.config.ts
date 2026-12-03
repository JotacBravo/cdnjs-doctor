import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Tests never touch the network (SPEC §9), so no remote binding proxy.
      remoteBindings: false,
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
  },
});

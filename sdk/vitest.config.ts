import { defineConfig } from "vitest/config"

// Vitest runs workers with `--conditions development` otherwise, and
// @slicekit/wallet's "development" exports point at sources it doesn't publish.
process.env.NODE_ENV = "production"

export default defineConfig({
  test: {
    globalSetup: ["./test/e2e/global-setup.ts"],
    hookTimeout: 600_000,
    testTimeout: 180_000,
    fileParallelism: false,
    silent: false
  }
})

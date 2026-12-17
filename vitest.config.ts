import { defineConfig } from "vitest/config";

// The suites in interop/ need their own install; run them with `npm run test:interop`.
export default defineConfig({ test: { include: ["src/**/*.test.ts", "scripts/**/*.test.mjs"] } });

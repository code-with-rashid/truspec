import { defineConfig } from "tsup";

export default defineConfig({
  entry: [
    "src/index.ts",
    "src/format/index.ts",
    "src/runner/index.ts",
    "src/workspace/index.ts",
    "src/spec/index.ts",
    "src/importers/index.ts",
    "src/exporters/index.ts",
    "src/codegen/index.ts",
    "src/lint/index.ts",
    "src/jsonpath/index.ts",
    "src/docs/index.ts",
    "src/mock/index.ts",
    "src/http/index.ts",
    "src/behavior/index.ts",
    "src/safety/index.ts",
  ],
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node22",
});

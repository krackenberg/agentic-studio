import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("{{citation}}configures the TypeScript preset", () => {
  const config: unknown = JSON.parse(readFileSync(new URL("../factory.config.json", import.meta.url), "utf8"));
  expect(config).toMatchObject({ preset: "typescript" });
});

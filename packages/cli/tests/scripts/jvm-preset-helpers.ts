import { cpSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./harness-helpers";
import { fixture } from "./install-helpers";

export function jvmFixture(withSources = false) {
  const f = fixture();
  if (withSources) cpSync(join(ROOT, "tests/fixtures/jvm-min"), f.dir, { recursive: true });
  return f;
}

import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "./install-helpers";

export function goFixture() {
  const f = fixture();
  // Compilation artifacts survive isolated npm homes. Go and golangci-lint
  // key these disposable caches by compiler, input content and build options.
  const cache = join(tmpdir(), "factory-go-test-cache-" + (process.getuid?.() ?? "local"));
  mkdirSync(cache, { recursive: true });
  // The linter locks its temporary directory. Each consumer has its own.
  Object.assign(f.env, {
    TMPDIR: f.tools,
    GOCACHE: process.env.GOCACHE ?? join(cache, "build"),
    GOLANGCI_LINT_CACHE: process.env.GOLANGCI_LINT_CACHE ?? join(cache, "lint"),
    GOTOOLCHAIN: "local",
    GOMAXPROCS: "2",
  });
  return f;
}

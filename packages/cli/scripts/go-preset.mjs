import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const language = "Go";
export const scripts = { typecheck: "go vet ./...", test: "go test ./..." };
// The configured Go commands write build and test output to the Go cache.
export const ignores = [];
export const gateSteps = [{ name: "lint", command: ["golangci-lint", "run", "./..."] }];

export function scaffoldFiles(level, sourceFile) {
  const load = path => sourceFile("templates/go/level-3/" + path);
  const test = "internal/factorycheck/config_test.go";
  return new Map([
    ["go.mod", load("go.mod")],
    [".golangci.yml", load("golangci.yml")],
    [test, load(test).replace("{{citation}}", level >= 4 ? "@req REQ-BOOT-001 " : "")],
    ["docs/index.md", load("docs/index.md").replace("{{level}}", String(level))],
  ]);
}

const helper = fileURLToPath(new URL("./go-inspect/main.go", import.meta.url));
function inspect(files) {
  if (!files.length) return [];
  const result = spawnSync("go", ["run", helper], {
    input: JSON.stringify(files), encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GOWORK: "off", GO111MODULE: "off", GOFLAGS: "", CGO_ENABLED: "0" },
  });
  if (result.status !== 0) throw new Error("Go source inspection failed: " + (result.error?.message ?? result.stderr));
  return JSON.parse(result.stdout);
}

export function sourceViolationsForFiles(paths) {
  const sources = paths.filter(path => path.endsWith(".go"));
  return inspect(sources).flatMap(({ path, violations }) => violations.map(label => [path, label]));
}

export function citations(files) {
  const tests = files.filter(file => file.endsWith("_test.go"));
  return inspect(tests).map(({ path, comments }) => [path, comments.join("\n")]);
}

export function postEdit(root, absolutePath) {
  const path = relative(root, absolutePath);
  if (!path.endsWith(".go") || isAbsolute(path) || path.split(sep).some(p => ["..", "vendor", "node_modules", ".git"].includes(p))) return null;
  return { command: ["go", "vet", "."], cwd: dirname(absolutePath) };
}

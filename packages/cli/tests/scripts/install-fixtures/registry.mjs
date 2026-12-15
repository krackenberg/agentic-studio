// A loopback-only npm registry. Serve installed toolchain packages, including this platform's native binaries.
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const [storage, root] = process.argv.slice(2);
const load = (file) => JSON.parse(readFileSync(file, "utf8"));
const installed = load(join(root, "package-lock.json")).packages;
const factory = load(join(root, "package.json")).name;
const archives = new Map();

function dependency(name) {
  const rel = 'node_modules/' + name;
  if (!Object.hasOwn(installed, rel)) return [];
  const dir = resolve(root, rel);
  if (!existsSync(join(dir, "package.json"))) return [];
  const pkg = load(join(dir, "package.json"));
  const key = name.replaceAll("/", "_") + ".tgz";
  if (!archives.has(key)) {
    const bytes = execFileSync("tar", ["-czf", "-", "--exclude=./node_modules", "-C", dir, "."], { maxBuffer: 256 * 1024 * 1024 });
    writeFileSync(join(storage, key), bytes);
    archives.set(key, createHash("sha512").update(bytes).digest("base64"));
  }
  return [{ pkg, key, integrity: "sha512-" + archives.get(key) }];
}

const server = createServer((req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname.slice(1));
    const state = load(join(storage, "state.json"));
    if (state.deny) { res.writeHead(401).end(); return; }
    if (path.startsWith("archives/")) {
      const key = path.slice(9);
      if (!/^[\w@.-]+$/.test(key) || !existsSync(join(storage, key))) { res.writeHead(404).end(); return; }
      res.end(readFileSync(join(storage, key)));
      return;
    }
    const records = path === factory ? state.releases : dependency(path);
    if (!records.length) { res.writeHead(404).end(); return; }
    const versions = Object.fromEntries(records.map(({ pkg, key, integrity }) => [pkg.version, {
      ...pkg, dist: { tarball: origin + "/archives/" + key, integrity },
    }]));
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ name: path, versions, "dist-tags": { latest: records.at(-1).pkg.version } }));
  } catch (err) {
    res.writeHead(500).end(String(err));
  }
});
let origin;
server.listen(0, "127.0.0.1", () => {
  origin = "http://127.0.0.1:" + server.address().port;
  process.stdout.write(origin + "\n");
});

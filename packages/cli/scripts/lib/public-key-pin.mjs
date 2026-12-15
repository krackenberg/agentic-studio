// Resolve Git's destination-specific pin before the HTTPS username is moved to
// the credential context. Copy a file pin's verified bytes into private transport.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { bindRemoteDigests, urlMatchedSetting } from "./https-settings.mjs";
import { git } from "./git.mjs";

// Pin files and CA bundles are read once from the open descriptor. Bound
// memory even if a file grows while it is being verified.
function trustFile(path, key) {
  const limit = 16 * 1024 * 1024;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw Error("invalid " + key + " file");
    const bytes = Buffer.alloc(stat.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = readSync(fd, bytes, count, bytes.length - count);
      if (!n) break;
      count += n;
    }
    if (count !== stat.size) throw Error(key + " file changed during verification");
    return bytes.subarray(0, count);
  } finally { closeSync(fd); }
}

export function httpTrust(repo, url) {
  if (!/^https?:\/\//i.test(url)) return null;
  if (urlMatchedSetting(repo, "http.sslCAPath", url, "path") !== null)
    throw Error("cannot verify http.sslCAPath directory contents");
  const raw = urlMatchedSetting(repo, "http.followRedirects", url);
  const redirects = raw === null || raw.toLowerCase() === "initial" ? raw?.toLowerCase() ?? null
    : urlMatchedSetting(repo, "http.followRedirects", url, "bool");
  const ca = process.env.GIT_SSL_CAINFO ?? urlMatchedSetting(repo, "http.sslCAInfo", url, "path");
  const proxyCa = process.env.GIT_PROXY_SSL_CAINFO ?? urlMatchedSetting(repo, "http.proxySSLCAInfo", url, "path");
  const version = process.env.GIT_SSL_VERSION ?? urlMatchedSetting(repo, "http.sslVersion", url);
  const ciphers = process.env.GIT_SSL_CIPHER_LIST ?? urlMatchedSetting(repo, "http.sslCipherList", url);
  if ([ca, proxyCa, redirects, version, ciphers].every(value => value === null)) return null;
  const bytes = ca === null ? null : trustFile(resolve(repo, ca), "http.sslCAInfo");
  let digest = createHash("sha256").update(JSON.stringify([ca, redirects])).update(bytes ?? "").digest("hex");
  // Keep receipts for runs without a proxy CA compatible. Frame the origin
  // digest and proxy path separately from the proxy file contents.
  let proxyBytes;
  if (proxyCa !== null) {
    proxyBytes = trustFile(resolve(repo, proxyCa), "http.proxySSLCAInfo");
    digest = createHash("sha256").update(JSON.stringify([digest, proxyCa])).update(proxyBytes).digest("hex");
  }
  if (version !== null || ciphers !== null)
    digest = createHash("sha256").update(JSON.stringify([digest, version, ciphers])).digest("hex");
  return { bytes, proxyBytes, redirects, version, ciphers, digest };
}

export function bindHttpTrust(repo) {
  const configured = git(["config", "--name-only", "--get-regexp", "^http\\.(.*\\.)?(sslcainfo|proxysslcainfo|sslcapath|followredirects|sslversion|sslcipherlist)$"], { cwd: repo });
  if (configured.code === 1 && process.env.GIT_SSL_CAINFO === undefined && process.env.GIT_PROXY_SSL_CAINFO === undefined &&
      process.env.GIT_SSL_VERSION === undefined && process.env.GIT_SSL_CIPHER_LIST === undefined) return {};
  if (!configured.ok && configured.code !== 1) throw Error("cannot inspect HTTP trust configuration");
  return bindRemoteDigests(repo, (_, url) => httpTrust(repo, url)?.digest ?? null);
}

export function publicKeyPin(repo, url) {
  if (!/^https:\/\//i.test(url)) return null;
  const value = urlMatchedSetting(repo, "http.pinnedPubkey", url);
  if (!value) return null;
  let bytes;
  if (!value.startsWith("sha256//")) {
    const path = value.startsWith("~/") ? resolve(homedir(), value.slice(2)) : resolve(repo, value);
    bytes = trustFile(path, "http.pinnedPubkey");
  }
  const digest = createHash("sha256").update(value).update("\0").update(bytes ?? "").digest("hex");
  return { value, bytes, digest };
}

export function bindPublicKeyPins(repo) {
  const configured = git(["config", "--name-only", "--get-regexp", "^http\\.(.*\\.)?pinnedpubkey$"], { cwd: repo });
  if (configured.code === 1) return Object.create(null);
  if (!configured.ok) throw Error("cannot inspect http.pinnedPubkey settings");
  return bindRemoteDigests(repo, (_, url) => publicKeyPin(repo, url)?.digest ?? null);
}

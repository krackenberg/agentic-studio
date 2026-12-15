// Evidence stays in Git's info directory, covered by the dispatcher's shared-state guard.
// The dispatcher registers each generation before workers start and completes receipts after they exit.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { authorityGit, blobText, committedDefinitions, readAuthorityInputs, requireClean, treeEntry, verifyLegacyHistory } from "./authority.mjs";
import { CONFIG_FILE, parseProjectConfig } from "./config.mjs";
import { authorityEnv } from "./env.mjs";
import { commonDir, git, MAX_SNAPSHOT_FILE, policyChangedEntries } from "./git.mjs";
import { dispatcherHelpers } from "./helper-path.mjs";
import { bindRemoteDigests, urlMatchedSetting } from "./https-settings.mjs";
import { bindHttpTrust, bindPublicKeyPins } from "./public-key-pin.mjs";
import { withRunCheckout } from "./run-checkout.mjs";
import { enrollPublisher } from "./publisher.mjs";
import { localTransport, mirrorIdentity, helperSettings, transportHelperBinding } from "./transport.mjs";
import { classifyEntries } from "./loop.mjs";
import { covers, matches } from "./glob.mjs";
import { ID_RE, isProtected, loadTask, parseProtectedEntries } from "./task.mjs";

function evidenceFile(repo, id) {
  if (!ID_RE.test(id)) throw Error("invalid evidence task id");
  const info = join(commonDir(repo), "info");
  const directory = join(info, "factory-reviewed");
  for (const parent of [info, directory]) {
    const stat = lstatSync(parent, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw Error("unsafe publication evidence directory");
  }
  return join(directory, id + ".json");
}
function writeRecord(file, record) {
  const data = JSON.stringify(record);
  if (Buffer.byteLength(data) > MAX_SNAPSHOT_FILE) throw Error("publication evidence exceeds the recovery size limit");
  mkdirSync(dirname(file), { recursive: true });
  const temporary = file + "." + randomUUID() + ".tmp";
  writeFileSync(temporary, data, { mode: 0o600, flag: "wx" });
  try { renameSync(temporary, file); }
  finally { rmSync(temporary, { force: true }); }
}
function store(repo, id, evidence) { writeRecord(evidenceFile(repo, id), evidence); }

function readRecord(file) {
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) throw Error("unsafe publication evidence file");
      if (stat.size > MAX_SNAPSHOT_FILE) throw Error("publication evidence exceeds the recovery size limit; run the task again");
      return JSON.parse(readFileSync(fd, "utf8"));
    } finally { closeSync(fd); }
  }
  catch (e) { if (e.code === "ENOENT") return undefined; throw e; }
}

export function beginPublicationRun(repo, ids) {
  const generation = randomUUID();
  for (const id of ids) if (ID_RE.test(id)) writeRecord(evidenceFile(repo, id) + ".generation", { generation });
  return generation;
}

// Keep proxy URLs (which may include user information) out of receipts.
function proxySnapshot(repo) {
  const rows = git(["config", "--null", "--get-regexp", "^(remote|http)\\.(.*\\.)?proxy(authmethod)?$"], { cwd: repo });
  if (!rows.ok && rows.code !== 1) throw Error("cannot verify proxy configuration");
  const settings = rows.stdout.split("\0").filter(Boolean).map(row => {
    const split = row.indexOf("\n");
    if (split < 1) throw Error("invalid proxy configuration");
    return [row.slice(0, split), row.slice(split + 1)];
  });
  const environment = Object.entries(process.env).filter(([k]) => /^(https?|all|no)_proxy$|^GIT_(?:HTTP_PROXY_AUTHMETHOD|PROXY_COMMAND)$/i.test(k))
    .sort(([a], [b]) => a.localeCompare(b));
  const http = settings.filter(([key]) => key.startsWith("http."));
  const remotes = Object.create(null);
  for (const [key, value] of settings) if (key.startsWith("remote.")) {
    const last = key.lastIndexOf(".");
    const group = remotes[key.slice(7, last)] ??= Object.create(null);
    group[key.slice(last + 1)] = value;
  }
  return { http, remotes, hasProxyEnv: environment.length > 0, digest: destinationIdentity(JSON.stringify([http, environment.filter(([, value]) => value)])) };
}

function httpsProxySettings(repo, url, remote, overrides) {
  if (!/^https:\/\//i.test(url)) return [];
  const settings = [];
  for (const key of ["proxy", "proxyauthmethod"]) {
    // An empty remote proxy explicitly selects a direct connection.
    const value = overrides?.[key] ?? urlMatchedSetting(repo, "http." + key, url);
    if (value !== null) settings.push([`remote.${remote}.${key}`, value]);
  }
  return settings;
}

const proxySelectionDigest = settings => settings.length ? destinationIdentity(JSON.stringify(settings)) : null;

const overrideNames = ["GIT_SSH", "GIT_SSH_COMMAND", "GIT_ASKPASS", "SSH_ASKPASS"];
const overrideDigest = () => destinationIdentity(JSON.stringify(overrideNames.map(name => process.env[name] ?? null)));

function protocolPolicy(repo) {
  const result = git(["config", "--null", "--get-regexp", "^protocol\\.(.*\\.)?allow$"], { cwd: repo });
  if (!result.ok && result.code !== 1) throw Error("cannot read Git protocol policy");
  const settings = result.stdout.split("\0").filter(Boolean).map(row => {
    const split = row.indexOf("\n");
    if (split < 1) throw Error("invalid Git protocol policy");
    return [row.slice(0, split), row.slice(split + 1)];
  });
  const allow = process.env.GIT_ALLOW_PROTOCOL ?? null;
  const user = process.env.GIT_PROTOCOL_FROM_USER ?? null;
  return { settings, digest: settings.length || allow !== null || user !== null
    ? destinationIdentity(JSON.stringify([settings, allow, user])) : null };
}

export async function bindPublisher(repo, ids, generation, publisher, policyTarget, base) {
  const publisherBinding = enrollPublisher(repo, publisher, dispatcherHelpers());
  // Bind every configured remote here. The selected remote can be different
  // at delayed publication and absence of an override is meaningful too.
  const settings = git(["config", "--null", "--get-regexp", "^remote\\..*\\.receivepack$"], { cwd: repo });
  if (!settings.ok && settings.code !== 1) throw Error("cannot bind remote receivepack configuration");
  const protocolDigest = protocolPolicy(repo).digest;
  const overridesDigest = overrideDigest();
  const httpTrustDigests = bindHttpTrust(repo);
  const publicKeyPins = bindPublicKeyPins(repo);
  const transportSettings = helperSettings(repo);
  const helpersDigest = destinationIdentity(JSON.stringify(transportSettings));
  const { digest: proxyDigest, http, remotes } = proxySnapshot(repo);
  const httpsProxies = http.length || Object.keys(remotes).length
    ? bindRemoteDigests(repo, (remote, url) => proxySelectionDigest(httpsProxySettings(repo, url, remote, remotes[remote])))
    : {};
  const remoteProxies = Object.fromEntries(Object.entries(remotes).map(([name, value]) =>
    [name, destinationIdentity(JSON.stringify(value))]));
  const receivepacks = Object.create(null);
  for (const row of settings.stdout.split("\0").filter(Boolean)) {
    const split = row.indexOf("\n");
    if (split < 0) throw Error("invalid remote receivepack configuration");
    receivepacks[row.slice(7, split - ".receivepack".length)] = row.slice(split + 1);
  }
  let projectTools = publisherBinding.projectTools;
  const transportHelpers = bindRemoteDigests(repo, (remote, url) =>
    transportHelperBinding(repo, dispatcherHelpers(), transportSettings, url, receivepacks[remote], () => { projectTools = true; }));
  if (projectTools) {
    const helpers = dispatcherHelpers();
    try {
      await withRunCheckout(repo, { base, tip: base }, helpers, 30_000, async (_checkout, _env, executables) => {
        for (const file of executables) helpers.projectInterpreter(file);
      });
      publisherBinding.interpreters = { ...helpers.projectInterpreters };
      publisherBinding.checkoutEnrolled = true;
    } catch (err) { publisherBinding.checkoutError = err.message; }
  }
  for (const id of ids) if (ID_RE.test(id)) writeRecord(evidenceFile(repo, id) + ".generation", { generation, policyTarget, publisher, publisherBinding, protocolDigest, receivepacks, transportHelpers, remoteProxies, httpsProxies, proxyDigest, helpersDigest, overridesDigest, publicKeyPins, httpTrustDigests, nodeTlsDisabled: process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0", sslNoVerify: process.env.GIT_SSL_NO_VERIFY !== undefined, hasCaDirectory: process.env.GIT_SSL_CAPATH !== undefined });
}

// Historical receipts identify the immutable run base. Use its committed publisher
// only when the operator configuration corroborates it, never a live override alone.
function migratedPublisher(repo, config, entry, receipt) {
  const text = at(repo, receipt.base, "dispatch.config.json");
  const original = text && JSON.parse(text);
  const requiredBranch = receipt.baseBranch ?? original?.baseBranch;
  if (!requiredBranch || requiredBranch !== entry.baseBranch)
    throw Error("baseBranch differs from recorded evidence; run the task again");
  const publisher = original?.gh ?? ["gh"];
  if (!original || !Array.isArray(publisher) || !publisher.length || !publisher.every(arg => typeof arg === "string" && arg.length) ||
      JSON.stringify(config.gh ?? ["gh"]) !== JSON.stringify(publisher))
    throw Error("cannot establish the migrated publisher command; run the task again");
  return publisher;
}

export function rememberTaskOwner(repo, id, owner) { writeRecord(evidenceFile(repo, id) + ".owner", owner); }
export function taskOwner(repo, id) { return readRecord(evidenceFile(repo, id) + ".owner"); }
export function forgetTaskOwner(repo, id) { rmSync(evidenceFile(repo, id) + ".owner", { force: true }); }

export function legacyReceipt(repo, id) { return readRecord(evidenceFile(repo, id) + ".base"); }

export function reviewedPublisher(repo, config, entry, receipt, hasPolicy) {
  const registration = readRecord(evidenceFile(repo, entry.task) + ".generation");
  if (registration?.nodeTlsDisabled || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
    throw Error("unset NODE_TLS_REJECT_UNAUTHORIZED and run the task again before publishing");
  if (registration?.sslNoVerify || process.env.GIT_SSL_NO_VERIFY !== undefined)
    throw Error("unset GIT_SSL_NO_VERIFY and run the task again before publishing");
  if (registration?.hasCaDirectory || process.env.GIT_SSL_CAPATH !== undefined)
    throw Error("cannot verify GIT_SSL_CAPATH directory contents; use http.sslCAInfo, unset GIT_SSL_CAPATH and run the task again");
  const protocols = protocolPolicy(repo);
  if (protocols.digest !== (registration?.protocolDigest ?? null))
    throw Error("Git protocol policy differs from its pre-worker binding; run the task again");
  const remote = config.remote ?? "origin";
  const bindings = registration?.receivepacks ?? {};
  const receivepack = Object.hasOwn(bindings, remote) ? bindings[remote] : null;
  const current = git(["config", "--null", "--get", `remote.${remote}.receivepack`], { cwd: repo });
  if (current.code !== 1 && (!current.ok || !current.stdout.endsWith("\0"))) throw Error("cannot verify remote receivepack");
  if ((current.code === 1 ? null : current.stdout.slice(0, -1)) !== receivepack)
    throw Error("remote receivepack differs from its pre-worker binding; run the task again");
  const settings = helperSettings(repo);
  if (registration?.helpersDigest !== undefined && registration.helpersDigest !== destinationIdentity(JSON.stringify(settings)))
    throw Error("transport helper configuration differs from the pre-worker binding; run the task again");
  const proxies = proxySnapshot(repo);
  const selected = proxies.remotes[remote];
  const recorded = registration?.remoteProxies;
  const expectedProxy = recorded && Object.hasOwn(recorded, remote) ? recorded[remote] : undefined;
  if ((selected && destinationIdentity(JSON.stringify(selected))) !== expectedProxy ||
      (registration?.proxyDigest ? registration.proxyDigest !== proxies.digest : proxies.http.length > 0 || proxies.hasProxyEnv))
    throw Error("proxy settings differ from the pre-worker binding; run the task again");
  function verifiedProxySettings(url) {
    const effective = httpsProxySettings(repo, url, remote, selected);
    const bound = registration?.httpsProxies ?? {};
    if ((Object.hasOwn(bound, remote) ? bound[remote] : null) !== proxySelectionDigest(effective))
      throw Error("HTTPS proxy selection differs from its pre-worker binding; run the task again");
    if (/^https:\/\//i.test(url)) return effective;
    return [...proxies.http, ...Object.entries(selected ?? {}).map(([key, value]) => [`remote.${remote}.${key}`, value])];
  }
  function approved(publisher) {
    if (registration?.helpersDigest === undefined) {
      const executable = settings.some(([key, value]) => value && (key === "core.sshcommand" || key === "core.askpass" || key.endsWith(".helper")));
      const overrides = ["GIT_SSH", "GIT_SSH_COMMAND", "GIT_ASKPASS", "SSH_ASKPASS", "GIT_PROXY_COMMAND"];
      if (executable || overrides.some(key => process.env[key]))
        throw Error("historical transport helpers have no pre-worker binding; run the task again");
    }
    if (registration?.overridesDigest === undefined ? overrideNames.some(key => process.env[key] !== undefined) :
        registration.overridesDigest !== overrideDigest())
      throw Error("SSH or askpass override differs from its pre-worker binding; run the task again");
    const pins = registration?.publicKeyPins ?? {};
    const trust = registration?.httpTrustDigests ?? {};
    const helperBindings = registration?.transportHelpers ?? {};
    return { publisherBinding: registration?.publisherBinding, helperBinding: Object.hasOwn(helperBindings, remote) ? helperBindings[remote] : null, protocolSettings: protocols.settings, trustDigest: Object.hasOwn(trust, remote) ? trust[remote] : null, publisher, receivepack, verifiedProxySettings, settings, pinDigest: Object.hasOwn(pins, remote) ? pins[remote] : null };
  }
  const generation = typeof registration === "string" ? registration : registration?.generation;
  if (registration === undefined && entry.generation === undefined && receipt?.generation === undefined) {
    // Only the dispatcher's private per-task receipt attests to a completed review.
    // A branch switch after review does not change the historical run target.
    if (!receipt || receipt.base !== entry.base || receipt.tip !== entry.tip)
      throw Error("current run receipt missing or migrated tip differs from recorded evidence; run the task again");
    return approved(migratedPublisher(repo, config, entry, receipt));
  }
  if (typeof generation !== "string" || !generation || entry.generation !== generation ||
      receipt?.generation !== generation || (hasPolicy && !receipt.hook) || receipt.base !== entry.base || receipt.tip !== entry.tip || receipt.baseBranch !== entry.baseBranch)
    throw Error("current run receipt missing or differs from recorded evidence; run the task again");
  if (typeof registration === "string") return approved(migratedPublisher(repo, config, entry, receipt));
  const publisher = registration.publisher;
  if (!Array.isArray(publisher) || !publisher.length || !publisher.every(arg => typeof arg === "string" && arg.length))
    throw Error("missing registered publisher command; run the task again");
  const target = receipt.decision ? receipt : receipt.target;
  if (target?.destination && (!registration.policyTarget?.destination ||
      registration.policyTarget.destination !== target.destination || registration.policyTarget.remote !== target.remote ||
      registration.policyTarget.mirror !== target.mirror || registration.policyTarget.baseBranch !== target.baseBranch))
    throw Error("policy destination has no matching pre-worker binding; run the task again");
  return approved(publisher);
}

// A legacy run has no policy receipt. Bind its base independently so a hook
// never selects repository-local dependencies using a ledger field alone.
export function rememberLegacyBase(repo, entry, hook, target) {
  writeRecord(evidenceFile(repo, entry.task) + ".base", { historyVerified: true, setupVerified: true, generation: entry.generation, base: entry.base, tip: entry.tip, baseBranch: entry.baseBranch, hook, target });
}
// Rotate first so interruption cannot revive either current or migrated evidence.
export function revokeTaskPublication(repo, id) {
  beginPublicationRun(repo, [id]);
  const file = evidenceFile(repo, id);
  rmSync(file, { force: true });
  rmSync(file + ".base", { force: true });
  rmSync(file + ".generation", { force: true });
}
export function forgetEvidence(repo, id) { rmSync(evidenceFile(repo, id), { force: true }); }
export function reviewedEvidence(repo, id) {
  return readRecord(evidenceFile(repo, id)) ?? null;
}
export const destinationIdentity = url => createHash("sha256").update(url).digest("hex");
// Git terminates get-url output with one LF. Whitespace belongs to the URL.
export function remoteUrl(repo, remote, push) {
  const out = authorityGit(repo, ["remote", "get-url", "--all", ...(push ? ["--push"] : []), "--", remote], "remote", { env: authorityEnv({ operatorConfig: true }) });
  const url = out.slice(0, -1);
  if (!out.endsWith("\n") || !url || /[\0\r\n]/.test(url) || url.startsWith("-"))
    throw Error("cannot verify a single remote destination");
  return url;
}
function remoteIdentity(repo, remote) {
  const urls = [false, true].map(push => remoteUrl(repo, remote, push));
  if (urls[0] !== urls[1] || urls[0].includes("\n")) throw Error("cannot verify a single remote destination");
  return destinationIdentity(urls[0]);
}
export function policyDestination(repo, config, baseBranch, policy = true) {
  const remote = config.remote ?? "origin";
  try {
    const url = remoteUrl(repo, remote, true);
    return { remote, baseBranch, destination: policy ? remoteIdentity(repo, remote) : destinationIdentity(url),
      ...(!policy && localTransport(url) ? { mirror: mirrorIdentity(repo, url) } : {}) };
  }
  catch { return { remote, baseBranch, destination: null }; }
}
export function rememberEvidence(repo, config, entry, hook, enrolled, current) {
  // Never upgrade local-only work into a publishable receipt after worker startup.
  const destination = current.destination === enrolled.destination && current.remote === enrolled.remote &&
    current.baseBranch === enrolled.baseBranch ? enrolled.destination : null;
  const { task, tip, base, baseBranch, policyLevel: level, policyPath: path, policyClass, policyKind: kind } = entry;
  store(repo, task, { historyVerified: true, setupVerified: true, generation: entry.generation, hook, task, tip, base, baseBranch, remote: config.remote ?? "origin", destination, decision: { level, path, policyClass, kind } });
}
function at(repo, commit, path) { return blobText(repo, treeEntry(repo, commit, path), path); }
export function policyAt(repo, commit) {
  const { policy } = parseProjectConfig(at(repo, commit, CONFIG_FILE));
  if (!policy) verifyLegacyHistory(repo, commit);
  return policy;
}
export function verifyDestination(repo, config, entry, evidence, head) {
  if (!evidence || !evidence.destination) throw Error("missing verified policy-run evidence; run the task again");
  for (const key of ["task", "tip", "base", "baseBranch"]) {
    if (evidence[key] !== entry[key]) throw Error("reviewed evidence differs from candidate " + key);
  }
  const remote = config.remote ?? "origin";
  const currentBranch = config.baseBranch ?? authorityGit(repo, ["symbolic-ref", "--short", "HEAD"], "baseBranch").trim();
  if (!currentBranch || currentBranch.startsWith("agent/") || currentBranch !== evidence.baseBranch ||
      remote !== evidence.remote || remoteIdentity(repo, remote) !== evidence.destination) throw Error("reviewed remote destination changed");
  for (const path of [CONFIG_FILE, "dispatch.config.json", ".claude/settings.json", `tasks/${entry.task}.md`])
    requireClean(readAuthorityInputs(repo, head, path), path);
}

export function authorizeCandidate(repo, entry, evidence, head, remoteBase) {
  const mergeBase = authorityGit(repo, ["merge-base", remoteBase, evidence.tip], "merge base").trim();
  const entries = policyChangedEntries(repo, evidence.base, evidence.tip, mergeBase);
  let lowest = evidence.decision;
  for (const commit of new Set([evidence.base, head, remoteBase])) {
    const policy = policyAt(repo, commit);
    if (!policy && commit === evidence.base) throw Error("original run did not opt in to policy");
    const protectedList = parseProtectedEntries(at(repo, commit, ".claude/settings.json"));
    const { task, error } = loadTask(repo, entry.task, protectedList, committedDefinitions(repo, commit), path => at(repo, commit, path));
    if (error) throw Error(error);
    for (const { path } of entries) {
      if (isProtected(protectedList, path) || !task.allowedPaths.some(p => matches(p, path) || covers(p, path)))
        throw Error("publication path restriction: " + path);
    }
    if (policy) lowest = classifyEntries(policy, entries, lowest);
  }
  if (!lowest?.level) throw Error("missing observed policy ceiling");
  store(repo, entry.task, { ...evidence, decision: lowest });
  return { policyLevel: lowest.level, executionCeiling: lowest.level === "A0" ? "A0" : "A1",
    policyKind: lowest.kind, policyPath: lowest.path, policyClass: lowest.policyClass };
}

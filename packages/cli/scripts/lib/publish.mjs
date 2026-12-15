// Publishing (REQ-BG-007): only the dispatcher, only agent/<id>, only as a draft, never a merge.
import { authorizeCandidate, destinationIdentity, forgetEvidence, legacyReceipt, reviewedPublisher, policyAt, remoteUrl, revokeTaskPublication, reviewedEvidence, verifyDestination } from "./publication-authority.mjs";
import { randomUUID } from "node:crypto";
import { dispatcherHelpers } from "./helper-path.mjs";
import { httpTrust, publicKeyPin } from "./public-key-pin.mjs";
import { openMirror, localTransport, sshTransport, withTransport } from "./transport.mjs";
import { basename, resolve } from "node:path";
import { verifiedPublisherTools, withPublisher } from "./publisher.mjs";
import { runPrePush } from "./pre-push.mjs";
import { run } from "./proc.mjs";
import { gitEnv, stashedValue } from "./env.mjs";
import { ConfigError } from "./config.mjs";
import { git, withGitTools } from "./git.mjs";
import { ID_RE } from "./task.mjs";
import { FIELD_CAP, clean, fence, neutralise, tail } from "./text.mjs";

const REQ_ID = /^REQ-[A-Z]+-[0-9]{3}$/;
const SHA = /^[0-9a-f]{40}$/;
// Hooks and fsmonitor from repo config never run in a call that holds credentials.
const SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];
const unit = () => Number(process.env.DISPATCH_TIMEOUT_UNIT_MS) || 60000;

export function prBody(entry, secrets) {
  const summary = neutralise(clean(entry.summary ?? "(no summary)", secrets, FIELD_CAP));
  return [
    fence(summary),
    "",
    `Task: ${entry.task}`,
    `Requirements: ${(entry.requirements ?? []).filter((r) => REQ_ID.test(String(r))).join(", ")}`,
    `Gate: ${entry.gate === "pass" ? "pass" : "fail"}`,
    `Review: ${entry.review === "pass" ? "pass" : "fail"}`,
    "",
    "Opened as a draft by the dispatcher. It has not been merged and must be reviewed by a person.",
    "",
  ].join("\n");
}

const prTitle = (entry, secrets) => {
  const first = clean(entry.summary ?? "", secrets, 200).split("\n")[0].trim();
  return neutralise(`${entry.task}: ${first || "agent change"}`.slice(0, 100));
};

// Use the effective push URL (including Git's URL rewrites), never gh's default
// repository. Local paths and URLs without an unambiguous owner/repo cannot name a PR.
function remoteDestination(repo, remote, push) {
  let url;
  try { url = remoteUrl(repo, remote, push); } catch { return null; }
  return { url, repository: repositoryFromUrl(url) };
}

function repositoryFromUrl(url) {
  if (/[\s\\?#]/.test(url)) return null;
  const scp = /^git@([a-z0-9.-]+):(.+)$/i.exec(url);
  const https = /^https:\/\/([a-z0-9.-]+(?::[0-9]+)?)\/(.+)$/i.exec(url);
  const ssh = /^ssh:\/\/(?:git@)?([a-z0-9.-]+)(?::22)?\/(.+)$/i.exec(url);
  // GitHub's alternate SSH endpoint serves repositories on github.com.
  const ssh443 = /^ssh:\/\/(?:git@)?ssh\.(github\.com):443\/(.+)$/i.exec(url);
  const parts = scp ?? https ?? ssh ?? ssh443;
  if (!parts) return null;
  const slug = parts[2].replace(/\.git$/, "");
  if (!/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(slug) || ["..", "."].includes(slug.split("/")[1])) return null;
  return (https ? new URL(url).host : parts[1]) + "/" + slug;
}

// Git may put a URL in a transport helper's argv. Reject inline secrets before
// constructing any transport command, including URLs wrapped by remote helpers.
function safeTransportUrl(url, hasPolicy) {
  const start = url.search(/[a-z][a-z0-9+.-]*:\/\//i);
  if (start < 0) return true;
  try {
    const target = new URL(url.slice(start));
    return !target.password && !target.search && !target.hash &&
      (!target.username || (!hasPolicy && /^https:\/\//i.test(url) && target.protocol === "https:") || target.protocol === "ssh:" || target.protocol === "git+ssh:");
  } catch { return false; }
}

// A nonstandard SSH port identifies a Git service, not a GitHub API. The
// inferred repository can locate the API, but its branch must still be checked.
function sshPortHint(destination) {
  if (!/^(?:ssh|git\+ssh|ssh\+git):\/\//i.test(destination.url)) return undefined;
  const url = new URL(destination.url);
  if (!url.port || url.port === "22") return undefined;
  return destination.repository ?? repositoryFromUrl("ssh://git@" + url.hostname + url.pathname);
}

// Resolve an explicit legacy draft target once. The same host and head must
// reach both GitHub's verification endpoint and the subsequent PR command.
function validGhRepo(value) {
  const parts = value.split("/");
  if (parts.length === 3) {
    const [host, port, extra] = parts.shift().split(":");
    if (extra !== undefined || (port !== undefined && (!/^\d+$/.test(port) || +port < 1 || +port > 65535))) return false;
    if (!host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))) return false;
  }
  return parts.length === 2 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(parts[0]) &&
    /^[a-z0-9_.-]+$/i.test(parts[1]) && ![".", ".."].includes(parts[1]);
}

function explicitDraftTarget(destination, portHint, repositoryHint, ghHost, branch) {
  const source = destination.repository ?? portHint ?? repositoryFromUrl(destination.url
    .replace(/^(https:\/\/)[^/@]+@/i, "$1"));
  const parts = repositoryHint.split("/");
  const host = parts.length === 3 ? parts.shift() : ghHost || source?.split("/")[0] || "github.com";
  const [owner, name] = parts;
  const apiHost = new URL("https://" + host).host;
  const repository = [apiHost, owner, name].join("/");
  if (!source) throw Error("cannot verify the push repository owner for the explicit draft target");
  const [sourceHost, sourceOwner] = source.split("/");
  if (sourceHost.toLowerCase() !== apiHost.toLowerCase()) throw Error("a cross-repository draft requires both repositories on the same host");
  if (source.toLowerCase() === repository.toLowerCase()) return { repository, head: branch, verify: !destination.repository };
  if (sourceOwner.toLowerCase() === owner.toLowerCase()) throw Error("cannot distinguish draft head repositories with the same owner");
  return { repository, head: sourceOwner + ":" + branch, verify: true };
}

/**
 * @returns {Promise<{ ok: true, pr: string } | { ok: false, reason: string }>}
 * entry carries task, tip, base, baseBranch, requirements, summary, gate, review (from the ledger or the run).
 */
export async function publish(options) {
  let mirror;
  try {
    return await publishCandidate(options, dispatcherHelpers(options.config.worktreeRoot), url => mirror = openMirror(options.repo, url));
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    return { ok: false, reason: clean(err.message, options.secrets) };
  } finally { mirror?.close(); }
}

async function publishCandidate({ repo, config, entry, secrets }, helpers, anchorMirror) {
  const id = entry.task;
  const branch = `agent/${id}`;
  const remote = config.remote ?? "origin";
  const timeoutMs = (config.publish?.timeoutMinutes ?? 5) * unit();
  const { GH_REPO, GH_HOST } = process.env;
  let audit;
  const fail = (reason) => ({ ok: false, audit, reason: clean(reason, secrets) });

  // The ledger is a file a worker could write: every field used here is validated, not trusted.
  if (typeof id !== "string" || !ID_RE.test(id)) return fail("ledger entry has an invalid task id");
  const head = git(["rev-parse", "--verify", "HEAD"], { cwd: repo }).stdout.trim();
  let evidence, hasPolicy, legacy, gh, receivepack, verifiedProxySettings, settings, helperBinding, publisherBinding, protocolSettings, trustDigest, pinDigest;
  const deny = (reason, audit) => {
    forgetEvidence(repo, id);
    return { ...fail(reason), blocked: true, audit };
  };
  const authorityError = e => {
    if (e instanceof ConfigError) throw new ConfigError(clean(e.message, secrets));
    return deny(e.message);
  };
  try {
    evidence = reviewedEvidence(repo, id);
    hasPolicy = Boolean(policyAt(repo, head) || evidence);
  } catch (e) { return authorityError(e); }
  const refused = reason => hasPolicy ? deny(reason) : fail(reason);
  if (!SHA.test(String(entry.tip)) || !SHA.test(String(entry.base))) return refused("ledger entry has an invalid tip or base commit");
  try {
    hasPolicy = hasPolicy || Boolean(policyAt(repo, entry.base));
    if (hasPolicy) verifyDestination(repo, config, entry, evidence, head);
    else legacy = legacyReceipt(repo, id);
    ({ publisher: gh, receivepack, verifiedProxySettings, settings, helperBinding, publisherBinding, protocolSettings, trustDigest, pinDigest } = reviewedPublisher(repo, config, entry, hasPolicy ? evidence : legacy, hasPolicy));
  } catch (e) { return authorityError(e); }
  if (typeof entry.baseBranch === "string" && !/^[A-Za-z0-9._\/-]{1,100}$/.test(entry.baseBranch)) return refused("ledger entry has an invalid base branch name");
  if (!branch.startsWith("agent/")) return refused("refusing to push a branch that does not start with agent/");
  if (!entry.baseBranch) return refused("no base branch: HEAD was detached when the run started and dispatch.config.json has no baseBranch");
  const local = git(["rev-parse", "--verify", "-q", `refs/heads/${branch}`], { cwd: repo });
  if (!local.ok) return refused(`local branch ${branch} is missing (it may have been cleaned); run the task again`);
  if (local.stdout.trim() !== entry.tip) return refused(`local ${branch} tip ${local.stdout.trim().slice(0, 12)} differs from the reviewed tip ${String(entry.tip).slice(0, 12)}`);

  const destination = remoteDestination(repo, remote, true);
  // A legacy custom publisher may implement its own destination contract for a
  // custom transport. Stock gh can use an explicit GH_REPO for a legacy run.
  const customPublisher = !/^gh(?:\.exe)?$/i.test(basename(gh[0]));
  const explicitGhRepo = Boolean(GH_REPO);
  if (explicitGhRepo && !validGhRepo(GH_REPO)) return fail("invalid GH_REPO; expected [host/]owner/repository");
  if (destination && !safeTransportUrl(destination.url, hasPolicy)) return refused("use a credential helper and a remote URL without embedded credentials or query parameters");
  if (!destination || (hasPolicy && !destination.repository)) return refused("cannot resolve the push destination to a GitHub host, owner and repository");
  const portHint = sshPortHint(destination);
  let explicitTarget;
  if (!hasPolicy) {
    try {
      if (explicitGhRepo || (!destination.repository && portHint !== undefined)) {
        if (!explicitGhRepo && !portHint) return refused("cannot identify the GitHub target for this SSH port");
        explicitTarget = explicitDraftTarget(destination, portHint, explicitGhRepo ? GH_REPO : portHint, GH_HOST, branch);
      }
    } catch (e) { return refused(e.message); }
  }
  let draftRepository = destination.repository;
  if (!draftRepository && !hasPolicy && /^https:\/\//i.test(destination.url))
    draftRepository = repositoryFromUrl(destination.url.replace(/^(https:\/\/)[^/@]+@/i, "$1"));
  if (!draftRepository && !customPublisher && !explicitGhRepo) {
    // Only a legacy local mirror can infer its draft repository from the fetch
    // URL. A policy on the remote base still requires a verified push repository.
    if (localTransport(destination.url)) draftRepository = remoteDestination(repo, remote, false)?.repository;
  }
  if (!customPublisher && !explicitTarget && !draftRepository) return refused("cannot resolve the stock gh draft repository");
  if (hasPolicy && destinationIdentity(destination.url) !== evidence.destination) return deny("reviewed remote destination changed");
  // Use an exact one-time Git URL rewrite. Git expands the longest matching
  // prefix once. Each command resolves this private token directly to the
  // captured endpoint, independent of subsequent remote or URL configuration.
  const pinned = "factory-" + randomUUID();
  const marker = "factory-pin://" + pinned;
  // Keep the endpoint itself out of dispatcher-created Git argument lists.
  function setTransportConfig(env, key, value) {
    const index = Number(env.GIT_CONFIG_COUNT ?? 0);
    env.GIT_CONFIG_COUNT = String(index + 1);
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  }
  // Keep HTTPS user information in Git's credential context, including when
  // Git itself starts a transport helper with the URL as an argument.
  const url = localTransport(destination.url) && !destination.url.includes("://") ? resolve(repo, destination.url) : destination.url;
  const endpoint = url.replace(/^(https:\/\/)[^/]*@/i, "$1");
  const localDestination = localTransport(endpoint);
  const env = gitEnv();
  if (sshTransport(endpoint) && stashedValue("SSH_AUTH_SOCK")) env.SSH_AUTH_SOCK = stashedValue("SSH_AUTH_SOCK");
  for (const key of Object.keys(env)) if (/^GIT_CONFIG(?:_|$)/.test(key)) delete env[key];
  if (localDestination && legacy?.target?.destination && legacy.target.destination !== destinationIdentity(destination.url))
    return refused("push destination differs from its pre-worker binding; run the task again");
  const mirror = localDestination && anchorMirror(url);
  if (mirror && legacy?.target?.destination === destinationIdentity(destination.url) && legacy.target.mirror !== mirror.id)
    return refused("local mirror differs from its pre-worker binding; run the task again");
  setTransportConfig(env, `url.${mirror ? mirror.path : endpoint}.insteadOf`, marker);
  if (endpoint !== url) {
    try {
      const username = decodeURIComponent(new URL(destination.url).username);
      if (/[\0\r\n]/.test(username)) return refused("invalid HTTPS username");
      setTransportConfig(env, `credential.${endpoint}.username`, username);
    } catch { return refused("invalid HTTPS username"); }
  }
  let proxySettings;
  try { proxySettings = verifiedProxySettings(url); }
  catch (e) { return refused(e.message); }
  for (const [key, value] of protocolSettings) setTransportConfig(env, key, value);
  for (const [key, value] of localDestination ? [] : proxySettings)
    setTransportConfig(env, key.startsWith("remote.") ? `remote.${pinned}.${key.split(".").at(-1)}` : key, value);
  let trust;
  try { trust = httpTrust(repo, url); }
  catch { return refused("cannot verify HTTP trust settings; check http.sslCAInfo and http.proxySSLCAInfo files, remove http.sslCAPath and check http.followRedirects before a fresh run"); }
  if ((trust?.digest ?? null) !== trustDigest) return refused("http.sslCAInfo, http.proxySSLCAInfo, http.followRedirects or TLS policy differs from its pre-worker binding; run the task again");
  let pin;
  try { pin = publicKeyPin(repo, url); }
  catch { return refused("cannot preserve http.pinnedPubkey; verify the pin and run the task again"); }
  if ((pin?.digest ?? null) !== pinDigest) return refused("http.pinnedPubkey differs from its pre-worker binding; run the task again");

  let publisherHelpers;
  try { publisherHelpers = verifiedPublisherTools(repo, gh, helpers, publisherBinding); }
  catch (e) { return refused(e.message); }
  const receipt = hasPolicy ? evidence : legacy;
  if (receipt?.historyVerified !== true)
    return refused("missing reviewed commit history; run the task again");
  if (receipt.setupVerified !== true) return refused("missing setup dependency verification; run the task again");
  if (!hasPolicy) {
    const bound = legacy?.target;
    if (!bound?.destination || bound.baseBranch !== entry.baseBranch || bound.remote !== remote)
      return refused("missing or changed pre-worker push destination; run the task again");
    if (bound.destination !== destinationIdentity(destination.url))
      return refused("push destination differs from its pre-worker binding; run the task again");
  }
  env.PATH = publisherHelpers.transportPath;
  const { trustedGit } = publisherHelpers;
  env.GIT_EXEC_PATH = publisherHelpers.gitTransport.dir;
  if (/^https:/i.test(url) && !publisherHelpers.gitTransport.identity.files["git-remote-https"])
    return refused("verified Git HTTPS transport helper is missing");
  return withGitTools(publisherHelpers, () => withPublisher(repo, entry, gh, publisherHelpers, publisherBinding,
    protocolSettings, timeoutMs, async (publisherCwd, publisher, publisherEnv) => withTransport({ repo, entry, env, helpers: publisherHelpers, timeoutMs, settings, helperBinding, publisherBinding, url, endpoint, receivepack, pin, trust,
    local: localDestination, addConfig: setTransportConfig }, async (cwd, env, receive) => {
    if (receive !== null) setTransportConfig(env, `remote.${pinned}.receivepack`, receive);
    const transport = [trustedGit, ...SAFE, "-c", `remote.${pinned}.url=${marker}`, "-c", `remote.${pinned}.pushurl=${marker}`];
    const observeRemote = () => run([...transport, "ls-remote", "--symref", pinned, "HEAD", `refs/heads/${entry.baseBranch}`, `refs/heads/${branch}`], { cwd, env, timeoutMs });
    const ls = await observeRemote();
    if (ls.timedOut || ls.error || ls.code !== 0) return fail(`git ls-remote ${remote} ${ls.timedOut ? "timed out" : "failed"}: ${tail(ls.output)}`);
    const refs = Object.fromEntries(ls.stdout.split("\n").filter(Boolean).map((l) => l.split("\t").reverse()));
    const remoteBase = refs[`refs/heads/${entry.baseBranch}`];
    const remoteBranch = refs[`refs/heads/${branch}`];
    if (!remoteBase) return fail(`base branch ${entry.baseBranch} does not exist on ${remote}`);
    const defaultRef = output => {
      const match = /^ref: (refs\/heads\/[^\s]+)\tHEAD$/m.exec(output);
      return match?.[1];
    };
    const observedDefault = defaultRef(ls.stdout);
    if (!observedDefault || observedDefault === "refs/heads/" + branch) return refused("cannot verify a distinct remote default branch");
    if (!git(["cat-file", "-e", `${remoteBase}^{commit}`], { cwd: repo }).ok) {
      const fetch = await run([...transport, "fetch", "--no-recurse-submodules", "-q", pinned, `refs/heads/${entry.baseBranch}`], { cwd, env, timeoutMs });
      if (fetch.timedOut || fetch.error || fetch.code !== 0) return fail(`git fetch ${fetch.timedOut ? "timed out" : "failed"}: ${tail(fetch.output)}`);
      const imported = git(["-c", "protocol.allow=never", "-c", "protocol.file.allow=always", "fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", cwd, remoteBase], { cwd: repo });
      if (!imported.ok) return fail("could not import the verified remote base");
    }
    try { hasPolicy = Boolean(policyAt(repo, remoteBase)) || hasPolicy; }
    catch (e) { return authorityError(e); }
    function checkAncestry(observed) {
      const forward = git(["--no-replace-objects", "merge-base", "--is-ancestor", entry.base, observed], { cwd: repo });
      if (!forward.ok) {
        if (forward.code !== 1) return fail("cannot verify remote base ancestry; retry publication");
        const reverse = git(["--no-replace-objects", "merge-base", "--is-ancestor", observed, entry.base], { cwd: repo });
        if (!reverse.ok && reverse.code !== 1) return fail("cannot verify remote base ancestry; retry publication");
        if (reverse.ok)
          return fail(`${remote}/${entry.baseBranch} is behind the run base; advance the remote base and retry publication`);
        return refused(`${remote}/${entry.baseBranch} does not contain the run base ${String(entry.base).slice(0, 12)}; verify the branch history and run the task again`);
      }
      return null;
    }
    const ancestry = checkAncestry(remoteBase);
    if (ancestry) return ancestry;
    if (remoteBranch && remoteBranch !== entry.tip) return refused(`${remote} already has ${branch} at a different tip (${remoteBranch.slice(0, 12)}); refusing to overwrite it`);

    if (hasPolicy) {
      if (!destination.repository) return deny("cannot verify GitHub repository for policy publication");
      try {
        verifyDestination(repo, config, entry, evidence, head);
        audit = authorizeCandidate(repo, entry, evidence, head, remoteBase);
        if (audit.policyLevel === "A0") return deny(`A0: ${audit.policyKind} ${audit.policyPath} (${audit.policyClass})`, audit);
      } catch (e) { return authorityError(e); }
    }
    try {
      const enrolled = hasPolicy ? evidence.hook : legacy.hook;
      await runPrePush({ repo, entry, remote, url: endpoint, timeoutMs, helpers: publisherHelpers, hasPolicy, enrolled, needsPush: !remoteBranch });
    } catch (e) { return hasPolicy ? deny(e.message, audit) : fail(e.message); }
    if (!remoteBranch) {
      const changed = await recheck(true);
      if (changed) return changed;
      const push = await run([...transport, "-c", "push.followTags=false", "push", "--no-verify", "--recurse-submodules=no", `--force-with-lease=refs/heads/${branch}:`, pinned, `${entry.tip}:refs/heads/${branch}`], { cwd, env, timeoutMs });
      if (push.timedOut) return fail("git push timed out");
      if (push.error || push.code !== 0) return fail(`git push failed: ${tail(push.output)}`);
    }

    async function recheck(beforePush = false) {
      const final = await observeRemote();
      if (final.timedOut || final.error || final.code !== 0) return fail("could not recheck remote refs");
      const confirmed = new Map(final.stdout.trim().split("\n").map(line => line.split("\t").reverse()));
      const observed = confirmed.get("refs/heads/" + entry.baseBranch);
      if (!observed) return fail(`base branch ${entry.baseBranch} does not exist on ${remote}`);
      if (observed !== remoteBase) {
        const ancestry = checkAncestry(observed);
        if (ancestry) return ancestry;
      }
      if (defaultRef(final.stdout) !== observedDefault || confirmed.get("refs/heads/" + branch) !== (beforePush ? undefined : entry.tip) || confirmed.get("refs/heads/" + entry.baseBranch) !== remoteBase)
        return refused("remote candidate or destination base changed before " + (beforePush ? "push" : "draft creation"));
      return null;
    }
    return createDraft(publisherCwd, publisher, publisherEnv, recheck, remoteBase);
  })));

  async function createDraft(cwd, publisher, ghEnv, recheck, remoteBase) {
    const target = hasPolicy ? undefined : explicitTarget;
    const draftHead = target?.head ?? branch;
    if (target) ghEnv.GH_REPO = target.repository;
    const apiRepository = target?.repository ?? draftRepository;
    if (apiRepository && (target?.verify || portHint !== undefined || !destination.repository)) {
      const [apiHost, owner, name] = apiRepository.split("/");
      const slug = owner + "/" + name;
      // Compare the qualified head against the reviewed SHA in the *target's*
      // fork network, including when retrying a draft after a successful push.
      const comparison = encodeURIComponent(entry.tip + "..." + draftHead);
      const result = await run([...publisher, "api", "--hostname", apiHost, "repos/" + slug + "/compare/" + comparison,
        "--jq", 'select(.status == "identical") | .merge_base_commit.sha'], { cwd, env: ghEnv, timeoutMs });
      if (result.timedOut) return fail("gh api timed out");
      if (result.error || result.code !== 0 || result.stdout.trim() !== entry.tip)
        return fail("cannot verify the selected draft head at the reviewed tip");
      const base = await run([...publisher, "api", "--hostname", apiHost, "repos/" + slug + "/git/ref/heads/" +
        entry.baseBranch.split("/").map(encodeURIComponent).join("/"), "--jq", ".object.sha"], { cwd, env: ghEnv, timeoutMs });
      if (base.timedOut) return fail("gh api timed out");
      if (base.error || base.code !== 0 || base.stdout.trim() !== remoteBase)
        return fail("cannot verify the selected draft base at the evaluated commit");
    }
    const repoArgs = draftRepository && !target ? ["--repo", draftRepository] : [];
    const args = [...publisher, "pr", "create", ...repoArgs, "--draft", "--base", entry.baseBranch, "--head", draftHead, "--title", prTitle(entry, secrets), "--body-file", "-"];
    const refused = await recheck();
    if (refused) return refused;
    const r = await run(args, { cwd, env: ghEnv, input: prBody(entry, secrets), timeoutMs });
    if (r.timedOut) return fail("gh pr create timed out");
    if (r.error || r.code !== 0) return fail(`gh pr create failed: ${tail(r.output)}`);
    const urls = r.stdout.match(/https?:\/\/[^\s]+/gi) ?? [];
    const value = urls.length === 1 ? urls[0] : "";
    const pr = URL.canParse(value) ? new URL(value) : null;
    const githubLink = pr && (apiRepository || !customPublisher || pr.hostname.toLowerCase() === "github.com" ||
      pr.pathname.includes("/pull/"));
    const qualified = pr && /^\/([a-z0-9-]+)\/([a-z0-9_.-]+)\/pull\/[1-9][0-9]*\/?$/i.exec(pr.pathname);
    if (githubLink && (!qualified || (apiRepository &&
        [pr.host, qualified[1], qualified[2]].join("/").toLowerCase() !== apiRepository.toLowerCase())))
      return fail("publisher did not return a valid PR URL for the selected repository");
    if (!pr || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value) || pr.username || pr.password ||
        pr.search || pr.hash || !/\/(?:pull|pr)\/[1-9][0-9]*\/?$/.test(pr.pathname) || clean(value, secrets, 500) !== value)
      return fail("publisher did not return a valid PR URL");
    const details = await run([...publisher, "pr", "view", value, "--json", "state,isDraft,headRefOid,baseRefOid"],
      { cwd, env: ghEnv, timeoutMs });
    let observed;
    if (!details.error && !details.timedOut && details.code === 0) {
      try { observed = JSON.parse(details.stdout); } catch { /* Unreadable PR metadata. */ }
    }
    if (observed?.state !== "OPEN" || observed.isDraft !== true || observed.headRefOid !== entry.tip || observed.baseRefOid !== remoteBase) {
      revokeTaskPublication(repo, id);
      return { ...fail(`publisher returned ${value} but its open draft status and commits could not be verified; inspect the PR before starting another run`), blocked: true };
    }
    return { ok: true, audit, pr: value };
  }
}

import { git } from "./git.mjs";

// Git accepts its URL-match target only on argv. Give it a stand-in username
// and project matching config subsections onto that same name over stdin.
// Git still determines host/path specificity, precedence and typed values.
function usernameLabel(raw) {
  return raw.replace(/[^\x21-\x7e]/gu, ch => encodeURIComponent(ch)).replace(/%([a-f0-9]{2})/gi, (_, hex) => {
    const ch = String.fromCharCode(parseInt(hex, 16));
    return /[a-z0-9._~-]/i.test(ch) ? ch : "%" + hex.toUpperCase();
  });
}

export function privateMatchUrl(url, username) {
  return url.replace(/^(https?:\/\/)([^/?#]+)@/i, (_, scheme, user) =>
    scheme + (usernameLabel(user) === usernameLabel(username) ? "selected" : "other") + "@");
}

export function urlMatchedSetting(repo, key, url, type) {
  const target = new URL(url);
  if (target.password || target.search || target.hash) throw Error("cannot inspect HTTPS settings for a URL containing credentials or query parameters");
  if (!/^https?:\/\/[^/\s\\?#]+(?:\/|$)/i.test(url) || /[\r\n\t]/.test(url))
    throw Error("cannot match a noncanonical HTTP destination");
  const args = ["config", "--null", ...(type ? ["--type=" + type] : [])];
  let input;
  if (target.username) {
    const [section, name] = key.toLowerCase().split(".");
    const rows = git(["config", "--null", "--get-regexp", "^" + section + "\\.(.*\\.)?" + name + "$"], { cwd: repo });
    if (rows.code === 1 && !rows.stderr) return null;
    if (!rows.ok) throw Error("cannot read " + key);
    input = "";
    for (const row of rows.stdout.split("\0").filter(Boolean)) {
      const split = row.indexOf("\n");
      const full = split < 0 ? row : row.slice(0, split);
      const scope = full.slice(section.length + 1, -name.length - 1);
      input += "[" + section + (scope ? " " + JSON.stringify(privateMatchUrl(scope, target.username)) : "") + "]\n";
      input += name + (split < 0 ? "" : " = " + JSON.stringify(row.slice(split + 1))) + "\n";
    }
    args.push("--file", "-");
    url = privateMatchUrl(url, target.username);
  }
  const setting = git([...args, "--get-urlmatch", key, url], { cwd: repo, input });
  if (setting.code === 1 && !setting.stdout && !setting.stderr) return null;
  if (!setting.ok || !setting.stdout.endsWith("\0")) throw Error("cannot resolve " + key);
  return setting.stdout.slice(0, -1);
}

export function bindRemoteDigests(repo, digestFor) {
  const digests = Object.create(null);
  const remotes = git(["remote"], { cwd: repo });
  if (!remotes.ok) throw Error("cannot enumerate publication remotes");
  for (const remote of remotes.stdout.split("\n").filter(Boolean)) {
    const dest = git(["remote", "get-url", "--all", "--push", "--", remote], { cwd: repo });
    try {
      if (!dest.ok || !/^.+\n$/.test(dest.stdout)) throw Error("ambiguous destination");
      const digest = digestFor(remote, dest.stdout.slice(0, -1));
      if (digest !== null) digests[remote] = digest;
    } catch {
      // Local work can proceed. This remote cannot publish from this generation.
      digests[remote] = "unverifiable";
    }
  }
  return digests;
}

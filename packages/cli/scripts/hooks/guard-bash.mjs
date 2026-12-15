#!/usr/bin/env node
// Claude Code PreToolUse hook for Bash. Exit 2 blocks the command and sends the reason to the agent.
// Blocks: skipping git hooks, changing core.hooksPath, and creating a tag in the same command as a commit unless joined by &&.
// Fails closed: malformed input and errors inside the guard block. See specs/harness/REQUIREMENTS.md (REQ-HARN-005) for rules and limits.
import { readFileSync } from "node:fs";

const block = (rule, why) => {
  console.error(`guard-bash: blocked (${rule}): ${why}`);
  process.exit(2);
};

/** Index just past a heredoc body (its delimiter line included), or -1 if the delimiter never appears. */
function skipHeredoc(cmd, pos, { delim, dash }) {
  while (pos <= cmd.length) {
    const nl = cmd.indexOf("\n", pos);
    const line = cmd.slice(pos, nl === -1 ? cmd.length : nl);
    if ((dash ? line.replace(/^\t+/, "") : line) === delim) return nl === -1 ? cmd.length : nl + 1;
    if (nl === -1) return -1;
    pos = nl + 1;
  }
  return -1;
}

/** Reads the delimiter word after "<<" starting at j. Returns { delim, dash, end }. */
function heredocHead(cmd, j) {
  const dash = cmd[j] === "-";
  if (dash) j++;
  while (cmd[j] === " " || cmd[j] === "\t") j++;
  let delim = "";
  while (j < cmd.length && !/[\s;&|<>]/.test(cmd[j])) {
    const q = cmd[j];
    if (q === "'" || q === '"') {
      const close = cmd.indexOf(q, j + 1);
      delim += cmd.slice(j + 1, close === -1 ? undefined : close);
      j = close === -1 ? cmd.length : close + 1;
    } else if (q === "\\") j++;
    else delim += cmd[j++];
  }
  return { delim, dash, end: j };
}

/**
 * Splits a command into segments at unquoted ; && || | & and newlines, and each segment into tokens with quotes removed.
 * Heredoc bodies are dropped; a heredoc whose delimiter never appears is parsed as ordinary commands.
 * Returns [{ tokens, opBefore }] where opBefore is the operator that preceded the segment.
 */
function parse(cmd) {
  const segments = [];
  let tokens = [];
  let tok = "";
  let inTok = false;
  let pendingOp = null;
  let heredocs = [];
  let quoted = false; // the current token contained a quote or escape
  let braceOpen = false; // the current token has an unquoted "{"
  let dropNext = false; // the previous token was a bare redirection operator, so its target word is dropped too
  let odd = false; // the current segment uses quoting or expansion this parser does not model
  let arith = 0; // depth of (( )) arithmetic, where << is a shift and not a heredoc
  const endTok = () => {
    if (inTok) {
      if (dropNext) dropNext = false;
      else if (!quoted && REDIRECT.test(tok)) dropNext = REDIRECT_ALONE.test(tok);
      else tokens.push(tok);
    }
    tok = "";
    inTok = false;
    quoted = false;
    braceOpen = false;
  };
  const endSegment = (op) => {
    endTok();
    dropNext = false;
    if (tokens.length > 0) {
      segments.push({ tokens, opBefore: pendingOp, odd });
      tokens = [];
      odd = false;
      pendingOp = op;
    } else if (op !== "\n") {
      pendingOp = op;
    }
  };

  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    const next = cmd[i + 1];
    if (c === "'") {
      const end = cmd.indexOf("'", i + 1);
      tok += cmd.slice(i + 1, end === -1 ? undefined : end);
      inTok = true;
      quoted = true;
      i = end === -1 ? cmd.length : end;
    } else if (c === '"') {
      inTok = true;
      quoted = true;
      i++;
      while (i < cmd.length && cmd[i] !== '"') {
        if (cmd[i] === "\\" && cmd[i + 1] === "\n") {
          i += 2;
          continue;
        }
        if (cmd[i] === "\\" && i + 1 < cmd.length) i++;
        tok += cmd[i++];
      }
    } else if (c === "\\") {
      if (next === "\n") i++;
      else if (next !== undefined) {
        tok += next;
        inTok = true;
        quoted = true;
        i++;
      }
    } else if (c === "(" && next === "(") {
      arith++;
      tok += "((";
      inTok = true;
      i++;
    } else if (c === ")" && next === ")" && arith > 0) {
      arith--;
      tok += "))";
      inTok = true;
      i++;
    } else if (c === "$" && (next === "'" || next === '"')) {
      odd = true; // $'...' and $"..." use escapes this parser does not decode
      inTok = true;
    } else if (c === "<" && next === "<" && cmd[i + 2] !== "<" && arith === 0) {
      const h = heredocHead(cmd, i + 2);
      heredocs.push(h);
      endTok();
      i = h.end - 1;
    } else if (c === "\n") {
      endSegment("\n");
      let pos = i + 1;
      for (const h of heredocs) {
        const after = skipHeredoc(cmd, pos, h);
        if (after === -1) break;
        pos = after;
      }
      heredocs = [];
      i = pos - 1;
    } else if (c === ";") {
      endSegment(";");
    } else if (c === "|") {
      if (next === "|") i++;
      endSegment(next === "|" ? "||" : "|");
    } else if (c === "&") {
      const prev = cmd[i - 1];
      if (next === "&") {
        i++;
        endSegment("&&");
      } else if (prev === ">" || prev === "<" || next === ">") {
        tok += c; // redirection such as 2>&1 or &>
        inTok = true;
      } else endSegment("&");
    } else if (c === " " || c === "\t") {
      endTok();
    } else if (c === "#" && !inTok) {
      while (i < cmd.length && cmd[i] !== "\n") i++;
      i--;
    } else {
      if (c === "{") braceOpen = true;
      if (c === "," && braceOpen) odd = true; // brace expansion such as {-a,--no-verify}
      tok += c;
      inTok = true;
    }
  }
  endSegment(null);
  return segments;
}

const REDIRECT = /^([0-9]*[<>]|&>)/;
const REDIRECT_ALONE = /^([0-9]*(>>?|<|>&|<&)|&>>?)$/;
const isNoVerify = (t) => t.startsWith("--no-v") && "--no-verify".startsWith(t);
const HOOKSPATH = /core\.hookspath/i;
const TAG_NON_CREATING = /^(-l|--list|-d|--delete|-v|--verify)$/;
const CONFIG_READ = /^(--get|--get-all|--get-regexp|--list|-l)$/;
const CONFIG_WRITE = /^(--unset|--unset-all|--add|--replace-all|--edit|-e|set|unset|rename-section|remove-section|edit)$/;
const CONFIG_VALUE_OPTS = new Set(["--comment", "--file", "-f", "--blob", "--type", "--default", "--value"]);
const GLOBAL_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--attr-source", "--super-prefix"]);
const COMMIT_VALUE_OPTS = new Set(["-m", "-F", "-C", "-c", "-t", "--message", "--file", "--author", "--date", "--cleanup", "--reuse-message", "--reedit-message", "--template", "--fixup", "--squash"]);
const TAG_VALUE_OPTS = new Set(["-m", "-F", "-u", "--message", "--file", "--local-user", "--cleanup"]);
const WRAPPERS = new Set(["!", "then", "do", "else", "elif", "if", "while", "until", "time", "command", "exec", "nohup", "nice", "env", "builtin", "sudo"]);
const ENV_VALUE_OPTS = new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;

/** Drops leading subshell and brace characters, shell keywords, wrappers such as env and time, and env assignments. */
function withoutWrappers(tokens) {
  const t = [...tokens];
  let afterEnv = false;
  while (t.length > 0) {
    const head = t[0];
    const bare = head.replace(/^[({]+/, "");
    if (bare !== head) {
      if (bare === "") t.shift();
      else t[0] = bare;
    } else if (WRAPPERS.has(head)) {
      afterEnv = head === "env";
      t.shift();
    } else if (afterEnv && ENV_VALUE_OPTS.has(head)) {
      t.splice(0, 2);
    } else if (ASSIGNMENT.test(head) || (afterEnv && head.startsWith("-"))) {
      t.shift();
    } else break;
  }
  return t;
}

/** Option tokens of a git subcommand's arguments, skipping the values of options that take one. Stops at "--". */
function optionsOf(args, valueOpts) {
  const options = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") break;
    if (!a.startsWith("-") || a === "-") continue;
    options.push(a);
    if (valueOpts.has(a)) i++;
  }
  return options;
}

/** Returns { sub, rest, globals } for a git segment, or null when the segment is not a git command. */
function gitCommand(tokens) {
  const t = withoutWrappers(tokens);
  if (!t[0] || t[0].split("/").pop() !== "git") return null;
  const globals = [];
  let i = 1;
  while (i < t.length && t[i].startsWith("-")) {
    globals.push(t[i]);
    if (GLOBAL_WITH_VALUE.has(t[i]) && i + 1 < t.length) globals.push(t[++i]);
    i++;
  }
  return { sub: t[i], rest: t.slice(i + 1), globals };
}

function checkConfig(rest) {
  const alias = rest.findIndex((t) => /^alias\./i.test(t));
  if (alias !== -1 && (rest.length > alias + 1 || rest.some((t) => CONFIG_WRITE.test(t)))) block("alias", "do not define git aliases: they can hide a skipped hook");
  const key = rest.findIndex((t) => HOOKSPATH.test(t));
  if (key === -1) return;
  const before = [];
  for (let i = 0; i < key; i++) {
    if (CONFIG_VALUE_OPTS.has(rest[i])) i++; // its value is not a flag
    else before.push(rest[i]);
  }
  if (before.some((t) => CONFIG_WRITE.test(t))) block("hooksPath", "do not change core.hooksPath");
  if (before.some((t) => CONFIG_READ.test(t))) return;
  if (rest.length > key + 1) block("hooksPath", "do not change core.hooksPath");
}

function inspect(command) {
  const segments = parse(command);
  let commitAt = -1;
  let commitNegated = false; // "! git commit && git tag" tags exactly when the commit fails
  segments.forEach((seg, idx) => {
    if (seg.tokens.some((t) => /GIT_CONFIG_(COUNT|PARAMETERS)/.test(t))) {
      block("hooksPath", "GIT_CONFIG_COUNT and GIT_CONFIG_PARAMETERS can override core.hooksPath");
    }
    const gitAt = seg.tokens.findIndex((t) => t.split("/").pop() === "git");
    if (seg.odd && gitAt !== -1) block("quoting", "a git command with $'...', $\"...\" or brace expansion cannot be checked; write the arguments plainly");
    const g = gitCommand(seg.tokens);
    if (!g) {
      // Not recognised as a git command (for example "xargs git ..."): a bare git token is checked for the main bypasses.
      if (gitAt !== -1) {
        if (seg.tokens.some(isNoVerify)) block("no-verify", "do not skip git hooks; fix the failing gate instead");
        if (seg.tokens.some((t) => HOOKSPATH.test(t))) block("hooksPath", "do not change core.hooksPath");
        if (seg.tokens.includes("commit") && seg.tokens.some((t) => /^-[A-Za-z]+$/.test(t) && t.includes("n"))) {
          block("no-verify", "-n skips git hooks; fix the failing gate instead");
        }
      }
      return;
    }
    const valueOpts = g.sub === "commit" ? COMMIT_VALUE_OPTS : g.sub === "tag" ? TAG_VALUE_OPTS : new Set();
    const options = [...g.globals, ...optionsOf(g.rest, valueOpts)];
    if (options.some(isNoVerify)) block("no-verify", "do not skip git hooks; fix the failing gate instead");
    if (g.globals.some((t) => HOOKSPATH.test(t))) block("hooksPath", "do not change core.hooksPath");
    if (g.globals.some((t) => /^(--config-env=)?alias\./i.test(t))) block("alias", "do not define git aliases: they can hide a skipped hook");
    if (g.sub === "commit" && options.some((t) => /^-[A-Za-z]+$/.test(t) && t.includes("n"))) {
      block("no-verify", "-n skips git hooks; fix the failing gate instead");
    }
    if (g.sub === "config") checkConfig(g.rest);
    if (g.sub === "commit") {
      commitAt = idx;
      commitNegated = seg.tokens.slice(0, gitAt).includes("!");
    }
    if (g.sub === "tag" && commitAt >= 0 && g.rest.length > 0 && !options.some((t) => TAG_NON_CREATING.test(t))) {
      const between = segments.slice(commitAt + 1, idx + 1).map((s) => s.opBefore);
      if (commitNegated || between.some((op) => op !== "&&")) {
        block("tag-chain", "a tag created in the same command as a commit must be joined with && so a failed commit cannot be tagged");
      }
    }
  });
}

function main() {
  let payload;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch (e) {
    block("malformed-input", `stdin is not a readable JSON payload (${e.code ?? "parse error"})`);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) block("malformed-input", "payload is not an object");
  if (typeof payload.tool_name !== "string") block("malformed-input", "payload has no tool_name");
  if (payload.tool_name !== "Bash") return;
  const command = payload.tool_input?.command;
  if (typeof command !== "string" || command.trim() === "") block("malformed-input", "Bash payload has no command string");
  inspect(command);
}

try {
  main();
} catch (e) {
  block("internal-error", String(e?.message ?? e));
}

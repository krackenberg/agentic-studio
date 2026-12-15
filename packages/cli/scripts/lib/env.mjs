// Environments. The worker, reviewer, setup, gate and commit get a scrubbed one; git calls by the dispatcher itself
// get its own environment minus the variables that would point git at another repository.
const BASE_NAMES = ["PATH", "USER", "LANG", "TERM", "TMPDIR"];
const REPO_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_PREFIX"];

export const DEFAULT_WORKER_ENV = ["ANTHROPIC_API_KEY"];
/** The variables handed to the worker: one definition, used by the scrubbed environment and by redaction. */
export const workerEnvNames = (config) => config.workerEnv ?? DEFAULT_WORKER_ENV;

// Publishing credentials are moved out of process.env at startup, so a worker that can read the dispatcher's environment finds
// none; only push and gh calls get them back.
export const PUBLISH_TOKENS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
const CREDENTIAL_NAMES = [...PUBLISH_TOKENS, "SSH_AUTH_SOCK"];
const stash = {};
export function stashCredentials() {
  for (const k of CREDENTIAL_NAMES) {
    if (process.env[k] !== undefined) {
      stash[k] = process.env[k];
      delete process.env[k];
    }
  }
}
export const stashedValue = (name) => stash[name];

export function scrubbedEnv(config, { home, extra = {} }) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !v.startsWith("() {") && (BASE_NAMES.includes(k) || k.startsWith("LC_"))) env[k] = v;
  }
  for (const name of workerEnvNames(config)) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  env.HOME = home;
  return { ...env, ...extra };
}

/** The dispatcher's own git environment. Local calls carry no publishing credentials; push and ls-remote ask for them. */
export function gitEnv({ credentials = false } = {}) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
  for (const k of REPO_VARS) delete env[k];
  for (const k of CREDENTIAL_NAMES) delete env[k];
  // Git authority reads, authenticated transport and the publisher must all
  // start with the platform loader's trusted default library search paths.
  for (const key of Object.keys(env)) {
    // These inputs can run shell or Ruby startup code, or redirect Git diagnostics.
    if (/^(?:BASH_FUNC_|GIT_TRACE|RUBYGEMS_|GEM_|BUNDLE_)/.test(key) || env[key]?.startsWith("() {") ||
        ["GCONV_PATH", "BASH_ENV", "ENV", "NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONHOME", "RUBYOPT", "RUBYLIB", "PERL5OPT", "PERL5LIB", "TCL_LIBRARY", "TCLLIBPATH", "TK_LIBRARY", "JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "_JAVA_OPTIONS", "CLASSPATH", "PYTHONPLATLIBDIR", "PERLLIB", "ZDOTDIR", "SSLKEYLOGFILE", "OPENSSL_CONF", "OPENSSL_MODULES", "GIT_CURL_VERBOSE", "GIT_TRANSPORT_HELPER_DEBUG", "GIT_DEBUG_SEND_PACK"].includes(key)) delete env[key];
    if (/^(?:LD_|DYLD_|_RLD_)/.test(key) || ["LIBPATH", "SHLIB_PATH", "GLIBC_TUNABLES"].includes(key)) delete env[key];
  }
  env.GIT_TRACE_REDACT = "1";
  // Python-based Git helpers and publishers must start without user-site imports.
  delete env.NODE_TLS_REJECT_UNAUTHORIZED;
  delete env.NODE_EXTRA_CA_CERTS;
  for (const key of ["SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE"]) delete env[key];
  delete env.PYTHONUSERBASE;
  delete env.PYTHONPYCACHEPREFIX;
  env.PYTHONNOUSERSITE = "1";
  if (credentials) Object.assign(env, stash);
  return env;
}

// Authority reads use only repository configuration. Hook and transport selection read the operator’s
// persisted settings, including their chosen file locations. Neither mode
// inherits injected command configuration or alternate object views.
export function authorityEnv({ operatorConfig = false } = {}) {
  const env = scrubbedEnv({ workerEnv: [] }, { home: process.env.HOME });
  env.PYTHONNOUSERSITE = "1";
  if (operatorConfig) {
    for (const key of ["XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"]) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
  } else {
    env.GIT_CONFIG_NOSYSTEM = "1";
    env.GIT_CONFIG_GLOBAL = "/dev/null";
  }
  return { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_TRACE_REDACT: "1", GIT_NO_REPLACE_OBJECTS: "1" };
}

/** Names that must never be handed to untrusted code through workerEnv. */
export const forbiddenWorkerEnv = (name) => (CREDENTIAL_NAMES.includes(name) || ["HARNESS_GATE_ACTIVE", "CLAUDE_PROJECT_DIR"].includes(name)) || name.startsWith("GIT_");

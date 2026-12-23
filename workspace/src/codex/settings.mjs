// What Codex is told, and what it must say back before it is given anything.
//
// Read against the source of the installed Codex, tag rust-v0.163.0, and
// compared again at rust-v0.177.4 (features, app-server methods):
//
//   - With no `windows.sandbox`, Codex runs a command on Windows in no sandbox
//     at all, and `sandbox_mode` does not change that. Here MXC is named
//     explicitly, and an explicit MXC never falls back: where MXC cannot run,
//     a command fails (sandboxing/src/manager.rs, mxc-sandbox/src/windows.rs).
//   - The legacy `sandbox_mode`, a thread's `sandbox` and a turn's
//     `sandboxPolicy` override a permission profile. None of them is sent.
//   - The profile is OpenAI's documented "File access limited to workspace",
//     with network off, and Codex's own folders denied by name.
//   - (H7, D277) In a project's copy, commands may use the network: the
//     Codex that runs them is written with the same profile and the network
//     on (`network`), and ChatGPT's own Codex has a second profile, the same
//     but with the network on, that a project's thread names
//     (`projects`, PROJECT_PROFILE). Where the person set that commands, or
//     everything, ask in a project, its thread names READ_PROFILE instead:
//     its own shell can only read the copy, with no network, and what it
//     changes or runs goes through the app, which asks. Under MXC, network on allows outgoing
//     and incoming connections and the loopback (mxc-sandbox/src/policy.rs
//     at rust-v0.177.4); writes are still the folder's alone.
//   - Under MXC, `:tmpdir` is the command's own TEMP and TMP
//     (mxc-sandbox/src/policy.rs, materialize_temporary_paths), and a denied
//     folder is denied with everything under it, whatever is granted inside.
//     A session's folder under the system's temp folder was therefore denied
//     whole (the diagnostic run of 20 November 2026). Commands get a TEMP of
//     their own, which is denied, and no session's folder is under it.
//   - Connectors, plugins, skills, hooks, sub-agents and the rest of what
//     reaches beyond the folder are on by default; each is turned off by name
//     (codex-rs/features/src/lib.rs). Skills in ~/.agents/skills cannot be
//     turned off by a setting: the runtime refuses to start while it exists.
//
// The file is written whole each time Codex is started, and what Codex reports
// of it (config/read, windowsSandbox/readiness, and its answer to thread/start
// and thread/resume) is compared with what was written. Anything else: Codex
// is not used.

import { isAbsolute, relative } from "node:path";

export const PROFILE = "hermesona-pilot";
// The same, with the network on: for a thread in a project's copy (H7, D277).
export const PROJECT_PROFILE = "hermesona-project";
// The copy to read only, no network: where the person is asked first.
export const READ_PROFILE = "hermesona-project-read";
export const MODEL_PROVIDER = "openai";
// On the person's API key (D345): OpenAI's own address, as a provider this
// app names, whose key Codex takes from its environment by this one name. The
// commands Codex runs are never given it. Tried with a made-up key on Codex
// 0.177.4 on 21 December 2026.
export const KEY_PROVIDER = "openai-key";
export const KEY_VARIABLE = "CONCLAVIER_OPENAI_KEY";
const KEY_ADDRESS = "https://api.openai.com/v1";
const KEY_HIDDEN = Object.freeze([KEY_VARIABLE, "*KEY*"]);
export const APPROVAL_POLICY = "on-request";
export const APPROVALS_REVIEWER = "user";

// Features of Codex (0.163.0, and those 0.177.4 added) that reach beyond the
// session's folder, or put another agent or reviewer in the loop. Every one
// is written as false. (`skill_search`, written before, is a removed flag
// in 0.177.4.)
export const FEATURES_OFF = Object.freeze([
  // Connectors to the apps linked to the ChatGPT account.
  "apps",
  // Plugins, and suggestions to install tools or plugins.
  "plugins",
  "remote_plugin",
  "plugin_sharing",
  "tool_suggest",
  "recommended_plugins",
  // Skills that install MCP servers, and searching for skills.
  "skill_mcp_dependency_install",
  // MCP servers that ask the person something, or ask to sign in.
  "tool_call_mcp_elicitation",
  "auth_elicitation",
  // Sharing a local MCP program's connection across chats (0.177.4): a
  // chat's tools reach the app only by its own registration, for one answer.
  "mcp_connection_sharing",
  // Lifecycle hooks: programs run at points of a turn.
  "hooks",
  // Sub-agents.
  "multi_agent",
  "multi_agent_v2",
  // A browser, the computer, images made by a tool.
  "in_app_browser",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "computer_use",
  "image_generation",
  // Memory kept across sessions.
  "memories",
  "external_agent_memory_import",
  // Git worktrees outside the folder; a daemon outside this app's process.
  "worktrees",
  "daemon_auto_start",
  "daemon_updates",
  // A reviewer agent for approvals; speech; control from elsewhere.
  "guardian_approval",
  "realtime_conversation",
  "remote_control",
  // The managed network proxy, and MXC by preference: MXC is named above.
  "network_proxy",
  "prefer_mxc",
]);

// For a chat (the ChatGPT seat of a conversation, H2): Codex answers in
// words and nothing else. Its own tools are turned off as well, on top of
// the sandbox, the empty folder and every question being refused.
export const CHAT_FEATURES_OFF = Object.freeze(["shell_tool", "unified_exec", "unified_exec_tty", "shell_snapshot", "view_image", "sleep_tool", "goals", "write_stdin_approval", "workspace_dependencies"]);

const caseless = process.platform === "win32";
// A Windows path as Codex may write it, with the "\\?\" of a verbatim path, made plain.
const plain = (path) => (caseless ? path.replace(/^\\\\\?\\(?!UNC\\)/i, "") : path);
const fold = (path) => (caseless ? plain(path).toLowerCase() : path);
const samePath = (a, b) => typeof a === "string" && typeof b === "string" && fold(a).replace(/[\\/]+$/, "") === fold(b).replace(/[\\/]+$/, "");
const isWithin = (parent, child) => {
  if (typeof child !== "string" || !isAbsolute(plain(child))) return false;
  const rel = relative(fold(parent), fold(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

// A path written into the file: absolute, as a TOML basic string. JSON's
// escapes (\\, \", \uXXXX) are TOML's too, so a quote or an apostrophe in a
// name is written as itself.
function basic(path, what) {
  if (typeof path !== "string" || !isAbsolute(path)) throw new Error(`${what} is an absolute path.`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) throw new Error(`${what} has a character that cannot be written into Codex's settings: ${JSON.stringify(path)}`);
  return JSON.stringify(path);
}

// The settings for one Codex folder: the text of config.toml, and what Codex
// must report back. `codexHome` is Codex's own folder, made by this app;
// `commandTemp` is the TEMP and TMP of the commands Codex runs.
export function codexSettings({ codexHome, commandTemp, chat = false, network = false, projects = false, key = false, looks = false }) {
  const home = basic(codexHome, "Codex's own folder");
  const temp = basic(commandTemp, "The commands' temporary folder");
  if (isWithin(codexHome, commandTemp) || isWithin(commandTemp, codexHome)) throw new Error("The commands' temporary folder is apart from Codex's own folder.");
  const featuresOff = chat ? [...FEATURES_OFF, ...CHAT_FEATURES_OFF] : [...FEATURES_OFF];
  const filesystem = { ":root": "deny", ":minimal": "read", ":tmpdir": "deny", ":slash_tmp": "deny", "~/.codex": "deny", [codexHome]: "deny" };
  const readsystem = { ...filesystem, ":workspace_roots": "read" };
  const profile = (name, description, networkOn, reads = false) => [
    `[permissions.${name}]`,
    `description = "${description}"`,
    `extends = "${reads ? ":read-only" : ":workspace"}"`,
    "",
    `[permissions.${name}.filesystem]`,
    '":root" = "deny"',
    '":minimal" = "read"',
    '":tmpdir" = "deny"',
    '":slash_tmp" = "deny"',
    '"~/.codex" = "deny"',
    `${home} = "deny"`,
    ...(reads ? ['":workspace_roots" = "read"'] : []),
    "",
    `[permissions.${name}.network]`,
    `enabled = ${networkOn ? "true" : "false"}`,
    "",
  ];
  const text = [
    "# Written by Conclavier each time it starts Codex, and compared with what",
    "# Codex reports. A change made here is replaced at the next start.",
    key ? `model_provider = "${KEY_PROVIDER}"` : 'forced_login_method = "chatgpt"',
    `approval_policy = "${APPROVAL_POLICY}"`,
    `approvals_reviewer = "${APPROVALS_REVIEWER}"`,
    `default_permissions = "${PROFILE}"`,
    'web_search = "disabled"',
    "allow_login_shell = false",
    "check_for_update_on_startup = false",
    "project_root_markers = []",
    "",
    "[history]",
    'persistence = "none"',
    "",
    "[analytics]",
    "enabled = false",
    "",
    "[windows]",
    'sandbox = "mxc"',
    "",
    "[shell_environment_policy]",
    'inherit = "core"',
    `set = { TEMP = ${temp}, TMP = ${temp} }`,
    ...(key ? ["ignore_default_excludes = false", `exclude = ${JSON.stringify(KEY_HIDDEN)}`] : []),
    "",
    ...(key ? [`[model_providers.${KEY_PROVIDER}]`, 'name = "OpenAI"', `base_url = "${KEY_ADDRESS}"`, `env_key = "${KEY_VARIABLE}"`, 'wire_api = "responses"', "requires_openai_auth = false", ""] : []),
    "[skills]",
    "include_instructions = false",
    "",
    "[skills.bundled]",
    "enabled = false",
    "",
    "[features]",
    ...featuresOff.map((name) => `${name} = false`),
    "",
    ...profile(PROFILE, network ? "Conclavier: a project's copy, the platform's program folders to read, with the network" : "Conclavier: the session's own folder, the platform's program folders to read, no network", network, looks),
    ...(projects ? profile(PROJECT_PROFILE, "Conclavier: a project's copy, the platform's program folders to read, with the network", true) : []),
    ...(projects ? profile(READ_PROFILE, "Conclavier: a project's copy to read only, no network", false, true) : []),
  ].join("\n");
  return Object.freeze({ text, codexHome, commandTemp, chat, network: network === true, projects: projects === true, looks: looks === true, key: key === true, featuresOff: Object.freeze(featuresOff), filesystem: Object.freeze(filesystem), readsystem: Object.freeze(readsystem) });
}

const quoted = (value) => JSON.stringify(value === undefined ? null : value);

// What config/read reports, against what was written. Returns what differs,
// in words; an empty list is a match. Keys are Codex's own (snake_case).
export function checkEffectiveConfig(answer, settings) {
  const config = answer?.config;
  if (config === null || typeof config !== "object") return ["Codex did not report its configuration."];
  const problems = [];
  const want = (label, actual, expected) => {
    if (actual !== expected) problems.push(`${label} is ${quoted(actual)}, not ${quoted(expected)}`);
  };
  // The legacy setting would override the profile: it must not be there at all.
  if (config.sandbox_mode !== undefined && config.sandbox_mode !== null) problems.push(`sandbox_mode is ${quoted(config.sandbox_mode)}; it must not be set, or the permission profile is not used`);
  want("windows.sandbox", config.windows?.sandbox, "mxc");
  want("default_permissions", config.default_permissions, PROFILE);
  want("approval_policy", config.approval_policy, APPROVAL_POLICY);
  if (settings.key === true) {
    // The key's provider and no other, at OpenAI's own address.
    want("model_provider", config.model_provider, KEY_PROVIDER);
    if (config.forced_login_method !== undefined && config.forced_login_method !== null) problems.push(`forced_login_method is ${quoted(config.forced_login_method)}, and this app did not write one`);
    const provider = config.model_providers?.[KEY_PROVIDER] ?? {};
    want(`model_providers.${KEY_PROVIDER}.base_url`, provider.base_url, KEY_ADDRESS);
    want(`model_providers.${KEY_PROVIDER}.env_key`, provider.env_key, KEY_VARIABLE);
    want(`model_providers.${KEY_PROVIDER}.requires_openai_auth`, provider.requires_openai_auth, false);
    if (provider.experimental_bearer_token) problems.push(`model_providers.${KEY_PROVIDER} holds a key of its own`);
    want("shell_environment_policy.ignore_default_excludes", config.shell_environment_policy?.ignore_default_excludes, false);
    for (const name of KEY_HIDDEN) if (!(config.shell_environment_policy?.exclude ?? []).includes(name)) problems.push(`the commands Codex runs could see ${name}`);
  } else want("forced_login_method", config.forced_login_method, "chatgpt");
  want("web_search", config.web_search, "disabled");
  if (settings.key !== true && config.model_provider !== undefined && config.model_provider !== null && config.model_provider !== MODEL_PROVIDER) problems.push(`model_provider is ${quoted(config.model_provider)}, not ${quoted(MODEL_PROVIDER)}`);
  want("shell_environment_policy.inherit", config.shell_environment_policy?.inherit, "core");
  want("shell_environment_policy.set.TEMP", config.shell_environment_policy?.set?.TEMP, settings.commandTemp);
  want("shell_environment_policy.set.TMP", config.shell_environment_policy?.set?.TMP, settings.commandTemp);
  const checkProfile = (name, networkOn, reads = false) => {
    const files = reads ? settings.readsystem : settings.filesystem;
    const profile = config.permissions?.[name];
    if (profile === null || typeof profile !== "object") {
      problems.push(`the permission profile ${name} is not in Codex's configuration`);
      return;
    }
    want(`permissions.${name}.extends`, profile.extends, reads ? ":read-only" : ":workspace");
    want(`permissions.${name}.network.enabled`, profile.network?.enabled, networkOn);
    for (const [path, access] of Object.entries(files)) want(`permissions.${name}.filesystem."${path}"`, profile.filesystem?.[path], access);
    // Nothing besides what was written may grant more.
    for (const [path, access] of Object.entries(profile.filesystem ?? {})) {
      if (path === "glob_scan_max_depth" || Object.hasOwn(files, path)) continue;
      problems.push(`permissions.${name}.filesystem has an entry this app did not write: "${path}" = ${quoted(access)}`);
    }
  };
  checkProfile(PROFILE, settings.network === true, settings.looks === true);
  if (settings.projects === true) {
    checkProfile(PROJECT_PROFILE, true);
    checkProfile(READ_PROFILE, false, true);
  } else for (const name of [PROJECT_PROFILE, READ_PROFILE]) if (config.permissions?.[name] !== undefined) problems.push(`the permission profile ${name} is there, and this app did not write it`);
  for (const name of settings.featuresOff ?? FEATURES_OFF) want(`features.${name}`, config.features?.[name], false);
  want("skills.bundled.enabled", config.skills?.bundled?.enabled, false);
  want("skills.include_instructions", config.skills?.include_instructions, false);
  const servers = config.mcp_servers;
  if (servers !== undefined && servers !== null && (typeof servers !== "object" || Object.keys(servers).length > 0)) problems.push(`MCP servers are configured: ${Object.keys(servers ?? {}).join(", ") || quoted(servers)}`);
  return problems;
}

// What windowsSandbox/readiness reports. With an explicit MXC, Codex (0.163.0)
// says ready without probing MXC itself; whether MXC holds on this computer is
// the diagnostic's to show, and a command that MXC cannot run fails.
export function checkReadiness(answer) {
  return answer?.status === "ready" ? [] : [`Codex reports its Windows sandbox as ${quoted(answer?.status)}, not "ready"`];
}

// What Codex says of a thread it started or took up again, against the
// session's folder. Returns what differs, in words.
export function checkThreadAnswer(answer, { workspace, network = false, reads = false, provider = MODEL_PROVIDER }) {
  const problems = [];
  if (answer === null || typeof answer !== "object") return ["Codex did not say what its thread runs with."];
  if (answer.modelProvider !== provider) problems.push(`the model provider is ${quoted(answer.modelProvider)}, not ${quoted(provider)}`);
  if (answer.approvalPolicy !== APPROVAL_POLICY) problems.push(`the approval policy is ${quoted(answer.approvalPolicy)}, not ${quoted(APPROVAL_POLICY)}`);
  if (answer.approvalsReviewer !== APPROVALS_REVIEWER) problems.push(`approvals go to ${quoted(answer.approvalsReviewer)}, not to the person`);
  if (!samePath(answer.cwd, workspace)) problems.push(`it works in ${quoted(answer.cwd)}, not in the session's folder`);
  const sandbox = answer.sandbox;
  // The legacy projection of the profile (protocol/src/permissions.rs,
  // to_legacy_sandbox_policy): the folder writable, nothing else, no network,
  // neither temporary folder.
  if (reads) {
    if (sandbox?.type !== "readOnly") problems.push(`its sandbox is ${quoted(sandbox?.type)}, not the folder to read only ("readOnly")`);
    else if (sandbox.networkAccess === true) problems.push("its sandbox allows the network");
  } else if (sandbox?.type !== "workspaceWrite") problems.push(`its sandbox is ${quoted(sandbox?.type)}, not the folder alone ("workspaceWrite")`);
  else {
    if (sandbox.networkAccess !== network) problems.push(network ? "its sandbox does not allow the network, which a project's thread has" : "its sandbox allows the network");
    if (sandbox.excludeTmpdirEnvVar !== true) problems.push("its sandbox lets commands write to their temporary folder");
    if (sandbox.excludeSlashTmp !== true) problems.push("its sandbox lets commands write to /tmp");
    for (const root of Array.isArray(sandbox.writableRoots) ? sandbox.writableRoots : ["(not a list)"]) {
      if (!isWithin(workspace, root)) problems.push(`its sandbox can write to ${quoted(root)}, outside the session's folder`);
    }
  }
  if (!Array.isArray(answer.instructionSources)) problems.push("it did not say which instruction files it loaded");
  else for (const source of answer.instructionSources) if (!isWithin(workspace, source)) problems.push(`it loaded instructions from ${quoted(source)}, outside the session's folder`);
  return problems;
}

// The version a user agent names: "originator/1.2.3 (...)".
export function versionOf(userAgent) {
  const match = /^[^/\s]+\/(\d+\.\d+\.\d+)(?=[\s(]|$)/.exec(String(userAgent ?? ""));
  return match ? match[1] : null;
}

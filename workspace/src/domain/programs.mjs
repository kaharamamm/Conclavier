// The program each AI needs on this computer (H8, D345), and its maker's own
// install page, for the Get ready card. The page of the app names the AI; the
// address is opened from here, in the person's own browser. The app installs
// nothing itself.

export const AI_PROGRAMS = Object.freeze({
  "claude-code": Object.freeze({ program: "Claude Code", page: "https://code.claude.com/docs/en/setup" }),
  // Only the version this app was checked with is started (codex/program.mjs).
  "codex-chat": Object.freeze({ program: "Codex", page: "https://developers.openai.com/codex/cli", reviewed: true }),
  antigravity: Object.freeze({ program: "Antigravity CLI", page: "https://antigravity.google/docs/getting-started" }),
});

// What the card says is needed: the program, the one version where only one
// is started, the line that installs that version, and whose site it is.
export function programNeeded(adapterId, version = null) {
  const known = Object.hasOwn(AI_PROGRAMS, adapterId) ? AI_PROGRAMS[adapterId] : null;
  if (!known) return null;
  return {
    program: known.program,
    version: known.reviewed ? version : null,
    installLine: known.reviewed && version ? `npm install -g @openai/codex@${version}` : null,
    host: new URL(known.page).host,
  };
}

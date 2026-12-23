// One command line as a person or an AI wrote it, for cmd.exe.
//
// Node and Codex start a program from a list of arguments, and write a
// quotation mark inside one as \" , as a C program reads it. cmd.exe does not
// read it so: `node -e "1 + 1"` arrived as `node -e \"1 + 1\"` and failed,
// and so did every path with a space (found 21 December 2026, D357). So the
// line carries no quotation mark: each is the variable below, which cmd puts
// back before it reads the line, as it does %TEMP%.

const SHELL = "C:\\Windows\\System32\\cmd.exe";
const QUOTE = "CONCLAVIER_QUOTE";

export function cmdLine(line, { shell = SHELL } = {}) {
  const text = String(line ?? "");
  const args = ["/d", "/s", "/c", text.replaceAll('"', `%${QUOTE}%`)];
  return { shell, args, command: [shell, ...args], env: text.includes('"') ? { [QUOTE]: '"' } : {} };
}

// Claude Code's replies are written in Markdown (H6, D224). This reads the
// part of it they use (headings, paragraphs, lists, quotes, code, tables, a
// rule; bold, italic, code and links inside a line) into plain blocks, and
// builds them as elements. Nothing is ever put on the page as markup, a link
// is shown and never followed, and a picture's Markdown is shown as its words.

// A fence at any depth, with anything after it: "c#", or a title (D362).
const FENCE = /^(\s*)(?:(`{3,})([^`]*)|(~{3,})(.*))$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBER = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

const cellsOf = (line) => {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells = [];
  let cell = "";
  for (let i = 0; i < row.length; i += 1) {
    if (row[i] === "\\" && row[i + 1] === "|") {
      cell += "|";
      i += 1;
    } else if (row[i] === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += row[i];
  }
  cells.push(cell.trim());
  return cells;
};

// The code of a fence that opens at line `i`, and the line after it. It ends
// at a fence of the same kind and as many marks or more; one that never
// closes keeps the rest. The lines lose the indentation the fence has.
function codeAt(lines, i, fence) {
  const [, indent, ticks, info, waves, named] = fence;
  const marks = ticks ?? waves;
  const closes = new RegExp(`^\\s*${marks[0]}{${marks.length},}\\s*$`);
  const body = [];
  let at = i + 1;
  while (at < lines.length && !closes.test(lines[at])) body.push(lines[at++].replace(new RegExp(`^\\s{0,${indent.length}}`), ""));
  return { block: { type: "code", lang: (info ?? named).trim().split(/\s+/)[0] || null, text: body.join("\n") }, next: at + 1 };
}

const isTableStart = (lines, i) => lines[i].includes("|") && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]) && lines[i + 1].includes("-");

// The blocks of a text: { type: "heading", level, text } | { type: "para", text }
// | { type: "code", lang, text } | { type: "list", ordered, start, items: [{ text, depth, more: [block] }] }
// | { type: "quote", blocks } | { type: "table", head: [text], align, rows: [[text]] } | { type: "rule" }.
export function blocksOf(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let para = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "para", text: para.join("\n") });
    para = [];
  };
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const code = codeAt(lines, i, fence);
      blocks.push(code.block);
      i = code.next;
      continue;
    }
    if (line.trim() === "") {
      flush();
      i += 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2] });
      i += 1;
      continue;
    }
    if (RULE.test(line) && para.length === 0) {
      flush();
      blocks.push({ type: "rule" });
      i += 1;
      continue;
    }
    if (isTableStart(lines, i)) {
      flush();
      const head = cellsOf(line);
      const align = cellsOf(lines[i + 1]).map((cell) => (cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : null));
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") rows.push(cellsOf(lines[i++]));
      blocks.push({ type: "table", head, align, rows });
      continue;
    }
    if (QUOTE.test(line)) {
      flush();
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) inner.push(QUOTE.exec(lines[i++])[1]);
      blocks.push({ type: "quote", blocks: blocksOf(inner.join("\n")) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const number = NUMBER.exec(line);
    if (bullet || number) {
      flush();
      const ordered = !bullet;
      const items = [];
      const depthOf = (text) => text.replace(/\t/g, "    ").length;
      const base = depthOf((bullet ?? number)[1]);
      // The item of line `i`; one that is itself the start of a fence holds that code.
      const add = (said, depth, mark = "") => {
        const opens = FENCE.exec(said);
        if (!opens) {
          items.push({ text: mark + said, depth });
          i += 1;
          return;
        }
        opens[1] = " ".repeat(lines[i].length - said.length);
        const code = codeAt(lines, i, opens);
        items.push({ text: mark.trimEnd(), depth, more: [code.block] });
        i = code.next;
      };
      while (i < lines.length) {
        const b = BULLET.exec(lines[i]);
        const n = NUMBER.exec(lines[i]);
        const one = ordered ? n : b;
        const last = items.at(-1);
        // Code set in under an item is the item's, an empty line before it or not.
        let at = i;
        while (at < lines.length && lines[at].trim() === "") at += 1;
        const inner = last && /^\s{2,}/.test(lines[at] ?? "") ? FENCE.exec(lines[at]) : null;
        if (inner) {
          const code = codeAt(lines, at, inner);
          (last.more ??= []).push(code.block);
          i = code.next;
        } else if (one && depthOf(one[1]) <= base + 1) {
          add(ordered ? n[3] : b[2], 0);
        } else if ((b || n) && depthOf((b ?? n)[1]) > base + 1 && items.length) {
          // A nested item reads as a line of its item, set in.
          add(b ? b[2] : n[3], 1, b ? "\u{2022} " : `${n[2]}. `);
        } else if (lines[i].trim() !== "" && /^\s{2,}/.test(lines[i]) && last) {
          if (last.more?.at(-1).type === "para") last.more.at(-1).text += `\n${lines[i].trim()}`;
          else if (last.more) last.more.push({ type: "para", text: lines[i].trim() });
          else last.text += `\n${lines[i].trim()}`;
          i += 1;
        } else break;
      }
      blocks.push({ type: "list", ordered, start: ordered ? Number(number[2]) : 1, items });
      continue;
    }
    para.push(line);
    i += 1;
  }
  flush();
  return blocks;
}

// The pieces of one line: { text } | { code } | { bold: [...] } | { italic: [...] } | { link: [...], href }.
export function inlineOf(text) {
  const out = [];
  let plain = "";
  const push = (piece) => {
    if (plain) out.push({ text: plain });
    plain = "";
    out.push(piece);
  };
  const s = String(text ?? "");
  for (let i = 0; i < s.length; ) {
    const rest = s.slice(i);
    if (s[i] === "\\" && /[\\`*_[\]()#|>!-]/.test(s[i + 1] ?? "")) {
      plain += s[i + 1];
      i += 2;
      continue;
    }
    if (s[i] === "`") {
      const ticks = /^`+/.exec(rest)[0];
      const end = s.indexOf(ticks, i + ticks.length);
      if (end > 0) {
        push({ code: s.slice(i + ticks.length, end).replace(/^ (.*) $/, "$1") });
        i = end + ticks.length;
        continue;
      }
    }
    const strong = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest);
    if (strong) {
      push({ bold: inlineOf(strong[2]) });
      i += strong[0].length;
      continue;
    }
    const em = /^(\*|_)(?=[^\s*_])([\s\S]*?[^\s*_\\])\1(?![*_\w])/.exec(rest);
    if (em && (s[i] === "*" || !/\w/.test(s[i - 1] ?? ""))) {
      push({ italic: inlineOf(em[2]) });
      i += em[0].length;
      continue;
    }
    const link = /^!?\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/.exec(rest);
    if (link) {
      push({ link: inlineOf(link[1] || link[2]), href: link[2] });
      i += link[0].length;
      continue;
    }
    plain += s[i];
    i += 1;
  }
  if (plain) out.push({ text: plain });
  return out;
}

// ---- as elements -------------------------------------------------------------------------------
function inlineNodes(h, pieces) {
  return pieces.map((piece) => {
    if (piece.code !== undefined) return h("code", { text: piece.code });
    if (piece.bold) return h("strong", {}, inlineNodes(h, piece.bold));
    if (piece.italic) return h("em", {}, inlineNodes(h, piece.italic));
    if (piece.link) return h("span", { class: "md-link", title: piece.href }, inlineNodes(h, piece.link));
    return piece.text;
  });
}

// A line with its single line breaks kept.
function lineNodes(h, text) {
  const parts = String(text).split("\n");
  return parts.flatMap((part, index) => [...inlineNodes(h, inlineOf(part)), index < parts.length - 1 ? h("br") : null]);
}

export function markdownNodes(h, text) {
  return blocksOf(text).map((block) => blockNode(h, block));
}

function blockNode(h, block) {
  switch (block.type) {
    case "heading":
      return h("p", { class: `md-h md-h${Math.min(block.level, 4)}` }, inlineNodes(h, inlineOf(block.text)));
    case "code":
      return h("pre", { class: "md-code" }, h("code", { text: block.text }));
    case "rule":
      return h("hr", { class: "md-rule" });
    case "quote":
      return h("blockquote", { class: "md-quote" }, block.blocks.map((inner) => blockNode(h, inner)));
    case "list": {
      // Items set in are items of the same list: with them, each numbered one says its number.
      const counted = block.ordered && block.items.some((item) => item.depth);
      let number = block.start - 1;
      return h(
        block.ordered ? "ol" : "ul",
        { class: "md-list", start: block.ordered && block.start !== 1 ? String(block.start) : null },
        block.items.map((item) => h("li", { class: item.depth ? "md-sub" : null, value: !item.depth && (number += 1) && counted ? number : null }, lineNodes(h, item.text), (item.more ?? []).map((more) => (more.type === "code" ? blockNode(h, more) : h("div", {}, lineNodes(h, more.text)))))),
      );
    }
    case "table": {
      const width = Math.max(block.head.length, ...block.rows.map((row) => row.length));
      const cell = (tag, text, index) => h(tag, { class: block.align[index] ? `md-${block.align[index]}` : null }, inlineNodes(h, inlineOf(text ?? "")));
      return h(
        "div",
        { class: "md-table" },
        h(
          "table",
          {},
          h("thead", {}, h("tr", {}, Array.from({ length: width }, (_, index) => cell("th", block.head[index], index)))),
          h("tbody", {}, block.rows.map((row) => h("tr", {}, Array.from({ length: width }, (_, index) => cell("td", row[index], index))))),
        ),
      );
    }
    default:
      return h("p", {}, lineNodes(h, block.text));
  }
}

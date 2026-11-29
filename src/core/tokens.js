import { KW_ALT } from "./constants.js";

export const LIST_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/;
export const STAMP_RE = /^\*\*(\d{1,2})[:：](\d{2})\*\*\s*/;
export const CHECKBOX_RE = /^\[([ xX/-])\]\s*/;
export const BLOCK_ID_RE = /^\^[\w-]+\s*$/;

export const KEYWORD_RE = new RegExp(`^(${KW_ALT})\\s+`);
export const SHORT_KW_RE = new RegExp(`^(${KW_ALT})`, "i");
export const MAIN_KW_RE_SRC = `TODOFORAI|TODO4AI|TODO2AI|TODOTOAI|${KW_ALT}`;
export const MAIN_KW_RE = new RegExp(`^(TODOFORAI|TODO4AI|TODO2AI|TODOTOAI|${KW_ALT})`, "i");
export const MAIN_KW_FULL_RE = new RegExp(`^(TODOFORAI|TODO4AI|TODO2AI|TODOTOAI|${KW_ALT})\\s+`);
export const MAIN_KW_SPACE_I_RE = new RegExp(`^(${MAIN_KW_RE_SRC})[ \\t]+`, "i");
export const TODOS_HEAD_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:\*\*)?todos(?:\*\*)?\s*(?:[:：]|$)/i;
export const TODOS_KID_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/;
export const TODOS_KW_RE = new RegExp(`^(?:${KW_ALT}|TODOFORAI|TODO4AI|TODO2AI|TODOTOAI)(?=\\s|$)`, "i");

export const PRIO_TAG_RE = /\[#([ABC])\](?!\s*[[(])/i;
export const PRIO_TAG_G_RE = /\[#([ABC])\](?!\s*[[(])/gi;
// eslint-disable-next-line no-control-regex
export const ATTACHED_PRIO_RE = /^([abcABC])(?=$|[\s:：]|[^\x00-\x7f])/;
// eslint-disable-next-line no-control-regex
export const FUZZY_PRIO_RE = /^(?:([aA])(?=$|[:：]|[^\x00-\x7f]|[ \t]+(?![ \tA-Za-z]))|([bBcC])(?=$|[\s:：]|[^\x00-\x7f]))/;
export const PRIO_LEAD_PART_RE = /^(?:\d{1,2}[:：]\d{2}(?:\s*[-–~～到至]\s*\d{1,2}[:：]\d{2})?|🤖)[ \t]+/;

export const GOAL_RE = /^🎯\s*(?:目标|Goal)\s*[:：]\s*(.*)$/iu;
export const isGoal = (s) => GOAL_RE.test(s);
export const isSubMark = (s) => /^🤖\s*(?:子代理|side chat)/.test(s);
export const isMarkText = (s) => /^(?:⏱|🔗|💬)/.test(s) || isSubMark(s) || isGoal(s);
export const indW = (l) => /^\s*/.exec(l)[0].replace(/\t/g, "    ").length;

export function inlineCodeRanges(line) {
  const ranges = [];
  const re = /(`+)([\s\S]*?)\1/g;
  let m;
  while ((m = re.exec(line))) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

export function inRanges(pos, end, ranges) {
  for (const [a, b] of ranges) if (pos < b && end > a) return true;
  return false;
}

export const stripInlineCode = (s) => String(s || "").replace(/(`+)[\s\S]*?\1/g, (m) => " ".repeat(m.length));

export const trimSlash = (s) => String(s || "").trim().replace(/^\/+|\/+$/g, "");
export const inJournalDir = (path, folder, format = "") => {
  if (folder) return path.startsWith(folder + "/");
  const depth = (String(format || "").match(/\//g) || []).length;
  return (String(path || "").match(/\//g) || []).length === depth;
};
export const joinFolder = (folder, name) => (folder ? `${folder}/${name}` : name);

export const splitLines = (text) => String(text ?? "").split(/\r?\n/);
export const stripCr = (line) => String(line ?? "").replace(/\r$/, "");
export function withLineCr(raw, fn) {
  const s = String(raw ?? "");
  const hasCr = s.endsWith("\r");
  const out = fn(hasCr ? s.slice(0, -1) : s);
  return hasCr && typeof out === "string" && !out.endsWith("\r") ? out + "\r" : out;
}

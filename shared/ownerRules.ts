/**
 * お客様が自分で足す「書き方の決まり」（2026-10-18 三上様「進めて」）。
 *   手直しの学習（shared/editLessons.ts）は、同じ直しが3回たまるまで決まりにならない。
 *   「うちはこう書く」が最初から分かっている方は、設定画面か公式LINE（「決まり：〜」）で自分で入れられるようにする。
 *   アカウントごとに持ち、生成の最後（手直しの決まりと同じ位置）で渡す。
 *
 * 決めごと
 *  - 1行1つ・最大 maxRules 件・1件 maxLen 字。超えた分は保存しない（長文の貼り付けを決まりにしない）
 *  - 事実（数字・実績・料金・効果）は決まりに入っていても、投稿に持ち込ませない（入力情報だけ）
 */
export const OWNER_RULES = {
  maxRules: 10,
  maxLen: 80,
} as const;

/** 保存文字列（1行1つ）→ 決まりの配列 */
export function parseOwnerRules(text: string | null | undefined): string[] {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((s) => s.replace(/^[\s　]*[-・•*]\s*/, "").trim())
    .filter((s) => s.length > 0 && Array.from(s).length <= OWNER_RULES.maxLen)
    .filter((s, i, a) => a.indexOf(s) === i)
    .slice(0, OWNER_RULES.maxRules);
}

export function serializeOwnerRules(rules: readonly string[]): string {
  return parseOwnerRules(rules.join("\n")).join("\n");
}

/** 「決まり：〜」「決まり 〜」「ルール：〜」→ 決まりの文。合わなければ undefined */
export function parseOwnerRuleMessage(text: string): string | undefined {
  // 「決まり」のあとに区切り（：か空白）が要る（「決まりごとが多い」のような普通の文を拾わない）
  const m = String(text ?? "").trim().match(/^(?:決まり|きまり|ルール)(?:[\s　]*[:：]|[\s　]+)[\s　]*([\s\S]+)$/);
  if (!m) return undefined;
  const body = m[1]!.trim();
  if (!body || Array.from(body).length > OWNER_RULES.maxLen * 3) return undefined;
  return body;
}

export function addOwnerRule(current: string | null | undefined, rule: string): { rules: string[]; added: boolean; reason?: string } {
  const rules = parseOwnerRules(current);
  const r = rule.trim();
  if (Array.from(r).length > OWNER_RULES.maxLen) return { rules, added: false, reason: `1つの決まりは${OWNER_RULES.maxLen}字までです。短く分けて送ってください。` };
  if (rules.includes(r)) return { rules, added: false, reason: "同じ決まりがすでにあります。" };
  if (rules.length >= OWNER_RULES.maxRules) return { rules, added: false, reason: `決まりは${OWNER_RULES.maxRules}件までです。設定画面で整理してから足してください。` };
  return { rules: [...rules, r], added: true };
}

export function removeOwnerRule(current: string | null | undefined, index: number): string[] {
  const rules = parseOwnerRules(current);
  return rules.filter((_, i) => i !== index);
}

/**
 * お客様の書き方の決まり（threadsAccounts.ownerRules）に、呼びかけの地域を市までにする決まりがあるか。
 *   「呼びかけは町名なしで」「Meta AIの質問は岐阜市まで」「呼びかけの地域は市だけ」→ true
 *   ふつうの投稿の決まり（「町名は入れない」だけ）では変えない（呼びかけの話だと分かるものだけ）。
 */
export function isCallAreaRule(r: string): boolean {
  return (
    /(呼びかけ|呼び掛け|meta|メタ|質問)/i.test(r) &&
    (/町名.{0,4}(入れない|いれない|いらない|要らない|不要|なし|無し|無く|なく|外|書かない|省)/.test(r) || /[市区町村](まで|だけ|のみ)/.test(r)));
}

/**
 * お客様の書き方の決まりに、地名そのものを書かない決まりがあるか（呼びかけの地域も使わない）。
 *   「地名（福山・芦田町・広島など）は書かない」「地元ではなく、全国の方に向けて書く」→ true
 *   「町名は入れない」「呼びかけは市まで」のような、地域を短くするだけの決まりでは変えない（callAreaCityOnlyByRules）。
 *   （2026-12-16 夜間整備 acc45：決まりがあるのに Meta AI の呼びかけが「福山市芦田町周辺で…」になっていた）
 */
export function isNoAreaRule(r: string): boolean {
  if (/地名.{0,24}(入れない|いれない|いらない|要らない|不要|なし|無し|書かない|使わない|出さない|載せない|控え)/.test(r)) return true;
  return /地元(では|じゃ)なく.{0,12}全国/.test(r);
}

export function callNoAreaByRules(rules: readonly string[] | null | undefined): boolean {
  return (rules ?? []).some(isNoAreaRule);
}

export function callAreaCityOnlyByRules(rules: readonly string[] | null | undefined): boolean {
  return (rules ?? []).some(isCallAreaRule);
}

/** 生成プロンプトの末尾に足す文。決まりが無ければ空。
 *  ★呼びかけ（@meta.ai）の地域の決まりはふつうの投稿の指示に入れない（町名を書かなくなるため・2026-10-22） */
export function buildOwnerRulesNote(rules: readonly string[]): string {
  const list = parseOwnerRules(rules.join("\n")).filter((r) => !isCallAreaRule(r));
  if (list.length === 0) return "";
  return [
    "",
    "",
    "【★このアカウントの方が決めた書き方（ここまでのすべての指示より優先・厳守）】",
    "この方は、自分の投稿の書き方を次のように決めています。毎回この決まりどおりに書いてください。",
    "上の「長さ」「改行の仕方」「絵文字」「問いかけ」の決まりと食い違うところは、この方の決まりに合わせてください。",
    ...list.map((r) => `- ${r}`),
    "事実（数字・実績・料金・効果）は入力情報だけ。決まりの文から事実を持ち込まない。",
  ].join("\n");
}

/**
 * 「すべての投稿に必ず💫を入れる」のような決まりから、毎回入れる絵文字を取り出す（2026-10-31 三上様
 *   「サロン名とかじゃなくて、すべての投稿に指定した絵文字をつけてくれとクライアントが言っている」）。
 *   決まりの文はAIへの指示なので、口調の整えで絵文字が消える回がある。指定の絵文字だけは機械で必ず残す。
 *   拾うのは「投稿」全体の話（すべて／全部／毎回／どの投稿）で、入れる・付けるの決まりだけ。
 *   「サロン名は『〇〇💫』と書く」のような名前の書き方は、すべての投稿の決まりとして扱わない。
 */
const OWNER_EMOJI_SRC =
  '(?:[\\u2600-\\u27BF\\u2728\\u2757\\u2049\\u203C\\u2B50\\u2B55]|\\uD83C[\\uDF00-\\uDFFF]|\\uD83D[\\uDC00-\\uDEFF]|\\uD83E[\\uDD00-\\uDFFF])\\uFE0F?(?:\\u200D(?:[\\u2600-\\u27BF]|\\uD83C[\\uDF00-\\uDFFF]|\\uD83D[\\uDC00-\\uDEFF]|\\uD83E[\\uDD00-\\uDFFF])\\uFE0F?)*';

export function requiredEmojisFromRules(rules: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  for (const r of rules ?? []) {
    const allPosts = /(すべて|全て|全部|毎回|どの|いつも|必ず).{0,6}投稿|投稿.{0,6}(すべて|全て|全部|毎回|いつも|必ず)/.test(r);
    const put = /(入れ|いれ|付け|つけ|添え|そえ|使)/.test(r);
    const neg = /(入れない|いれない|付けない|つけない|使わない|なし|無し|禁止)/.test(r);
    if (!allPosts || !put || neg) continue;
    for (const e of r.match(new RegExp(OWNER_EMOJI_SRC, 'g')) ?? []) if (!out.includes(e)) out.push(e);
  }
  return out;
}

/** 指定の絵文字が本文に無ければ、1行目の終わりに足す（「。」で終わる行は句点を絵文字に置き換える）。あれば触らない */
export function ensureRequiredEmojis(text: string, emojis: readonly string[]): string {
  const src = String(text ?? '');
  if (!src.trim() || emojis.length === 0) return src;
  const missing = emojis.filter((e) => !src.includes(e.replace(/️/g, '')));
  if (missing.length === 0) return src;
  const add = missing.join('');
  const lines = src.split('\n');
  const i = lines.findIndex((l) => l.trim().length > 0);
  const line = lines[i]!.replace(/[\s　]+$/, '');
  lines[i] = /。$/.test(line) ? line.slice(0, -1) + add : line + add;
  return lines.join('\n');
}

/** 決まりの保存文字列（threadsAccounts.ownerRules）から、本文に指定の絵文字を入れた形を返す */
export function applyOwnerRequiredEmojis(text: string, ownerRules: string | null | undefined): string {
  return ensureRequiredEmojis(text, requiredEmojisFromRules(parseOwnerRules(ownerRules)));
}

// ── 決まりを機械で確かめる（2026-12-20 三上様「岩根さんの件は何回もクレームをもらっている。決まりを守るように仕組み化して」）
//   これまで決まりは生成の指示に入れるだけで、守ったかを確かめていなかった（acc25 は直近30日で105本中15本が決まり破り）。
//   言葉で確かめられる形の決まりだけを読み取り、破った下書きは出さない（読み取れない決まりは今までどおり指示だけ）。

export interface OwnerRuleChecks {
  /** 使わない言葉（「X」という言い方は使わない／Xの話題は書かない） */
  banned: string[];
  /** 1投稿に1つまで・続けて使わない言葉のまとまり */
  limitGroups: Array<{ words: string[]; noConsecutive: boolean }>;
}

const quotesOf = (s: string): string[] => Array.from(s.matchAll(/「([^」]{1,30})」/g)).map((m) => m[1].trim()).filter(Boolean);
/** 「寄り添う」→「寄り添」のように、語尾が変わっても当たるよう、ひらがなの送りを外した形（2字以上残るときだけ） */
function stemOf(w: string): string {
  const s = w.replace(/[うくぐすつぬぶむるいけげせてねべめれ]$/, "");
  return Array.from(s).length >= 2 ? s : w;
}

export function ownerRuleChecks(rules: readonly string[] | null | undefined): OwnerRuleChecks {
  const out: OwnerRuleChecks = { banned: [], limitGroups: [] };
  for (const raw of rules ?? []) {
    const r = String(raw).trim();
    // 「A」「B」は毎回入れない。使うのは1投稿に1つまで（、続けて使わない）
    if (/^(「[^」]+」\s*)+は/.test(r) && /1投稿に1つまで|1回まで/.test(r)) {
      out.limitGroups.push({ words: quotesOf(r.split(/は/)[0]).map(stemOf), noConsecutive: /続けて使わない|続けない/.test(r) });
      continue;
    }
    // 「X」という言い方は使わない／「X」とは書かない／「X」は使わない
    const q = r.match(/^((?:「[^」]+」\s*)+)(?:という(?:言い方|言葉)は?|とは|は)\s*(使わない|書かない|入れない)/);
    if (q) { out.banned.push(...quotesOf(q[1])); continue; }
    // Xの話（題）は書かない（括弧の補足は外す）
    const t = r.match(/^([^（）「」。]{2,24}?)(?:（[^）]*）)?の話題?は書かない/);
    if (t) {
      for (const piece of t[1].split(/や|・|、/)) {
        const w = piece.replace(/(向けの着物|向け|の着物)$/, "").trim();
        if (Array.from(w).length >= 2) out.banned.push(w);
      }
    }
  }
  out.banned = Array.from(new Set(out.banned));
  return out;
}

/**
 * 決まりを破っていれば、その中身（作り直しの指示にそのまま使える文）を返す。守っていれば null。
 * previousText：直前の投稿（「続けて使わない」を確かめる）
 */
export function ownerRuleViolation(text: string, checks: OwnerRuleChecks, previousText: string = ""): string | null {
  const t = String(text ?? "");
  const hit = checks.banned.find((w) => t.includes(w));
  if (hit) return `「${hit}」はお客様の決まりで使わない言葉。言い換えも含めて、この話題には触れない。`;
  for (const g of checks.limitGroups) {
    const used = g.words.filter((w) => t.includes(w));
    if (used.length > 1) return `「${used.join("」「")}」を1つの投稿に2つ以上入れている。お客様の決まりで、${g.words.map((w) => `「${w}」`).join("")}は1投稿に1つまで。1つに絞るか、入れない。`;
    if (g.noConsecutive && used.length > 0 && g.words.some((w) => String(previousText ?? "").includes(w))) {
      return `直前の投稿にも${g.words.map((w) => `「${w}」`).join("")}のどれかが入っている。お客様の決まりで続けて使わない。今回はどれも入れずに書く。`;
    }
  }
  return null;
}

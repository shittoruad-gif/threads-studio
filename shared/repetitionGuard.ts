/**
 * 「同じ投稿ばかり」に見える原因の見張り（2026-10-05 三上様「同じ投稿ばかりになっていたりするので、きちんと改善して」）。
 *
 * 10/5 実測（直近14日・自動の投稿）：
 *  - 文字の重なり（4文字のかたまり）で見ると、似た組はどのアカウントも0。文面の使い回しは少ない。
 *  - 一方で「同じ言葉・同じ書き出し・同じ文」が繰り返されていた：
 *      書き出し「ハイサイ♪はいさい整骨院の比嘉です(^^)」が55本中15本／「ダイエットコーチとして10年。」が5本／
 *      「金沢市」95%・「プレステージ」97%・「岐阜市」91%・1行目が地名・店名から始まる投稿が続く。
 *  - 既存の重複検査（findRepeatedPhrase）は店名・地名・実績の数字を外してから比べるため、
 *    それらを含む文が丸ごと繰り返されても通っていた。
 * ここでは「書き出し」「同じ文」「1行目の地名・店名」を、外さずにそのまま比べる。
 */

import { REPETITION_RULES as R, GENERIC_TOPIC_WORDS } from './repetitionRules';
import { measureSameness } from './sameness';

/** 行末の絵文字・空白（「がんばるあなたへ💫」の 💫） */
const TRAILING_DECOR_RE = new RegExp('[\\p{Extended_Pictographic}\\uFE0F\\u200D\\s　]+$', 'u');

const norm = (s: string) => String(s || '').replace(/[\s　]/g, '');

/** 1行目（空行を除く最初の行）の頭12文字 */
export function openingKey(text: string): string {
  const first = String(text || '').split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  return norm(first).slice(0, R.opening.chars);
}

/**
 * ご本人が自分で書いた文（手直しした投稿・文体のお手本）に入っている書き出し・文は、ご本人の好みなので止めない。
 * ★10/5 比嘉様：「ハイサイ♪はいさい整骨院の比嘉です(^^)」は、ご本人が手直しで書き足していた（直した76本中16本）。
 */
export function ownerKeys(ownerTexts: readonly string[]): { openings: Set<string>; sentences: Set<string>; callout: boolean } {
  const openings = new Set<string>();
  const sentences = new Set<string>();
  let callout = false;
  for (const t of ownerTexts) {
    if (calloutInFirstLine(t)) callout = true;
    const k = openingKey(t);
    if (k) openings.add(k);
    for (const s of sentencesOf(t, R.sentence.minLen)) sentences.add(s);
  }
  return { openings, sentences, callout };
}

/**
 * R5 呼びかけの書き出し：1行目が「〜へ。」「〜へ」で終わる（「…と悩む経営者さんへ。」「…と感じる方へ。」）。
 * ★2026-11-15 夜間整備：acc42 の 11/16 分4本が、4本とも呼びかけで始まっていた
 *   （「自分に自信がない」と悩む経営者さんへ。／…と感じる方へ。／自分に自信がない経営者さんへ。／「人脈がない」と悩むあなたへ。）。
 *   頭12文字は違うので R2（同じ書き出し）には掛からず、並べて読むと同じ投稿に見える。
 */
export function calloutInFirstLine(text: string): boolean {
  const first = String(text || '').split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  return /へ[。．.！!]?$/.test(first.replace(TRAILING_DECOR_RE, ''));
}

/** 直近3本のうち2本以上が呼びかけで始まっているか（＝今回は呼びかけで始めない）。ご本人が呼びかけで書く方は止めない */
export function calloutOpeningStreak(recent: readonly string[], owner?: { callout?: boolean }): boolean {
  if (owner?.callout) return false;
  return recent.slice(0, R.calloutFirstLine.window).filter((r) => calloutInFirstLine(r)).length >= R.calloutFirstLine.min;
}

/** 書き出しが、直近 window 本のうち min 本以上と同じか */
export function repeatedOpening(text: string, recent: readonly string[], opts: { window?: number; min?: number; owner?: { openings: Set<string> } } = {}): string | null {
  const key = openingKey(text);
  if (Array.from(key).length < 6) return null;
  if (opts.owner?.openings.has(key)) return null;
  const n = recent.slice(0, opts.window ?? R.opening.window).filter((r) => openingKey(r) === key).length;
  return n >= (opts.min ?? R.opening.min) ? key : null;
}

function sentencesOf(text: string, minLen: number): string[] {
  return Array.from(new Set(String(text || '').split(/(?<=[。！？!?\n])/).map(norm).filter((s) => Array.from(s).length >= minLen)));
}

/** この下書きの文のうち、直近 window 本のうち min 本以上にまったく同じ文があるもの */
export function repeatedSentences(text: string, recent: readonly string[], opts: { window?: number; min?: number; minLen?: number; owner?: { sentences: Set<string> } } = {}): string[] {
  const minLen = opts.minLen ?? R.sentence.minLen;
  const pool = recent.slice(0, opts.window ?? R.sentence.window).map((r) => new Set(sentencesOf(r, minLen)));
  return sentencesOf(text, minLen)
    .filter((s) => !opts.owner?.sentences.has(s))
    .filter((s) => pool.filter((p) => p.has(s)).length >= (opts.min ?? R.sentence.min));
}

const NON_LETTERS_RE = new RegExp('[^\\p{L}\\p{N}]', 'gu');
const LEADING_DECOR_RE = new RegExp('^[^\\p{L}\\p{N}「『【#📍]+', 'u');
const lettersOnly = (s: string) => String(s || '').replace(NON_LETTERS_RE, '');

/** 最初の1文（本文の頭から、最初の「。！？」か改行まで） */
function firstSentence(text: string): string {
  return String(text || '').split(/(?<=[。！？!?\n])/).find((s) => lettersOnly(s).length > 0) ?? '';
}

/**
 * 同じ日の投稿と、最初の1文が一字一句同じか（2026-12-30 夜間整備）。同じならその文を返す。
 * きっかけ：acc45 #9951・#9953 が「これまでに相談件数300名を超える更年期世代の女性たちとお話ししてきました。」で、
 *   同じ日に2本続けて始まっていた（45日の自動の投稿2,638本で8組・うち7組が acc45）。
 *   R2・R3 は「直近6本に2本以上」で数えるため、同じ日の2本目は通っていた。
 * 記号・空白・絵文字の違いは同じとみなす。短い問いかけやあいさつは見ない。ご本人の文は止めない。
 */
export function sameDayOpening(text: string, today: readonly string[], owner?: { openings: Set<string> }): string | null {
  const first = firstSentence(text);
  const key = lettersOnly(first);
  if (Array.from(key).length < 12 || owner?.openings.has(openingKey(text))) return null;
  return today.some((t) => lettersOnly(firstSentence(t)) === key) ? first.trim() : null;
}

/**
 * 最初の1文を外す（枠を消さない最後の回用）。残りが keepAtLeast 字未満・前の文を受ける言葉で始まるときは null（＝外さずに出す）。
 */
export function dropFirstSentence(text: string): string | null {
  const first = firstSentence(text);
  if (!first) return null;
  const src = String(text);
  const rest = src.slice(src.indexOf(first) + first.length).replace(LEADING_DECOR_RE, '').trim();
  if (Array.from(norm(rest)).length < R.sentence.keepAtLeast) return null;
  if (/^(そ[のれんうこ]|こ[のれんうこ]|だから|ですから|でも|しかし|ただ|なので|また|さらに|すると|けれど|とはいえ|中でも)/.test(rest)) return null;
  return rest;
}

/** 1行目に地名・店名などの「この店を指す言葉」が入っているか */
export function identityInFirstLine(text: string, tokens: readonly string[]): boolean {
  const first = norm(String(text || '').split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? '');
  return tokens.some((t) => t && Array.from(norm(t)).length >= 2 && first.includes(norm(t)));
}

/** 直近3本のうち2本以上が、1行目に地名・店名を入れて始まっているか（＝今回は1行目に入れない） */
export function identityOpeningStreak(recent: readonly string[], tokens: readonly string[]): boolean {
  return recent.slice(0, R.identityFirstLine.window).filter((r) => identityInFirstLine(r, tokens)).length >= R.identityFirstLine.min;
}

/**
 * 見張り M3（直近14日で同じ文3本以上）の手前で止める（2026-10-19 夜間整備）。
 * R3 は直近6本しか見ないため、数日おきの「倉敷市で13年。」「プレステージは創業40年。」が14日で3〜4本になっていた。
 * 14日で（M3 − 1）本使った文を、指示で避け・作り直し・最後は R3 と同じく外して出す。R3・M3 の数字は変えない。
 * ご本人の文と、続きの印（[[THREAD_BREAK]]）・かぎかっこの切れ端（「」とよく聞かれます。」）は数えない。
 */
function twiceIn14Days(older: readonly string[], owner?: { sentences: Set<string> }): Map<string, number> {
  const oc = new Map<string, number>();
  for (const r of older) for (const s of sentencesOf(r, R.sentence.minLen)) {
    if (owner?.sentences.has(s) || s.includes('[[') || /^[」』）)]/.test(s)) continue;
    oc.set(s, (oc.get(s) ?? 0) + 1);
  }
  for (const [s, n] of Array.from(oc.entries())) if (n < R.monitor.sameSentence - 1) oc.delete(s);
  return oc;
}

/** この下書きの文のうち、直近14日ですでに2本使っている文 */
export function sentencesUsedTwiceIn14Days(text: string, older: readonly string[], owner?: { sentences: Set<string> }): string[] {
  const used = twiceIn14Days(older, owner);
  return sentencesOf(text, R.sentence.minLen).filter((s) => used.has(s));
}

/** 書き出し・同じ文・1行目の地名をまとめて、生成の指示に足す文 */
export function buildRepetitionNote(recent: readonly string[], tokens: readonly string[], owner?: { openings: Set<string>; sentences: Set<string>; callout?: boolean }, older: readonly string[] = []): string {
  const lines: string[] = [];
  const opens = Array.from(new Set(recent.slice(0, R.opening.window)
    .filter((r) => !owner?.openings.has(openingKey(r)))
    .map((r) => {
      const first = String(r || '').split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? '';
      return first.slice(0, 20);
    }).filter((s) => Array.from(s).length >= 6)));
  if (opens.length > 0) lines.push(`- 直近の投稿の書き出し（${opens.map((o) => `「${o}…」`).join('')}）と同じ・似た書き出しにしない。あいさつや自己紹介の決まり文句から毎回始めない。`);
  // 直近6本のうち2本以上で使われている同じ文
  const counts = new Map<string, number>();
  for (const r of recent.slice(0, R.sentence.window)) for (const s of sentencesOf(r, R.sentence.minLen)) counts.set(s, (counts.get(s) ?? 0) + 1);
  const rep = Array.from(counts.entries()).filter(([s, n]) => n >= R.sentence.min && !owner?.sentences.has(s)).map(([s]) => s).slice(0, 4);
  if (rep.length > 0) lines.push(`- 次の文は直近で何度も使っているので、今回は使わない（言い換えて同じことを言うのも避ける）：${rep.map((s) => `「${s.slice(0, 30)}」`).join('')}`);
  const twice = Array.from(twiceIn14Days(older, owner).entries())
    .filter(([s]) => !rep.includes(s))
    .sort((a, b) => b[1] - a[1]).map(([s]) => s).slice(0, 5);
  if (twice.length > 0) lines.push(`- 次の文はこの2週間ですでに2回以上使っている。今回は同じ形の文で書かない（伝えるなら別の言い方・別の場所で）：${twice.map((s) => `「${s.slice(0, 30)}」`).join('')}`);
  if (identityOpeningStreak(recent, tokens)) lines.push('- 直近の投稿が続けて地名・店名から始まっている。今回は1行目に地名・店名を入れない（入れるなら2行目以降に1回だけ）。');
  if (calloutOpeningStreak(recent, owner)) lines.push('- 直近の投稿が続けて「〜へ。」の呼びかけで始まっている。今回は1行目を呼びかけにしない（場面・出来事・気づき・問いかけなど別の入り方にする）。');
  return lines.length > 0 ? `\n\n【同じ投稿に見せない（厳守）】\n${lines.join('\n')}` : '';
}

/**
 * R3 の最後の作り直し：繰り返している文を外す。外すと keepAtLeast 字未満になるなら null（＝外さずに出す）。
 */
export function removeRepeatedSentences(text: string, repeated: readonly string[]): string | null {
  if (repeated.length === 0) return text;
  const set = new Set(repeated);
  const out = String(text || '').split(/\n{2,}/)
    .map((p) => p.split(/(?<=[。！？!?\n])/).filter((s) => !set.has(norm(s))).join('').trim())
    .filter(Boolean).join('\n\n').trim();
  return Array.from(norm(out)).length >= R.sentence.keepAtLeast ? out : null;
}

export interface RepetitionMetrics {
  posts: number;
  /** 直近の投稿の topicShare 以上に出ている言葉（毎回出てよい言葉を除く） */
  topicWords: Array<{ word: string; share: number }>;
  /** 同じ書き出しが sameOpening 本以上 */
  sameOpenings: Array<{ opening: string; count: number }>;
  /** 同じ文が sameSentence 本以上 */
  sameSentences: Array<{ sentence: string; count: number }>;
  /** M4：ほかの投稿のどれかと似ている投稿の割合（0〜1・ご本人の文も数える） */
  similarShare: number;
  similarFlagged: boolean;
  flagged: boolean;
}

/**
 * 週次の見張り（M1〜M3）。posts は新しい順でなくてよい。protect は毎回出てよい言葉（店名・地名・業種・対象のお客様）。
 */
export function measureRepetition(posts: readonly string[], protect: readonly (string | null | undefined)[], ownerTexts: readonly string[] = []): RepetitionMetrics {
  const M = R.monitor;
  const owner = ownerKeys(ownerTexts);
  const docs = posts.map((p) => String(p || '')).filter((p) => norm(p).length >= 10);
  const empty: RepetitionMetrics = { posts: docs.length, topicWords: [], sameOpenings: [], sameSentences: [], similarShare: 0, similarFlagged: false, flagged: false };
  if (docs.length < M.minPosts) return empty;
  const prot = protect.map((p) => norm(String(p || ''))).filter((p) => p.length >= 2);
  const isProtected = (w: string) => prot.some((p) => p.includes(w) || w.includes(p))
    || GENERIC_TOPIC_WORDS.some((g) => g === w || (g.length >= 2 && w.length <= g.length + 1 && w.includes(g)));
  // M1：漢字・カタカナの2〜8文字の言葉
  const df = new Map<string, number>();
  for (const d of docs) for (const w of Array.from(new Set(norm(d).match(/[一-龥々ァ-ヴー]{2,8}/g) ?? []))) df.set(w, (df.get(w) ?? 0) + 1);
  const topicWords = Array.from(df.entries())
    .filter(([w, n]) => !isProtected(w) && n / docs.length >= M.topicShare)
    .sort((a, b) => b[1] - a[1])
    .filter(([w], i, arr) => !arr.slice(0, i).some(([o]) => o.includes(w) || w.includes(o)))
    .slice(0, 6).map(([word, n]) => ({ word, share: +(n / docs.length).toFixed(2) }));
  // M2
  const oc = new Map<string, number>();
  for (const d of docs) { const k = openingKey(d); if (Array.from(k).length >= 6 && !owner.openings.has(k)) oc.set(k, (oc.get(k) ?? 0) + 1); }
  const sameOpenings = Array.from(oc.entries()).filter(([, n]) => n >= M.sameOpening).sort((a, b) => b[1] - a[1]).map(([opening, count]) => ({ opening, count }));
  // M3
  const sc = new Map<string, number>();
  for (const d of docs) for (const s of sentencesOf(d, R.sentence.minLen)) if (!owner.sentences.has(s)) sc.set(s, (sc.get(s) ?? 0) + 1);
  const sameSentences = Array.from(sc.entries()).filter(([, n]) => n >= M.sameSentence).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([sentence, count]) => ({ sentence, count }));
  // M4：形が似た投稿の割合（shared/sameness.ts）
  const same = measureSameness(docs);
  return { posts: docs.length, topicWords, sameOpenings, sameSentences, similarShare: same.similarShare, similarFlagged: same.flagged, flagged: topicWords.length > 0 || sameOpenings.length > 0 || sameSentences.length > 0 || same.flagged };
}

/**
 * 文末のととのえ（2026-12-24 三上様「投稿している文章の日本語が不自然すぎる」）。
 *
 * その日の公開分を読むと、不自然さは3つの型に集まっていた。
 *  1) です・ます調の投稿に、動詞・形容詞の言い切り（「〜が緩む。」「〜を行う。」）が混ざる
 *  2) 質問の文が「〜ですか。」「〜ましたか」で終わり「？」が無い
 *  3) 「〜です」「〜ます」で終わる行に句点が無い
 * 2) 3) は機械で直す。1) は見つけて作り直す（名詞で終わる体言止めは対象にしない）。
 */
import { addQuestionMarks } from './localTalk';

const POLITE_END = /(です|ます|ました|でした|ません|ください|ましょう|でしょう|なさい)(よね|かね|ね|よ|か)?$/;
const POLITE_NO_PUNCT = /(です|ます|ました|でした|ません|ください|ましょう)$/;
/** 動詞・形容詞・断定の言い切り（名詞で終わる体言止めには当たらない形だけ） */
const PLAIN_END = new RegExp(
  '(?:' + [
    '[ぁ-ん一-龠]る', 'ない', 'たい', 'やすい', 'にくい', 'ほしい', '多い', '良い', 'よい', 'いい', 'つらい', '大きい', '重い',
    'である', '(?<!から|あい|ま|た|む|は)だ', 'だった', '[っいん]た', '[ぁ-ん]した', '[一-龠]した',
    '[一-龠][むすぶぐつう]', '行く', '続く', '動く', '働く', '開く', '届く', '歩く', '聞く', '書く', '引く', '置く',
  ].join('|') + ')$',
);
const LIST_HEAD = /^[・\-●■◆▼①-⑳0-9０-９#＃]/;
const TAIL_DECOR = /(?:[\s　♪〜ー…！!]|[☀-➿]|\uD83C[\uDF00-\uDFFF]|\uD83D[\uDC00-\uDEFF]|\uD83E[\uDD00-\uDFFF]|️)+$/;

/** 「？」と句点を補う（意味は変えない） */
export function finishPunctuation(text: string): string {
  const withQ = addQuestionMarks(String(text ?? ''));
  return withQ
    .split('\n')
    .map((line) => {
      const t = line.replace(/\s+$/, '');
      if (!t || LIST_HEAD.test(t.trim()) || /^「/.test(t.trim())) return line;
      return POLITE_NO_PUNCT.test(t) ? `${t}。` : line;
    })
    .join('\n');
}

/** 言い切り（常体）で終わる文を返す。かぎかっこの引用・箇条書きは見ない。 */
export function findPlainEndings(text: string, opts: { skipFirstLine?: boolean } = {}): string[] {
  const out: string[] = [];
  const lines = String(text ?? '').split('\n');
  // 1行目は、悩みの場面をそのまま描く言い切り（「朝、腰が固まって起き上がれない。」）を認める
  const firstIdx = lines.findIndex((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    if (opts.skipFirstLine && i === firstIdx) continue;
    const line = lines[i].trim();
    if (!line || LIST_HEAD.test(line) || /^「/.test(line)) continue;
    for (const s0 of line.split(/(?<=[。！？!?])/)) {
      const s = s0.trim();
      if (!s || /[？?]$/.test(s)) continue;
      const core = s.replace(/[。！!]+$/, '').replace(TAIL_DECOR, '').replace(/」$/, '');
      if (!core || POLITE_END.test(core)) continue;
      if (PLAIN_END.test(core)) out.push(s);
    }
  }
  return out;
}

/** お手本そのものが言い切りで書かれているお客様は対象にしない */
export function samplesArePlain(styleSamples: string | null | undefined): boolean {
  return findPlainEndings(String(styleSamples || '')).length >= 2;
}

export function plainEndingRetryHint(found: string[]): string {
  return `- 「${found[0].slice(0, 30)}」のように、動詞や形容詞の言い切り（〜する。〜なる。〜している。）で終わる文がある。文末は「です・ます」にそろえる（名詞で終わる体言止めは使ってよい）。`;
}

/**
 * 言い切りの文末だけを「です・ます」に直してもらう指示（2026-12-25）。
 * ★作り直しだけでは残った：12/25 朝の56本のうち10本に言い切りが残っていた。ほかの検査で作り直しの回数を使い切ると、
 *   最後の1回は止めずに出す決まりのため。作り直さず、その文の文末だけを直す。
 */
export function plainEndingRepairPrompt(found: string[]): string {
  return [
    '次の文の文末だけを、ていねいな「です・ます」の形に直してください。',
    '- 文末以外の言葉・順番・意味は一切変えない。言葉を足さない。',
    '- 動詞は活用を変えて「ます」を付ける（例：ある。→あります。／緩む→緩みます／行う。→行います。／している。→しています。／いただいた。→いただきました。）。「あるです」「行うます」のように、元の形に「です」「ます」を足すだけの直し方はしない。',
    '- 「〜だ。」は「〜です。」、「〜ない。」は「〜ません。」、形容詞（〜やすい。〜多い。）は「〜やすいです。」のように直す。',
    '- 1行に1文、同じ順番で、直した文だけを返す。番号・説明・かぎかっこは書かない。',
    '',
    ...found,
  ].join('\n');
}

const commonPrefix = (a: string, b: string): number => {
  const x = Array.from(a), y = Array.from(b);
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return i;
};

/**
 * 直してもらった文を元の文と入れ替える。文末以外が変わっている・言い切りが残っている・数が合わないときは null（使わない）。
 */
export function applyPlainEndingRepair(text: string, found: string[], reply: string): string | null {
  const lines = String(reply ?? '').split('\n').map((l) => l.trim().replace(/^(?:[0-9０-９]+[.．)）]|[・\-])\s*/, '').replace(/^「(.*)」$/, '$1')).filter(Boolean);
  if (found.length === 0 || lines.length !== found.length) return null;
  let out = String(text ?? '');
  for (let i = 0; i < found.length; i++) {
    const src = found[i];
    const srcCore = src.replace(/[。！!]+$/, '');
    const tail = src.slice(srcCore.length);
    let fixed = lines[i].replace(/[。！!]+$/, '');
    const n = Array.from(srcCore).length;
    const m = Array.from(fixed).length;
    // 文末だけの直し：頭から同じ並びが続き、長さもほぼ同じ
    if (commonPrefix(srcCore, fixed) < Math.max(2, n - 4) || m < n - 2 || m > n + 8) return null;
    fixed = `${fixed}${tail || '。'}`;
    // 「あるです」「行うます」のように、言い切りの形に足しただけの直しは使わない
    if (/[るうくぐすつぬぶむ](?:です|ます)[。！!]*$/.test(fixed)) return null;
    if (findPlainEndings(fixed).length > 0 || !out.includes(src)) return null;
    out = out.replace(src, fixed);
  }
  return out;
}

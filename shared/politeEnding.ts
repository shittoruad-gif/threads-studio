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

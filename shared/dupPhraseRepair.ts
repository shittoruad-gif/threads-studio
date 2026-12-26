/**
 * 「直近の投稿と同じ言い回し」が1か所あるだけの下書きを、作り直さずにその1文だけ言い換える（2026-12-03 三上様「残っている課題も全部直して」）。
 *
 * きっかけ（12/3 実測・お客様のアカウントの直近7日）：作り直しの理由のうち「同じ言い回し」が205回、
 *   そのうち82回は3回目でも落ちて保証パス（登録の材料だけで書き直す回）に回っていた。おかしい文は保証パスに集まる。
 *   落ちた言い回しは「質問だけでもお気軽にDMください」「いつでもご相談ください」「よくいただくご質問です」のような
 *   締め・つなぎの1文が多く、下書きの中身は別の話だった。1文のために全体を捨て、3回とも同じ締めに戻っていた。
 * ここでは、その1文だけを同じ意味の別の言い方に直す。直したあとも重なっていれば、今までどおり作り直す（検査は緩めない）。
 */

const norm = (s: string) => String(s || "")
  .replace(/[\s　]/g, "")
  .replace(/[、。！？!?・「」『』（）()…‥~〜\-—:：;；'"”“]/g, "")
  .replace(/[\uD800-\uDFFF]/g, "")
  .replace(/[←-⇿☀-➿️⬀-⯿]/g, "");

/** 本文を文に分ける（区切りの記号・改行は文の側に残す） */
export function splitSentences(text: string): string[] {
  return String(text ?? "").split(/(?<=[。！!？?\n])/).filter((s) => s.length > 0);
}

function longestCommonRun(a: string, b: string): number {
  const A = Array.from(a), B = Array.from(b);
  let best = 0;
  let prev = new Array(B.length + 1).fill(0);
  for (let i = 1; i <= A.length; i++) {
    const cur = new Array(B.length + 1).fill(0);
    for (let j = 1; j <= B.length; j++) {
      if (A[i - 1] === B[j - 1]) { cur[j] = prev[j - 1] + 1; if (cur[j] > best) best = cur[j]; }
    }
    prev = cur;
  }
  return best;
}

/**
 * 同じ言い回し dup をいちばん多く含む1文を返す（その文が dup の6字以上・dup の半分以上を含むときだけ）。
 * dup が2つの文にまたがるとき（「…です質問だけでもお気軽にDMください」）は、多く含むほうの文。
 */
export function findDupSentence(text: string, dup: string): string | null {
  const d = norm(dup);
  if (Array.from(d).length < 6) return null;
  let best: string | null = null, bestRun = 0;
  for (const s of splitSentences(text)) {
    const run = longestCommonRun(norm(s), d);
    if (run > bestRun) { bestRun = run; best = s; }
  }
  if (!best || bestRun < 6 || bestRun * 2 < Array.from(d).length) return null;
  // ★文の途中で改行した行（「〜帯の方と／一緒に〜」の1行目）は1文ではないので言い換えない（2026-12-05 夜間整備）。
  //   行だけを渡すと前後とつながらない言い方になり、「該当するランク帯の方と」で始まる投稿がそのまま公開された。作り直しに任せる。
  if (isLineFragment(best)) return null;
  return Array.from(norm(best)).length >= 4 ? best : null;
}

/** 助詞・読点で終わっている行（次の行へ続く、文の途中）か */
export function isLineFragment(sentence: string): boolean {
  const t = String(sentence ?? "").replace(/[\s　]+$/g, "");
  if (!t || /[。！!？?]$/.test(t)) return false;
  return /[、,]$|[ぁ-ん一-龠ァ-ヶー](と|で|の|が|を|に|は|も|や|へ|から|より|まで|って)$/.test(t);
}

/** 言い換えで変えてはいけない言葉（カタカナの名前・数字）。ランク名・メニュー名・商品名・年数など */
export function keepWords(sentence: string): string[] {
  const t = String(sentence ?? "");
  return [...(t.match(/[ァ-ヶー]{3,}/g) ?? []), ...(t.match(/[0-9０-９]+/g) ?? [])];
}

export function dupRepairPrompt(sentence: string, dup: string, whole: string): string {
  return `次の投稿の中の1文が、最近の投稿と同じ言い回し（「${dup}」）になっています。その1文だけを、同じ意味のまま別の言い方に書き直してください。

- 「${dup}」と同じ並びの言葉を使わない。語尾を変えるだけにせず、言い方そのものを変える。
- 事実・数字・店名・地名・連絡の方法（DM・LINE・電話・リンク など）は足さない、変えない。
- カタカナの名前（メニュー名・商品名・ランク名など）と数字は、別の言葉に置きかえない・ぼかさない（「該当する〜」「中位〜上位」のように言い直さない）。
- 「改善」「解消」「楽になる」「変化」のような、結果を言い切る言葉を新しく足さない（元の文に無ければ書かない）。
- 前後の文とつながる1文にする。です・ます調か常体か、絵文字の有無は元の文に合わせる。
- 長さは元の文と同じくらい。

【投稿の全体（参考）】
${whole.trim()}

【書き直す1文】
${sentence.trim()}

【出力】書き直した1文だけ。前置き・説明・引用符は不要。`;
}

/** 言い換えた1文を本文に当てはめる。使えない答え（空・複数行・長さが大きく違う・元と同じ）は null */
export function applyDupRepair(text: string, sentence: string, replacement: string): string | null {
  const out = String(replacement ?? "").trim().replace(/^[「『"']+|[」』"']+$/g, "");
  if (!out || /\n/.test(out)) return null;
  const core = sentence.trim();
  const a = Array.from(norm(core)).length, b = Array.from(norm(out)).length;
  if (b < 4 || b < a * 0.5 || b > a * 1.6 + 6) return null;
  if (norm(out) === norm(core)) return null;
  // ★カタカナの名前・数字が消えた言い換えは使わない（2026-12-05：「ゴールド・プラチナ・ダイヤ帯」が「該当するランク帯」「中位〜上位ランク」になり、事実が変わった）
  if (keepWords(core).some((w) => !out.includes(w))) return null;
  const at = text.indexOf(core);
  if (at < 0) return null;
  return text.slice(0, at) + out + text.slice(at + core.length);
}

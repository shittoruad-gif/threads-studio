/**
 * 「よく聞く言葉なんですけど、これってほかでも言いますか？」のように、肝心の言葉（中身）が本文に無い投稿を止める
 * （2026-12-21 プレステージ様 acc33 #9234：読んだ3人全員が「その言葉とは？」と聞き、返信のしようがなかった）。
 * AIは使わない。言葉・言い方・方言の話をしているのに、「」で示した言葉が1つも無いときだけ当てる。
 */
const TALKS_ABOUT_WORD = /(言葉|言い方|方言|口癖|呼び方|言い回し)/;
// 読み手に問いかけている投稿だけ（「その言葉にホッとします」のような、前の文を指す使い方は当てない）
const ASKS_OR_POINTS = /(これって|それって|ほかでも|他でも|言いますか|使いますか|通じますか|言うんです|分かりますか|わかりますか|知ってますか|知っていますか)[^。\n]*[?？]/;

export function missingReferent(text: string): string | null {
  const t = String(text || '');
  if (!TALKS_ABOUT_WORD.test(t) || !ASKS_OR_POINTS.test(t)) return null;
  if (/「[^」]{1,20}」|『[^』]{1,20}』|"[^"]{1,20}"|“[^”]{1,20}”/.test(t)) return null;
  return (t.match(TALKS_ABOUT_WORD) || [''])[0];
}

export function missingReferentHint(word: string): string {
  return `- ${word}の話をしているのに、どの${word}かが本文に無い（読んだ人が「その${word}とは？」としか返せない）。話題にする${word}を「」で本文に必ず書く。分からなければ${word}の話にしない。`;
}

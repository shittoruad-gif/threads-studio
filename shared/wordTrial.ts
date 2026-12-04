/**
 * 言葉の試し（2026-12-04 三上様「言葉の試しを学習用アカウントで進めて」・勉強会 第33回）。
 *
 *   同じ悩みを、違う言い方（例「姿勢がおじさん」「体がガチガチ」「背中が丸い」）で1行の短い投稿にして1日1本ずつ出し、
 *   反応の良かった言い方を「お客様が実際に感じている言葉」として見つける。
 *
 * 決まり
 *  - 対象は学習用の自社3アカウントだけ（お客様のアカウントには広げない。広げるときは結果を見せて三上様の承諾）。
 *  - 落ち込みからの回復の期間中（shared/accountRecovery.ts）は行わない。
 *  - 使う枠は、上乗せのある日（1日5本）の3本目（契約の最後の枠＝いまは当たり型の枠）。ほかの試し（ツリー・1か所変え）の枠は取らない。
 *  - 1つの悩み（お題）につき言い方は3つ。1日1本で3日で1周。言い方の順番はアカウントごとにずらす（曜日・時間の偏りを散らす）。
 *  - 本文は1〜2文・50字まで。決めた言い方をそのまま1回入れる（入っていなければ作り直し）。
 *    品質の検査（作り話・効果の断定・決まり文句・意味が通るか）はふだんの投稿と同じ。書けなければ当たり型の作り方に戻る。
 *  - 比べ方：公開48時間後の表示を、そのアカウントの中央値で割った倍率。同じお題の3つで並べる（scripts/ops/word-trial-report.mts）。
 */
import { inRecovery } from "./accountRecovery";
import type { LearningTrial } from "./learningAccounts";

export const WORD_TRIAL = {
  accountIds: [10, 12, 36] as readonly number[],
  /** JST の日付（両端を含む） */
  from: "2026-12-05",
  until: "2027-01-31",
  wordingsPerTheme: 3,
  /** 言い方1つの長さ（文字） */
  minWordingChars: 2,
  maxWordingChars: 14,
  /** 本文の長さ（改行を除いた文字数） */
  /** 2文で40字に収まらないことが多い（12/4 試し生成）。自社の実測で41〜60字も1.25倍のため50字まで */
  maxBodyChars: 50,
  /** 1つのお題を使い切らないまま、この日数が過ぎたら新しいお題にする */
  themeMaxAgeDays: 10,
  /** 勝ちとみなす差（いちばん良い言い方の倍率 ÷ 2番目） */
  winRatio: 1.3,
};

const JST = 9 * 3600_000;
const jstYmd = (now: number) => new Date(now + JST).toISOString().slice(0, 10);

export function inWordTrial(accountId: number, now: number = Date.now()): boolean {
  if (!WORD_TRIAL.accountIds.includes(Number(accountId)) || inRecovery(Number(accountId), now)) return false;
  const d = jstYmd(now);
  return d >= WORD_TRIAL.from && d <= WORD_TRIAL.until;
}

/** 上乗せのある日の3本目（契約の最後の枠）だけ。上乗せの無い日（冷却・慣らし）は行わない */
export function isWordTrialSlot(accountId: number, slotIndex: number, contractCount: number, postCount: number, now: number = Date.now()): boolean {
  return inWordTrial(accountId, now) && contractCount >= 1 && postCount > contractCount && slotIndex === contractCount - 1;
}

/** scheduledPosts.experimentKey（40字まで） */
export const wordTrialKey = (themeId: number, index: number): string => `word_${Math.floor(themeId)}_${Math.floor(index)}`;
export function parseWordTrialKey(key: string | null | undefined): { themeId: number; index: number } | null {
  const m = /^word_(\d+)_(\d+)$/.exec(String(key ?? ""));
  return m ? { themeId: Number(m[1]), index: Number(m[2]) } : null;
}

const chars = (s: string) => Array.from(String(s ?? ""));
const norm = (s: string) => String(s ?? "").replace(/[\s　、。・！!？?「」『』（）()]/g, "");

/** AIが出したお題と言い方を確かめる。使えないときは理由を返す */
export function validateWordings(theme: string, wordings: readonly string[]): { ok: true; theme: string; wordings: string[] } | { ok: false; reason: string } {
  const t = String(theme ?? "").trim();
  if (!t || chars(t).length > 30) return { ok: false, reason: "お題が空か長すぎる（30字まで）" };
  const list = (wordings ?? []).map((w) => String(w ?? "").trim()).filter(Boolean);
  if (list.length !== WORD_TRIAL.wordingsPerTheme) return { ok: false, reason: `言い方がちょうど${WORD_TRIAL.wordingsPerTheme}つではない` };
  for (const w of list) {
    const n = chars(w).length;
    if (n < WORD_TRIAL.minWordingChars || n > WORD_TRIAL.maxWordingChars) return { ok: false, reason: `「${w}」の長さが範囲外（${WORD_TRIAL.minWordingChars}〜${WORD_TRIAL.maxWordingChars}字）` };
    if (/\d|[０-９]/.test(w)) return { ok: false, reason: `「${w}」に数字が入っている（数字は作らない）` };
    if (/\n/.test(w)) return { ok: false, reason: "改行が入っている" };
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = 0; j < list.length; j++) {
      if (i === j) continue;
      const a = norm(list[i]), b = norm(list[j]);
      if (a === b || (a.length >= 2 && b.includes(a))) return { ok: false, reason: `「${list[i]}」と「${list[j]}」が同じ言い方に近い` };
    }
  }
  return { ok: true, theme: t, wordings: list };
}

/** 次に出す言い方の番号。済んだ番号を除き、アカウントごとに始まりをずらす。全部済みなら null */
export function nextWordingIndex(done: ReadonlyArray<number>, accountId: number, count: number = WORD_TRIAL.wordingsPerTheme): number | null {
  const pos = Math.max(0, WORD_TRIAL.accountIds.indexOf(Number(accountId)));
  for (let k = 0; k < count; k++) {
    const idx = (pos + k) % count;
    if (!done.includes(idx)) return idx;
  }
  return null;
}

/** 本文の点検（生成の途中で使う）。決めた言い方がそのまま入っているか・長さ。問題があれば作り直しの指示を返す */
export function checkWordTrialBody(text: string, wording: string): string | null {
  const body = String(text ?? "").trim();
  if (!body.includes(wording)) return `決めた言い方「${wording}」が本文にそのまま入っていない。一字も変えずに1回入れる。`;
  const n = chars(body.replace(/\s/g, "")).length;
  if (n > WORD_TRIAL.maxBodyChars) return `本文が${n}字で長い。${WORD_TRIAL.maxBodyChars}字までの1〜2文にする（説明・理由・締めは足さない）。`;
  const lines = body.split("\n").filter((l) => l.trim()).length;
  if (lines > 2) return "本文が3行以上ある。1〜2行（1〜2文）にする。";
  return null;
}

/** 生成に渡す試しの指示 */
export function wordTrialFor(themeId: number, index: number, theme: string, wording: string): LearningTrial & { mustInclude: string } {
  return {
    key: wordTrialKey(themeId, index),
    label: `言葉の試し「${wording}」`,
    mustInclude: wording,
    note: [
      `今回は「言葉の試し」の回：同じ悩みを違う言い方で出し、どの言い方に反応があるかを確かめる。`,
      `悩みのお題は「${theme}」。言い方「${wording}」を、一字も変えずに本文へ1回入れる（この言い方が主役。ほかの言い方で同じ悩みを重ねて言わない）。`,
      `本文は2文・${WORD_TRIAL.maxBodyChars}字まで：1文目に言い方を入れ、2文目にその悩みが出るふだんの場面か、そのときの気持ちを短く1文（例は出さない。ほかの言い方・ほかのお題の文を混ぜない）。読んだ人が「自分のことだ」と思う形にする。`,
      `説明・理由・解決策・締めの挨拶・お店の宣伝・誘いの言葉は足さない。店名・住所・地名・「〜にて」「〜なら」で終わる案内の文も書かない（上の地域名の指示より、こちらを優先）。`,
      `お店のふだんの口調で言い切る。問いで終えるなら答えが分かれる本当の質問にし、「〜いませんか？」「〜ですよね？」の形は使わない。`,
    ].join("\n- "),
  };
}

export type WordTrialRow = { themeId: number; theme: string; index: number; wording: string; ratio: number | null; impressions: number | null; replies: number | null };

/**
 * お題ごとの結果。3つすべてに倍率がそろい、いちばん良い言い方が2番目の winRatio 倍以上なら勝ち。
 * 1本ずつの比べなので、勝ちでも「この言い方を次の投稿で使ってみる候補」止まり（決めつけない）。
 */
export function summarizeWordTrial(rows: readonly WordTrialRow[]): Array<{ themeId: number; theme: string; items: WordTrialRow[]; winner: string | null; complete: boolean }> {
  const byTheme = new Map<number, WordTrialRow[]>();
  for (const r of rows) byTheme.set(r.themeId, [...(byTheme.get(r.themeId) ?? []), r]);
  return Array.from(byTheme.entries()).map(([themeId, items]) => {
    const sorted = [...items].sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1));
    const complete = items.length >= WORD_TRIAL.wordingsPerTheme && items.every((r) => r.ratio != null);
    const [a, b] = sorted;
    const winner = complete && a && b && (a.ratio ?? 0) > 0 && (a.ratio ?? 0) >= (b.ratio ?? 0) * WORD_TRIAL.winRatio ? a.wording : null;
    return { themeId, theme: items[0]?.theme ?? "", items: sorted, winner, complete };
  });
}

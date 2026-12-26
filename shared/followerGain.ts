/**
 * フォロワーが増えた日と、その日の投稿を結ぶ（2026-12-27 三上様「他社のアプリの使えそうな機能は使う」）。
 *   毎日のフォロワー数の記録（followerSnapshots）から、「その日から3日後までに何人増えたか」を日ごとに出し、
 *   いちばん増えた日と、その日に出した投稿を返す。
 *   ★投稿が原因だと言い切れるものではない（同じ日に何本も出す・外の出来事もある）ので、「その日の投稿」として見せる。
 */
export interface FollowerDay { capturedOn: string; followers: number }
export interface PostOfDay { date: string; text: string; impressions?: number }
export interface FollowerGain { date: string; gain: number; days: number; posts: PostOfDay[] }

export const GAIN_WINDOW_DAYS = 3;
/** これより少ない増え方は「増えた日」として出さない（1〜2人は誤差） */
export const GAIN_MIN = 3;

const addDays = (ymd: string, n: number): string => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** 日本時間の日付（YYYY-MM-DD） */
export function jstDate(at: Date | string | number): string {
  return new Date(new Date(at).getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

export function bestFollowerGainDay(trend: readonly FollowerDay[], posts: readonly PostOfDay[]): FollowerGain | null {
  const by = new Map(trend.filter((t) => Number.isFinite(t.followers) && t.followers >= 0).map((t) => [t.capturedOn, Number(t.followers)]));
  let best: FollowerGain | null = null;
  for (const [day, start] of Array.from(by.entries())) {
    // 3日後の記録が無ければ、2日後・1日後で代える（記録の抜けに備える）。どれも無ければ見ない
    let end: number | undefined, span = 0;
    for (let n = GAIN_WINDOW_DAYS; n >= 1 && end === undefined; n--) { end = by.get(addDays(day, n)); span = n; }
    if (end === undefined) continue;
    const gain = end - start;
    const todays = posts.filter((p) => p.date === day);
    if (gain < GAIN_MIN || todays.length === 0) continue;
    if (!best || gain > best.gain) best = { date: day, gain, days: span, posts: [...todays].sort((a, b) => (b.impressions ?? 0) - (a.impressions ?? 0)).slice(0, 2) };
  }
  return best;
}

/** 公式LINEの「成績」に足す文（無ければ空文字） */
export function followerGainLines(g: FollowerGain | null, accountName?: string | null): string {
  if (!g) return "";
  const [, m, d] = g.date.split("-");
  const posts = g.posts.map((p) => `・${p.text.replace(/\s+/g, " ").slice(0, 40)}…`).join("\n");
  return `\n\n【フォロワーが増えた日】\n${accountName ? `@${accountName}：` : ""}${Number(m)}/${Number(d)}から${g.days}日で+${g.gain}人\nその日の投稿\n${posts}`;
}

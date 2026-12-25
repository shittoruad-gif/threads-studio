/**
 * 同じ日に、同じ話を2本出さない（2026-12-25 夜間整備）。
 *
 * きっかけ：acc36 の 12/25 は「LINEの流入経路を1人ずつ計測」が3本、acc45 は「何をやっても痩せられないと悩む方は」が2本、
 * ほぼ同じ文で同じ日に公開された。「同じ話」の検査（R7）は、保証パスの最後の1回だけ枠を消さないために通す決まりで、
 * 枠ごとにその1回が同じ話へ戻っていた。
 *
 * 直し方：最後の1回が「同じ日の投稿」と同じ話だったときだけ、今日の投稿を名指しで見せて書き直す。
 * ⛔枠は消さない：書き直しでも書けなければ、もう1回だけ今までどおりの条件（同じ話でも出す）で書く。
 */

/** この印がある回は、同じ日の同じ話でも出す（枠を消さないための最後の最後） */
export const SAME_DAY_ALLOWED_MARK = "★同じ話でもお届けする回。";
export const SAME_DAY_GUARD = "samePointToday";

const head = (s: string, n: number) => Array.from(String(s ?? "").replace(/\s+/g, " ").trim()).slice(0, n).join("");

/** 書き直しの指示：今日の投稿を並べ、別の話を書かせる */
export function sameDayRetryHint(point: string, todayPosts: readonly string[]): string {
  return [
    `- ★「${point || "この話"}」は、今日すでに出す投稿と同じ話。同じ日に2回読ませない。今回はこの話に一切触れない。`,
    "- 今日の投稿（これらと違う、登録されている別のサービス・別の場面・お店の考えから1つ選んで書く）：",
    ...todayPosts.slice(0, 6).map((p) => `  ・${head(p, 60)}`),
  ].join("\n");
}

/**
 * 保証パスのあとに足す回。直前に落ちた理由が「同じ日の同じ話」のときだけ動く。
 * 1回目は別の話で書き直し、それでも書けなければ2回目は印を付けて今までどおりに書く。
 */
export async function retrySameDayTopic(p: {
  lastGuard: () => string | undefined;
  lastReason: () => string | undefined;
  lastHint: string;
  alreadySaved?: () => Promise<boolean>;
  generate: (hint: string) => Promise<boolean>;
}): Promise<boolean> {
  if (p.lastGuard() !== SAME_DAY_GUARD) return false;
  const avoid = p.lastReason() ?? "";
  for (const mark of ["", SAME_DAY_ALLOWED_MARK]) {
    if (p.alreadySaved && await p.alreadySaved()) return true;
    if (await p.generate([avoid, p.lastHint, mark].filter(Boolean).join("\n"))) return true;
  }
  return false;
}

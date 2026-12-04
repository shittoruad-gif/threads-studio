/**
 * 自社のアカウント（Moveact 玉島・金光・しっとる公式）で実際に伸びた「地元への問いかけ」を、
 * 自社の店の地元の会話の手本として渡す（2026-12-04 三上様「ちゃんとそういうのを反映させて」）。
 *
 * 例：玉島「倉敷で『しわい』って聞くと…」12,629表示・返信20、金光「浅口のおいしいラーメン屋さん…」6,617表示。
 * 自社の文なので本文をそのまま手本にできる（お客様の文は渡さない。他店は shared/hitPatterns.ts の「型」だけ）。
 * 選び方：直近120日・そのアカウントの普段（中央値）の2倍以上・問いかけで終わる・90字以内・体の宣伝の言葉なし。6時間ごとに読み直す。
 */
import { sql } from "drizzle-orm";
import { getDb } from "./db";

export const OWN_WINNER_ACCOUNTS: readonly number[] = [10, 12, 36];
const PROMO = /(国家資格|施術|予約|ご来店|お越し|円|https?:|@)/;

export function pickOwnLocalWinners(rows: ReadonlyArray<{ accountId: number; impressions: number; text: string }>, limit = 6): string[] {
  const byAcc = new Map<number, number[]>();
  for (const r of rows) byAcc.set(r.accountId, [...(byAcc.get(r.accountId) ?? []), r.impressions]);
  const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : 0; };
  const med = new Map(Array.from(byAcc.entries()).map(([k, v]) => [k, Math.max(1, median(v))] as [number, number]));
  const seen = new Set<string>();
  const perAcc = new Map<number, number>();
  return rows
    .map((r) => ({ ...r, t: String(r.text ?? "").replace(/\s*株式会社しっとるより。?/g, "").replace(/\s+/g, " ").trim(), ratio: r.impressions / (med.get(r.accountId) ?? 1) }))
    .filter((r) => r.ratio >= 2 && /[?？]/.test(r.t) && Array.from(r.t.replace(/\s/g, "")).length <= 90 && !PROMO.test(r.t))
    .sort((a, b) => b.ratio - a.ratio)
    .filter((r) => { const k = r.t.slice(0, 12); if (seen.has(k)) return false; seen.add(k); return true; })
    // 1つのアカウントに偏らないよう、各アカウント2本まで
    .filter((r) => { const n = perAcc.get(r.accountId) ?? 0; if (n >= 2) return false; perAcc.set(r.accountId, n + 1); return true; })
    .slice(0, limit)
    .map((r) => r.t);
}

let cache: { at: number; list: string[] } | null = null;
export async function getOwnLocalWinners(): Promise<string[]> {
  if (cache && Date.now() - cache.at < 6 * 3600_000) return cache.list;
  const db = await getDb();
  if (!db) return [];
  try {
    const rows: any[] = ((await db.execute(sql`
      SELECT threadsAccountId accountId, MAX(impressions) impressions, MAX(postContent) text FROM postAnalytics
      WHERE threadsAccountId IN (10, 12, 36) AND postedAt >= NOW() - INTERVAL 120 DAY
      GROUP BY threadsAccountId, threadsPostId`)) as any)[0] ?? [];
    const list = pickOwnLocalWinners(rows.map((r) => ({ accountId: Number(r.accountId), impressions: Number(r.impressions) || 0, text: String(r.text ?? "") })));
    cache = { at: Date.now(), list };
    return list;
  } catch {
    return [];
  }
}

/**
 * 導入前後の閲覧数（Threads APIの実測）。各アカウントの投稿を連携日の前後に分け、
 * 「1投稿あたりの表示数」「1日あたりの表示数」を比べる。営業資料・お客様への報告用。
 *   実行: DATABASE_URL=... TOKEN_ENCRYPTION_KEY=... npx tsx scripts/ops/before-after-views.mts [--days 30] [--csv out.csv]
 * 測り方（2026-12-28 直し）: 投稿は全ページ集める（以前は新しい順に200件までで、投稿の多いアカウントは導入前に届かず「0件」と出ていた）。
 *   導入後は新しい順に最大200件の表示数を測り、1日あたりは「測った投稿が覆う日数」で割る。導入後の投稿数/日数は全件。
 * 注意: 表示数はThreadsの「views」（投稿が表示された回数）。導入前の投稿は本人がアプリから出したもの。
 */
const args = process.argv.slice(2);
const days = Number(args[args.indexOf("--days") + 1] || 30);
const csvPath = args.includes("--csv") ? args[args.indexOf("--csv") + 1] : null;
const db = await import("../../server/db");
const d = await db.getDb(); const { sql } = await import("drizzle-orm");
const accts: any[] = ((await d!.execute(sql`SELECT ta.id, ta.userId, ta.threadsUsername, ta.threadsUserId, ta.createdAt, u.name, u.isDemoMode FROM threadsAccounts ta JOIN users u ON u.id=ta.userId WHERE ta.isActive=1 ORDER BY ta.id`)) as any)[0];
const { getPlan, resolveEffectivePlanId } = await import("../../shared/plans");
const planGroup = (name: string) => /ライト/.test(name) ? "ライト" : /プロ/.test(name) ? "プロ" : /ビジネス/.test(name) ? "ビジネス" : "無料";
const agg: Record<string, { n: number; posts: number; days: number; measured: number; measuredDays: number; views: number }> = {};
const get = async (u: string) => (await fetch(u)).json() as any;
const out: string[] = [];
const header = ["アカウント", "プラン", "連携日", "導入前: 投稿数/日数", "導入前: 1投稿あたり表示", "導入前: 1日あたり表示", "導入後: 投稿数/日数", "導入後: 1投稿あたり表示", "導入後: 1日あたり表示", "1日あたり倍率"];
console.log(header.join(" | ")); out.push(header.join(","));
const MEASURE_MAX = 200, ACCOUNT_CONCURRENCY = 6, VIEW_CONCURRENCY = 6;
/** 順番を保ったまま、同時に n 件ずつ動かす */
async function mapLimit<T, R>(list: readonly T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const res: R[] = new Array(list.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const k = i++; res[k] = await fn(list[k]!); } }));
  return res;
}
type Measured = { grp: string; row: string[]; after: { posts: number; days: number; measured: number; measuredDays: number; views: number } | null };
async function measure(a: any): Promise<Measured | { note: string } | null> {
  if (a.isDemoMode) return null;
  const full: any = await db.getThreadsAccountById(Number(a.id)); const tok = full?.accessToken; if (!tok) return null;
  const sub = await db.getSubscriptionByUserId(Number(a.userId)); const planName = String(getPlan(resolveEffectivePlanId(sub?.planId, sub?.status))?.name || "無料"); const grp = planGroup(planName);
  const connect = new Date(a.createdAt).getTime();
  const since = Math.floor((connect - days * 86400000) / 1000);
  // 投稿を集める（全ページ。50ページ＝5,000件で打ち切り、そのときは印を付ける）
  let url = `https://graph.threads.net/v1.0/${a.threadsUserId}/threads?fields=id,timestamp,is_reply&limit=100&since=${since}&access_token=${tok}`;
  const posts: any[] = [];
  for (let i = 0; i < 50 && url; i++) { const r = await get(url); if (r.error) return { note: `@${a.threadsUsername}: ${String(r.error.message).slice(0, 60)}（途中までの数字は出さない）` }; posts.push(...(r.data ?? [])); url = r.paging?.next || ""; }
  if (url) return { note: `@${a.threadsUsername}: 投稿が5,000件を超えるため測れていません` };
  const main = posts.filter((p) => !p.is_reply);
  // 測れなかった投稿は null（0回と混ぜない）
  const views = async (p: any): Promise<number | null> => {
    const r = await get(`https://graph.threads.net/v1.0/${p.id}/insights?metric=views&access_token=${tok}`);
    const v = r.data?.[0]?.values?.[0]?.value ?? r.data?.[0]?.total_value?.value;
    return v == null ? null : Number(v);
  };
  const at = (p: any) => new Date(p.timestamp).getTime();
  const before = main.filter((p) => at(p) < connect);
  const after = main.filter((p) => at(p) >= connect).sort((x, y) => at(y) - at(x));
  const target = after.slice(0, MEASURE_MAX);
  const nums = (list: (number | null)[]) => list.filter((v): v is number => v != null);
  const sum = (list: number[]) => list.reduce((x, y) => x + y, 0);
  const vb = nums(await mapLimit(before, VIEW_CONCURRENCY, views)), va = nums(await mapLimit(target, VIEW_CONCURRENCY, views));
  const missed = before.length + target.length - vb.length - va.length;
  const daysAfter = Math.max(1, Math.ceil((Date.now() - connect) / 86400000));
  // 200件で打ち切ったときは、いちばん古い測った投稿から今日までの日数で割る
  const measuredDays = after.length > target.length ? Math.max(1, Math.ceil((Date.now() - at(target[target.length - 1])) / 86400000)) : daysAfter;
  const perPostB = vb.length ? Math.round(sum(vb) / vb.length) : 0, perPostA = va.length ? Math.round(sum(va) / va.length) : 0;
  const perDayB = Math.round(sum(vb) / days), perDayA = Math.round(sum(va) / measuredDays);
  const ratio = perDayB > 0 ? (perDayA / perDayB).toFixed(1) + "倍" : (perDayA > 0 ? "導入前0" : "-");
  const row = [`@${a.threadsUsername}`, grp, new Date(connect + 9 * 3600e3).toISOString().slice(0, 10), `${before.length}件/${days}日`, String(perPostB), String(perDayB),
    `${after.length}件/${daysAfter}日${after.length > target.length ? `（表示は新しい${target.length}件・${measuredDays}日分）` : ""}${missed ? `（表示を取れず${missed}件）` : ""}`, String(perPostA), String(perDayA), ratio];
  return { grp, row, after: after.length ? { posts: after.length, days: daysAfter, measured: va.length, measuredDays, views: sum(va) } : null };
}
for (const r of await mapLimit(accts, ACCOUNT_CONCURRENCY, measure)) {
  if (!r) continue;
  if ("note" in r) { console.log(r.note); continue; }
  if (r.after) { const g = (agg[r.grp] ??= { n: 0, posts: 0, days: 0, measured: 0, measuredDays: 0, views: 0 }); g.n++; for (const k of ["posts", "days", "measured", "measuredDays", "views"] as const) g[k] += r.after[k]; }
  console.log(r.row.join(" | ")); out.push(r.row.join(","));
}
console.log("\n=== プラン別（導入後・アカウント平均）===");
console.log(["プラン", "アカウント数", "投稿数/日", "1投稿あたり表示", "1日あたり表示"].join(" | "));
out.push(""); out.push("プラン,アカウント数,投稿数/日,1投稿あたり表示,1日あたり表示");
for (const [g, v] of Object.entries(agg)) { const r = [g, String(v.n), (v.posts / v.days).toFixed(1), String(Math.round(v.views / Math.max(1, v.measured))), String(Math.round(v.views / v.measuredDays))]; console.log(r.join(" | ")); out.push(r.join(",")); }
if (csvPath) { const fs = await import("node:fs"); fs.writeFileSync(csvPath, "﻿" + out.join("\n")); console.log("csv:", csvPath); }
process.exit(0);

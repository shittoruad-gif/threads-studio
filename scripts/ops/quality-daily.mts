/**
 * 品質の数字を日ごとに出す（毎朝の点検・稼働状況のページ用／2026-12-03 三上様「その順で全部進めて」の11）。
 *   npx tsx scripts/ops/quality-daily.mts [日数=14] [--json]
 * 日付は日本時間（DBはUTC）。お客様の名前は出さない（アカウント番号だけ）。
 */
const days = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) ?? 14);
const asJson = process.argv.includes('--json');
const db = await import('../../server/db'); const d = await db.getDb(); const { sql } = await import('drizzle-orm');
const q = async (s: any) => ((await d!.execute(s)) as any)[0] as any[];
const J = (col: string) => sql.raw(`DATE(CONVERT_TZ(${col},'+00:00','+09:00'))`);
const posts = await q(sql`SELECT ${J('scheduledAt')} d, COUNT(*) n, SUM(materialGuarantee = 1) g,
    SUM(status = 'canceled') canceled, SUM(clientRating = 'bad') bad, SUM(editedByUserAt IS NOT NULL) edited
  FROM scheduledPosts WHERE source = 'auto' AND scheduledAt >= DATE_SUB(NOW(), INTERVAL ${days} DAY) GROUP BY d ORDER BY d`);
const rej = await q(sql`SELECT ${J('createdAt')} d, COUNT(*) n,
    SUM(guard = 'coherence') coherence, SUM(guard = 'coherenceShipped') shipped, SUM(guard = 'sweepCanceled') sweep,
    SUM(guard = 'duplicatePhrase') dup, SUM(guard = 'duplicatePhraseRepaired') dupFixed, SUM(guard = 'angleGuard') angle, SUM(gaveUp = 1) gaveUp
  FROM postRejectLog WHERE createdAt >= DATE_SUB(NOW(), INTERVAL ${days} DAY) GROUP BY d ORDER BY d`);
const views = await q(sql`SELECT ${J('postedAt')} d, COUNT(*) n, ROUND(AVG(impressions)) avgViews
  FROM postAnalytics WHERE postedAt >= DATE_SUB(NOW(), INTERVAL ${days} DAY) GROUP BY d ORDER BY d`);
const key = (x: any) => (x.d instanceof Date ? new Date(x.d.getTime() + 9 * 3600e3).toISOString().slice(0, 10) : String(x.d).slice(0, 10));
const out: Record<string, any> = {};
for (const p of posts) out[key(p)] = { 日: key(p), 本数: Number(p.n), 保証パス: Number(p.g), 保証パス率: p.n ? Math.round((p.g / p.n) * 100) + '%' : '-', 取り消し: Number(p.canceled), 見送り: Number(p.bad), 手直し: Number(p.edited) };
for (const r of rej) Object.assign((out[key(r)] ??= { 日: key(r) }), { 作り直し: Number(r.n), '1本あたり作り直し': out[key(r)]?.本数 ? (r.n / out[key(r)].本数).toFixed(1) : '-', 意味で止めた: Number(r.coherence), 意味が通りにくいまま出た: Number(r.shipped), 読み直しで取り消し: Number(r.sweep), 同じ言い回しで落ちた: Number(r.dup), 言い換えで済んだ: Number(r.dupFixed), 切り口の形で落ちた: Number(r.angle), 最後まで書けず: Number(r.gaveUp) });
for (const v of views) Object.assign((out[key(v)] ??= { 日: key(v) }), { 表示の平均: Number(v.avgViews) });
const list = Object.values(out).sort((a: any, b: any) => a.日.localeCompare(b.日));
if (asJson) console.log(JSON.stringify(list)); else console.table(list);
process.exit(0);

/**
 * 公開前の文を読み直し、意味の通らない文を「言われる前に」取り消して、その日のうちに作り直す（運営の定型手順）。
 * 2026-12-03 三上様「こういうのをこちらが提示する前に自動的に修正するようにして」。
 *
 *   npx tsx scripts/ops/quality-sweep.mts --dry          … 読むだけ（何が当たるかを出す）
 *   npx tsx scripts/ops/quality-sweep.mts --fix          … 当たった「公開待ち」を取り消し、その利用者の今日の枠を作り直す
 *   npx tsx scripts/ops/quality-sweep.mts --dry --all    … 公開済みも読む（傾向を見る・夜間整備用。取り消しはしない）
 *
 * 触るもの：source='auto'・status='pending'・ご本人が承認も手直しもしていない・公開まで10分以上ある投稿だけ。
 * 触らないもの：承認カード（awaiting_approval＝ご本人が読んで決める。報告に出すだけ）・ご本人が承認／手直しした文・公開済み・手で作った投稿。
 * 削除はしない（status='canceled' にして理由を errorMessage に残す）。1回の実行で取り消すのは最大 MAX_CANCEL 本（暴走の歯止め）。
 * 必要なenv: fill-shortfall.mts と同じ（DATABASE_URL・BUILT_IN_FORGE_API_KEY/URL・TOKEN_ENCRYPTION_KEY・LINE ほか）。
 */
const args = process.argv.slice(2);
const fix = args.includes('--fix');
const all = args.includes('--all');
const MAX_CANCEL = 15;
if (!fix) process.env.AUTOPOST_DRY_RUN = '1';
const db = await import('../../server/db'); const d = await db.getDb(); const { sql } = await import('drizzle-orm');
const { detectQualityProblem } = await import('../../server/qualityDetect');
const lt = await import('../../shared/localTalk');
const rows: any[] = ((await d!.execute(sql`
  SELECT sp.id, sp.userId, sp.threadsAccountId a, sp.status, sp.angle, sp.materialGuarantee g, sp.postContent t,
         sp.approvedAt, sp.editedByUserAt, p.businessType bt, p.area,
         TIMESTAMPDIFF(MINUTE, NOW(), sp.scheduledAt) minsLeft,
         DATE_FORMAT(CONVERT_TZ(sp.scheduledAt,'+00:00','+09:00'), '%m-%d %H:%i') jst
  FROM scheduledPosts sp JOIN projects p ON p.id = sp.projectId
  WHERE sp.source = 'auto'
    AND sp.status IN (${all ? sql`'pending','awaiting_approval','approved','posted'` : sql`'pending','awaiting_approval','approved'`})
    AND sp.scheduledAt >= ${all ? sql`DATE_SUB(NOW(), INTERVAL 24 HOUR)` : sql`NOW()`}
  ORDER BY sp.threadsAccountId, sp.scheduledAt`)) as any)[0];
type Hit = { row: any; why: string; line: string };
const hits: Hit[] = [];
for (const r of rows) {
  const pr = await detectQualityProblem(r.t, { angle: r.angle, places: lt.localTalkPlaces(r.area, null), businessType: r.bt, votes: 2 });
  if (pr) hits.push({ row: r, why: pr.why, line: pr.line });
}
console.log(`読んだ本数 ${rows.length}／当たった本数 ${hits.length}`);
const touchable = (r: any) => r.status === 'pending' && !r.approvedAt && !r.editedByUserAt && Number(r.minsLeft) >= 10;
for (const h of hits) {
  const r = h.row;
  console.log(`\n#${r.id} acc${r.a} ${r.status}${r.g ? '（保証パス）' : ''} ${r.jst} ${touchable(r) ? '→ 取り消して作り直す対象' : '→ 報告のみ'}\n  理由：${h.why}\n  文：${h.line}\n  全文：${String(r.t).replace(/\n+/g, '／')}`);
}
if (!fix || hits.length === 0) process.exit(0);
const targets = hits.filter((h) => touchable(h.row)).slice(0, MAX_CANCEL);
const skipped = hits.filter((h) => touchable(h.row)).length - targets.length;
const users = new Set<number>();
for (const h of targets) {
  const note = `自動の読み直しで取り消し（公開前）：${h.why}「${h.line}」`.slice(0, 250);
  const res: any = await d!.execute(sql`UPDATE scheduledPosts SET status = 'canceled', errorMessage = ${note}
    WHERE id = ${h.row.id} AND status = 'pending' AND approvedAt IS NULL AND editedByUserAt IS NULL`);
  if ((res[0]?.affectedRows ?? 0) > 0) {
    users.add(Number(h.row.userId));
    await db.recordPostReject({ userId: h.row.userId, threadsAccountId: h.row.a, guard: 'sweepCanceled', detail: `#${h.row.id} ${h.why}：${h.line}`.slice(0, 200) }).catch(() => undefined);
    console.log(`取り消し #${h.row.id}`);
  }
}
if (skipped > 0) console.log(`★上限 ${MAX_CANCEL} 本を超えたため ${skipped} 本は取り消していません（多すぎる＝検査か生成の側がおかしい。報告して原因を調べる）`);
const { processAutoPostGeneration } = await import('../../server/autoPostScheduler');
for (const u of users) {
  const r = await processAutoPostGeneration({ onlyUserId: u, fillToday: true } as any);
  console.log(`作り直し user=${u} generated=${r.generated} failed=${r.failed}`);
}
process.exit(0);

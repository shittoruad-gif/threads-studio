/**
 * 言葉の試し（shared/wordTrial.ts）の集計。読み取りのみ。
 *   お題ごとに、3つの言い方の表示（postAnalytics・公開48時間たった投稿）と返信を並べ、
 *   そのアカウントの直近30日の自動投稿の表示の中央値で割った倍率を出す。
 *   実行: ( eval "$(bash scripts/ops/prod-env.sh DATABASE_URL)" && npx tsx scripts/ops/word-trial-report.mts )
 * 見方：3つそろったお題で、いちばん良い言い方が2番目の1.3倍以上なら「勝ち」。1本ずつの比べなので、勝ちは
 *   「次の投稿・プロフィールで使ってみる候補」止まり。同じ向き（見た目／体の感じ／暮らしの場面）が何度も勝つかを見る。
 */
const { WORD_TRIAL, parseWordTrialKey, summarizeWordTrial } = await import("../../shared/wordTrial");
const db = await import("../../server/db");
const d = await db.getDb(); const { sql } = await import("drizzle-orm");
if (!d) { console.log("DBにつながりません"); process.exit(1); }
const ids = WORD_TRIAL.accountIds.join(",");
const themes: any[] = ((await d.execute(sql.raw(`SELECT id, threadsAccountId, theme, wordings FROM wordTrialThemes WHERE threadsAccountId IN (${ids}) ORDER BY id`))) as any)[0] ?? [];
const posts: any[] = ((await d.execute(sql.raw(`
  SELECT sp.threadsAccountId a, sp.experimentKey k, sp.status, sp.postContent text, pa.impressions, pa.replies,
         sp.postedAt < UTC_TIMESTAMP() - INTERVAL 48 HOUR ripe
  FROM scheduledPosts sp
  LEFT JOIN postAnalytics pa ON pa.threadsPostId = sp.publishedThreadsPostId
  WHERE sp.threadsAccountId IN (${ids}) AND sp.experimentKey LIKE 'word\\_%'`))) as any)[0] ?? [];
const medRows: any[] = ((await d.execute(sql.raw(`
  SELECT threadsAccountId a, impressions FROM postAnalytics
  WHERE threadsAccountId IN (${ids}) AND postedAt >= UTC_TIMESTAMP() - INTERVAL 30 DAY AND postedAt < UTC_TIMESTAMP() - INTERVAL 48 HOUR`))) as any)[0] ?? [];
const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
for (const acc of WORD_TRIAL.accountIds) {
  const m = med(medRows.filter((r) => Number(r.a) === acc).map((r) => Number(r.impressions) || 0));
  const mine = themes.filter((t) => Number(t.threadsAccountId) === acc);
  console.log(`\n=== アカウント${acc}（直近30日の中央値 ${Number.isFinite(m) ? m : "-"}）お題 ${mine.length}件`);
  const rows = mine.flatMap((t) => {
    const wordings: string[] = (() => { try { return JSON.parse(String(t.wordings)); } catch { return []; } })();
    return wordings.map((w, index) => {
      const p = posts.find((x) => Number(x.a) === acc && parseWordTrialKey(x.k)?.themeId === Number(t.id) && parseWordTrialKey(x.k)?.index === index && x.status === "posted");
      const ripe = p && Number(p.ripe) === 1 && p.impressions != null;
      return { themeId: Number(t.id), theme: String(t.theme), index, wording: w,
        impressions: ripe ? Number(p.impressions) : null, replies: ripe ? Number(p.replies ?? 0) : null,
        ratio: ripe && m > 0 ? Math.round((Number(p.impressions) / m) * 100) / 100 : null, text: p?.text as string | undefined };
    });
  });
  for (const s of summarizeWordTrial(rows)) {
    console.log(`- お題「${s.theme}」${s.complete ? "" : "（そろっていない）"}${s.winner ? ` → 勝ち「${s.winner}」` : ""}`);
    for (const r of s.items) {
      const t = (rows.find((x) => x.themeId === r.themeId && x.index === r.index) as any)?.text;
      console.log(`    「${r.wording}」 表示 ${r.impressions ?? "-"} / 返信 ${r.replies ?? "-"} / 倍率 ${r.ratio ?? "-"}${t ? `  ${String(t).replace(/\n/g, " ")}` : ""}`);
    }
  }
}
process.exit(0);

/**
 * 募集の投稿フォームのリンクを作る／いまの募集を見る／止める（2026-11-29・server/offerPost.ts）。
 * お客様へは送らない（送るのは三上様の承諾後）。
 *   npx tsx scripts/ops/offer-form-link.mts <userId|projectId>            リンクと、いまの募集
 *   npx tsx scripts/ops/offer-form-link.mts <projectId> --stop           募集を止める（まだ出ていない投稿を取り消す）
 * 必要なenv: DATABASE_URL（トンネル）, JWT_SECRET, APP_BASE_URL
 */
const arg = process.argv[2];
if (!arg) { console.error("使い方: offer-form-link.mts <userId|projectId> [--stop]"); process.exit(1); }
const db = await import("../../server/db");
const op = await import("../../server/offerPost");
const projects: any[] = /^\d+$/.test(arg) ? await db.getUserProjects(Number(arg)) : [await db.getProjectById(arg)].filter(Boolean);
if (projects.length === 0) { console.error("お店の情報が見つかりません"); process.exit(1); }
if (process.argv.includes("--stop")) {
  if (projects.length !== 1) { console.error("止めるときは projectId を1つ指定してください"); process.exit(1); }
  console.log("止めました:", JSON.stringify(await op.stopOffers(String(projects[0].id))));
  process.exit(0);
}
for (const p of projects) {
  console.log(`${p.storeName || p.title}（${p.id}）`);
  console.log(`  ${op.offerFormUrl(String(p.id))}`);
  const a = await op.getActiveOffer(String(p.id));
  console.log(a ? `  募集中：${a.facts.menu}／${a.facts.minutes}分／${a.facts.priceYen}円・出た${a.posted}本・これから${a.waiting.length}本` : "  募集中のものはありません");
}
process.exit(0);

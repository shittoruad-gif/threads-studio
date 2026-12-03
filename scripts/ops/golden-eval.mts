/**
 * 見本集（問題になった文・良かった文）に検査をかけ、直しを反映する前に「拾える数・止めすぎの数」を確かめる。
 * 2026-12-03 三上様「その順で全部進めて」の6。指示や検査を変えたら、push の前に必ず実行する。
 *
 *   npx tsx scripts/ops/golden-eval.mts                    … 試験（基準を下回ったら終了コード1）
 *   npx tsx scripts/ops/golden-eval.mts --add bad 8157 8158 --note "文がつながらない"   … 本番の投稿を見本集に足す
 *   npx tsx scripts/ops/golden-eval.mts --add good 7936
 *
 * 見本集はお客様の文を含むので、公開リポジトリには置かない（既定：CODE/threads-quality/golden.json・GOLDEN_SET で変更可）。
 * 基準：問題の文を拾う割合 MIN_CATCH 以上・良い文を止める割合 MAX_FALSE_STOP 以下。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
process.env.AUTOPOST_DRY_RUN = '1';
const FILE = process.env.GOLDEN_SET || resolve(import.meta.dirname, '../../../threads-quality/golden.json');
const MIN_CATCH = Number(process.env.GOLDEN_MIN_CATCH ?? 0.75);
const MAX_FALSE_STOP = Number(process.env.GOLDEN_MAX_FALSE_STOP ?? 0.15);
type Item = { id: number; label: 'bad' | 'good'; text: string; angle: string | null; area: string | null; businessType: string | null; note?: string };
const load = (): Item[] => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : []);
const args = process.argv.slice(2);
if (args[0] === '--add') {
  const label = args[1] as 'bad' | 'good';
  const ni = args.indexOf('--note');
  const note = ni >= 0 ? args[ni + 1] : undefined;
  const ids = args.slice(2, ni >= 0 ? ni : undefined).map(Number).filter((n) => n > 0);
  if (!['bad', 'good'].includes(label) || ids.length === 0) { console.error('使い方: --add bad|good <投稿ID...> [--note 理由]'); process.exit(2); }
  const db = await import('../../server/db'); const d = await db.getDb(); const { sql } = await import('drizzle-orm');
  const rows: any[] = ((await d!.execute(sql`SELECT sp.id, sp.postContent t, sp.angle, p.area, p.businessType bt FROM scheduledPosts sp JOIN projects p ON p.id = sp.projectId WHERE sp.id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)) as any)[0];
  const set = load();
  for (const r of rows) {
    if (set.some((x) => x.id === r.id)) continue; // 足すだけ（入っているものは書き換えない）
    set.push({ id: r.id, label, text: r.t, angle: r.angle, area: r.area, businessType: r.bt, ...(note ? { note } : {}) });
  }
  writeFileSync(FILE, JSON.stringify(set, null, 1));
  console.log(`見本集 ${set.length}本（問題 ${set.filter((x) => x.label === 'bad').length}・良い ${set.filter((x) => x.label === 'good').length}） → ${FILE}`);
  process.exit(0);
}
const set = load();
if (set.length === 0) { console.error(`見本集がありません: ${FILE}`); process.exit(2); }
const { detectQualityProblem } = await import('../../server/qualityDetect');
const { localTalkPlaces } = await import('../../shared/localTalk');
let caught = 0, falseStop = 0; const missed: Item[] = [], stopped: Array<Item & { why: string }> = [];
for (const it of set) {
  const pr = await detectQualityProblem(it.text, { angle: it.angle, places: localTalkPlaces(it.area, null), businessType: it.businessType, votes: Number(process.env.GOLDEN_VOTES ?? 2) });
  if (it.label === 'bad') { if (pr) caught++; else missed.push(it); }
  else if (pr) { falseStop++; stopped.push({ ...it, why: `${pr.why}：${pr.line}` }); }
}
const bad = set.filter((x) => x.label === 'bad').length, good = set.length - bad;
console.log(`問題の文：${caught}/${bad} を拾った（${Math.round((caught / Math.max(1, bad)) * 100)}%・基準 ${MIN_CATCH * 100}%以上）`);
console.log(`良い文　：${falseStop}/${good} を止めた（${Math.round((falseStop / Math.max(1, good)) * 100)}%・基準 ${MAX_FALSE_STOP * 100}%以下）`);
for (const m of missed) console.log(`  見逃し #${m.id}${m.note ? `（${m.note}）` : ''}：${m.text.replace(/\n+/g, '／').slice(0, 90)}`);
for (const s of stopped) console.log(`  止めすぎ #${s.id}：${s.why.slice(0, 70)}｜${s.text.replace(/\n+/g, '／').slice(0, 60)}`);
const ok = caught / Math.max(1, bad) >= MIN_CATCH && falseStop / Math.max(1, good) <= MAX_FALSE_STOP;
console.log(ok ? '合格' : '★基準を下回っています。push しないでください。');
process.exit(ok ? 0 : 1);

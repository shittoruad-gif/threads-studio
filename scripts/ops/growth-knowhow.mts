/**
 * 伸びる投稿・伸びない投稿の実測（運用マニュアルの数字の元）。毎週月曜の点検と、マニュアルの見直しで使う。
 * 2026-12-04 三上様「伸びる投稿と伸びない投稿のノーハウ…随時生かして…マニュアルを作り、それ通りに進めて」。
 *   npx tsx scripts/ops/growth-knowhow.mts [日数=120] > CODE/threads-quality/実測_YYYY-MM-DD.txt
 * 数字は「そのアカウントのその月の中央値の何倍見られたか」の中央値（アカウントの大きさ・時期の差を消す）。
 * 公開から2日以上たった投稿だけ。出力に投稿の本文が入るので、公開リポジトリには保存しない。
 */
const days = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) ?? 120);
const db = await import('../../server/db'); const d = await db.getDb(); const { sql } = await import('drizzle-orm');
const q = async (s: any) => ((await d!.execute(s)) as any)[0] as any[];
const rows = await q(sql`SELECT pa.threadsAccountId a, pa.postContent t, pa.postedAt p, pa.impressions v, pa.likes l, pa.replies r,
    sp.id sid, sp.source, sp.angle, sp.materialGuarantee g, sp.editedByUserAt ed, sp.experimentKey ek, sp.mediaItemId mi
  FROM postAnalytics pa LEFT JOIN scheduledPosts sp ON sp.publishedThreadsPostId = pa.threadsPostId
  WHERE pa.postedAt >= DATE_SUB(NOW(), INTERVAL ${days} DAY) AND pa.postedAt < DATE_SUB(NOW(), INTERVAL 2 DAY) AND pa.threadsAccountId IS NOT NULL`);
const fol = await q(sql`SELECT threadsAccountId a, MIN(followersCount) f0, MAX(followersCount) f1, MIN(capturedOn) d0 FROM followerSnapshots WHERE capturedOn >= DATE_SUB(NOW(), INTERVAL ${days} DAY) GROUP BY threadsAccountId`);
const med = (xs: number[]) => { const s = [...xs].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const D = (x: any) => new Date(x.p);
const key = (x: any) => `${x.a}|${D(x).toISOString().slice(0, 7)}`;
const base = new Map<string, number[]>(); for (const x of rows) (base.get(key(x)) ?? base.set(key(x), []).get(key(x))!).push(Number(x.v));
const bm = new Map<string, number>(); for (const [k, v] of base) if (v.length >= 8) bm.set(k, Math.max(1, med(v)));
const data = rows.filter((x) => bm.has(key(x))).map((x) => {
  const t = String(x.t || ''); const len = Array.from(t.replace(/\s+/g, '')).length; const first = t.trim().split(/\n/)[0] || '';
  return { ...x, t, len, first, ratio: Number(x.v) / bm.get(key(x))!, jh: (D(x).getUTCHours() + 9) % 24, lines: t.trim().split(/\n+/).length,
    q: /[?？]\s*[^\n]{0,6}$/.test(t.trim()), promo: /ご予約|予約|ご相談|お気軽に|お待ちして|プロフィールのリンク|公式LINE|国家資格|当院|当店/.test(t),
    weather: /^.{0,12}(冷え|寒|秋|冬|暑|季節|朝晩)/.test(first) };
});
const P = console.log;
const grp = (name: string, f: (x: any) => string | null, minN = 25, set: any[] = data) => {
  const g = new Map<string, any[]>(); for (const x of set) { const k = f(x); if (k == null) continue; (g.get(k) ?? g.set(k, []).get(k)!).push(x); }
  P(`\n## ${name}`);
  for (const [k, v] of [...g].filter(([, v]) => v.length >= minN).sort((x, y) => med(y[1].map((z) => z.ratio)) - med(x[1].map((z) => z.ratio))))
    P(`${k}\t${v.length}本\t${new Set(v.map((z) => z.a)).size}アカウント\t普段の${med(v.map((z) => z.ratio)).toFixed(2)}倍\t2倍以上${Math.round(v.filter((z) => z.ratio >= 2).length / v.length * 100)}%\t返信つき${Math.round(v.filter((z) => z.r > 0).length / v.length * 100)}%`);
};
const auto = data.filter((x) => x.source === 'auto');
P(`対象 ${data.length}本・${new Set(data.map((x) => x.a)).size}アカウント・直近${days}日（自動 ${auto.length}本）`);
grp('切り口（自動）', (x) => x.angle || '(なし)', 30, auto);
grp('長さ', (x) => x.len <= 40 ? '〜40字' : x.len <= 60 ? '41〜60字' : x.len <= 80 ? '61〜80字' : x.len <= 100 ? '81〜100字' : x.len <= 150 ? '101〜150字' : '151字〜');
grp('行数', (x) => x.lines >= 5 ? '5行〜' : x.lines + '行');
grp('時刻（日本時間）', (x) => String(x.jh).padStart(2, '0') + '時', 40);
grp('問いかけで終わる', (x) => x.q ? '問いかけで終わる' : '終わらない');
grp('宣伝の言葉', (x) => x.promo ? 'あり' : 'なし');
grp('地元の会話の中身', (x) => x.angle !== 'local_talk' ? null : /って言います|呼び|弁[でっ「]|方言/.test(x.t) ? '方言・言い方' : /道|運転|信号|駐車|車/.test(x.t) ? '運転・道' : /食べ|味|名物|ランチ|パン|ラーメン|丼/.test(x.t) ? '食べ物' : /場所|景色|公園|駅|通り|川|海/.test(x.t) ? '場所・景色' : x.weather ? '天気・季節' : 'どの町でも言える話', 12);
grp('試し', (x) => x.ek || null, 12);
grp('写真・動画つき', (x) => x.mi ? 'あり' : 'なし', 10);
const wk = new Map<string, any[]>(); for (const x of rows) { const dt = D(x); dt.setUTCDate(dt.getUTCDate() - dt.getUTCDay()); const k = dt.toISOString().slice(0, 10); (wk.get(k) ?? wk.set(k, []).get(k)!).push(x); }
P('\n## 週ごと（全アカウント）：本数・1本あたり表示の中央値・表示0〜2の割合・返信つき');
for (const [k, v] of [...wk].sort()) P(`${k}\t${v.length}本\t中央値${med(v.map((x) => Number(x.v)))}\t0〜2表示${Math.round(v.filter((x) => Number(x.v) <= 2).length / v.length * 100)}%\t返信つき${Math.round(v.filter((x) => x.r > 0).length / v.length * 100)}%`);
P('\n## フォロワー（期間の最初→いま）'); P(fol.map((x) => `acc${x.a}:${x.f0}→${x.f1}`).join(' '));
const show = (x: any) => `acc${x.a} ${D(x).toISOString().slice(0, 10)} ${x.angle || x.source || '手書き'} 表示${x.v}（${x.ratio.toFixed(1)}倍）返信${x.r}：${x.t.replace(/\n+/g, '／').slice(0, 100)}`;
P('\n## 表示の多い順30'); for (const x of [...data].sort((p, q) => Number(q.v) - Number(p.v)).slice(0, 30)) P(show(x));
P('\n## 返信の多い順20'); for (const x of [...data].sort((p, q) => q.r - p.r).slice(0, 20)) P(show(x));
process.exit(0);

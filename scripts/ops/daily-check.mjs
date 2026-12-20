/**
 * Threads Studio 毎朝の点検。
 *
 * 見るもの:
 *   1. 設定が途中で止まっているお客様（誰が・どの段階か）
 *   2. 自動タスクが動いているか（前回の実行時刻）
 *   3. 担当者の返信待ちになっているご質問
 *   4. 契約中なのに投稿が止まっている方
 *   5. 前日の投稿の中身（何のお店か分からない・地元の会話が多い・悩みだけ・作り話の疑い。番号と数だけ）
 *
 * 使い方: node scripts/ops/daily-check.mjs
 * 認証は Coolify の env から取得するので、事前準備は不要。
 */
import { SignJWT } from 'jose';
import { execFileSync } from 'node:child_process';

// Coolify(8000番)は外から閉じているので、ssh で入って VPS 内の localhost を呼ぶ（トークンは標準入力で渡す）
const coolifyGet = (path) => JSON.parse(execFileSync('ssh', [
  '-i', `${process.env.HOME}/.ssh/id_ed25519`, '-o', 'BatchMode=yes', 'root@163.44.103.9',
  `curl -s -H @- http://localhost:8000${path}`,
], { input: `Authorization: Bearer ${process.env.COOLIFY_TOKEN}\n`, maxBuffer: 1 << 26 }).toString());
const APP_UUID = 'g89zg5s4u6xr08gp2b0dptcn';
const BASE = 'https://threads-studio.com';
const ADMIN_OPENID = 'email_momen_t421@yahoo.co.jp';

async function env() {
  const list = coolifyGet(`/api/v1/applications/${APP_UUID}/envs`);
  const out = {};
  for (const e of list) if (!(e.key in out)) out[e.key] = e.value;
  return out;
}

async function main() {
  if (!process.env.COOLIFY_TOKEN) {
    console.error('COOLIFY_TOKEN が未設定です。');
    process.exit(1);
  }
  const e = await env();
  const secret = new TextEncoder().encode(e.JWT_SECRET);
  const mint = (openId) => new SignJWT({ openId, appId: e.VITE_APP_ID, name: 'ops' })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('20m').sign(secret);
  const admin = await mint(ADMIN_OPENID);
  const get = async (proc, input = null) => {
    const r = await fetch(`${BASE}/api/trpc/${proc}?batch=1&input=` + encodeURIComponent(JSON.stringify({ "0": { json: input } })), { headers: { Cookie: `app_session_id=${admin}` } });
    const j = await r.json();
    if (j[0]?.error) throw new Error(`${proc}: ${j[0].error.json?.message}`);
    return j[0]?.result?.data?.json;
  };

  const today = new Date().toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' });
  console.log(`===== Threads Studio 点検 ${today} =====\n`);

  // ── 1. 設定が途中で止まっているお客様
  const stuck = await get('admin.listStuckUsers');
  const all = await get('admin.getAllUsers');
  const byId = new Map((all || []).map(u => [u.id, u]));
  console.log(`■ 設定が途中で止まっているお客様: ${stuck.length}件`);
  for (const s of stuck) {
    const u = byId.get(s.userId);
    const age = u?.createdAt ? Math.floor((Date.now() - new Date(u.createdAt).getTime()) / 86400000) : '?';
    // LINE連携の有無（案内がLINEで届くかメールか）
    let linked = false;
    try {
      const uj = await mint(`email_${s.email}`);
      const r = await fetch(`${BASE}/api/trpc/lineNotify.getStatus?batch=1&input=` + encodeURIComponent(JSON.stringify({ "0": { json: null } })), { headers: { Cookie: `app_session_id=${uj}` } });
      linked = Boolean((await r.json())[0]?.result?.data?.json?.linked);
    } catch { /* 判定できなくても続ける */ }
    const route = linked ? 'LINEで案内' : (age > 30 ? '案内対象外(30日超)' : 'メールで案内');
    // ★登録から1日以上、一歩も進んでいない方は運営から個別にお声がけする。案内メールでは動かない（2026-09-08 三上様指示）
    // お電話では受けない。まずLINEで「お困りの画面のスクリーンショット」をお願いし、文字で解決しなければZoom（2026-09-09 三上様指示）
    // 案内OFF（運営が意図して外した方。例：2026-09-09 比嘉美和様）には付けない
    const phone = s.noAction && s.notifyEnabled && typeof age === 'number' && age >= 1 && age <= 30 ? ' / ★何も進んでいない→LINEでお声がけ' : '';
    console.log(`  ${String(s.name || '(名前なし)').padEnd(14)} ${String(s.email).padEnd(32)} ${s.key.padEnd(24)} 登録${age}日 / ${route}${s.notifyEnabled ? '' : ' / 案内OFF'}${phone}`);
  }
  if (stuck.length === 0) console.log('  なし（全員、設定が整っています）');
  const phoneList = stuck.filter((s) => s.noAction && s.notifyEnabled);
  if (phoneList.length > 0) console.log(`  → LINEでお声がけ（スクショをお願いする）: ${phoneList.map((s) => s.name || s.email).join('、')}`);

  // ── 1.5 業種と登録内容のズレ（呉服店に整体の選択肢が入っていた・2026-09-06 三上様指示）
  try {
    const mm = await get('admin.listIndustryMismatches');
    console.log(`\n■ 業種と登録内容のズレ: ${mm.length}件`);
    for (const m of mm.slice(0, 10)) {
      console.log(`  ${String(m.name || '').padEnd(12)} ${String(m.email || '').padEnd(32)} ${m.storeName || ''}（${m.businessType || '業種不明'}）`);
      console.log(`    ${m.summary}`);
    }
    if (mm.length === 0) console.log('  なし');
  } catch (e) {
    console.log(`\n■ 業種と登録内容のズレ: 取得できませんでした（${String(e).slice(0, 80)}）`);
  }

  // ── 2. 担当者の返信待ち
  const q = await get('admin.listQuestions', { needsHumanOnly: true });
  const waiting = (q?.questions || []).filter(x => !x.repliedAt && !x.handledAt);
  console.log(`\n■ 担当者の返信待ち: ${waiting.length}件`);
  for (const w of waiting.slice(0, 10)) {
    console.log(`  #${w.id} ${String(w.question).replace(/\s+/g, ' ').slice(0, 70)}`);
  }
  if (waiting.length === 0) console.log('  なし');

  // ── 2.5 見送りが続いているお客様（2026-09-24 三上様指示「何度も却下しているところは徹底的にフォロー」）
  try {
    const rd = (await get('admin.repeatDecliners')) || [];
    console.log(`\n■ ★見送りが続いているお客様（直近7日に3回以上）: ${rd.length}件`);
    const ST = { pending: '足す案を三上様のLINEへ送付ずみ（判断待ち）', applied: '足した', skipped: '見送り', undone: '元に戻した', no_url: '★ホームページ未登録→夜間整備で検索して案を作る', no_new: 'HPに新しい材料なし→先生に直接伺う段階' };
    // HPを検索して見つからなかった方はそのままでよい（2026-10-07 三上様）。検索し直さない・朝の報告にも載せない
    const HP_SEARCHED_NONE = new Set([25, 29, 31]); // 29：10/9 夜間整備で検索（オンラインのダイエット講師・専用HPなし）
    for (const t of rd) {
      const p = t.latestProposal;
      // acc29 は別事業のHPで作った案 #23 を 10/9 に「skipped」にしたため、最新の案が skipped のままでも同じ扱い
      // 37：HPは登録に無いが、10/26 に doisekkotsuin.com から作った案 #27 を足し済み。20:30 のフォローは登録のHPしか見ないので no_url を作り直す
      const HP_FOUND_ADDED = new Set([37]);
      const st = (p?.status === 'no_url' || p?.status === 'skipped') && HP_SEARCHED_NONE.has(Number(t.accountId)) ? 'HPなし（検索済み）→そのままでよい'
        : p?.status === 'no_url' && HP_FOUND_ADDED.has(Number(t.accountId)) ? '検索したHPから足した（案は済）→方向性を先生に伺うかは三上様の判断待ち'
        : p ? (ST[p.status] || p.status) : '20:30のフォローで案を作る';
      console.log(`  @${t.username}（${t.userName}） 見送り${t.declines}回／公開${t.published}件 → ${st}`);
    }
    if (rd.length === 0) console.log('  なし');
  } catch (e) {
    console.log(`\n■ 見送りが続いているお客様: 取得できませんでした（${String(e).slice(0, 80)}）`);
  }

  // ── 2.6 ネタ帳の残り（2026-09-30・フォームで教えていただいた話を1本に1つずつ使う）
  try {
    const ml = (await get('admin.materialLedgers')) || [];
    if (ml.length > 0) {
      const low = ml.filter((m) => m.available <= 1);
      console.log(`\n■ ネタ帳: ${ml.length}店（残り1件以下 ${low.length}店）`);
      for (const m of ml) {
        const next = m.nextFreeAt ? ` / 次に使えるのは${new Date(m.nextFreeAt).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' })}` : '';
        console.log(`  ${m.storeName}（user ${m.userId}） 使える${m.available}件／お休み中${m.cooling}件／見送り${m.declined}件${next}${m.available <= 1 ? ' → ★ネタ切れ間近：フォームのリンクを送るか三上様に確認' : ''}`);
      }
    }
  } catch (e) {
    console.log(`\n■ ネタ帳: 取得できませんでした（${String(e).slice(0, 80)}）`);
  }

  // ── 2.7 前日の投稿の中身（2026-12-14 三上様「全体的におかしい。何のアカウントか分からない」）
  //   契約中のアカウントの前日（JST）の公開分を数え、印の付いたアカウントだけ出す。本文は出さない（投稿の番号と数だけ）
  try {
    const au = await get('admin.postIdentityAudit', {});
    const flagged = (au?.accounts || []).filter((a) => a.flagged);
    console.log(`\n■ 前日（${au?.date}）の投稿の中身: 印 ${flagged.length}件／${(au?.accounts || []).length}アカウント`);
    const ids = (xs) => (xs.length ? `（#${xs.join(' #')}）` : '');
    for (const a of flagged) {
      const parts = [];
      if (a.identityApplies) parts.push(`何のお店か分からない ${a.noIdentityIds.length}/${a.total}${ids(a.noIdentityIds)}`);
      if (a.localTalkIds.length > 0) parts.push(`地元の会話 ${a.localTalkIds.length}/${a.total}${ids(a.localTalkIds)}`);
      if (a.worryOnlyIds.length > 0) parts.push(`悩みだけ ${a.worryOnlyIds.length}${ids(a.worryOnlyIds)}`);
      if (a.fabricationIds.length > 0) parts.push(`★作り話の疑い ${a.fabricationIds.length}${ids(a.fabricationIds)}`);
      console.log(`  account ${a.accountId} @${a.username}：${a.reasons.join('・')}`);
      console.log(`    ${parts.join(' / ')}`);
    }
    if (flagged.length === 0) console.log('  なし');
    else console.log('  → 作り話の疑いは本文を確かめて、本当に無かった話なら取り消しを検討。ほかは生成の検査（shared/businessIdentity.ts）で翌日以降に減るはず。続くアカウントは登録の業種・強みを見直す');
  } catch (e) {
    console.log(`\n■ 前日の投稿の中身: 取得できませんでした（${String(e).slice(0, 80)}）`);
  }

  // ── ★公開が止まっているお客様（2026-12-20：しらが様が承認待ちのまま11/11から0本だった）
  try {
    const dr = await get('admin.postDrought', { days: 3 });
    const list = dr?.accounts || [];
    console.log(`\n■ ★3日以上1本も公開されていない有料のアカウント: ${list.length}件`);
    for (const a of list) {
      const last = a.lastPostedAt ? new Date(a.lastPostedAt).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' }) : 'なし';
      console.log(`  @${a.username}（${a.name}）最後の公開 ${last} / 承認切れ${a.approvalExpired}件 / 失敗${a.failed}件`);
    }
    if (list.length === 0) console.log('  なし');
    else console.log('  → 承認切れが続く方は「公開前の確認」をオフにするかのお伺いを、失敗は連携の切れを、その日のうちに三上様へ');
  } catch (e) {
    console.log(`\n■ 公開が止まっているお客様: 取得できませんでした（${String(e).slice(0, 80)}）`);
  }

  // ── 3. 直近のご質問（自動応答が答えられているか）
  const recent = await get('admin.listQuestions', { limit: 30 });
  const rq = recent?.questions || [];
  const all24 = rq.filter(x => Date.now() - new Date(x.createdAt).getTime() < 86400000);
  // ★「投稿の材料」はご質問ではない（お客様が実績やエピソードを送ってくださったもの）。
  //   aiConfident=0 で記録されるが、その場で「実績として登録」をお出ししているので、
  //   「答えられなかったご質問」に混ぜると毎朝の数が実態とずれる（2026-09-19）。
  const material = all24.filter(x => x.category === '投稿の材料');
  const last24 = all24.filter(x => x.category !== '投稿の材料');
  const unanswered = last24.filter(x => x.aiConfident !== 1);
  console.log(`\n■ 24時間のご質問: ${last24.length}件（うち自動で答えられなかったもの ${unanswered.length}件）`);
  for (const x of unanswered.slice(0, 5)) {
    console.log(`  ${String(x.question).replace(/\s+/g, ' ').slice(0, 70)}`);
  }
  if (material.length > 0) {
    console.log(`\n■ 24時間に届いた投稿の材料: ${material.length}件（ご質問ではありません）`);
    for (const x of material.slice(0, 5)) {
      console.log(`  ${String(x.userName || x.userId || '')} ${String(x.question).replace(/\s+/g, ' ').slice(0, 60)}`);
    }
    console.log('  ※「実績として登録」を押していただけたかは、お店の情報の実績欄で確認できます');
  }
  console.log(`  分類の多い順: ${(recent?.categoryCounts || []).slice(0, 5).map(c => `${c.category}(${c.count})`).join(' / ') || 'なし'}`);

  // ── 4. 契約中の方の投稿状況
  console.log('\n■ 契約中の方の設定');
  for (const u of all || []) {
    const plan = u.subscription?.planId || u.planId;
    if (!plan || plan === 'free') continue;
    // ★解約が済んだ方は「契約中」に出さない（2026-11-10：氷見様・比嘉優様が解約後も並び、0本を「枠の欠け」と見誤りかけた）
    if ((u.subscriptionStatus ?? u.subscription?.status) === 'canceled') continue;
    try {
      const uj = await mint(`email_${u.email}`);
      const call = async (proc) => {
        const r = await fetch(`${BASE}/api/trpc/${proc}?batch=1&input=` + encodeURIComponent(JSON.stringify({ "0": { json: null } })), { headers: { Cookie: `app_session_id=${uj}` } });
        const j = await r.json();
        return j[0]?.error ? null : j[0]?.result?.data?.json;
      };
      const s = await call('autoPost.getSettings');
      const accs = await call('threads.list');
      const pjs = await call('project.list');
      // ★トライアルを有料に持っていくための印（2026-09-19 三上様「フリー／トライアルを有料に」）。
      //   カード登録つきの7日間トライアル中（trialEndsAt あり）で公開0本のお客様は、価値を一度も見ないまま
      //   無料期間が終わって解約になりやすい。担当者から早めにお声がけする。
      //   PROST2026 等の forever_free クーポン契約（trialEndsAt なし）は三上様の指示で対象外（9/19「このクライアントは無視で大丈夫」）。
      let trialFlag = '';
      if (u.subscriptionStatus === 'trialing' && u.trialEndsAt) {
        const hist = (await call('autoPost.getHistory')) || [];
        const posted = Array.isArray(hist) ? hist.filter((h) => h.status === 'posted').length : 0;
        const daysLeft = Math.ceil((new Date(u.trialEndsAt).getTime() - Date.now()) / 86400000);
        if (posted === 0) trialFlag += ` / ★トライアル中で公開0本（残り${daysLeft}日）→担当者からお声がけ`;
      } else if (u.subscriptionStatus === 'trialing') {
        // 期限なしのお試し（PROST2026 等・課金なし）。有料の契約と見分けられるよう印だけ付ける（2026-09-26）
        trialFlag += ' / 課金なしのお試し';
      }
      const FREQ = { daily: '1日1回', twice_daily: '1日2回', three_daily: '1日3回' };
      // ★「未紐づけ」は、お店の情報が複数あるときだけ困りごとになる。
      //   情報が1件しかなければ、アプリはその1件を使うので実害はない
      //   （server/nextAction.ts も accounts > usable のときだけご案内している）。
      //   条件を付けずに出していたため、問題のない方まで毎朝★が付いていた。
      const usable = (pjs || []).filter(p => !String(p.id).startsWith('demo_') && p.businessType && p.area && p.target && p.strength);
      const unlinked = (accs || []).filter(a => !a.defaultProjectId).length;
      const risky = unlinked > 0 && (accs || []).length > usable.length;
      console.log(`  ${String(u.name || '').padEnd(14)} ${plan.padEnd(16)} 自動投稿:${s?.autoPostEnabled ? FREQ[s.autoPostFrequency] || s.autoPostFrequency : 'OFF'} / 公開前確認:${s?.autoPostRequireApproval ? 'する' : 'しない'} / 連携${(accs || []).length}件${risky ? ` (★お店の情報が未紐づけ${unlinked}件・取り違えの恐れ)` : ''}${trialFlag}`);
    } catch (err) {
      console.log(`  ${u.name}: 取得できず (${String(err.message).slice(0, 40)})`);
    }
  }

  // ★LINEの月間通数の残り（2026-09-09に無料枠200通を使い切り、24時間ぶんの
  //   お知らせがどなたにも届かなかった。使い切る前に気づけるようにする）
  try {
    const tk = e.LINE_NOTIFY_CHANNEL_ACCESS_TOKEN;
    if (tk) {
      const h = { Authorization: `Bearer ${tk}` };
      const [qr, cr] = await Promise.all([
        fetch('https://api.line.me/v2/bot/message/quota', { headers: h }),
        fetch('https://api.line.me/v2/bot/message/quota/consumption', { headers: h }),
      ]);
      const q = await qr.json();
      const c = await cr.json();
      const used = Number(c.totalUsage ?? 0);
      console.log('\n■ LINEの月間通数');
      if (q.type === 'limited' && typeof q.value === 'number') {
        const left = Math.max(0, q.value - used);
        const low = left <= Math.ceil(q.value * 0.1);
        console.log(`  残り ${left} 通 / 上限 ${q.value} 通（使用 ${used} 通）${low ? '  ★残り1割を切っています。プラン変更を検討してください' : ''}`);
      } else {
        console.log(`  上限なし（使用 ${used} 通）`);
      }
    }
  } catch (err) {
    console.log(`\n■ LINEの月間通数: 取得できず (${String(err.message).slice(0, 40)})`);
  }

  console.log('\n===== 点検おわり =====');
}

main().catch(e => { console.error('点検に失敗:', e.message); process.exit(1); });

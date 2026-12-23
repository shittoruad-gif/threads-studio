// ローカルQA専用：LINEの「はじめの設定」20問を「これでOK／スキップ」で最後（登録→自動投稿の案内）まで進める。
// 送信はせず、返す内容を表示するだけ。夜間整備の「はじめの設定20問を最後まで通せるか」の確認用。
// 使い方：env -u DATABASE_URL QA_SAFE_MODE=1 LINE_NOTIFY_CHANNEL_ACCESS_TOKEN=dummy-local npx tsx scripts/ops/line-setup-walk.mjs
import 'dotenv/config';
const U = process.env.SWEEP_LINE_USER || 'Unightqa0903test';
const { handlePostback, handleFreeText } = await import('../../server/lineChatHandler.ts');
const db = await import('../../server/db.ts');
await db.clearLineChatState(U);
let r = await handlePostback(U, 'c=start&mode=store');
for (let i = 0; i < 30; i++) {
  const msgs = Array.isArray(r) ? r : [];
  const last = msgs.at(-1);
  const text = msgs.map(m => m?.text ?? `[${m?.type}] ${m?.altText ?? ''}`).join(' || ').replace(/\n/g, ' / ');
  const items = msgs.flatMap(m => m?.quickReply?.items ?? []).map(x => x.action);
  console.log(`#${i} ${text.slice(0, 160)}\n   «${items.map(a => a.label).join('|')}»`);
  if (!msgs.length) { console.log('★無反応'); break; }
  const ok = items.find(a => /これでOK|次へ|このまま|スキップ|あとで|保存/.test(a.label))
    ?? items.find(a => !/やめる|中断|担当者|メニュー|戻る/.test(a.label) && (a.type === 'postback' || a.type === 'message'));
  // 2026-12-23：前回の答えが無い新規の方は、文で答える質問でボタンが「戻る」だけになる。見本の答えを送って進める
  if (!ok && items.length && items.every(a => /戻る|中断|やめる|担当者|メニュー/.test(a.label)) && !/設定が終わりました/.test(text)) {
    const answer = /どこにありますか|エリア|地域/.test(text) ? '岡山市北区京橋町' : /店名|お名前|屋号/.test(text) ? '夜間確認院' : '仕事帰りの方が多く、一人ひとりの話を聞く時間を取っています';
    console.log(`   → 送る「${answer}」`);
    r = await handleFreeText(U, answer);
    continue;
  }
  if (!ok) { console.log('END（押すボタンなし）'); break; }
  if (/やっぱり/.test(ok.label)) { console.log('END（登録まで完了）'); break; }
  // 12/4〜 設定の終わりの先頭ボタンが「パソコン用リンクをメールで」になり、押し続けると連携の案内を往復するため、ここで止める
  if (/設定が終わりました/.test(text)) { console.log('END（設定の完了まで到達）'); break; }
  console.log(`   → 押す「${ok.label}」 ${ok.type} ${ok.data ?? ok.text}`);
  r = ok.type === 'postback' ? await handlePostback(U, ok.data) : await handleFreeText(U, ok.text);
}
process.exit(0);

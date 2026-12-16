/**
 * Meta AI 呼びかけ投稿を「Threadsアプリから1タップで投稿してもらう」ためのLINE案内。
 *
 * ★背景（2026-09-06 実測）：APIから投稿した「@meta.ai …」は、Threads側でメンション（リンク）に
 *   ならず、Meta AIは返事をしない（自動投稿8件すべて返事ゼロ／アプリからの手動投稿16件は全件返事あり）。
 *   Threads公式の「投稿インテント」（https://www.threads.com/intent/post?text=…）を開くと、
 *   Threadsアプリの投稿画面が文章入りで開き、@meta.ai がメンションとして認識される
 *   （三上様が実機で確認）。よって呼びかけ投稿は自動公開せず、毎朝10時にLINEでボタンを届ける。
 *
 * - 対象：公式LINEがつながっていて、Meta AI呼びかけ投稿がON、プロ・ビジネス（1日2件以上）の方
 * - アカウントごとに1通（店舗名・アカウント名を明記。ログイン中のアカウントに投稿されるため）
 * - ライトの方には送らない（設定画面・LINE設定で「プロ・ビジネスで使えます」と案内）
 */
import * as db from "./db";
import { parseOwnerRules } from "../shared/ownerRules";
import { buildMetaAiCallPost, buildMetaAiCallPostOfKind, callAreaCityOnlyByRules, callNoAreaByRules, splitDailyQuota, chooseMetaAiCall, META_AI_CALL_CHOICE, type MetaAiCallHistoryItem, type MetaAiCallKind } from "../shared/metaAiAsk";
import { effectiveAccountSettings } from "../shared/accountSettings";
import { getPlan, resolveEffectivePlanId } from "../shared/plans";

const JST = 9 * 3600 * 1000;

/** Threadsアプリの投稿画面を文章入りで開くURL（LINEからは外部ブラウザ経由でアプリが起動する） */
export function buildThreadsIntentUrl(text: string): string {
  return `https://www.threads.com/intent/post?text=${encodeURIComponent(text)}&openExternalBrowser=1`;
}

export interface MetaAiCallMessageInput {
  username: string;
  storeName?: string | null;
  text: string;
  /** 「別の質問で投稿する」ボタンの文（2026-10-07・選べると出していただきやすい） */
  alt?: string | null;
  /** 今朝の自動投稿がメンションにならなかった方への「やり直し」案内 */
  redo?: boolean;
}

/** 手順の絵（GitHub Pages・https必須）。①LINEの緑のボタン → ②Threadsで「投稿」 */
export const META_AI_CALL_HOWTO_IMAGE = "https://shittoruad-gif.github.io/shittoru-service-docs/img/metaai-call-howto.png";

function callBubble(p: MetaAiCallMessageInput, withHero: boolean) {
  const store = String(p.storeName ?? "").replace(/\s*[\r\n]+\s*/g, "／").trim();
  const acct = `@${p.username}${store ? `（${store}）` : ""}`;
  const url = buildThreadsIntentUrl(p.text);
  const title = p.redo ? "今朝の分を、アプリからもう一度" : "今日のMeta AI呼びかけ投稿";
  return {
    type: "bubble",
    size: "mega",
    ...(withHero ? { hero: { type: "image", url: META_AI_CALL_HOWTO_IMAGE, size: "full", aspectRatio: "1040:680", aspectMode: "cover" } } : {}),
    body: {
      type: "box", layout: "vertical", spacing: "md",
      contents: [
        { type: "text", text: title, weight: "bold", size: "md", color: "#13343B", wrap: true },
        { type: "text", text: "やることは2つだけです。\n1. 下の緑のボタンを押す（Threadsが開き、文章は入っています）\n2. 画面右下の「投稿」を押す", size: "sm", color: "#13343B", wrap: true },
        { type: "separator" },
        { type: "text", text: `投稿するアカウント：${acct}`, size: "xs", color: "#0E8388", weight: "bold", wrap: true },
        { type: "text", text: p.text.slice(0, 300), size: "xs", color: "#6B7A78", wrap: true },
        ...(p.alt ? [
          { type: "separator" },
          { type: "text", text: `別の質問：${p.alt.slice(0, 300)}`, size: "xs", color: "#6B7A78", wrap: true },
        ] : []),
      ],
    },
    footer: {
      type: "box", layout: "vertical", spacing: "sm",
      contents: [
        { type: "button", style: "primary", color: "#0E8388", height: "md",
          action: { type: "uri", label: "Threadsアプリで投稿する", uri: url } },
        ...(p.alt ? [{ type: "button", style: "secondary", height: "sm",
          action: { type: "uri", label: "別の質問で投稿する", uri: buildThreadsIntentUrl(p.alt) } }] : []),
      ],
    },
  };
}

/**
 * 1人分をまとめて2通にする：カード1通（複数アカウントは横に並べたカルーセル）＋説明文1通。
 * ★2026-09-07 三上様指摘「3アカウントだと同じ文章が何個も届く」→ アカウント数に関係なく2通。
 */
export function buildMetaAiCallBundle(items: MetaAiCallMessageInput[]): unknown[] {
  if (items.length === 0) return [];
  const redo = items.some((i) => i.redo);
  const bubbles = items.slice(0, 10).map((p, i) => callBubble(p, i === 0));
  const flex = {
    type: "flex",
    altText: `${redo ? "今朝の分を、アプリからもう一度" : "今日のMeta AI呼びかけ投稿"}：緑のボタンを押して「投稿」を押すだけです${items.length > 1 ? `（${items.length}アカウント分）` : ""}`,
    contents: bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles },
  };
  const names = items.map((p) => {
    const store = String(p.storeName ?? "").replace(/\s*[\r\n]+\s*/g, "／").trim();
    return `@${p.username}${store ? `（${store}）` : ""}`;
  }).join("・");
  const note =
    (redo
      ? "今朝の自動投稿は、Threadsの決まりでMeta AIに届きませんでした（自動投稿からだと@meta.aiが効かないため）。すみません。上のボタンからアプリで出し直すと届きます。今朝の投稿は消さなくて大丈夫です。\n\n"
      : "") +
    (items.some((i) => i.alt) ? "質問は2つから選べます。どちらか1つだけ投稿してください（2つとも出すと、同じ日に似た投稿が並びます）。\n\n" : "") +
    "これは、Meta AI（Threadsの中のAI）に質問する投稿です。地元の話題や、お客様が来店前に気になることを聞くと、Meta AIがコメント欄で答えてくれます。見た方の役に立つ投稿になり、地元の方にお店のアカウントを知ってもらうきっかけになります。質問の内容は毎日変わります。\n\n" +
    "Meta AIの答えは間違うことがあります。していないサービスや言い過ぎの表現が書かれていたら、その返信の「…」から非表示にできます。\n\n" +
    (items.length > 1
      ? `カードは${items.length}枚（${names}）あります。横にめくって、それぞれのアカウントでログインした状態でボタンを押してください。開いた画面の上の名前がカードのアカウントと同じなら、そのまま「投稿」で大丈夫です。\n\n`
      : `開いた画面の上に出る名前が ${names} なら、そのまま「投稿」で大丈夫です。別の名前なら、Threadsアプリでお店のアカウントに切り替えてから、もう一度ボタンを押してください。\n\n`) +
    "分からなければ、このままここに送ってください。";
  return [flex, { type: "text", text: note }];
}

/** 1アカウント分（後方互換） */
export function buildMetaAiCallMessages(p: MetaAiCallMessageInput): unknown[] {
  return buildMetaAiCallBundle([p]);
}

function eligibleProjectsOf(projects: any[]): any[] {
  return (projects || []).filter((p) =>
    !String(p.id).startsWith("demo_") && p.businessType && p.area && p.target && p.mainProblem && p.strength,
  );
}

function callSourceOf(project: any) {
  let menu: string[] | null = null;
  try {
    const cr = project.counselingResult ? JSON.parse(project.counselingResult) : null;
    menu = Array.isArray(cr?.menu) ? cr.menu : null;
  } catch { menu = null; }
  return {
    storeName: project.storeName, businessType: project.businessType, area: project.area,
    localTerms: project.localTerms, target: project.target, mainProblem: project.mainProblem, menu,
  };
}

/** その方の、アカウントごとの「今日の呼びかけ文」を組み立てる（送らない） */
export async function buildTodayCallsForUser(userId: number, dayIndex: number, opts: { onPause?: (username: string) => void; onLight?: (username: string) => void } = {}): Promise<Array<{ accountId: number; username: string; storeName: string | null; text: string; alt?: string | null }>> {
  const user: any = await db.getUserById(userId);
  if (!user || user.isDemoMode) return [];
  if (user.metaAiAskEnabled === false) return [];
  const sub = await db.getSubscriptionByUserId(userId);
  const plan = getPlan(resolveEffectivePlanId(sub?.planId, sub?.status));
  const maxPerDay = Number(plan?.features?.maxAutoPostsPerDay ?? 0);
  if (splitDailyQuota(maxPerDay, true).call <= 0) return []; // ライト・自動投稿なしは対象外
  const projects = eligibleProjectsOf(await db.getProjectsByUserId(userId));
  if (projects.length === 0) return [];
  const accounts: any[] = await db.getActiveThreadsAccounts(userId);
  const common = await db.getAutoPostSettings(userId);
  const out: Array<{ accountId: number; username: string; storeName: string | null; text: string; alt?: string | null }> = [];
  const chosenKinds = new Set<MetaAiCallKind>();
  for (const acct of accounts) {
    const eff = effectiveAccountSettings(common as any, acct);
    if (!eff.autoPostEnabled) continue;
    // ★慣らし運転中のアカウントには呼びかけボタンを送らない（2026-09-10 三上様判断＝案A）。
    //   呼びかけ投稿はご自身の手で出していただくぶん「その日の1件」に数えられるため、
    //   慣らし中（1日1〜2件）に送ると、承認済みの自動投稿が押し出されて見送りになる
    //   （2026-09-09 比嘉様で実際に発生）。慣らしを抜けたら通常どおり届く。
    let full: any = null;
    try {
      const { rampForAccount } = await import("./accountRampCheck");
      full = await db.getThreadsAccountById(Number(acct.id));
      if (full && (await rampForAccount(full, 99)).capped) continue;
    } catch { /* 判定できないときは従来どおり送る */ }
    // ★止めていたアカウント（従来の「7日間使われていないので停止」・ご本人のOFF）には送らない。
    if (full?.metaAiCallPausedAt) continue;
    // このアカウントの @meta.ai 投稿（直近60日・表示回数つき）。種類の選び方と「使われているか」の両方に使う
    const history = full && process.env.QA_SAFE_MODE !== "1" ? await fetchCallHistory(full) : null;
    // ★使われていないアカウント（2026-10-07 三上様「リーチを広げる最大限のことを」で変更）。
    //   以前は7日間使われなければ止めていた（25アカウント中12が停止）。止めずに3日に1回に減らし、
    //   使われたら毎日に戻す。3日に1回にしてからも28日続けて使われなければ、従来どおり止める。
    let lightNow = false;
    if (full && history) {
      const linkedDays = (Date.now() - new Date(full.createdAt).getTime()) / 86400000;
      // ★再開してから7日間は減らさない（再開した翌朝にすぐまた止まっていた・2026-10-06）
      const resumedDays = full.metaAiCallResumedAt ? (Date.now() - new Date(full.metaAiCallResumedAt).getTime()) / 86400000 : Infinity;
      const lastUsed = history.reduce((m, h) => Math.max(m, h.at.getTime()), 0);
      const usedRecently = lastUsed >= Date.now() - UNUSED_PAUSE_DAYS * 86400000;
      const lightAt = full.metaAiCallLightAt ? new Date(full.metaAiCallLightAt).getTime() : null;
      if (lightAt != null && lastUsed >= lightAt) {
        await db.updateThreadsAccount(Number(acct.id), { metaAiCallLightAt: null } as any).catch(() => {});
        console.log(`[MetaAiCall] @${acct.threadsUsername} は使われたので毎日に戻す`);
      } else if (lightAt != null && Date.now() - lightAt >= LIGHT_THEN_PAUSE_DAYS * 86400000) {
        await db.updateThreadsAccount(Number(acct.id), { metaAiCallPausedAt: new Date() } as any);
        console.log(`[MetaAiCall] @${acct.threadsUsername} は3日に1回にしてから${LIGHT_THEN_PAUSE_DAYS}日使われていないため送信停止`);
        opts.onPause?.(String(acct.threadsUsername));
        continue;
      } else if (lightAt != null) {
        lightNow = true;
      } else if (!usedRecently && linkedDays >= UNUSED_PAUSE_DAYS && resumedDays >= UNUSED_PAUSE_DAYS) {
        await db.updateThreadsAccount(Number(acct.id), { metaAiCallLightAt: new Date() } as any);
        console.log(`[MetaAiCall] @${acct.threadsUsername} は${UNUSED_PAUSE_DAYS}日間使われていないため3日に1回に減らす`);
        opts.onLight?.(String(acct.threadsUsername));
        lightNow = true;
      }
    }
    if (lightNow && !isLightDay(dayIndex, Number(acct.id))) continue;
    const pinned = acct.defaultProjectId ? projects.find((p) => p.id === acct.defaultProjectId) : null;
    const project = pinned || projects[dayIndex % projects.length];
    // ★お客様が書き方の決まりで「呼びかけは町名なしで」と決めたアカウントは市区町村まで（2026-10-22 #60）
    let cityOnly = false;
    let noArea = false;
    try {
      const rules = parseOwnerRules(full?.ownerRules ?? acct.ownerRules);
      cityOnly = callAreaCityOnlyByRules(rules);
      // ★「地名は書かない」「地元ではなく全国の方に向けて」と決めたアカウントは、地域を使わない（2026-12-16 acc45）
      noArea = callNoAreaByRules(rules);
    } catch { cityOnly = false; noArea = false; }
    const src = { ...callSourceOf(project), focus: acct.callFocus ?? null, cityOnly, noArea };
    // ★アカウントごとにずらす（同じお店の2アカウントが同じ日に同じ種類の質問にならないように）
    const choice = chooseMetaAiCall(src, history ?? [], dayIndex * 31 + Number(acct.id), new Date(), chosenKinds);
    if (!choice) continue;
    chosenKinds.add(choice.kind);
    if (choice.alt) chosenKinds.add(choice.alt.kind);
    console.log(`[MetaAiCall] 選んだ種類 @${acct.threadsUsername} ${choice.why}${lightNow ? '（3日に1回の日）' : ''}`);
    out.push({ accountId: Number(acct.id), username: String(acct.threadsUsername), storeName: project.storeName ?? null, text: choice.text, alt: choice.alt?.text ?? null });
  }
  return out;
}

/** この日数、呼びかけ投稿が無ければ3日に1回に減らす */
export const UNUSED_PAUSE_DAYS = 7;
/** 3日に1回にしてから、この日数使われなければ止める */
export const LIGHT_THEN_PAUSE_DAYS = 28;
/** 3日に1回の間隔 */
export const LIGHT_EVERY_DAYS = 3;

export function isLightDay(dayIndex: number, accountId: number): boolean {
  return (dayIndex + accountId) % LIGHT_EVERY_DAYS === 0;
}

/**
 * このアカウントの @meta.ai 投稿（直近60日）と表示回数。取れなければ null（＝従来どおり送る・減らさない）。
 * 表示回数は公開から24時間たったものだけ数える（伸びきっていない数字で種類を判断しない）。
 */
export async function fetchCallHistory(full: { accessToken?: string | null }): Promise<MetaAiCallHistoryItem[] | null> {
  if (!full?.accessToken) return null;
  try {
    const since = Math.floor((Date.now() - META_AI_CALL_CHOICE.repeatTextDays * 86400000) / 1000);
    const r: any = await (await fetch(`https://graph.threads.net/v1.0/me/threads?fields=id,text,timestamp&since=${since}&limit=100&access_token=${full.accessToken}`)).json();
    if (r?.error || !Array.isArray(r?.data)) return null;
    const posts = (r.data as any[]).filter((p) => /@meta\.ai/.test(String(p.text ?? "")));
    const out: MetaAiCallHistoryItem[] = [];
    for (let i = 0; i < posts.length; i++) {
      const p = posts[i];
      const at = new Date(p.timestamp);
      let views: number | null = null;
      if (i < 20 && Date.now() - at.getTime() >= 86400000) {
        try {
          const x: any = await (await fetch(`https://graph.threads.net/v1.0/${p.id}/insights?metric=views&access_token=${full.accessToken}`)).json();
          const v = x?.data?.find((m: any) => m.name === "views")?.values?.[0]?.value;
          views = typeof v === "number" ? v : null;
        } catch { views = null; }
      }
      out.push({ text: String(p.text), views, at });
    }
    return out;
  } catch {
    return null;
  }
}

export function todayIndexJst(): number {
  return Math.floor((Date.now() + JST) / 86400000);
}

/** 毎朝10:00 JST：対象の方全員に「今日の呼びかけ文」＋ボタンを送る */
export async function runMetaAiCallPromptJob(): Promise<void> {
  const d = await db.getDb();
  if (!d) return;
  const { sql } = await import("drizzle-orm");
  const rows: any = await d.execute(sql`SELECT DISTINCT userId FROM userLineLinks`);
  const userIds: number[] = ((rows as any)[0] ?? []).map((r: any) => Number(r.userId));
  const dayIndex = todayIndexJst();
  let sent = 0;
  for (const userId of userIds) {
    try {
      const pausedNow: string[] = [];
      const lightNow: string[] = [];
      const calls = await buildTodayCallsForUser(userId, dayIndex, { onPause: (u) => pausedNow.push(u), onLight: (u) => lightNow.push(u) });
      const targets = await db.getLineUserIdsForUser(userId);
      if (targets.length === 0) continue;
      const { pushMessages } = await import("./lineNotify");
      if (lightNow.length > 0) {
        const { textWithQuick } = await import("./lineChat");
        const who = lightNow.map((u) => `@${u}`).join("・");
        const notice = textWithQuick(
          `${who} のMeta AI呼びかけ文は、${UNUSED_PAUSE_DAYS}日間ご投稿が無かったので、毎日ではなく${LIGHT_EVERY_DAYS}日に1回お送りするようにしました。\n` +
          "呼びかけの投稿は、ご利用中のアカウントの多くで、ふだんの投稿の約2倍以上見られています。届いた日に、緑のボタンから1回投稿していただくだけで大丈夫です。投稿していただくと、また毎日お送りします。",
          [{ label: "毎日に戻す", data: "s=metaai&v=on" }, { label: "設定", data: "m=settings" }],
        );
        for (const to of targets) await pushMessages(to, [notice]);
      }
      if (pausedNow.length > 0) {
        const { textWithQuick } = await import("./lineChat");
        const who = pausedNow.map((u) => `@${u}`).join("・");
        const notice = textWithQuick(
          `${who} のMeta AI呼びかけ文は、ご投稿が無い日が続いたので、しばらくお送りしないようにしました。\n` +
          "使いたくなったら、いつでも下の「再開する」か「設定」から戻せます。",
          [{ label: "Meta AI呼びかけを再開する", data: "s=metaai&v=on" }, { label: "設定", data: "m=settings" }],
        );
        for (const to of targets) await pushMessages(to, [notice]);
      }
      if (calls.length === 0) continue;
      // ★アカウント数に関係なく1人2通（カード1通＝カルーセル＋説明文1通）
      const msgs = buildMetaAiCallBundle(calls.map((c) => ({ username: c.username, storeName: c.storeName, text: c.text, alt: c.alt ?? null })));
      for (const to of targets) await pushMessages(to, msgs);
      sent++;
      for (const c of calls) console.log(`[MetaAiCall] 送信 user=${userId} @${c.username} 「${c.text}」${c.alt ? ` 別の質問「${c.alt}」` : ""}`);
    } catch (e) {
      console.error(`[MetaAiCall] 失敗 user=${userId}:`, e);
    }
  }
  console.log(`[MetaAiCall] 完了 送信=${sent}通`);
}

/**
 * 今朝の自動投稿がメンションにならなかった方へ、やり直し案内を送る（運営が手で実行）。
 * 今日の呼びかけ投稿（angle=meta_ai_call）の本文が「@meta.ai」で始まっていればそれを、
 * 書き直されて消えていれば同じ材料から作り直した文を使う。
 */
export async function buildRedoForUsernames(usernames: string[], focusOverride: Record<string, string> = {}): Promise<Array<{ userId: number; username: string; storeName: string | null; text: string; targets: string[] }>> {
  const d = await db.getDb();
  if (!d) return [];
  const { sql } = await import("drizzle-orm");
  const dayIndex = todayIndexJst();
  const out: Array<{ userId: number; username: string; storeName: string | null; text: string; targets: string[] }> = [];
  for (const username of usernames) {
    const ar: any = await d.execute(sql`SELECT id, userId, defaultProjectId FROM threadsAccounts WHERE threadsUsername = ${username} AND isActive = 1 LIMIT 1`);
    const focus = focusOverride[username] ?? null; // 列が本番に入る前でも、得意分野を手で指定できる
    const acct = ((ar as any)[0] ?? [])[0];
    if (!acct) { console.log(`@${username}: アカウントが見つかりません`); continue; }
    const pr: any = await d.execute(sql`SELECT postContent FROM scheduledPosts WHERE threadsAccountId = ${acct.id} AND angle = 'meta_ai_call' AND DATE(CONVERT_TZ(scheduledAt,'+00:00','+09:00')) = DATE(CONVERT_TZ(NOW(),'+00:00','+09:00')) ORDER BY id LIMIT 1`);
    const today = ((pr as any)[0] ?? [])[0]?.postContent as string | undefined;
    const projects = eligibleProjectsOf(await db.getProjectsByUserId(Number(acct.userId)));
    const pinned = acct.defaultProjectId ? projects.find((p) => p.id === acct.defaultProjectId) : null;
    const project = pinned || projects[0];
    let text = !focus && today && today.trim().startsWith("@meta.ai") ? today.trim() : null;
    // 得意分野を指定したやり直しは「通うメリット」型に固定（「おすすめ」型は他店を並べる答えが返るため使わない・2026-09-24）
    if (!text && project) {
      text = focus
        ? (buildMetaAiCallPostOfKind({ ...callSourceOf(project), focus }, "merit") ?? buildMetaAiCallPostOfKind({ ...callSourceOf(project), focus }, "strength"))
        : buildMetaAiCallPost({ ...callSourceOf(project), focus }, dayIndex + Number(acct.id));
    }
    if (!text) { console.log(`@${username}: 呼びかけ文を作れません（材料不足）`); continue; }
    const targets = await db.getLineUserIdsForUser(Number(acct.userId));
    out.push({ userId: Number(acct.userId), username, storeName: project?.storeName ?? null, text, targets });
  }
  return out;
}

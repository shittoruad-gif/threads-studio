/**
 * 写真・動画の置き場と、その出し入れ（shared/mediaPosts.ts・2026-10-26）。
 *  - 公式LINEで送られた写真を預かる（saveLineImage）
 *  - マカセルの動画を受け取る（POST /api/media/intake・合言葉 MEDIA_INTAKE_SECRET）
 *  - マカセルの設定画面の「確かめる」（POST /api/media/link-check・同じ合言葉・2026-10-28）
 *  - Threads が取りに来る公開URL（GET /m/<token>.jpg）
 *  - 自動投稿で1本に付けるものを選ぶ（pickMediaForUser）・使った記録（markMediaUsed）
 */
import crypto from "node:crypto";
import { sql } from "drizzle-orm";
import * as db from "./db";
import { MEDIA_POSTS, DESCRIBE_PROMPT, pickMedia, mediaPostsEnabledFor, isProOrAbove, mediaAllowedForAccount, looksLikeScreenshot, mediaUsableOnAccount, MEDIA_ACCOUNT_POSTBACK } from "../shared/mediaPosts";

const base = () => (process.env.APP_BASE_URL || "https://threads-studio.com").replace(/\/$/, "");
const rows = (r: any): any[] => (Array.isArray(r?.[0]) ? r[0] : r ?? []);

export function mediaPublicUrl(m: { kind: string; token: string; externalUrl?: string | null }): string {
  if (m.kind === "video" && m.externalUrl) return m.externalUrl;
  return `${base()}/m/${m.token}.jpg`;
}

async function planOf(userId: number): Promise<string | null> {
  const sub: any = await db.getSubscriptionByUserId(userId).catch(() => null);
  return sub && (sub.status === "active" || sub.status === "trialing") ? String(sub.planId) : null;
}

export async function mediaAllowed(userId: number): Promise<boolean> {
  return mediaPostsEnabledFor(userId, await planOf(userId));
}

/** 写真の中身を一言で（選ぶ・書くための材料）。失敗しても預かりは止めない */
async function describeImage(url: string): Promise<string | null> {
  try {
    const { invokeLLM } = await import("./_core/llm");
    const res: any = await invokeLLM({
      temperature: 0.2,
      messages: [{ role: "user", content: [{ type: "text", text: DESCRIBE_PROMPT }, { type: "image_url", image_url: { url, detail: "low" } }] as any }],
    } as any);
    // 末尾に「（37字）」と数を付けてくることがある（お返しの「写っているもの」にそのまま出るため外す・2026-12-23）
    const t = String(res?.choices?.[0]?.message?.content ?? "").trim().replace(/\s*[（(]約?\d+文?字[）)]\s*$/, "");
    return t ? t.slice(0, 200) : null;
  } catch (e) {
    console.warn(`[Media] 写真の説明をとばしました: ${(e as Error)?.message}`);
    return null;
  }
}

/**
 * 画面のスクショが届いたときのお返し（投稿には使わない）。
 * 使い方・マニュアル・ご案内の各所で「お困りの画面のスクリーンショットを送っていただければ、こちらで確認してお返しします」と
 * お約束しているので、それと同じことを言う。約束が守れるよう、運営への知らせと返信待ちの記録（recordScreenshot）を必ず組で行う。
 */
export const SCREENSHOT_REPLY = [
  "画面の画像を受け取りました。運営が確認して、このトークにお返しします（この画像は投稿には使いません）。",
  "",
  "「どこで止まっているか・何をしたいか」をひとこと文章で添えていただけると、早くご案内できます。",
].join("\n");

/** 返信待ちの一覧（管理画面・朝の点検）に残す。続けて何枚も届いたときは、返信待ちが残っている間は1件にまとめる */
export async function recordScreenshot(userId: number, lineUserId: string): Promise<void> {
  const d: any = await db.getDb();
  const open = rows(await d.execute(sql`SELECT id FROM supportQuestions WHERE userId=${userId} AND category=${SCREENSHOT_CATEGORY} AND repliedAt IS NULL AND handledAt IS NULL LIMIT 1`));
  if (open.length) return;
  await db.createSupportQuestion({
    userId, lineUserId, source: "line", question: "（画面の画像が届きました。LINEのトークで画像をご確認ください）",
    aiConfident: 0, needsHuman: 1, category: SCREENSHOT_CATEGORY,
  } as any);
}
const SCREENSHOT_CATEGORY = "画面の画像";

/** 写真の自動投稿の対象でないプランの方へのお返し（操作の画面を送った方もいるので、文で書けることも伝える） */
export const NOT_ELIGIBLE_REPLY = [
  "写真を付けた自動投稿は、プロプラン（ビジネスプランを含む）でお使いいただけます。",
  "",
  "操作でお困りの画面を送ってくださった場合は、「どの画面で・何をしたいか」をこのトークに文章で送ってください。続きをご案内します。",
].join("\n");

/** 運営にも知らせる画像か（投稿に使わない画像＝困りごとの画面かもしれない・2026-12-23） */
export function imageReplyNeedsNotice(reply: string): boolean {
  return reply === SCREENSHOT_REPLY || reply === NOT_ELIGIBLE_REPLY;
}

/** 公式LINEで送られた写真を預かる。結果はお返しの文 */
export async function saveLineImage(userId: number, messageId: string): Promise<string> {
  if (!(await mediaAllowed(userId))) {
    // 2026-10-28 mode=on にしたので「準備中」の一文を外した
    return NOT_ELIGIBLE_REPLY;
  }
  const token = process.env.LINE_NOTIFY_CHANNEL_ACCESS_TOKEN;
  if (!token) return "ただいま写真を受け取れませんでした。少し時間をおいて、もう一度送ってください。";
  const res = await fetch(`https://api-data.line.me/v2/bot/message/${encodeURIComponent(messageId)}/content`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) return "写真を受け取れませんでした。もう一度送ってください。";
  const mime = res.headers.get("content-type") || "image/jpeg";
  if (!/^image\/(jpeg|png)/.test(mime)) return "この形式の写真は使えません（JPEG・PNGの写真を送ってください）。";
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MEDIA_POSTS.maxImageBytes) return "写真が大きすぎるため預かれませんでした（8MBまで）。";
  const d: any = await db.getDb();
  const tok = crypto.randomBytes(16).toString("hex");
  const dup = rows(await d.execute(sql`SELECT id FROM mediaItems WHERE userId=${userId} AND source='line' AND sourceRef=${messageId} LIMIT 1`));
  if (dup.length) return "この写真はもう預かっています。";
  // ★どのアカウント用か（2026-12-25）。アカウントが1つならそのアカウント。2つ以上なら選んでもらうまで未定（投稿に使わない）
  const accts = await activeAccounts(userId);
  const dest = accts.length === 1 ? accts[0]!.id : null;
  await d.execute(sql`INSERT INTO mediaItems (userId, threadsAccountId, token, kind, mime, data, source, sourceRef) VALUES (${userId}, ${dest}, ${tok}, 'image', ${mime}, ${buf}, 'line', ${messageId})`);
  const desc = await describeImage(`${base()}/m/${tok}.jpg`);
  if (desc) await d.execute(sql`UPDATE mediaItems SET description=${desc} WHERE token=${tok}`);
  // ★画面のスクショは投稿に付けない（2026-12-23・shared/mediaPosts.ts looksLikeScreenshot）。
  //   使わない印（enabled=0）にすると、公開URL（/m/…jpg）でも見えなくなる
  if (looksLikeScreenshot(desc)) {
    await d.execute(sql`UPDATE mediaItems SET enabled=0 WHERE token=${tok}`);
    return SCREENSHOT_REPLY;
  }
  const n = Number(rows(await d.execute(sql`SELECT COUNT(*) n FROM mediaItems WHERE userId=${userId} AND enabled=1`))[0]?.n ?? 0);
  if (accts.length >= 2) {
    return [
      "写真を預かりました。どのアカウントの投稿に使うかを、下のボタンで選んでください。",
      desc ? `写っているもの：${desc}` : "",
      "",
      "選ぶまで、この写真は投稿に使いません。続けて送った写真は、1回選べばまとめて同じアカウント用になります。",
      "人の顔が写っている写真は、写っている方の了承がある写真だけにしてください。施術の前後の比較の写真は使えません。",
    ].filter((l, i) => l || i === 2).join("\n");
  }
  return [
    "写真を預かりました。これから、1日1本の投稿にお店の写真を付けて出します（同じ写真は2週間あけて使います）。",
    desc ? `写っているもの：${desc}` : "",
    `いま預かっている写真：${n}枚`,
    "",
    "人の顔が写っている写真は、写っている方の了承がある写真だけにしてください。施術の前後の比較の写真は使えません。",
  ].filter((l, i) => l || i === 3).join("\n");
}

/**
 * 写真を送った直後（15分以内）の「この辺を使って欲しい」へのお返し。当たらなければ null（2026-11-02 ご質問 #65）。
 */
export async function recentPhotoUseReply(userId: number, text: string): Promise<string | null> {
  const { looksLikePhotoUseRequest } = await import("../shared/mediaPosts");
  if (!looksLikePhotoUseRequest(text)) return null;
  const d: any = await db.getDb();
  const recent = Number(rows(await d.execute(sql`SELECT COUNT(*) n FROM mediaItems WHERE userId=${userId} AND source='line' AND createdAt >= NOW() - INTERVAL 15 MINUTE`))[0]?.n ?? 0);
  if (recent === 0) return null;
  if (!(await mediaAllowed(userId))) return "写真を付けた自動投稿は、プロプラン（ビジネスプランを含む）でお使いいただけます。";
  const n = Number(rows(await d.execute(sql`SELECT COUNT(*) n FROM mediaItems WHERE userId=${userId} AND enabled=1`))[0]?.n ?? 0);
  return [
    `お送りいただいた写真は、届いた時点で預かっています（さきほど届いた写真：${recent}枚／いま預かっている写真：${n}枚）。`,
    `このあと、1日1本の自動投稿に、預かった写真を1枚ずつ付けて出します（同じ写真は${MEDIA_POSTS.reuseDays}日あけて使います）。`,
    "ほかにも使ってほしい写真があれば、そのまま送ってください。",
  ].join("\n");
}

/** マカセルからの呼び出しの合言葉（MEDIA_INTAKE_SECRET）が合っているか。未設定なら常に不可（2026-10-28 共通化） */
export function mediaSecretOk(given: unknown): boolean {
  const secret = process.env.MEDIA_INTAKE_SECRET || "";
  const g = String(given ?? "");
  if (!secret || g.length !== secret.length) return false;
  return crypto.timingSafeEqual(Buffer.from(g), Buffer.from(secret));
}

/**
 * マカセルの「確かめる」（2026-10-28 三上様）。
 * このメールアドレスの会員がいるか・動画を受け取れるプラン（プロ以上）か、の2つだけを返す。
 * 名前・番号・プラン名は返さない（マカセル側にも出さない）。
 */
export async function linkCheck(emailRaw: string): Promise<{ ok: boolean; found: boolean; proOrAbove: boolean }> {
  const email = String(emailRaw || "").trim().toLowerCase();
  if (!email || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, found: false, proOrAbove: false };
  const d: any = await db.getDb();
  const u = rows(await d.execute(sql`SELECT id FROM users WHERE LOWER(email)=${email} LIMIT 1`))[0];
  if (!u) return { ok: true, found: false, proOrAbove: false };
  return { ok: true, found: true, proOrAbove: await mediaAllowed(Number(u.id)) };
}

/** マカセルの動画を受け取る（マカセルがプランを確かめてから送る）。Threads Studio 側はプロ以上かを見る */
export async function intakeVideo(input: { email: string; videoUrl: string; title?: string; sourceRef: string }): Promise<{ ok: boolean; reason?: string; id?: number }> {
  const email = String(input.email || "").trim().toLowerCase();
  if (!email || !/^https:\/\/[^\s]+\.mp4(\?|$)/.test(String(input.videoUrl || ""))) return { ok: false, reason: "bad_input" };
  const d: any = await db.getDb();
  const u = rows(await d.execute(sql`SELECT id FROM users WHERE LOWER(email)=${email} LIMIT 1`))[0];
  if (!u) return { ok: false, reason: "no_user" };
  const userId = Number(u.id);
  if (!(await mediaAllowed(userId))) return { ok: false, reason: "not_eligible" };
  const dup = rows(await d.execute(sql`SELECT id FROM mediaItems WHERE userId=${userId} AND source='makaseru' AND sourceRef=${input.sourceRef} LIMIT 1`))[0];
  if (dup) return { ok: true, id: Number(dup.id) };
  const tok = crypto.randomBytes(16).toString("hex");
  const desc = input.title ? String(input.title).slice(0, 200) : null;
  await d.execute(sql`INSERT INTO mediaItems (userId, token, kind, mime, externalUrl, description, source, sourceRef) VALUES (${userId}, ${tok}, 'video', 'video/mp4', ${input.videoUrl}, ${desc}, 'makaseru', ${String(input.sourceRef).slice(0, 120)})`);
  const id = Number(rows(await d.execute(sql`SELECT id FROM mediaItems WHERE token=${tok}`))[0]?.id);
  console.log(`[Media] マカセルの動画を受け取りました user=${userId} media=${id}`);
  return { ok: true, id };
}

/** いま使っているアカウント（番号と名前） */
async function activeAccounts(userId: number): Promise<{ id: number; name: string }[]> {
  const list: any[] = await db.getActiveThreadsAccounts(userId).catch(() => []);
  return (list ?? []).map((a: any) => ({ id: Number(a.id), name: String(a.threadsUsername || a.threadsUserId || a.id) }));
}

/**
 * 行き先を選ぶボタン（アカウントが2つ以上で、行き先の決まっていない写真があるときだけ。無ければ null）。
 * 公式LINEで写真を預かったお返しに付ける。
 */
export async function mediaAccountChoices(userId: number): Promise<{ label: string; data: string }[] | null> {
  const accts = await activeAccounts(userId);
  if (accts.length < 2) return null;
  const d: any = await db.getDb();
  const n = Number(rows(await d.execute(sql`SELECT COUNT(*) n FROM mediaItems WHERE userId=${userId} AND enabled=1 AND source='line' AND threadsAccountId IS NULL`))[0]?.n ?? 0);
  if (n === 0) return null;
  return accts.slice(0, 10).map((a) => ({ label: `@${a.name}`, data: `m=${MEDIA_ACCOUNT_POSTBACK}&a=${a.id}` }));
}

/**
 * 行き先の決まっていない写真（公式LINEで預かったもの）を、まとめてこのアカウント用にする。お返しの文を返す。
 * 行き先が決まっている写真は動かさない（空いているところを埋めるだけ）。ご本人のアカウントでなければ何もしない。
 */
export async function assignUnassignedMedia(userId: number, accountId: number): Promise<string> {
  const accts = await activeAccounts(userId);
  const target = accts.find((a) => a.id === Number(accountId));
  if (!target) return "アカウントが見つかりませんでした。もう一度、写真を送ったあとのボタンから選んでください。";
  const d: any = await db.getDb();
  const res: any = await d.execute(sql`UPDATE mediaItems SET threadsAccountId=${target.id} WHERE userId=${userId} AND enabled=1 AND source='line' AND threadsAccountId IS NULL`);
  const n = Number((Array.isArray(res) ? res[0] : res)?.affectedRows ?? 0);
  if (n === 0) return "行き先の決まっていない写真はありません（預かった写真は、もうアカウントが決まっています）。";
  const total = Number(rows(await d.execute(sql`SELECT COUNT(*) n FROM mediaItems WHERE userId=${userId} AND enabled=1 AND threadsAccountId=${target.id}`))[0]?.n ?? 0);
  console.log(`[Media] 写真の行き先を決めました user=${userId} account=${target.id} 件数=${n}`);
  return [
    `@${target.name} の投稿に使う写真として預かりました（${n}枚）。`,
    `これから、@${target.name} の1日1本の投稿に写真を付けて出します（同じ写真は${MEDIA_POSTS.reuseDays}日あけて使います）。`,
    `@${target.name} 用に預かっている写真・動画：${total}点`,
  ].join("\n");
}

/** 今日この人の1本に付けるもの（無ければ null） */
export async function pickMediaForUser(userId: number, accountId?: number | null): Promise<{ id: number; kind: string; description: string | null } | null> {
  if (!(await mediaAllowed(userId))) return null;
  const d: any = await db.getDb();
  const list = rows(await d.execute(sql`SELECT id, kind, description, usedCount, lastUsedAt, createdAt, enabled, threadsAccountId FROM mediaItems WHERE userId=${userId} AND enabled=1 ORDER BY id DESC LIMIT ${MEDIA_POSTS.maxItemsPerUser}`));
  // ★預かるときに決めた行き先のアカウントにだけ付ける（2026-12-25・shared/mediaPosts.ts mediaUsableOnAccount）
  const activeIds = (await activeAccounts(userId)).map((a) => a.id);
  // ★アカウントごとに付けない写真を外す（shared/mediaPosts.ts ACCOUNT_MEDIA_EXCLUDE・2026-11-30 玉島に施術の写真）
  const allowed = list.filter((x: any) => mediaUsableOnAccount(x.threadsAccountId == null ? null : Number(x.threadsAccountId), accountId, activeIds)
    && mediaAllowedForAccount(accountId, x.description) && !(x.kind === "image" && looksLikeScreenshot(x.description)));
  const m = pickMedia(allowed.map((x: any) => ({ ...x, enabled: Number(x.enabled), usedCount: Number(x.usedCount) })));
  return m ? { id: Number(m.id), kind: String(m.kind), description: (m as any).description ?? null } : null;
}

/** 今日すでに写真・動画つきの投稿を作ったか（1日 perDay 本まで） */
export async function mediaPostsToday(userId: number, accountId?: number | null): Promise<number> {
  const d: any = await db.getDb();
  // ★写真をアカウントごとに預かるようにしたので、1日の本数もアカウントごとに数える（2026-12-25）
  if (accountId != null) return Number(rows(await d.execute(sql`SELECT COUNT(*) n FROM scheduledPosts WHERE userId=${userId} AND threadsAccountId=${Number(accountId)} AND mediaItemId IS NOT NULL AND DATE(CONVERT_TZ(scheduledAt,'+00:00','+09:00'))=DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))`))[0]?.n ?? 0);
  return Number(rows(await d.execute(sql`SELECT COUNT(*) n FROM scheduledPosts WHERE userId=${userId} AND mediaItemId IS NOT NULL AND DATE(CONVERT_TZ(scheduledAt,'+00:00','+09:00'))=DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))`))[0]?.n ?? 0);
}

export async function markMediaUsed(id: number): Promise<void> {
  const d: any = await db.getDb();
  await d.execute(sql`UPDATE mediaItems SET usedCount=usedCount+1, lastUsedAt=NOW() WHERE id=${id}`);
}

export async function getMediaForPost(id: number): Promise<{ id: number; kind: string; token: string; externalUrl: string | null } | null> {
  const d: any = await db.getDb();
  const m = rows(await d.execute(sql`SELECT id, kind, token, externalUrl, enabled FROM mediaItems WHERE id=${id} LIMIT 1`))[0];
  return m && Number(m.enabled) === 1 ? { id: Number(m.id), kind: String(m.kind), token: String(m.token), externalUrl: m.externalUrl ?? null } : null;
}

/** GET /m/<token>.jpg（Threads が写真を取りに来る・推測できない32桁） */
export async function servePublicImage(token: string): Promise<{ mime: string; data: Buffer } | null> {
  if (!/^[0-9a-f]{32}$/.test(token)) return null;
  const d: any = await db.getDb();
  const m = rows(await d.execute(sql`SELECT mime, data, enabled FROM mediaItems WHERE token=${token} AND kind='image' LIMIT 1`))[0];
  if (!m || Number(m.enabled) !== 1 || !m.data) return null;
  return { mime: String(m.mime), data: Buffer.from(m.data) };
}

export { isProOrAbove };

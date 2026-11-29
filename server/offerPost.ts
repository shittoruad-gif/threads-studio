/**
 * 募集の投稿のDB側（2026-11-29 三上様指示）。判断は shared/offerPost.ts。
 *
 *  - フォーム：署名つきリンク（ログイン不要・/boshu?t=…）で、お店の方がメニュー・時間・金額を入れる
 *  - 下書き：入れていただいた数字だけで文を作り（AIは使わない）、文そのものを見てもらう
 *  - 予約：お店の方が「この内容で予約する」を押した分だけ予約する。前の募集の残りは取り消して入れ替える
 *  - 止める：フォームの「募集を止める」か、運営の scripts/ops/offer-form-link.mts --stop
 *
 * ★scheduledPosts.offerItemId は drizzle の型に入れず、SQLで直接書く
 *   （型に入れると、列がまだ無い環境で scheduledPosts の読み書きが全部落ちるため）。
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import * as db from "./db";
import { getPlan, resolveEffectivePlanId } from "../shared/plans";
import { checkOfferInput, buildOfferDrafts, areaDefaults, OFFER_RULES, type OfferFacts, type OfferDraft } from "../shared/offerPost";

const rowsOf = (r: any): any[] => ((r as any)?.[0] ?? []) as any[];

// ==================== フォームのリンク（ログイン不要・署名つき） ====================

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error("JWT_SECRET is not configured");
  return s;
}

export function createOfferFormToken(projectId: string, now: number = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ p: projectId, t: now, k: "boshu" }), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

/** リンクの有効期限は90日。ネタ帳フォームのリンク（k=neta）では開けない */
export function verifyOfferFormToken(token: string, maxAgeMs: number = 90 * 86400000): string | null {
  const [body, sig] = String(token || "").split(".");
  if (!body || !sig) return null;
  const expect = createHmac("sha256", secret()).update(body).digest("base64url");
  const a = Buffer.from(expect), b = Buffer.from(sig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (p?.k !== "boshu" || !p?.p || !p?.t || Date.now() - Number(p.t) > maxAgeMs) return null;
    return String(p.p);
  } catch { return null; }
}

export function offerFormUrl(projectId: string): string {
  const base = process.env.APP_BASE_URL || "https://threads-studio.com";
  return `${base}/boshu?t=${createOfferFormToken(projectId)}`;
}

// ==================== 読む ====================

export interface ActiveOffer { id: number; facts: OfferFacts; createdAt: Date; waiting: Array<{ scheduledAt: Date; text: string }>; posted: number }

export async function getActiveOffer(projectId: string): Promise<ActiveOffer | null> {
  const database = await db.getDb();
  if (!database) return null;
  const item = rowsOf(await database.execute(sql`
    SELECT id, facts, createdAt FROM offerItems WHERE projectId = ${projectId} AND status = 'active' ORDER BY id DESC LIMIT 1`))[0];
  if (!item) return null;
  let facts: OfferFacts;
  try { facts = JSON.parse(String(item.facts)); } catch { return null; }
  const posts = rowsOf(await database.execute(sql`
    SELECT scheduledAt, postContent, status FROM scheduledPosts WHERE offerItemId = ${Number(item.id)} ORDER BY scheduledAt`));
  return {
    id: Number(item.id), facts, createdAt: item.createdAt,
    waiting: posts.filter((p) => p.status === "pending" || p.status === "awaiting_approval").map((p) => ({ scheduledAt: p.scheduledAt, text: String(p.postContent ?? "") })),
    posted: posts.filter((p) => p.status === "posted").length,
  };
}

/** フォームを開いたときに見せるもの（お店の名前・地域の初期値・いまの募集） */
export async function getOfferFormInfo(projectId: string) {
  const project: any = await db.getProjectById(projectId);
  if (!project) return null;
  const areas = areaDefaults(project.area);
  return { storeName: String(project.storeName || project.title || ""), areas, active: await getActiveOffer(projectId) };
}

// ==================== 下書き（まだ何も保存しない） ====================

export function previewOffer(input: unknown, nowMs: number = Date.now()): { ok: boolean; errors: string[]; facts: OfferFacts | null; drafts: OfferDraft[] } {
  const c = checkOfferInput(input, nowMs);
  if (!c.ok || !c.facts) return { ok: false, errors: c.errors, facts: null, drafts: [] };
  const b = buildOfferDrafts(c.facts, nowMs);
  if (b.error) return { ok: false, errors: [b.error], facts: null, drafts: [] };
  return { ok: true, errors: [], facts: c.facts, drafts: b.drafts };
}

// ==================== 止める ====================

/** そのお店の募集を止める：まだ出ていない投稿（予約・確認待ち）を取り消す。出た投稿は消さない */
export async function stopOffers(projectId: string): Promise<{ stopped: number; canceledPosts: number }> {
  const database = await db.getDb();
  if (!database) return { stopped: 0, canceledPosts: 0 };
  const ids = rowsOf(await database.execute(sql`SELECT id FROM offerItems WHERE projectId = ${projectId} AND status = 'active'`)).map((r) => Number(r.id));
  if (ids.length === 0) return { stopped: 0, canceledPosts: 0 };
  const list = sql.join(ids.map((i) => sql`${i}`), sql`, `);
  const res: any = await database.execute(sql`
    UPDATE scheduledPosts SET status = 'canceled' WHERE offerItemId IN (${list}) AND status IN ('pending','awaiting_approval')`);
  await database.execute(sql`UPDATE offerItems SET status = 'stopped', stoppedAt = UTC_TIMESTAMP() WHERE id IN (${list})`);
  const canceledPosts = Number(res?.[0]?.affectedRows ?? 0);
  console.log(`[OfferPost] 募集を止めた project=${projectId} offers=${ids.join(",")} 取り消した投稿=${canceledPosts}`);
  return { stopped: ids.length, canceledPosts };
}

// ==================== 予約する ====================

export class OfferError extends Error {}

export async function submitOffer(projectId: string, input: unknown, nowMs: number = Date.now()): Promise<{ offerId: number; drafts: OfferDraft[]; requireApproval: boolean; replaced: number }> {
  const pv = previewOffer(input, nowMs);
  if (!pv.ok || !pv.facts) throw new OfferError(pv.errors.join("\n"));
  const project: any = await db.getProjectById(projectId);
  if (!project) throw new OfferError("お店の情報が見つかりません。");
  const userId = Number(project.userId);
  const database = await db.getDb();
  if (!database) throw new OfferError("ただいま受け付けできません。時間をおいてお試しください。");

  // 1日に登録し直せる回数（連打・いたずらで予約が増え続けないように）
  const today = rowsOf(await database.execute(sql`
    SELECT COUNT(*) AS c FROM offerItems WHERE projectId = ${projectId} AND createdAt >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)`))[0];
  if (Number(today?.c ?? 0) >= OFFER_RULES.maxSubmitsPerDay) throw new OfferError("本日の登録の回数が上限に達しました。明日もう一度お試しください。");

  // 投稿するアカウント（このお店に結び付いた、連携中のアカウント）
  const accounts: any[] = await db.getThreadsAccountsByUserId(userId).catch(() => []);
  const account = accounts.find((a) => a.isActive && String(a.defaultProjectId ?? "") === projectId)
    ?? accounts.find((a) => a.isActive && !a.defaultProjectId);
  if (!account) throw new OfferError("Threadsのアカウントがつながっていません。公式LINEからご連絡ください。");

  // 月の投稿数の上限（イベント告知と同じ数え方）
  const subscription = await db.getSubscriptionByUserId(userId);
  const plan = await db.withFreeGrace(userId, getPlan(resolveEffectivePlanId(subscription?.planId, subscription?.status)));
  if (plan && plan.features.maxScheduledPosts !== -1) {
    const used = await db.countAccountMonthlyUsage(Number(account.id));
    if (used + pv.drafts.length > plan.features.maxScheduledPosts) throw new OfferError("今月の投稿数の上限に達するため、予約できません。公式LINEからご相談ください。");
  }

  // 前の募集の残りは取り消して入れ替える（金額の違う募集が並んで出ないように）
  const prev = await stopOffers(projectId);

  const ins: any = await database.execute(sql`
    INSERT INTO offerItems (userId, projectId, threadsAccountId, facts, status)
    VALUES (${userId}, ${projectId}, ${Number(account.id)}, ${JSON.stringify(pv.facts)}, 'active')`);
  const offerId = Number(ins?.[0]?.insertId ?? 0);
  if (!offerId) throw new OfferError("登録できませんでした。時間をおいてお試しください。");

  const settings: any = await db.getAutoPostSettings(userId);
  const requireApproval = Boolean(settings?.autoPostRequireApproval);
  for (const d of pv.drafts) {
    const postId = await db.createScheduledPostReturningId({
      userId, projectId, threadsAccountId: Number(account.id),
      scheduledAt: d.scheduledAt, postContent: d.text,
      status: requireApproval ? "awaiting_approval" : "pending",
      source: "manual", angle: "offer_call",
    } as any);
    if (postId) await database.execute(sql`UPDATE scheduledPosts SET offerItemId = ${offerId} WHERE id = ${postId}`);
  }

  try {
    const { notifyOwner } = await import("./_core/notification");
    const f = pv.facts;
    await notifyOwner({
      title: `募集の投稿の登録：${project.storeName || projectId}`,
      content: [
        `${f.kind === "monitor" ? "モニター募集" : "メニューの募集"}：${f.menu}／${f.minutes}分／${f.priceYen.toLocaleString("ja-JP")}円（税込）`,
        `地域：${f.areas.join("、")}${f.seats ? `／${f.seats}名` : ""}${f.until ? `／${f.until}まで` : ""}`,
        `予約 ${pv.drafts.length}本（${pv.drafts.map((d) => d.ymd.slice(5)).join("・")}）${requireApproval ? "・確認待ち" : ""}`,
        prev.canceledPosts > 0 ? `前の募集の残り ${prev.canceledPosts}本を取り消して入れ替え` : "",
        `止める：scripts/ops/offer-form-link.mts ${projectId} --stop`,
      ].filter(Boolean).join("\n"),
    });
  } catch (e) { console.warn("[OfferPost] 運営への通知に失敗:", (e as Error)?.message); }
  console.log(`[OfferPost] 登録 project=${projectId} offer=${offerId} 予約=${pv.drafts.length} 入れ替え=${prev.canceledPosts}`);
  return { offerId, drafts: pv.drafts, requireApproval, replaced: prev.canceledPosts };
}

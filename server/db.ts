import { eq, and, desc, sql, lte, gte, gt, inArray, isNotNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { encrypt, decrypt } from "./encryption";
import {
  InsertUser, User, users, userLineLinks, events,
  plans, InsertPlan, Plan,
  subscriptions, InsertSubscription, Subscription,
  threadsAccounts, InsertThreadsAccount, ThreadsAccount,
  projects, InsertProject, Project,
  scheduledPosts, InsertScheduledPost, ScheduledPost,
  postRejectLog,
  templates, Template,
  userFavorites, InsertUserFavorite,
  userHistoryFavorites, UserHistoryFavorite, InsertUserHistoryFavorite,
  aiGenerationUsage, AiGenerationUsage, InsertAiGenerationUsage,
  aiGenerationHistory, AiGenerationHistory, InsertAiGenerationHistory,
  coupons, Coupon, InsertCoupon,
  userCoupons,
  aiGenerationTemplates, AiGenerationTemplate, InsertAiGenerationTemplate,
  aiGenerationPresets, AiGenerationPreset, InsertAiGenerationPreset,
  aiChatConversations, AiChatConversation, InsertAiChatConversation,
  aiChatMessages, AiChatMessage, InsertAiChatMessage,
  referrals, Referral, InsertReferral,
  creditTransactions, CreditTransaction, InsertCreditTransaction,
  passwordResetTokens, PasswordResetToken, InsertPasswordResetToken,
  postAnalytics, PostAnalytics, InsertPostAnalytics,
  monitorFeedback, MonitorFeedback, InsertMonitorFeedback,
  jobRuns, JobRun,
  followerSnapshots, hitPostArchive, HitPostArchive, cancellationFeedback,
  hiddenItems, contentInterestSurvey, ContentInterestSurvey, commentReplyDrafts,
  regionalRefPosts, RegionalRefPost,
  emailLogs, EmailLog, InsertEmailLog
} from "../drizzle/schema";
import { ENV } from './_core/env';
import { withDeadlockRetry } from './deadlockRetry';
import { PLANS, effectiveSubscriptionStatus, resolveEffectivePlanId } from '../shared/plans';

let _db: ReturnType<typeof drizzle> | null = null;

/**
 * Get or create a database connection.
 *
 * Uses utf8mb4 charset explicitly so emojis (🔥💡📍 etc.) and other
 * 4-byte UTF-8 characters used heavily in Threads posts persist correctly.
 * Without this, MySQL's default `utf8` (= utf8mb3) silently corrupts
 * 4-byte chars on insert, producing 文字化け in stored content.
 *
 * If the cached connection is stale (ECONNRESET), it will be recreated.
 */
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      // Lazy-import mysql2 (callback style — drizzle's mysql2 driver expects this).
      // Build a pool with explicit charset so emojis aren't corrupted.
      const mysql = await import("mysql2");
      const pool = mysql.createPool({
        uri: process.env.DATABASE_URL,
        charset: "utf8mb4",
        // mysql2 will issue `SET NAMES utf8mb4` on each new connection,
        // ensuring text inserted (especially emojis) is preserved.
      });
      _db = drizzle(pool);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

/**
 * Reset the cached database connection.
 * Call this when a connection error (ECONNRESET, ETIMEDOUT, etc.) is detected.
 */
export function resetDbConnection() {
  console.log("[Database] Resetting cached connection");
  _db = null;
}

/**
 * Execute a database operation with automatic retry on connection errors.
 * Retries up to `maxRetries` times with exponential backoff.
 */
export async function withDbRetry<T>(
  operation: (db: NonNullable<ReturnType<typeof drizzle>>) => Promise<T>,
  maxRetries = 3
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const db = await getDb();
    if (!db) {
      throw new Error("[Database] Database not available");
    }
    try {
      return await operation(db);
    } catch (error: unknown) {
      lastError = error;
      const errMsg = error instanceof Error ? error.message : String(error);
      const isConnectionError = 
        errMsg.includes('ECONNRESET') || 
        errMsg.includes('ETIMEDOUT') || 
        errMsg.includes('PROTOCOL_CONNECTION_LOST') ||
        errMsg.includes('Connection lost') ||
        errMsg.includes('EPIPE');
      
      if (isConnectionError && attempt < maxRetries) {
        console.warn(`[Database] Connection error on attempt ${attempt}/${maxRetries}: ${errMsg}. Retrying...`);
        resetDbConnection();
        // Exponential backoff: 500ms, 1000ms, 2000ms...
        await new Promise(resolve => setTimeout(resolve, 500 * Math.pow(2, attempt - 1)));
      } else {
        throw error;
      }
    }
  }
  throw lastError;
}

// ============ User Functions ============

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }

  try {
    const values: InsertUser = {
      openId: user.openId,
    };
    const updateSet: Record<string, unknown> = {};

    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];

    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };

    textFields.forEach(assignNullable);

    // ★パスワードハッシュ（パスワードリセット等で更新される）。
    //   これを扱わないと resetPassword が成功表示だけして実際は変更されない不具合になる。
    if (user.passwordHash !== undefined) {
      values.passwordHash = user.passwordHash;
      updateSet.passwordHash = user.passwordHash;
    }
    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = 'admin';
      updateSet.role = 'admin';
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    // ★2026-12-10 三上様：新しく始める方は「公開前の確認：オン」から（返事が無ければ予定の時間に公開＝本数は減らない）。
    //   知らないうちに投稿が出ていた（つぐみ漢方堂様・さいとう接骨院様）ため。既にいる方の設定は変えない（insert のときだけ）。
    (values as any).autoPostRequireApproval = true;
    await db.insert(users).values(values).onDuplicateKeyUpdate({
      set: updateSet,
    });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function getUserById(userId: number) {
  const db = await getDb();
  if (!db) return undefined;

  const result = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

/**
 * BYOA: このユーザーが自分のMetaアプリを登録していればその資格情報を返す。
 * 未登録なら null（呼び出し側は弊社アプリのENVにフォールバックする）。
 * Secretは暗号化保存しているので復号して返す。復号に失敗したら未設定扱い。
 */
export async function getUserThreadsAppCreds(
  userId: number,
): Promise<{ appId: string; appSecret: string } | null> {
  const user = await getUserById(userId);
  if (!user?.threadsAppId || !user?.threadsAppSecretEnc) return null;
  try {
    return { appId: user.threadsAppId, appSecret: decrypt(user.threadsAppSecretEnc) };
  } catch (e) {
    console.error(`[BYOA] failed to decrypt threads app secret for user ${userId}:`, e);
    return null;
  }
}

/** BYOA設定の保存。secret は暗号化して格納。null を渡すと連携を解除する。 */
export async function setUserThreadsAppCreds(
  userId: number,
  creds: { appId: string; appSecret: string } | null,
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(users)
    .set(creds
      ? { threadsAppId: creds.appId, threadsAppSecretEnc: encrypt(creds.appSecret) }
      : { threadsAppId: null, threadsAppSecretEnc: null })
    .where(eq(users.id, userId));
}

export async function updateUserOnboardingCompleted(userId: number, completed: boolean) {
  const db = await getDb();
  if (!db) return;

  await db.update(users)
    .set({ onboardingCompleted: completed })
    .where(eq(users.id, userId));
}

// ============ Plan Functions ============

export async function initializePlans() {
  const db = await getDb();
  if (!db) return;

  for (const [id, plan] of Object.entries(PLANS)) {
    await db.insert(plans).values({
      id,
      name: plan.name,
      description: plan.description,
      priceMonthly: plan.priceMonthly,
      stripePriceId: plan.stripePriceId || null,
      maxProjects: plan.features.maxProjects,
      maxThreadsAccounts: plan.features.maxThreadsAccounts,
      maxScheduledPosts: plan.features.maxScheduledPosts,
      maxAiGenerations: plan.features.maxAiGenerations,
      hasPrioritySupport: plan.features.hasPrioritySupport,
    }).onDuplicateKeyUpdate({
      set: {
        name: plan.name,
        description: plan.description,
        priceMonthly: plan.priceMonthly,
        maxProjects: plan.features.maxProjects,
        maxThreadsAccounts: plan.features.maxThreadsAccounts,
        maxScheduledPosts: plan.features.maxScheduledPosts,
        maxAiGenerations: plan.features.maxAiGenerations,
        hasPrioritySupport: plan.features.hasPrioritySupport,
      },
    });
  }
}

export async function getAllPlans(): Promise<Plan[]> {
  const db = await getDb();
  if (!db) return [];

  return await db.select().from(plans).where(eq(plans.isActive, true));
}

export async function getPlanById(planId: string): Promise<Plan | undefined> {
  const db = await getDb();
  if (!db) return undefined;

  const result = await db.select().from(plans).where(eq(plans.id, planId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

// ============ Subscription Functions ============

export async function createSubscription(data: InsertSubscription): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db.insert(subscriptions).values(data);
  // ★お支払いが始まった方は「お試し中」ではない（2026-09-19）。
  //   isDemoMode はデモの生成枠を使い切ったときにしか下りない作りだったため、
  //   ご契約後も 1 のままの方がいて、朝のまとめ（morningDigestJob）が
  //   「デモの方」として黙って飛ばしていた。斎藤様（有料・9/16〜）は
  //   「次にやること」が3日間1通も届かず、Threads未連携のまま止まっていた。
  await endDemoModeForPaidUser(Number((data as any).userId), String((data as any).status ?? ""));
}

/** ご契約が始まった（active / trialing）なら、お試し扱いを解除する */
export async function endDemoModeForPaidUser(userId: number, status: string): Promise<void> {
  if (!Number.isFinite(userId) || userId <= 0) return;
  if (status !== "active" && status !== "trialing") return;
  try { await setUserDemoMode(userId, false); } catch { /* 解除できなくても契約の作成は妨げない */ }
}

/**
 * UnivaPayの定期課金IDから、その契約の持ち主を引く。
 *
 * ★Webhookは決済時のメールアドレスでお客様を特定するが、
 *   決済フォームにアプリ登録と違うメールを入れる方がいる
 *   （2026-09-03: 6,980円お支払い済みなのにプランが反映されず、フリーのままだった）。
 *   一度でも紐づいた契約なら、以後はこのIDで辿れるようにして取りこぼしを防ぐ。
 */
export async function getUserByUnivapaySubscriptionId(univapaySubscriptionId: string) {
  const database = await getDb();
  if (!database) return null;
  const rows = await database
    .select({ userId: subscriptions.userId })
    .from(subscriptions)
    .where(eq(subscriptions.univapaySubscriptionId, univapaySubscriptionId))
    .limit(1);
  const userId = rows[0]?.userId;
  if (!userId) return null;
  return await getUserById(userId);
}

export async function getSubscriptionByUserId(userId: number): Promise<Subscription | undefined> {
  const db = await getDb();
  if (!db) return undefined;

  const result = await db.select()
    .from(subscriptions)
    .where(eq(subscriptions.userId, userId))
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);

  // ★使える期間を過ぎた解約の予約は、DBの切り替え（毎朝の照合）を待たずに canceled として返す（2026-10-03）。
  //   有料機能の判定（resolveEffectivePlanId 等）はすべてこの status を見るため、ここで一括して止まる。
  if (result.length === 0) return undefined;
  const row = result[0];
  return { ...row, status: effectiveSubscriptionStatus(row) as Subscription['status'] };
}

/**
 * past_due / unpaid 状態のサブスクリプション一覧を返す。
 * 管理者ダッシュボードで「決済失敗ユーザー一覧」として使用。
 */
export async function getSubscriptionsWithPaymentIssues(): Promise<Subscription[]> {
  const db = await getDb();
  if (!db) return [];
  // drizzle の inArray を使う必要があるが import 追加せずに手書きの SQL で
  return db.select()
    .from(subscriptions)
    .where(sql`${subscriptions.status} IN ('past_due', 'unpaid', 'incomplete')`);
}

export async function updateSubscription(
  subscriptionId: number,
  data: Partial<InsertSubscription>
): Promise<void> {
  const db = await getDb();
  if (!db) return;

  // ★プランが変わるときは planChangedAt を記録する（月の上限をそこから数え直す・2026-10-23 比嘉様の件）
  let patch: any = data;
  if (data.planId) {
    const cur = await db.select({ planId: subscriptions.planId }).from(subscriptions).where(eq(subscriptions.id, subscriptionId)).limit(1);
    if (cur[0] && cur[0].planId !== data.planId) patch = { ...data, planChangedAt: new Date() };
  }
  await db.update(subscriptions)
    .set(patch)
    .where(eq(subscriptions.id, subscriptionId));
  // ★お支払いが始まったら、お試し扱いを解除する（createSubscription と同じ理由・2026-09-19）
  if (data.status === "active" || data.status === "trialing") {
    const row = await db.select({ userId: subscriptions.userId }).from(subscriptions).where(eq(subscriptions.id, subscriptionId)).limit(1);
    if (row[0]?.userId) await endDemoModeForPaidUser(Number(row[0].userId), String(data.status));
  }
}

// ============ Job Run Tracking（cron欠落キャッチアップ用） ============

export async function getJobRun(jobName: string): Promise<JobRun | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(jobRuns).where(eq(jobRuns.jobName, jobName)).limit(1);
  return rows[0];
}

export async function recordJobRun(
  jobName: string,
  status: 'success' | 'error',
  error?: string,
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(jobRuns)
    .values({ jobName, lastRunAt: new Date(), lastStatus: status, lastError: error ?? null })
    .onDuplicateKeyUpdate({
      set: { lastRunAt: new Date(), lastStatus: status, lastError: error ?? null },
    });
}

// ============ Threads Account Functions ============

export async function createThreadsAccount(data: InsertThreadsAccount): Promise<void> {
  const db = await getDb();
  if (!db) return;

  // Encrypt access token before storage
  const encryptedData = {
    ...data,
    accessToken: data.accessToken ? encrypt(data.accessToken) : data.accessToken,
  };

  // Check if this Threads user is already connected (even if inactive)
  const existing = await db.select()
    .from(threadsAccounts)
    .where(and(
      eq(threadsAccounts.userId, data.userId!),
      eq(threadsAccounts.threadsUserId, data.threadsUserId)
    ))
    .limit(1);

  if (existing.length > 0) {
    // Update existing account (reactivate if inactive, refresh token)
    await db.update(threadsAccounts)
      .set({
        threadsUsername: encryptedData.threadsUsername,
        profilePictureUrl: encryptedData.profilePictureUrl,
        biography: encryptedData.biography,
        accessToken: encryptedData.accessToken,
        tokenExpiresAt: encryptedData.tokenExpiresAt,
        isActive: true,
        // 連携し直したときは、その時に求めた権限で記録し直す（前の連携の記録が残らないように）
        ...((data as any).hasReplyScope !== undefined ? { hasReplyScope: (data as any).hasReplyScope } : {}),
        ...((data as any).grantedExtraScopes !== undefined ? { grantedExtraScopes: (data as any).grantedExtraScopes } : {}),
      } as any)
      .where(eq(threadsAccounts.id, existing[0].id));
    return;
  }

  await db.insert(threadsAccounts).values(encryptedData);
}

/** Decrypt access token in a ThreadsAccount object */
function decryptAccountToken<T extends { accessToken: string }>(account: T): T {
  return { ...account, accessToken: decrypt(account.accessToken) };
}

export async function getThreadsAccountsByUserId(userId: number): Promise<ThreadsAccount[]> {
  const db = await getDb();
  if (!db) return [];

  const results = await db.select()
    .from(threadsAccounts)
    .where(and(
      eq(threadsAccounts.userId, userId),
      eq(threadsAccounts.isActive, true)
    ));
  return results.map(decryptAccountToken);
}

// Get all accounts including inactive ones (for re-activation check)
export async function getAllThreadsAccountsByUserId(userId: number): Promise<ThreadsAccount[]> {
  const db = await getDb();
  if (!db) return [];

  const results = await db.select()
    .from(threadsAccounts)
    .where(eq(threadsAccounts.userId, userId));
  return results.map(decryptAccountToken);
}

export async function getThreadsAccountById(accountId: number): Promise<ThreadsAccount | undefined> {
  const db = await getDb();
  if (!db) return undefined;

  const result = await db.select()
    .from(threadsAccounts)
    .where(eq(threadsAccounts.id, accountId))
    .limit(1);

  return result.length > 0 ? decryptAccountToken(result[0]) : undefined;
}

/**
 * Get all active accounts with tokens expiring within the given days
 */
export async function getAccountsWithExpiringTokens(daysUntilExpiry: number): Promise<ThreadsAccount[]> {
  const db = await getDb();
  if (!db) return [];

  const expiryThreshold = new Date();
  expiryThreshold.setDate(expiryThreshold.getDate() + daysUntilExpiry);

  const results = await db.select()
    .from(threadsAccounts)
    .where(and(
      eq(threadsAccounts.isActive, true),
      lte(threadsAccounts.tokenExpiresAt, expiryThreshold)
    ));
  return results.map(decryptAccountToken);
}

/**
 * Update token for a Threads account after refresh
 */
export async function updateThreadsAccountToken(
  accountId: number,
  accessToken: string,
  expiresInSeconds: number
): Promise<void> {
  const db = await getDb();
  if (!db) return;

  const tokenExpiresAt = new Date();
  tokenExpiresAt.setSeconds(tokenExpiresAt.getSeconds() + expiresInSeconds);

  await db.update(threadsAccounts)
    .set({
      accessToken: encrypt(accessToken),
      tokenExpiresAt,
      updatedAt: new Date(),
    })
    .where(eq(threadsAccounts.id, accountId));
}

export async function updateThreadsAccount(
  accountId: number,
  data: Partial<InsertThreadsAccount>
): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db.update(threadsAccounts)
    .set(data)
    .where(eq(threadsAccounts.id, accountId));
}

// 連携解除：アクセスを停止し、保存しているアクセストークンを消去する。
// （プライバシー記載の「アクセストークンを削除」を実態と一致させるため。
//   投稿履歴などはアカウント削除／データ削除請求で消える。）
export async function deleteThreadsAccount(accountId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db.update(threadsAccounts)
    .set({ isActive: false, accessToken: "" })
    .where(eq(threadsAccounts.id, accountId));
}

// データ削除リクエスト（Meta）用：該当アカウントを完全に物理削除する。
// 関連する予約・投稿履歴は外部キーのカスケードで一緒に削除される。
export async function hardDeleteThreadsAccount(accountId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db.delete(threadsAccounts).where(eq(threadsAccounts.id, accountId));
}

// ============ Project Functions ============

export async function createProject(data: InsertProject): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db.insert(projects).values(data);
}

export async function getProjectsByUserId(userId: number): Promise<Project[]> {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(projects)
    .where(eq(projects.userId, userId))
    .orderBy(desc(projects.updatedAt));
}

export async function getProjectById(projectId: string): Promise<Project | undefined> {
  const db = await getDb();
  if (!db) return undefined;

  const result = await db.select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  return result.length > 0 ? result[0] : undefined;
}

export async function updateProject(
  projectId: string,
  data: Partial<InsertProject>
): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db.update(projects)
    .set(data)
    .where(eq(projects.id, projectId));
}

export async function deleteProject(projectId: string): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db.delete(projects).where(eq(projects.id, projectId));
}

export async function countUserProjects(userId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;

  const result = await db.select({ count: sql<number>`count(*)` })
    .from(projects)
    .where(eq(projects.userId, userId));

  return result[0]?.count ?? 0;
}

// ============ Scheduled Post Functions ============

/**
 * お客様の決まりで「すべての投稿に入れる」と指定された絵文字を本文に入れる（2026-10-31・shared/ownerRules.ts）。
 *   投稿の保存と書き換えは必ずここを通すので、自動・告知・固定・手直し・代わりのどれでも抜けない。失敗しても保存は止めない。
 */
async function withOwnerRequiredEmojis(content: string | null | undefined, threadsAccountId: number | null | undefined): Promise<string | null | undefined> {
  if (!content || !threadsAccountId) return content;
  try {
    const acct: any = await getThreadsAccountById(Number(threadsAccountId));
    if (!acct?.ownerRules) return content;
    const { applyOwnerRequiredEmojis } = await import('../shared/ownerRules');
    return applyOwnerRequiredEmojis(content, acct.ownerRules);
  } catch {
    return content;
  }
}

export async function createScheduledPost(data: InsertScheduledPost): Promise<void> {
  const db = await getDb();
  if (!db) return;

  if (data.postContent) data = { ...data, postContent: (await withOwnerRequiredEmojis(data.postContent, data.threadsAccountId)) ?? data.postContent };
  await db.insert(scheduledPosts).values(data);
}

export async function getScheduledPostsByUserId(userId: number, threadsAccountId?: number): Promise<ScheduledPost[]> {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(scheduledPosts)
    .where(threadsAccountId != null
      ? and(eq(scheduledPosts.userId, userId), eq(scheduledPosts.threadsAccountId, threadsAccountId))
      : eq(scheduledPosts.userId, userId))
    .orderBy(desc(scheduledPosts.scheduledAt));
}

/** 見比べるために、空白・改行・飾りを落として本文をそろえる。 */
function normalizePostText(s: string): string {
  return String(s || "").replace(/\s+/g, "").replace(/[「」『』（）()【】…・]/g, "");
}

/**
 * 送っていただいた文章が、その方ご自身の最近の投稿と同じものかを探す。
 *
 * ★投稿カードの本文をコピーして、ボタンを押さずにそのまま送り返される方がいる。
 *   以前はそれが「ご質問」として自動応答に回り、文中の「〜てほしい」に反応して
 *   「ご要望として承りました。夜の更新で反映します」という的外れな返事になっていた
 *   （2026-09-08 呉服店様。送られた文は前夜に公開ずみのご自身の投稿だった）。
 *   ご自身の投稿だと分かれば、その投稿に対してできること（評価・書き直し・一部修正）を
 *   そのままお出しできる。
 */
export async function findOwnRecentPostByContent(userId: number, text: string): Promise<ScheduledPost | null> {
  const database = await getDb();
  if (!database) return null;
  const needle = normalizePostText(text);
  // 短すぎる文は、たまたま一致してしまうので見ない。
  if (needle.length < 30) return null;
  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  const rows = await database.select()
    .from(scheduledPosts)
    .where(and(eq(scheduledPosts.userId, userId), gte(scheduledPosts.createdAt, since)))
    .orderBy(desc(scheduledPosts.createdAt))
    // 1日9投稿の方でも2週間分が入るように多めに見る（1件あたり短いので負荷は小さい）
    .limit(120);
  // 頭の30字がそろっていれば同じ投稿とみなす（末尾を少し直して送り返される場合があるため）。
  const head = needle.slice(0, 30);
  for (const r of rows) {
    const body = normalizePostText((r as any).postContent || "");
    if (body.length >= 30 && (body.startsWith(head) || needle.startsWith(body.slice(0, 30)))) return r as ScheduledPost;
  }
  return null;
}

/**
 * 送られた文章に「いちばん似ている」最近の投稿（直して送り返された場合を拾う・shared/postMatch.ts・2026-10-08）。
 * 頭の30字の一致（findOwnRecentPostByContent）では、1行目を直された文を拾えなかった。
 */
export async function findOwnPostBySimilarity(userId: number, text: string): Promise<{ post: ScheduledPost; score: number; identical: boolean } | null> {
  const database = await getDb();
  if (!database) return null;
  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  const rows = await database.select()
    .from(scheduledPosts)
    .where(and(eq(scheduledPosts.userId, userId), gte(scheduledPosts.createdAt, since)))
    .orderBy(desc(scheduledPosts.createdAt))
    .limit(120);
  const { bestPastedMatch } = await import("../shared/postMatch");
  // 公開前の投稿を先に見る（同じくらい似ていれば、直したい相手はこれから出る投稿）
  const open = rows.filter((r: any) => r.status === "awaiting_approval" || r.status === "pending");
  return (bestPastedMatch(text, open as any[]) ?? bestPastedMatch(text, rows as any[])) as any;
}

/**
 * LINE問い合わせ計測用：公開済みの自動メイン投稿（追い投稿=返信は除く）を古い順で返す。
 * 各投稿の合言葉は shared/inquiryKeywords.ts の inquiryKeywordForPost(id) で決まる。
 */
export async function getPostedAutoPostsByProject(projectId: string, since: Date): Promise<ScheduledPost[]> {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.projectId, projectId),
      eq(scheduledPosts.source, 'auto'),
      eq(scheduledPosts.status, 'posted'),
      gte(scheduledPosts.postedAt, since),
      sql`${scheduledPosts.replyToThreadsId} IS NULL`,
    ))
    .orderBy(scheduledPosts.postedAt);
}

/**
 * 予定時刻を過ぎた承認待ちの扱い（2026-09-12・2026-09-13 R2/R7）。
 *  - 日をまたいだ承認待ちは、設定に関係なく全員見送り（溜まった分が一度に出るのを防ぐ。翌朝また新しい投稿が届く）
 *  - 「見送りを押さなければ公開する」設定の方は、当日に作った承認待ちを公開待ちに変える（approvedVia='auto_soft' を記録）
 * 固定投稿の下書きは対象外。戻り値は変えた件数。
 */
export async function promoteSoftApprovedDuePosts(): Promise<{ promoted: number; expired: number }> {
  const db = await getDb();
  if (!db) return { promoted: 0, expired: 0 };
  // ★R2：前日以前に作られて承認されなかった分は、設定に関係なく見送り（岩根様 9/12：前日分4件＋当日分5件が同じ日に届いた再発防止）
  const exp: any = await db.execute(sql`
    UPDATE scheduledPosts sp
    SET sp.status = 'canceled', sp.errorMessage = '承認されないまま日をまたいだため見送り（翌朝また新しい投稿が届きます）'
    WHERE sp.status = 'awaiting_approval'
      AND (sp.angle IS NULL OR sp.angle <> 'pinned') AND sp.scheduledAt <= NOW()
      -- ★「何日の分か」は forDate（前の晩に翌日分を作ったとき・2026-09-24 reviewHour）、無ければ作った日
      AND COALESCE(sp.forDate, DATE(CONVERT_TZ(sp.createdAt,'+00:00','+09:00'))) < DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))`);
  const rows: any = await db.execute(sql`
    UPDATE scheduledPosts sp JOIN users u ON u.id = sp.userId
    -- ★approvedAt は他の場所（LINE・画面）が new Date() で入れる UTC と揃える。
    --   本番の MySQL は SYSTEM=UTC なので NOW() と同じだが、ローカルQA（JST）では9時間ずれるため明示する。
    SET sp.status = 'pending', sp.approvedAt = UTC_TIMESTAMP(), sp.approvedVia = 'auto_soft'
    WHERE sp.status = 'awaiting_approval' AND u.autoPublishIfNoResponse = 1
      -- ★3案（choiceGroupId あり）は絶対に自動公開しない（2026-09-22）。
      --   「見送らなければ公開」のままだと、選択肢として出した3件が3件とも公開される。
      AND sp.choiceGroupId IS NULL
      AND (sp.angle IS NULL OR sp.angle <> 'pinned') AND sp.scheduledAt <= NOW()
      AND COALESCE(sp.forDate, DATE(CONVERT_TZ(sp.createdAt,'+00:00','+09:00'))) = DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))`);
  return { promoted: Number((rows as any)?.[0]?.affectedRows ?? 0), expired: Number((exp as any)?.[0]?.affectedRows ?? 0) };
}

/** 今日（JST）公開済みの自動投稿の数（自己返信・引用・Meta AI呼びかけを除く）。1日の上限（2026-09-13 R1）の判定に使う */
export async function countAccountAutoPostsPostedToday(accountId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows: any = await db.execute(sql`
    SELECT COUNT(*) AS c FROM scheduledPosts
    WHERE threadsAccountId = ${accountId} AND status = 'posted' AND source = 'auto'
      AND replyToThreadsId IS NULL AND quotePostId IS NULL AND (angle IS NULL OR angle <> 'meta_ai_call')
      AND DATE(CONVERT_TZ(IFNULL(postedAt, scheduledAt),'+00:00','+09:00')) = DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))`);
  return Number((rows as any)?.[0]?.[0]?.c ?? 0);
}

/** 今日（JST）こちらから公開した数（自動・手動とも・返信を除く）。直接の投稿の数＝Threadsの実測−これ（2026-11-01） */
export async function countAccountPostsPublishedToday(accountId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows: any = await db.execute(sql`
    SELECT COUNT(*) AS c FROM scheduledPosts
    WHERE threadsAccountId = ${accountId} AND status = 'posted' AND replyToThreadsId IS NULL
      AND DATE(CONVERT_TZ(IFNULL(postedAt, scheduledAt),'+00:00','+09:00')) = DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))`);
  return Number((rows as any)?.[0]?.[0]?.c ?? 0);
}

/**
 * 今日（JST）まだ出ていない自動投稿（公開待ち・その日の分の承認待ち）。上限で先に明日へ回す対象（2026-11-01）。
 * 公開時の上限判定（scheduledPostExecutor）と同じく、返信・引用・固定投稿の下書きは除く。
 */
export async function listTodaysRemainingAutoPosts(accountId: number): Promise<Array<{ id: number; scheduledAt: Date; postContent: string | null }>> {
  const db = await getDb();
  if (!db) return [];
  return db.select({ id: scheduledPosts.id, scheduledAt: scheduledPosts.scheduledAt, postContent: scheduledPosts.postContent })
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.threadsAccountId, accountId),
      eq(scheduledPosts.source, 'auto'),
      sql`${scheduledPosts.status} IN ('pending','awaiting_approval')`,
      sql`${scheduledPosts.replyToThreadsId} IS NULL AND ${scheduledPosts.quotePostId} IS NULL`,
      sql`(${scheduledPosts.angle} IS NULL OR ${scheduledPosts.angle} <> 'pinned')`,
      sql`DATE(CONVERT_TZ(${scheduledPosts.scheduledAt},'+00:00','+09:00')) = DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))`,
      sql`(${scheduledPosts.status} <> 'awaiting_approval'
           OR COALESCE(${scheduledPosts.forDate}, DATE(CONVERT_TZ(${scheduledPosts.createdAt},'+00:00','+09:00'))) = DATE(CONVERT_TZ(NOW(),'+00:00','+09:00')))`,
    ))
    .orderBy(scheduledPosts.scheduledAt) as any;
}

/**
 * 1日の数を抑えている（かもしれない）アカウント：連携10日以内か冷却中で、今日まだ出ていない自動投稿があるもの。
 * 本当に抑えているか（歴の長いアカウントは除く）は dailyCapDecision で決める（2026-11-01）。
 */
export async function listAccountIdsUnderDailyCap(): Promise<number[]> {
  const db = await getDb();
  if (!db) return [];
  const rows: any = await db.execute(sql`
    SELECT DISTINCT ta.id FROM threadsAccounts ta
    JOIN scheduledPosts sp ON sp.threadsAccountId = ta.id
    WHERE ta.isActive = 1
      AND (ta.createdAt >= UTC_TIMESTAMP() - INTERVAL 10 DAY
           OR ta.cooldownUntil >= DATE(CONVERT_TZ(UTC_TIMESTAMP(),'+00:00','+09:00')))
      AND sp.source = 'auto' AND sp.status IN ('pending','awaiting_approval')
      AND DATE(CONVERT_TZ(sp.scheduledAt,'+00:00','+09:00')) = DATE(CONVERT_TZ(UTC_TIMESTAMP(),'+00:00','+09:00'))`);
  return ((rows as any)?.[0] ?? []).map((r: any) => Number(r.id));
}

/**
 * その日（JST）にこのアカウントで出る予定・出た投稿の時刻（自動・手動とも。取り消し・失敗・返信・固定投稿の下書きは除く）。
 * 公式LINEから送られた文章を予約するとき、空いている日と時間を選ぶのに使う（2026-11-01）。
 */
export async function getAccountPostTimesOnDay(accountId: number, dayJst: string): Promise<number[]> {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.select({ scheduledAt: scheduledPosts.scheduledAt, postedAt: scheduledPosts.postedAt })
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.threadsAccountId, accountId),
      sql`${scheduledPosts.status} IN ('pending','awaiting_approval','processing','posted')`,
      sql`${scheduledPosts.replyToThreadsId} IS NULL`,
      sql`(${scheduledPosts.angle} IS NULL OR ${scheduledPosts.angle} <> 'pinned')`,
      sql`DATE(CONVERT_TZ(IFNULL(${scheduledPosts.postedAt}, ${scheduledPosts.scheduledAt}),'+00:00','+09:00')) = ${dayJst}`,
    ));
  return rows.map((r) => new Date((r.postedAt ?? r.scheduledAt) as any).getTime());
}

/** このアカウントの投稿に使っているお店（プロジェクト）。直近の投稿から取る（2026-11-01） */
export async function getLatestProjectIdForAccount(accountId: number): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const [row] = await db.select({ projectId: scheduledPosts.projectId })
    .from(scheduledPosts)
    .where(eq(scheduledPosts.threadsAccountId, accountId))
    .orderBy(desc(scheduledPosts.id))
    .limit(1);
  return row?.projectId ?? null;
}

/** 投稿を作って、そのIDを返す（取り消しボタンに使う・2026-11-01） */
export async function createScheduledPostReturningId(data: InsertScheduledPost): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  if (data.postContent) data = { ...data, postContent: (await withOwnerRequiredEmojis(data.postContent, data.threadsAccountId)) ?? data.postContent };
  const res: any = await db.insert(scheduledPosts).values(data);
  return Number(res?.[0]?.insertId ?? 0);
}

/**
 * その日（今日 or 明日・JST）に出す、自動ではない投稿（LINEで送られた文章・担当が入れた告知など）の数（2026-11-01）。
 * ★2026-11-02 approvedVia='line_post' だけを数えていたため、担当が入れた告知（line_one）がある日に自動の投稿が上乗せで作られ、
 *   1日の上限を超えた分が翌日へ回っていた。固定投稿の下書き・返信は数えない。
 */
export async function countAccountLinePostsOnDay(accountId: number, dayOffset: 0 | 1 = 0): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows: any = await db.execute(sql`
    SELECT COUNT(*) AS c FROM scheduledPosts
    WHERE threadsAccountId = ${accountId} AND source = 'manual'
      AND (angle IS NULL OR angle <> 'pinned') AND replyToThreadsId IS NULL
      AND status IN ('pending','processing','posted')
      AND DATE(CONVERT_TZ(scheduledAt,'+00:00','+09:00')) = DATE_ADD(DATE(CONVERT_TZ(UTC_TIMESTAMP(),'+00:00','+09:00')), INTERVAL ${dayOffset === 1 ? 1 : 0} DAY)`);
  return Number((rows as any)?.[0]?.[0]?.c ?? 0);
}

/** 投稿を別の日へ移す。承認待ちが日をまたいで見送りにならないよう「何日の分か」も合わせる（2026-11-01） */
export async function moveScheduledPostToDay(postId: number, at: Date, forDate: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(scheduledPosts).set({ scheduledAt: at, forDate } as any).where(eq(scheduledPosts.id, postId));
}

/**
 * 今日の残りの自動投稿（未公開）を、先頭 keep 件だけ残して翌日の同じ時刻へ送る（2026-09-13 R5：冷却に入った日は1件に絞る）。
 * 今日すでに公開した分は keep に数える。固定投稿の下書きは対象外。戻り値は送った件数。
 */
export async function deferTodaysAutoPostsBeyond(accountId: number, keep: number): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  const posted = await countAccountAutoPostsPostedToday(accountId);
  const rows: any = await database.execute(sql`
    SELECT id, scheduledAt FROM scheduledPosts
    WHERE threadsAccountId = ${accountId} AND source = 'auto' AND replyToThreadsId IS NULL
      AND status IN ('pending','awaiting_approval') AND (angle IS NULL OR angle <> 'pinned')
      AND DATE(CONVERT_TZ(scheduledAt,'+00:00','+09:00')) = DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))
    ORDER BY scheduledAt`);
  const list: any[] = (rows as any)[0] ?? [];
  const skip = Math.max(0, keep - posted);
  // ★時刻を決めてあるアカウント（fixedPostHours）は翌日の決めた時刻へ。決めていなければ nextDaySameTime と同じ
  const { deferredPostTime } = await import("./fixedPostHoursCheck");
  const [acct] = await database.select({ id: threadsAccounts.id, fixedPostHours: threadsAccounts.fixedPostHours })
    .from(threadsAccounts).where(eq(threadsAccounts.id, accountId)).limit(1);
  let n = 0;
  for (const r of list.slice(skip)) {
    await database.update(scheduledPosts).set({ scheduledAt: await deferredPostTime(acct ?? null, r.scheduledAt, Number(r.id)) }).where(eq(scheduledPosts.id, Number(r.id)));
    n++;
  }
  return n;
}

/** Threads側で消された投稿の数を補填に積む（2026-09-13 R6） */
export async function addDeletedShortfall(accountId: number, n: number): Promise<void> {
  const db = await getDb();
  if (!db || n <= 0) return;
  await db.execute(sql`UPDATE threadsAccounts SET deletedShortfall = deletedShortfall + ${n} WHERE id = ${accountId}`);
}

/**
 * お詫びの補填を積む（2026-09-21 三上様指示「お詫びで補填するように」）。
 * こちらの都合でお届けできなかった本数。deletedShortfall（Threadsに消された分）とは分けて持つ。
 */
export async function addApologyShortfall(accountId: number, n: number): Promise<void> {
  const db = await getDb();
  if (!db || n <= 0) return;
  await db.execute(sql`UPDATE threadsAccounts SET apologyShortfall = apologyShortfall + ${n} WHERE id = ${accountId}`);
}

/** お詫びの補填を1日分（1件）お返しした */
export async function decrementApologyShortfall(accountId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.execute(sql`UPDATE threadsAccounts SET apologyShortfall = GREATEST(0, apologyShortfall - 1) WHERE id = ${accountId}`);
}

/** 補填を1日分消化した（R6） */
export async function decrementDeletedShortfall(accountId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.execute(sql`UPDATE threadsAccounts SET deletedShortfall = GREATEST(deletedShortfall - 1, 0) WHERE id = ${accountId}`);
}

/**
 * 「直近の投稿と同じ言い回し」で書き直した回数を、その日の分として数える（2026-09-18 三上様指示）。
 * 日付が変わっていたら1に戻す。お客様へ「なぜお店の情報の追記が要るのか」を
 * 数えた事実で説明するために使う（shared/materialDepth.ts）。
 */
export async function bumpDupReject(accountId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.execute(sql`
    UPDATE threadsAccounts
       SET dupRejectCount = IF(dupRejectDate = DATE(CONVERT_TZ(NOW(),'+00:00','+09:00')), dupRejectCount + 1, 1),
           dupRejectDate  = DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))
     WHERE id = ${accountId}`);
}

/**
 * 品質ガードで作り直しになった理由をDBに残す（2026-09-22）。
 * ★本番のログは再デプロイのたびに消えるため、ログでは数えられない。
 *   夜間整備の「同じ理由で3回落ちて投稿ゼロになった人がいないか」を数えるための印。
 * 記録に失敗しても投稿の生成は止めない（呼び出し側は待たない）。
 */
export async function recordPostReject(r: {
  userId: number; threadsAccountId: number; guard: string; detail?: string | null; gaveUp?: boolean;
}): Promise<void> {
  const db = await getDb();
  if (!db) return;
  // 長い理由はそのまま入れると切れるので、数えるのに足りる長さで丸める
  const detail = r.detail ? String(r.detail).replace(/\s+/g, " ").trim().slice(0, 250) : null;
  await db.insert(postRejectLog).values({
    userId: r.userId, threadsAccountId: r.threadsAccountId,
    guard: r.guard, detail, gaveUp: r.gaveUp ? 1 : 0,
  });
}

/**
 * そのアカウントが直近 n 時間に「同じ言い回し」で落ちた言い回し（新しい順）。
 * 落ちた文は公開まで残らないため、型の判定（shared/freshTopic.ts planFreshTopic）に足す（2026-10-18 夜間整備）。
 */
export async function getRecentDupRejectPhrases(accountId: number, hours: number = 48, limit: number = 40): Promise<string[]> {
  const db = await getDb();
  if (!db) return [];
  const rows: any = await db.execute(sql`
    SELECT detail FROM postRejectLog
     WHERE threadsAccountId = ${accountId} AND guard = 'duplicatePhrase'
       AND createdAt >= DATE_SUB(NOW(), INTERVAL ${hours} HOUR) AND detail IS NOT NULL
     ORDER BY id DESC LIMIT ${limit}`);
  return ((rows as any)[0] ?? []).map((x: any) => String(x.detail ?? "")).filter(Boolean);
}

/**
 * 直近 n 時間に作り直しで落ちた理由の内訳（夜間整備 §3.45 で数える）。
 * gaveUp=1 ＝ その枠を捨てた＝お客様に届く本数が1本減ったもの。
 */
export async function countPostRejectsSince(hours: number = 24): Promise<Array<{
  guard: string; threadsAccountId: number; n: number; gaveUp: number;
}>> {
  const db = await getDb();
  if (!db) return [];
  const rows: any = await db.execute(sql`
    SELECT guard, threadsAccountId, COUNT(*) AS n, SUM(gaveUp) AS gaveUp
      FROM postRejectLog
     WHERE createdAt >= DATE_SUB(NOW(), INTERVAL ${hours} HOUR)
     GROUP BY guard, threadsAccountId
     ORDER BY gaveUp DESC, n DESC`);
  return ((rows as any)[0] ?? []).map((x: any) => ({
    guard: String(x.guard), threadsAccountId: Number(x.threadsAccountId),
    n: Number(x.n), gaveUp: Number(x.gaveUp ?? 0),
  }));
}

/** その日、材料が尽きたまま本数を守るためお届けした件数（保証パス・2026-09-18） */
export async function countAccountGuaranteedToday(accountId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows: any = await db.execute(sql`
    SELECT COUNT(*) AS c FROM scheduledPosts
    WHERE threadsAccountId = ${accountId} AND materialGuarantee = 1
      AND DATE(CONVERT_TZ(scheduledAt,'+00:00','+09:00')) = DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))`);
  return Number(((rows as any)[0] ?? [])[0]?.c ?? 0);
}

/** 仕組みの変更のお知らせを届ける相手＝連携アカウントを持つ全員（案内OFF・LINE未連携を問わない。2026-09-13 R3） */
export async function listUserIdsForAnnouncement(): Promise<number[]> {
  const db = await getDb();
  if (!db) return [];
  const rows: any = await db.execute(sql`SELECT DISTINCT userId FROM threadsAccounts WHERE isActive = 1`);
  return ((rows as any)[0] ?? []).map((r: any) => Number(r.userId)).filter((n: number) => Number.isFinite(n) && n > 0);
}

/** そのアカウントで今日（JST）公開済みのメイン投稿の数（自己返信・引用は除く） */
export async function countAccountPostsPostedToday(accountId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows: any = await db.execute(sql`
    SELECT COUNT(*) AS c FROM scheduledPosts
    WHERE threadsAccountId = ${accountId} AND status = 'posted' AND replyToThreadsId IS NULL AND quotePostId IS NULL
      AND DATE(CONVERT_TZ(IFNULL(postedAt, scheduledAt),'+00:00','+09:00')) = DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))`);
  return Number((rows as any)?.[0]?.[0]?.c ?? 0);
}

/**
 * 今この時点で有料の契約が生きているか（active/trialing で、解約の予約の期限を過ぎていない）。
 * ★2026-10-03 氷見様：期限（10/2 0時）を過ぎてから状態が canceled に切り替わる（10/2 7:20）までの間に
 *   自動の投稿が3本作られ、2本が解約後に公開されていた。状態の切り替えを待たずに期限で判断する。
 */
export async function hasUsableSubscription(userId: number, at: Date = new Date()): Promise<boolean> {
  const db = await getDb();
  if (!db) return true; // DBに届かないときは止めない（公開側の別の失敗で止まる）
  const rows: any = await db.execute(sql`
    SELECT 1 FROM subscriptions
    WHERE userId = ${userId} AND status IN ('active', 'trialing')
      AND NOT (cancelAtPeriodEnd = 1 AND currentPeriodEnd IS NOT NULL AND currentPeriodEnd <= ${at.toISOString().slice(0, 19).replace('T', ' ')})
      AND NOT (status = 'trialing' AND trialEndsAt IS NOT NULL AND trialEndsAt <= ${at.toISOString().slice(0, 19).replace('T', ' ')}
               AND COALESCE(univapaySubscriptionId, '') = '' AND COALESCE(stripeSubscriptionId, '') = '')
    LIMIT 1`);
  return ((rows as any)?.[0] ?? []).length > 0;
}

/**
 * ご契約が終わった元のお客様か（解約ずみ、または解約の予約の期限を過ぎた契約があり、使える契約が1つも無い）。
 * 一度も契約していない方・お支払いの失敗中（past_due など）の方は false（今までどおりご案内する）。
 * ★2026-10-03 三上様「解約済みの人には送られてないよね」。朝のまとめ・アカウント点検・再連携メールなどが
 *   契約の状態を見ずに届く作りだったため、送る前にここで止める。
 */
export async function isEndedCustomer(userId: number, at: Date = new Date()): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const t = at.toISOString().slice(0, 19).replace('T', ' ');
  const rows: any = await db.execute(sql`
    SELECT
      COALESCE(SUM(status IN ('active', 'trialing') AND NOT (cancelAtPeriodEnd = 1 AND currentPeriodEnd IS NOT NULL AND currentPeriodEnd <= ${t})
        AND NOT (status = 'trialing' AND trialEndsAt IS NOT NULL AND trialEndsAt <= ${t} AND COALESCE(univapaySubscriptionId, '') = '' AND COALESCE(stripeSubscriptionId, '') = '')), 0) AS usable,
      COALESCE(SUM(status = 'canceled' OR (cancelAtPeriodEnd = 1 AND currentPeriodEnd IS NOT NULL AND currentPeriodEnd <= ${t})
        OR (status = 'trialing' AND trialEndsAt IS NOT NULL AND trialEndsAt <= ${t} AND COALESCE(univapaySubscriptionId, '') = '' AND COALESCE(stripeSubscriptionId, '') = '')), 0) AS ended,
      COALESCE(SUM(status IN ('past_due', 'unpaid')), 0) AS dunning
    FROM subscriptions WHERE userId = ${userId}`);
  const r = (rows as any)?.[0]?.[0];
  // ★お支払い確認中（past_due/unpaid）の行があれば、古い解約の行があっても「終わった方」にしない（2026-10-04 点検）
  return Number(r?.ended ?? 0) > 0 && Number(r?.usable ?? 0) === 0 && Number(r?.dunning ?? 0) === 0;
}

/**
 * 今いるフリーの方の猶予中か（2026-10-04 より前に登録・契約の行が1つも無い・10/31 まで）。shared/freePlanSunset.ts
 */
export async function isFreeGrace(userId: number, now: Date = new Date()): Promise<boolean> {
  const { inFreeGrace, FREE_PLAN_SUNSET } = await import('../shared/freePlanSunset');
  if (now.getTime() >= FREE_PLAN_SUNSET.getTime()) return false;
  const db = await getDb();
  if (!db) return false;
  const u = await getUserById(userId);
  const rows: any = await db.execute(sql`SELECT COUNT(*) AS n FROM subscriptions WHERE userId = ${userId}`);
  const n = Number((rows as any)?.[0]?.[0]?.n ?? 0);
  return inFreeGrace(u as any, n > 0, now);
}

/**
 * お支払いの確認中（決済失敗・past_due／unpaid）で、使える契約が無い方か。
 * ★2026-10-04 点検：お支払い失敗中の有料のお客様を「お申し込み前」と同じに扱い、予約ずみの投稿を取り消してしまう作りだった。
 *   月末の決済失敗は毎月2〜5件あるため、この方々は予約ずみの投稿の公開・承認・コメントの通知を今までどおり続ける。
 */
export async function isInDunning(userId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const rows: any = await db.execute(sql`SELECT COUNT(*) AS n FROM subscriptions WHERE userId = ${userId} AND status IN ('past_due', 'unpaid')`);
  if (Number((rows as any)?.[0]?.[0]?.n ?? 0) === 0) return false;
  return !(await hasUsableSubscription(userId));
}

/** 機能を使える状態か＝使える契約がある、または今いるフリーの方の猶予中（2026-10-03） */
export async function hasServiceAccess(userId: number): Promise<boolean> {
  if (await hasUsableSubscription(userId)) return true;
  return await isFreeGrace(userId);
}

/** 上限の判定に使うプラン。猶予中のフリーの方には、これまでのフリープランの上限を返す */
export async function withFreeGrace<P extends { id: string } | undefined>(userId: number, plan: P): Promise<P> {
  if (plan?.id !== 'free') return plan;
  if (!(await isFreeGrace(userId))) return plan;
  const { LEGACY_FREE_PLAN } = await import('../shared/freePlanSunset');
  return LEGACY_FREE_PLAN as unknown as P;
}

export async function getPendingScheduledPosts(): Promise<ScheduledPost[]> {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.status, 'pending'),
      sql`${scheduledPosts.scheduledAt} <= NOW()`
    ));
}

/**
 * そのアカウントで最後に公開した時刻（返信は除く）。公開直前の間隔の守り（shared/publishTiming.ts deferForSpacing）に使う。
 */
export async function getAccountLastPublishedAt(accountId: number): Promise<Date | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select({ at: sql<Date | null>`MAX(${scheduledPosts.postedAt})` })
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.threadsAccountId, accountId),
      eq(scheduledPosts.status, 'posted'),
      sql`${scheduledPosts.replyToThreadsId} IS NULL`,
      sql`${scheduledPosts.postedAt} >= UTC_TIMESTAMP() - INTERVAL 1 HOUR`,
    ));
  const v = rows[0]?.at as unknown;
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * #3 アトミックに予約投稿を「処理中」に遷移させる（CAS）。
 *
 * 並列実行（cron 多重・複数インスタンス）時に同じ投稿が二重送信されないよう、
 *   UPDATE ... WHERE id=? AND status='pending'
 * の条件付き UPDATE を発行し、更新行数 1 のときだけ「自分が処理権を取った」と見なす。
 *
 * @returns 処理権を取得できたら true、既に他で処理されていたら false
 */
export async function claimScheduledPost(postId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const result: any = await db.update(scheduledPosts)
    .set({ status: 'processing' })
    .where(and(
      eq(scheduledPosts.id, postId),
      eq(scheduledPosts.status, 'pending'),
    ));
  // drizzle/mysql2 では affectedRows で確認できる
  const affected = result?.[0]?.affectedRows ?? result?.affectedRows ?? 0;
  return affected > 0;
}

export async function updateScheduledPost(
  postId: number,
  data: Partial<InsertScheduledPost>
): Promise<void> {
  const db = await getDb();
  if (!db) return;

  if (data.postContent) {
    const accountId = data.threadsAccountId ?? (await getScheduledPostById(postId).catch(() => undefined))?.threadsAccountId;
    data = { ...data, postContent: (await withOwnerRequiredEmojis(data.postContent, accountId)) ?? data.postContent };
  }
  // ★1文だけの更新なので、行の取り合い（デッドロック）は短く待ってやり直す（2026-12-18・#9146 の◯がエラーになった）
  const patch = data;
  await withDeadlockRetry(
    () => db.update(scheduledPosts).set(patch).where(eq(scheduledPosts.id, postId)),
    { label: `scheduledPosts#${postId}` },
  );
}

/**
 * Permanently delete a scheduled post row. Use this when the user wants
 * to clear a failed/canceled entry from history (the cancel mutation only
 * marks status='canceled' but keeps the row visible).
 *
 * Caller must already have verified ownership.
 */
export async function deleteScheduledPost(postId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(scheduledPosts).where(eq(scheduledPosts.id, postId));
}

export async function getScheduledPostById(postId: number): Promise<ScheduledPost | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select()
    .from(scheduledPosts)
    .where(eq(scheduledPosts.id, postId))
    .limit(1);
  return rows[0];
}

export async function countUserScheduledPosts(userId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;

  const result = await db.select({ count: sql<number>`count(*)` })
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.userId, userId),
      eq(scheduledPosts.status, 'pending')
    ));

  return result[0]?.count ?? 0;
}

export async function countUserMonthlyPosts(userId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;

  // Count posts that were successfully posted in the current month
  const result = await db.select({ count: sql<number>`count(*)` })
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.userId, userId),
      eq(scheduledPosts.status, 'posted'),
      // 月境界はJST(UTC+9)で判定（コンテナ/DBがUTCのため+9時間して比較）
      sql`YEAR(DATE_ADD(${scheduledPosts.postedAt}, INTERVAL 9 HOUR)) = YEAR(DATE_ADD(NOW(), INTERVAL 9 HOUR))`,
      sql`MONTH(DATE_ADD(${scheduledPosts.postedAt}, INTERVAL 9 HOUR)) = MONTH(DATE_ADD(NOW(), INTERVAL 9 HOUR))`
    ));

  return result[0]?.count ?? 0;
}

/** 当月、その「連携アカウント」で公開された投稿数（上限はアカウント単位で適用）。 */
export async function countAccountMonthlyPosts(threadsAccountId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.select({ count: sql<number>`count(*)` })
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.threadsAccountId, threadsAccountId),
      eq(scheduledPosts.status, 'posted'),
      // 月境界はJST(UTC+9)で判定（コンテナ/DBがUTCのため+9時間して比較）
      sql`YEAR(DATE_ADD(${scheduledPosts.postedAt}, INTERVAL 9 HOUR)) = YEAR(DATE_ADD(NOW(), INTERVAL 9 HOUR))`,
      sql`MONTH(DATE_ADD(${scheduledPosts.postedAt}, INTERVAL 9 HOUR)) = MONTH(DATE_ADD(NOW(), INTERVAL 9 HOUR))`
    ));
  return result[0]?.count ?? 0;
}

/** その「連携アカウント」で予約中（pending）の投稿数。 */
export async function countAccountScheduledPosts(threadsAccountId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.select({ count: sql<number>`count(*)` })
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.threadsAccountId, threadsAccountId),
      eq(scheduledPosts.status, 'pending')
    ));
  return result[0]?.count ?? 0;
}

/**
 * 当月の「使用枠」＝当月公開済み(posted) ＋ 当月に予約済み(pending, scheduledAt が当月) の合計。
 * 月間上限の判定に使う（予約だけで当月枠を超過するのを防ぐ / B-5）。月境界はJST。
 */
/**
 * このアカウントで「今日（日本時間）」に予約済み・承認待ち・公開済みの本数。
 * お申し込み直後の当日補充で、足りない分だけ作るために使う。
 */
/**
 * 今日（JST）のアカウント別の投稿結果。日次の「本日の公開数」通知に使う（2026-09-05 三上様指示）。
 * posted=公開済 / awaiting=承認待ち / canceled=取り消し / failed=失敗（いずれも自動投稿のみ）
 */
export async function getYesterdayAutoPostStatsByAccount(): Promise<Array<{
  userId: number; accountId: number; username: string; posted: number; awaiting: number; canceled: number; failed: number; pending: number; expired: number;
}>> {
  const database = await getDb();
  if (!database) return [];
  const rows = await database.execute(sql`
    SELECT t.userId AS userId, t.id AS accountId, COALESCE(t.threadsUsername, t.threadsUserId) AS username,
      SUM(CASE WHEN p.status='posted' AND DATE(CONVERT_TZ(p.postedAt,'+00:00','+09:00'))=DATE(DATE_SUB(CONVERT_TZ(NOW(),'+00:00','+09:00'), INTERVAL 1 DAY)) THEN 1 ELSE 0 END) AS posted,
      SUM(CASE WHEN p.status='awaiting_approval' AND DATE(CONVERT_TZ(p.scheduledAt,'+00:00','+09:00'))=DATE(DATE_SUB(CONVERT_TZ(NOW(),'+00:00','+09:00'), INTERVAL 1 DAY)) THEN 1 ELSE 0 END) AS awaiting,
      SUM(CASE WHEN p.status='canceled' AND DATE(CONVERT_TZ(p.scheduledAt,'+00:00','+09:00'))=DATE(DATE_SUB(CONVERT_TZ(NOW(),'+00:00','+09:00'), INTERVAL 1 DAY)) THEN 1 ELSE 0 END) AS canceled,
      SUM(CASE WHEN p.status='failed' AND DATE(CONVERT_TZ(p.scheduledAt,'+00:00','+09:00'))=DATE(DATE_SUB(CONVERT_TZ(NOW(),'+00:00','+09:00'), INTERVAL 1 DAY)) THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN p.status IN ('pending','processing') AND DATE(CONVERT_TZ(p.scheduledAt,'+00:00','+09:00'))=DATE(DATE_SUB(CONVERT_TZ(NOW(),'+00:00','+09:00'), INTERVAL 1 DAY)) THEN 1 ELSE 0 END) AS pending,
      -- ★承認されないまま日をまたいで見送りになった分（2026-11-11）。朝の時点では awaiting はもう canceled に変わっているので別に数える
      SUM(CASE WHEN p.status='canceled' AND p.errorMessage LIKE '承認されないまま日をまたいだ%' AND DATE(CONVERT_TZ(p.scheduledAt,'+00:00','+09:00'))=DATE(DATE_SUB(CONVERT_TZ(NOW(),'+00:00','+09:00'), INTERVAL 1 DAY)) THEN 1 ELSE 0 END) AS expired
    FROM threadsAccounts t
    LEFT JOIN scheduledPosts p ON p.threadsAccountId = t.id AND p.source = 'auto'
      AND p.scheduledAt >= DATE_SUB(NOW(), INTERVAL 3 DAY)
    WHERE t.isActive = 1
    GROUP BY t.userId, t.id, username
  `);
  const list = ((rows as any)[0] ?? []) as any[];
  return list.map((r) => ({
    userId: Number(r.userId), accountId: Number(r.accountId), username: String(r.username ?? ''),
    posted: Number(r.posted ?? 0), awaiting: Number(r.awaiting ?? 0), canceled: Number(r.canceled ?? 0),
    failed: Number(r.failed ?? 0), pending: Number(r.pending ?? 0), expired: Number(r.expired ?? 0),
  }));
}

/** 今日（JST）このアカウントで「Meta AIに聞く」返信を持つ投稿の数（1日1回の上限判定） */
export async function countMetaAiAskToday(accountId: number): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  const rows = await database
    .select({ n: sql<number>`count(*)` })
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.threadsAccountId, accountId),
      sql`(${scheduledPosts.metaAiAskText} IS NOT NULL OR ${scheduledPosts.angle} = 'meta_ai_call')`,
      sql`DATE(CONVERT_TZ(${scheduledPosts.scheduledAt}, '+00:00', '+09:00')) = DATE(CONVERT_TZ(NOW(), '+00:00', '+09:00'))`,
      // ★取り消し（canceled）も数える：お客様が見送った日に、当日補充でもう一度作らない
      //   （2026-09-06 岩根さんに同じ呼びかけ投稿が2回届いた）
      sql`${scheduledPosts.status} IN ('pending','awaiting_approval','processing','posted','canceled')`,
    ));
  return Number(rows[0]?.n ?? 0);
}

export async function countAccountPostsScheduledToday(accountId: number): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  const [row] = await database
    // ★3案は1件として数える（countAccountAutoPostsScheduledToday と同じ理由）
    .select({ n: sql<number>`COUNT(DISTINCT COALESCE(${scheduledPosts.choiceGroupId}, CAST(${scheduledPosts.id} AS CHAR)))` })
    .from(scheduledPosts)
    .where(
      and(
        eq(scheduledPosts.threadsAccountId, accountId),
        sql`${scheduledPosts.status} IN ('pending', 'awaiting_approval', 'posted', 'processing')`,
        sql`${scheduledPosts.replyToThreadsId} IS NULL`,
        sql`DATE(DATE_ADD(${scheduledPosts.scheduledAt}, INTERVAL 9 HOUR)) = DATE(DATE_ADD(NOW(), INTERVAL 9 HOUR))`,
      ),
    );
  return Number(row?.n ?? 0);
}

/**
 * 今日の「自動投稿」の本数（当日補充の既存数に使う）。
 * ★手動の下書き（固定投稿など）を数えない。2026-09-11 廿日市様で、9/4から承認待ちのまま毎日翌日へ
 *   スライドしている固定投稿の下書き3件が「既存」に数えられ、自動投稿が1件しか補充されなかった。
 * ★2026-09-21：日をまたいだ承認待ちも数えない。promoteSoftApprovedDuePosts が必ず見送りにするため、
 *   公開されることはないのに枠だけ埋めてしまい、その日の公開が0件になる（香取様・実測）。
 */
export async function countAccountAutoPostsScheduledToday(accountId: number, dayOffset: 0 | 1 = 0): Promise<number> {
  // ★dayOffset=1 は「明日の分」（前の晩に翌日分を作るとき・2026-09-24 reviewHour）
  const target = sql.raw(`DATE_ADD(DATE(DATE_ADD(NOW(), INTERVAL 9 HOUR)), INTERVAL ${dayOffset === 1 ? 1 : 0} DAY)`);
  const database = await getDb();
  if (!database) return 0;
  const [row] = await database
    // ★3案は「1つの枠に対する選択肢」なので1件として数える（2026-09-22 三上様指示）。
    //   そのまま3件と数えると契約本数を超えたように見え、翌日の生成が止まる。
    .select({ n: sql<number>`COUNT(DISTINCT COALESCE(${scheduledPosts.choiceGroupId}, CAST(${scheduledPosts.id} AS CHAR)))` })
    .from(scheduledPosts)
    .where(
      and(
        eq(scheduledPosts.threadsAccountId, accountId),
        sql`${scheduledPosts.source} = 'auto'`,
        sql`${scheduledPosts.status} IN ('pending', 'awaiting_approval', 'posted', 'processing')`,
        sql`${scheduledPosts.replyToThreadsId} IS NULL`,
        sql`DATE(DATE_ADD(${scheduledPosts.scheduledAt}, INTERVAL 9 HOUR)) = ${target}`,
        // ★見送りが決まっている承認待ち（その日の分でないもの）は枠に数えない（2026-09-21）。
        //   「何日の分か」は forDate、無ければ作った日（2026-09-24）
        sql`(${scheduledPosts.status} <> 'awaiting_approval'
             OR COALESCE(${scheduledPosts.forDate}, DATE(DATE_ADD(${scheduledPosts.createdAt}, INTERVAL 9 HOUR))) = ${target})`,
      ),
    );
  return Number(row?.n ?? 0);
}

/**
 * 今日（JST）このアカウントに置かれている投稿の時刻（自動・手動とも・取り消し以外）。
 * 当日補充の時刻を既存の投稿から離すために使う（2026-09-29 川邊様 acc34：9分差で2本）。
 */
export async function getAccountScheduledTimesToday(accountId: number): Promise<Date[]> {
  const database = await getDb();
  if (!database) return [];
  const rows = await database
    .select({ at: scheduledPosts.scheduledAt })
    .from(scheduledPosts)
    .where(
      and(
        eq(scheduledPosts.threadsAccountId, accountId),
        sql`${scheduledPosts.status} IN ('pending', 'awaiting_approval', 'posted', 'processing')`,
        sql`${scheduledPosts.replyToThreadsId} IS NULL`,
        sql`DATE(DATE_ADD(${scheduledPosts.scheduledAt}, INTERVAL 9 HOUR)) = DATE(DATE_ADD(NOW(), INTERVAL 9 HOUR))`,
      ),
    );
  return rows.map((r) => r.at).filter((d): d is Date => d instanceof Date);
}

/**
 * 決めておいた時刻（fixedPostHours）を使うアカウントの、その日（JST・YYYY-MM-DD）の投稿の時刻。
 * ご本人の投稿も自動の投稿も含む。固定投稿の下書き（angle='pinned'）・返信・excludePostId は除く。
 */
export async function getAccountSlotTimesOnDate(accountId: number, ymd: string, excludePostId: number | null = null): Promise<Date[]> {
  const database = await getDb();
  if (!database) return [];
  const rows = await database
    .select({ at: scheduledPosts.scheduledAt })
    .from(scheduledPosts)
    .where(
      and(
        eq(scheduledPosts.threadsAccountId, accountId),
        sql`${scheduledPosts.status} IN ('pending', 'awaiting_approval', 'posted', 'processing')`,
        sql`${scheduledPosts.replyToThreadsId} IS NULL`,
        sql`(${scheduledPosts.angle} IS NULL OR ${scheduledPosts.angle} <> 'pinned')`,
        sql`DATE(DATE_ADD(${scheduledPosts.scheduledAt}, INTERVAL 9 HOUR)) = ${ymd}`,
        ...(excludePostId ? [sql`${scheduledPosts.id} <> ${excludePostId}`] : []),
      ),
    );
  return rows.map((r) => r.at).filter((d): d is Date => d instanceof Date);
}

export async function countAccountMonthlyUsage(threadsAccountId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  // ★月の途中でプランを変えた方は、変えた日時から数える（2026-10-23 三上様「プラン通り月30本になるように」）。
  //   プロの間に出した本数でライトの上限を超え、月末まで1本も出なくなっていた（比嘉様 10/15〜）。
  const since: Date | null = await (async () => {
    try {
      const r: any = await db.execute(sql`SELECT s.planChangedAt AS t FROM threadsAccounts a JOIN subscriptions s ON s.userId = a.userId WHERE a.id = ${threadsAccountId} ORDER BY s.id DESC LIMIT 1`);
      const t = (r?.[0]?.[0] ?? r?.[0])?.t;
      return t ? new Date(t) : null;
    } catch { return null; }
  })();
  const sinceCond = since ? sql`AND COALESCE(${scheduledPosts.postedAt}, ${scheduledPosts.scheduledAt}) >= ${since}` : sql``;
  const result = await db.select({ count: sql<number>`count(*)` })
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.threadsAccountId, threadsAccountId),
      // ★追い投稿（自分の投稿へのひとこと返信）は月間投稿枠を消費しない。
      //   これを除外しないと、追い投稿がライトプランの枠(40件)を食い潰し
      //   本体の自動投稿が止まってしまう。
      sql`${scheduledPosts.replyToThreadsId} IS NULL`,
      sql`(
        (${scheduledPosts.status} = 'posted'
          AND YEAR(DATE_ADD(${scheduledPosts.postedAt}, INTERVAL 9 HOUR)) = YEAR(DATE_ADD(NOW(), INTERVAL 9 HOUR))
          AND MONTH(DATE_ADD(${scheduledPosts.postedAt}, INTERVAL 9 HOUR)) = MONTH(DATE_ADD(NOW(), INTERVAL 9 HOUR)))
        OR
        (${scheduledPosts.status} = 'pending'
          AND YEAR(DATE_ADD(${scheduledPosts.scheduledAt}, INTERVAL 9 HOUR)) = YEAR(DATE_ADD(NOW(), INTERVAL 9 HOUR))
          AND MONTH(DATE_ADD(${scheduledPosts.scheduledAt}, INTERVAL 9 HOUR)) = MONTH(DATE_ADD(NOW(), INTERVAL 9 HOUR)))
      ) ${sinceCond}`
    ));
  return result[0]?.count ?? 0;
}

// ============ Template Functions ============

export async function getAllTemplates(): Promise<Template[]> {
  const db = await getDb();
  if (!db) return [];
  
  const result = await db.select().from(templates).orderBy(desc(templates.isPopular), desc(templates.usageCount));
  return result;
}

export async function getTemplatesByCategory(category: string): Promise<Template[]> {
  const db = await getDb();
  if (!db) return [];
  
  const result = await db.select().from(templates)
    .where(eq(templates.category, category))
    .orderBy(desc(templates.isPopular), desc(templates.usageCount));
  return result;
}

export async function getTemplateById(templateId: number): Promise<Template | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  
  const result = await db.select().from(templates).where(eq(templates.id, templateId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function incrementTemplateUsage(templateId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  
  await db.update(templates)
    .set({ usageCount: sql`${templates.usageCount} + 1` })
    .where(eq(templates.id, templateId));
}

export async function getUserFavoriteTemplates(userId: number): Promise<Template[]> {
  const db = await getDb();
  if (!db) return [];
  
  const result = await db.select({
    id: templates.id,
    title: templates.title,
    description: templates.description,
    category: templates.category,
    content: templates.content,
    previewText: templates.previewText,
    tags: templates.tags,
    usageCount: templates.usageCount,
    isPopular: templates.isPopular,
    isPremium: templates.isPremium,
    createdAt: templates.createdAt,
    updatedAt: templates.updatedAt,
  })
    .from(userFavorites)
    .innerJoin(templates, eq(userFavorites.templateId, templates.id))
    .where(eq(userFavorites.userId, userId))
    .orderBy(desc(userFavorites.createdAt));
  
  return result;
}

export async function addUserFavorite(userId: number, templateId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  
  // Check if already favorited
  const existing = await db.select().from(userFavorites)
    .where(and(
      eq(userFavorites.userId, userId),
      eq(userFavorites.templateId, templateId)
    ))
    .limit(1);
  
  if (existing.length === 0) {
    await db.insert(userFavorites).values({ userId, templateId });
  }
}

export async function removeUserFavorite(userId: number, templateId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  
  await db.delete(userFavorites)
    .where(and(
      eq(userFavorites.userId, userId),
      eq(userFavorites.templateId, templateId)
    ));
}

export async function isTemplateFavorited(userId: number, templateId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  
  const result = await db.select().from(userFavorites)
    .where(and(
      eq(userFavorites.userId, userId),
      eq(userFavorites.templateId, templateId)
    ))
    .limit(1);
  
  return result.length > 0;
}

// ============ Statistics Functions ============

export async function getUserStats(userId: number, threadsAccountId?: number) {
  const db = await getDb();
  if (!db) return null;

  // 投稿系の集計はアカウント指定があればそのアカウントに絞る
  // （プロジェクト数・連携アカウント数はユーザー全体の値のまま）
  const postScope = threadsAccountId != null
    ? and(eq(scheduledPosts.userId, userId), eq(scheduledPosts.threadsAccountId, threadsAccountId))!
    : eq(scheduledPosts.userId, userId);

  // Get total posts count
  const totalPosts = await db.select({ count: sql<number>`count(*)` })
    .from(scheduledPosts)
    .where(postScope);

  // Get posts by status
  const postsByStatus = await db.select({
    status: scheduledPosts.status,
    count: sql<number>`count(*)`
  })
    .from(scheduledPosts)
    .where(postScope)
    .groupBy(scheduledPosts.status);

  // Get monthly posts (last 6 months)
  const monthlyPosts = await db.select({
    month: sql<string>`DATE_FORMAT(${scheduledPosts.scheduledAt}, '%Y-%m')`,
    count: sql<number>`count(*)`
  })
    .from(scheduledPosts)
    .where(and(
      postScope,
      sql`${scheduledPosts.scheduledAt} >= DATE_SUB(NOW(), INTERVAL 6 MONTH)`
    ))
    .groupBy(sql`DATE_FORMAT(${scheduledPosts.scheduledAt}, '%Y-%m')`)
    .orderBy(sql`DATE_FORMAT(${scheduledPosts.scheduledAt}, '%Y-%m')`);

  // Get total projects
  const totalProjects = await db.select({ count: sql<number>`count(*)` })
    .from(projects)
    .where(eq(projects.userId, userId));

  // Get total Threads accounts
  const totalAccounts = await db.select({ count: sql<number>`count(*)` })
    .from(threadsAccounts)
    .where(eq(threadsAccounts.userId, userId));

  return {
    totalPosts: totalPosts[0]?.count ?? 0,
    postsByStatus,
    monthlyPosts,
    totalProjects: totalProjects[0]?.count ?? 0,
    totalAccounts: totalAccounts[0]?.count ?? 0,
  };
}

export async function getPopularTemplates(limit: number = 5): Promise<Template[]> {
  const db = await getDb();
  if (!db) return [];

  const result = await db.select().from(templates)
    .orderBy(desc(templates.usageCount))
    .limit(limit);
  
  return result;
}

// ============ AI Generation Usage Functions ============

export async function incrementAiGenerationUsage(userId: number, inc: number = 1): Promise<void> {
  const db = await getDb();
  if (!db) return;

  // 量産（複数本一括生成）では生成本数ぶん加算する。最低1。
  const amount = Math.max(1, Math.floor(inc));

  const currentMonth = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 7); // YYYY-MM (JST基準)

  // Try to increment existing record
  const existing = await db.select()
    .from(aiGenerationUsage)
    .where(and(
      eq(aiGenerationUsage.userId, userId),
      eq(aiGenerationUsage.month, currentMonth)
    ))
    .limit(1);

  if (existing.length > 0) {
    // Increment count
    await db.update(aiGenerationUsage)
      .set({ count: sql`${aiGenerationUsage.count} + ${amount}` })
      .where(eq(aiGenerationUsage.id, existing[0].id));
  } else {
    // Create new record
    await db.insert(aiGenerationUsage).values({
      userId,
      month: currentMonth,
      count: amount,
    });
  }
}

export async function getAiGenerationUsage(userId: number): Promise<{ count: number; limit: number | null }> {
  const db = await getDb();
  if (!db) return { count: 0, limit: null };

  const currentMonth = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 7); // YYYY-MM (JST基準)

  // Get current month usage
  const usage = await db.select()
    .from(aiGenerationUsage)
    .where(and(
      eq(aiGenerationUsage.userId, userId),
      eq(aiGenerationUsage.month, currentMonth)
    ))
    .limit(1);

  const count = usage.length > 0 ? usage[0].count : 0;

  // Get user's plan limit from PLANS
  const subscription = await getSubscriptionByUserId(userId);
  // ★解約後・決済失敗中は無料の上限にする（planId だけを見て有料の上限のままになっていた・2026-10-03）
  const plan = await withFreeGrace(userId, PLANS[resolveEffectivePlanId(subscription?.planId, subscription?.status)] ?? PLANS.free);
  const limit = plan?.features.maxAiGenerations ?? 0;

  return { count, limit };
}

/**
 * #2 デモモードユーザの AI 生成は 10 回までで打ち切る（収益保護）。
 *
 * 戻り値:
 *   - allowed: 生成を許可するか
 *   - exitedDemo: デモ枠を使い切ったので isDemoMode を false に切り替えた場合 true
 *                 （この場合呼び出し側でプラン判定をやり直す）
 */
export const DEMO_AI_GEN_CAP = 10;

export async function checkAndEnforceDemoCap(
  userId: number,
  isDemoMode: boolean,
): Promise<{ allowed: boolean; exitedDemo: boolean; remaining: number | null }> {
  if (!isDemoMode) {
    return { allowed: false, exitedDemo: false, remaining: null };
  }
  const { count } = await getAiGenerationUsage(userId);
  const remaining = Math.max(0, DEMO_AI_GEN_CAP - count);
  if (count < DEMO_AI_GEN_CAP) {
    return { allowed: true, exitedDemo: false, remaining };
  }
  // 上限到達 → 自動でデモを抜ける
  await setUserDemoMode(userId, false);
  return { allowed: false, exitedDemo: true, remaining: 0 };
}

/**
 * #25 ハードキャップ：無制限プランでも1ユーザあたりの月間生成数を物理的に制限する。
 * 悪意あるユーザによるLLMコスト暴走を防ぐ最後のセーフティネット。
 * 通常の運用ではここに到達しないが、暴走時の保険として機能する。
 *
 * 数値の根拠：
 *   - Pro/Business プランの想定「重ヘビーユーザ」が月 500〜1000 回
 *   - 2倍のマージンで 2000 回をハード上限に
 *   - 超過時は管理者にも通知して状況確認できるようにする
 */
export const HARD_AI_GEN_CAP_PER_MONTH = 2000;

export async function checkAiGenerationLimit(userId: number): Promise<boolean> {
  const { count, limit } = await getAiGenerationUsage(userId);

  // ★#25 無制限プランでもハードキャップを適用
  if (count >= HARD_AI_GEN_CAP_PER_MONTH) {
    return false;
  }

  // If limit is null or -1 (unlimited), always allow
  if (limit === null || limit === -1) return true;
  
  // If limit is 0, never allow
  if (limit === 0) return false;
  
  // Check if under limit
  return count < limit;
}

// ==================== AI Generation History ====================

export async function saveAiGenerationHistory(params: {
  userId: number;
  projectId?: string;
  postType: string;
  content: string; // JSON string of the generated post array
  metadata?: string; // JSON string of generation parameters
}): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error('Database not available');

  const result = await db.insert(aiGenerationHistory).values({
    userId: params.userId,
    projectId: params.projectId ?? null,
    postType: params.postType,
    content: params.content,
    metadata: params.metadata ?? null,
  });

  return Number(result[0].insertId);
}

export async function getAiGenerationHistory(userId: number, limit: number = 50, offset: number = 0, projectId?: string) {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(aiGenerationHistory)
    .where(projectId
      ? and(eq(aiGenerationHistory.userId, userId), eq(aiGenerationHistory.projectId, projectId))
      : eq(aiGenerationHistory.userId, userId))
    .orderBy(desc(aiGenerationHistory.createdAt))
    .limit(limit)
    .offset(offset);
}

/**
 * Has the user generated at least one 固定投稿 (pinned profile post) yet?
 * Used by the dashboard to surface a "create your pinned post first" banner
 * for new users — the pinned profile post is the highest-CV element of a
 * Threads funnel, so we want users to build it before anything else.
 */
export async function hasGeneratedPinnedPost(userId: number, projectId?: string): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;

  // projectId指定時はその店舗の固定投稿だけを数える（固定投稿はアカウント＝店舗ごとに必要）
  const rows = await db.select({ id: aiGenerationHistory.id })
    .from(aiGenerationHistory)
    .where(and(
      eq(aiGenerationHistory.userId, userId),
      eq(aiGenerationHistory.postType, 'pinned'),
      ...(projectId ? [eq(aiGenerationHistory.projectId, projectId)] : []),
    ))
    .limit(1);
  return rows.length > 0;
}

export async function getAiGenerationHistoryById(id: number, userId: number) {
  const db = await getDb();
  if (!db) return null;

  const result = await db.select()
    .from(aiGenerationHistory)
    .where(and(
      eq(aiGenerationHistory.id, id),
      eq(aiGenerationHistory.userId, userId)
    ))
    .limit(1);

  return result.length > 0 ? result[0] : null;
}

export async function deleteAiGenerationHistory(id: number, userId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;

  const result = await db.delete(aiGenerationHistory)
    .where(and(
      eq(aiGenerationHistory.id, id),
      eq(aiGenerationHistory.userId, userId)
    ));

  return result[0].affectedRows > 0;
}

export async function countAiGenerationHistory(userId: number, projectId?: string): Promise<number> {
  const db = await getDb();
  if (!db) return 0;

  const result = await db.select({ count: sql<number>`count(*)` })
    .from(aiGenerationHistory)
    .where(projectId
      ? and(eq(aiGenerationHistory.userId, userId), eq(aiGenerationHistory.projectId, projectId))
      : eq(aiGenerationHistory.userId, userId));

  return result[0]?.count ?? 0;
}

// ==================== Campaign Code Management ====================

export async function getAllCoupons(limit: number = 100, offset: number = 0) {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(coupons)
    .orderBy(desc(coupons.createdAt))
    .limit(limit)
    .offset(offset);
}

export async function getCouponById(id: number) {
  const db = await getDb();
  if (!db) return null;

  const result = await db.select()
    .from(coupons)
    .where(eq(coupons.id, id))
    .limit(1);

  return result.length > 0 ? result[0] : null;
}

export async function createCoupon(params: {
  code: string;
  type: 'forever_free' | 'trial_30' | 'trial_14' | 'discount_50' | 'discount_30' | 'special_price' | 'monitor' | 'monitor_only';
  description?: string;
  maxUses?: number;
  expiresAt?: Date;
}): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error('Database not available');

  const result = await db.insert(coupons).values({
    code: params.code,
    type: params.type,
    description: params.description ?? null,
    maxUses: params.maxUses ?? null,
    expiresAt: params.expiresAt ?? null,
    isActive: true,
    usedCount: 0,
  });

  return Number(result[0].insertId);
}

export async function updateCoupon(id: number, params: {
  code?: string;
  type?: 'forever_free' | 'trial_30' | 'trial_14' | 'discount_50' | 'discount_30' | 'special_price' | 'monitor' | 'monitor_only';
  description?: string;
  maxUses?: number;
  expiresAt?: Date | null;
  isActive?: boolean;
}): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;

  const result = await db.update(coupons)
    .set(params)
    .where(eq(coupons.id, id));

  return result[0].affectedRows > 0;
}

export async function deleteCoupon(id: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;

  const result = await db.delete(coupons)
    .where(eq(coupons.id, id));

  return result[0].affectedRows > 0;
}

export async function countCoupons(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;

  const result = await db.select({ count: sql<number>`count(*)` })
    .from(coupons);

  return result[0]?.count ?? 0;
}

export async function getCouponUsageStats(couponId: number) {
  const db = await getDb();
  if (!db) return null;

  const coupon = await getCouponById(couponId);
  if (!coupon) return null;

  const userCouponsData = await db.select()
    .from(userCoupons)
    .where(eq(userCoupons.couponId, couponId));

  return {
    coupon,
    usedCount: coupon.usedCount,
    maxUses: coupon.maxUses,
    users: userCouponsData,
  };
}


// ==================== AI Generation Templates ====================

export async function getUserTemplates(userId: number, limit: number = 50, offset: number = 0) {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(aiGenerationTemplates)
    .where(eq(aiGenerationTemplates.userId, userId))
    .orderBy(desc(aiGenerationTemplates.usageCount), desc(aiGenerationTemplates.createdAt))
    .limit(limit)
    .offset(offset);
}

export async function getAiTemplateById(id: number, userId: number) {
  const db = await getDb();
  if (!db) return null;

  const result = await db.select()
    .from(aiGenerationTemplates)
    .where(and(
      eq(aiGenerationTemplates.id, id),
      eq(aiGenerationTemplates.userId, userId)
    ))
    .limit(1);

  return result.length > 0 ? result[0] : null;
}

export async function createTemplate(params: {
  userId: number;
  name: string;
  description?: string;
  postType: string;
  generationParams: string;
  isPublic?: boolean;
}): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error('Database not available');

  const result = await db.insert(aiGenerationTemplates).values({
    userId: params.userId,
    name: params.name,
    description: params.description ?? null,
    postType: params.postType,
    generationParams: params.generationParams,
    isPublic: params.isPublic ?? false,
    usageCount: 0,
  });

  return Number(result[0].insertId);
}

export async function updateTemplate(id: number, userId: number, params: {
  name?: string;
  description?: string;
  postType?: string;
  generationParams?: string;
  isPublic?: boolean;
}): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;

  const result = await db.update(aiGenerationTemplates)
    .set(params)
    .where(and(
      eq(aiGenerationTemplates.id, id),
      eq(aiGenerationTemplates.userId, userId)
    ));

  return result[0].affectedRows > 0;
}

export async function deleteTemplate(id: number, userId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;

  const result = await db.delete(aiGenerationTemplates)
    .where(and(
      eq(aiGenerationTemplates.id, id),
      eq(aiGenerationTemplates.userId, userId)
    ));

  return result[0].affectedRows > 0;
}

export async function incrementAiTemplateUsage(id: number): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db.update(aiGenerationTemplates)
    .set({ usageCount: sql`${aiGenerationTemplates.usageCount} + 1` })
    .where(eq(aiGenerationTemplates.id, id));
}

export async function countUserTemplates(userId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;

  const result = await db.select({ count: sql<number>`count(*)` })
    .from(aiGenerationTemplates)
    .where(eq(aiGenerationTemplates.userId, userId));

  return result[0]?.count ?? 0;
}

export async function getPopularAiTemplates(limit: number = 10) {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(aiGenerationTemplates)
    .where(eq(aiGenerationTemplates.isPublic, true))
    .orderBy(desc(aiGenerationTemplates.usageCount))
    .limit(limit);
}

// ==================== AI Generation Presets ====================

export async function getAllPresets() {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(aiGenerationPresets)
    .where(eq(aiGenerationPresets.isSystem, true))
    .orderBy(aiGenerationPresets.displayOrder, aiGenerationPresets.id);
}

export async function getCustomPresets(userId: number) {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(aiGenerationPresets)
    .where(and(
      eq(aiGenerationPresets.isSystem, false),
      eq(aiGenerationPresets.userId, userId)
    ))
    .orderBy(desc(aiGenerationPresets.isPinned), aiGenerationPresets.displayOrder, desc(aiGenerationPresets.createdAt));
}

export async function createCustomPreset(userId: number, data: {
  name: string;
  description: string | null;
  postType: string;
  defaultParams: string;
}) {
  const db = await getDb();
  if (!db) return 0;

  const result = await db.insert(aiGenerationPresets).values({
    userId,
    category: 'custom',
    name: data.name,
    description: data.description,
    icon: 'Star',
    postType: data.postType,
    defaultParams: data.defaultParams,
    isSystem: false,
    displayOrder: 0,
  });
  return Number(result[0].insertId);
}

export async function updateCustomPreset(userId: number, id: number, data: {
  name?: string;
  description?: string | null;
  postType?: string;
  defaultParams?: string;
}) {
  const db = await getDb();
  if (!db) return false;

  await db.update(aiGenerationPresets)
    .set(data)
    .where(and(
      eq(aiGenerationPresets.id, id),
      eq(aiGenerationPresets.isSystem, false),
      eq(aiGenerationPresets.userId, userId)
    ));

  return true;
}

export async function togglePinPreset(userId: number, id: number) {
  const db = await getDb();
  if (!db) return false;

  // Get current state
  const [preset] = await db.select({ isPinned: aiGenerationPresets.isPinned })
    .from(aiGenerationPresets)
    .where(and(
      eq(aiGenerationPresets.id, id),
      eq(aiGenerationPresets.userId, userId),
      eq(aiGenerationPresets.isSystem, false)
    ));

  if (!preset) return false;

  await db.update(aiGenerationPresets)
    .set({ isPinned: !preset.isPinned })
    .where(eq(aiGenerationPresets.id, id));

  return !preset.isPinned;
}

export async function updatePresetOrder(userId: number, presetIds: number[]) {
  const db = await getDb();
  if (!db) return false;

  for (let i = 0; i < presetIds.length; i++) {
    await db.update(aiGenerationPresets)
      .set({ displayOrder: i })
      .where(and(
        eq(aiGenerationPresets.id, presetIds[i]),
        eq(aiGenerationPresets.userId, userId),
        eq(aiGenerationPresets.isSystem, false)
      ));
  }

  return true;
}

export async function deleteCustomPreset(userId: number, id: number) {
  const db = await getDb();
  if (!db) return false;

  await db.delete(aiGenerationPresets)
    .where(and(
      eq(aiGenerationPresets.id, id),
      eq(aiGenerationPresets.isSystem, false),
      eq(aiGenerationPresets.userId, userId)
    ));

  return true;
}

export async function getPresetsByCategory(category: string) {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(aiGenerationPresets)
    .where(eq(aiGenerationPresets.category, category))
    .orderBy(aiGenerationPresets.displayOrder, aiGenerationPresets.id);
}

export async function getPresetById(id: number) {
  const db = await getDb();
  if (!db) return null;

  const results = await db.select()
    .from(aiGenerationPresets)
    .where(eq(aiGenerationPresets.id, id))
    .limit(1);

  return results[0] || null;
}

export async function createPreset(data: {
  category: string;
  name: string;
  description: string | null;
  icon: string | null;
  postType: string;
  defaultParams: string;
  isSystem: boolean;
  displayOrder: number;
}) {
  const db = await getDb();
  if (!db) return 0;

  const result = await db.insert(aiGenerationPresets).values(data);
  return Number(result[0].insertId);
}

export async function updatePreset(id: number, data: Partial<{
  name: string;
  description: string | null;
  icon: string | null;
  postType: string;
  defaultParams: string;
  displayOrder: number;
}>) {
  const db = await getDb();
  if (!db) return false;

  await db.update(aiGenerationPresets)
    .set(data)
    .where(eq(aiGenerationPresets.id, id));

  return true;
}

export async function deletePreset(id: number) {
  const db = await getDb();
  if (!db) return false;

  // Only allow deletion of non-system presets
  await db.delete(aiGenerationPresets)
    .where(and(
      eq(aiGenerationPresets.id, id),
      eq(aiGenerationPresets.isSystem, false)
    ));

  return true;
}

export async function incrementPresetUsage(id: number) {
  const db = await getDb();
  if (!db) return;

  await db.update(aiGenerationPresets)
    .set({ usageCount: sql`${aiGenerationPresets.usageCount} + 1` })
    .where(eq(aiGenerationPresets.id, id));
}

export async function getPopularPresets(limit: number = 10) {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(aiGenerationPresets)
    .orderBy(desc(aiGenerationPresets.usageCount))
    .limit(limit);
}

// ============================================================================
// Setup Wizard Functions
// ============================================================================

export async function getUserSetupStep(userId: number) {
  const db = await getDb();
  if (!db) return null;

  const user = await db.select({ setupStep: users.setupStep })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  return user[0]?.setupStep ?? 0;
}

export async function updateUserSetupStep(userId: number, setupStep: number) {
  const db = await getDb();
  if (!db) return false;

  await db.update(users)
    .set({ setupStep })
    .where(eq(users.id, userId));

  return true;
}

export async function completeUserSetup(userId: number) {
  const db = await getDb();
  if (!db) return false;

  await db.update(users)
    .set({ setupStep: 5, onboardingCompleted: true })
    .where(eq(users.id, userId));

  return true;
}

// ============================================================================
// Demo Mode Functions
// ============================================================================

export async function getUserDemoMode(userId: number) {
  const db = await getDb();
  if (!db) return true; // Default to demo mode if DB unavailable

  const user = await db.select({ isDemoMode: users.isDemoMode })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  return user[0]?.isDemoMode ?? true;
}

export async function setUserDemoMode(userId: number, isDemoMode: boolean) {
  const db = await getDb();
  if (!db) return false;

  await db.update(users)
    .set({ isDemoMode })
    .where(eq(users.id, userId));

  return true;
}

export async function createDemoProject(userId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const projectId = `demo_${userId}_${Date.now()}`;
  
  const demoProject: InsertProject = {
    id: projectId,
    userId,
    title: "デモプロジェクト - 整体院サンプル",
    templateId: "chiropractic",
    businessType: "整体院",
    area: "東京都渋谷区",
    target: "肩こり・腰痛でお悩みの30-50代の方",
    mainProblem: "慢性的な肩こりや腰痛、姿勢の悪さ",
    strength: "国家資格保有者による丁寧な施術、骨盤矯正専門",
    proof: "年間1000名以上の施術実績、患者満足度95%",
    ctaLink: "https://example.com/booking",
  };

  await db.insert(projects).values(demoProject);

  return await db.select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1)
    .then(rows => rows[0]);
}

// ============================================================================
// AI Chat Functions
// ============================================================================

export async function createChatConversation(userId: number, title?: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const conversation: InsertAiChatConversation = {
    userId,
    title: title || null,
  };

  await db.insert(aiChatConversations).values(conversation);

  return await db.select()
    .from(aiChatConversations)
    .where(eq(aiChatConversations.userId, userId))
    .orderBy(desc(aiChatConversations.createdAt))
    .limit(1)
    .then(rows => rows[0]);
}

export async function getChatConversation(conversationId: number) {
  const db = await getDb();
  if (!db) return null;

  return await db.select()
    .from(aiChatConversations)
    .where(eq(aiChatConversations.id, conversationId))
    .limit(1)
    .then(rows => rows[0] || null);
}

export async function getUserChatConversations(userId: number) {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(aiChatConversations)
    .where(eq(aiChatConversations.userId, userId))
    .orderBy(desc(aiChatConversations.updatedAt))
    .limit(50);
}

export async function addChatMessage(conversationId: number, role: "user" | "assistant" | "system", content: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const message: InsertAiChatMessage = {
    conversationId,
    role,
    content,
  };

  await db.insert(aiChatMessages).values(message);

  // Update conversation updatedAt
  await db.update(aiChatConversations)
    .set({ updatedAt: new Date() })
    .where(eq(aiChatConversations.id, conversationId));

  return await db.select()
    .from(aiChatMessages)
    .where(eq(aiChatMessages.conversationId, conversationId))
    .orderBy(desc(aiChatMessages.createdAt))
    .limit(1)
    .then(rows => rows[0]);
}

export async function getChatMessages(conversationId: number) {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(aiChatMessages)
    .where(eq(aiChatMessages.conversationId, conversationId))
    .orderBy(aiChatMessages.createdAt);
}

export async function deleteChatConversation(conversationId: number) {
  const db = await getDb();
  if (!db) return false;

  await db.delete(aiChatConversations)
    .where(eq(aiChatConversations.id, conversationId));

  return true;
}

// ============================================================================
// Email Authentication Functions
// ============================================================================

/** プロフィール（名前・店舗名）を更新 */
export async function updateUserProfile(userId: number, data: { name: string; storeName: string | null }): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(users).set({ name: data.name, storeName: data.storeName }).where(eq(users.id, userId));
}

export async function createEmailUser(email: string, passwordHash: string, name?: string, storeName?: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // Generate a unique openId for email users (email-based)
  const openId = `email_${email}`;

  const user: InsertUser = {
    openId,
    email,
    name: name || null,
    storeName: storeName || null,
    passwordHash,
    authProvider: 'email',
    loginMethod: 'email',
    lastSignedIn: new Date(),
    autoPostRequireApproval: true, // ★2026-12-10 新しく始める方は公開前の確認オンから
  };

  await db.insert(users).values(user);

  return await getUserByEmail(email);
}

// ─────────────────────────────────────────────────────────────
// 代理店プラン: クライアントへ個別ID（ログイン）を発行する
// 代理店が発行したアカウントは users.parentAgencyUserId に代理店のIDを持つ。
// クライアント側のプランは 'agency_client'（代理店の契約に内包＝個別課金なし）。
// ─────────────────────────────────────────────────────────────

/** 代理店が発行したクライアント一覧（新しい順）。パスワード等の秘匿列は返さない。 */
export async function listAgencyClients(agencyUserId: number) {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.select({
    id: users.id,
    email: users.email,
    name: users.name,
    storeName: users.storeName,
    createdAt: users.createdAt,
    lastSignedIn: users.lastSignedIn,
    autoPostEnabled: users.autoPostEnabled,
  })
    .from(users)
    .where(eq(users.parentAgencyUserId, agencyUserId))
    .orderBy(desc(users.createdAt));
  return rows;
}

/** 代理店配下のクライアント数（上限判定に使う） */
export async function countAgencyClients(agencyUserId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows = await db.select({ id: users.id })
    .from(users)
    .where(eq(users.parentAgencyUserId, agencyUserId));
  return rows.length;
}

/**
 * 代理店がクライアント用アカウントを作成する。
 * 通常の新規登録と違い、メール認証を済ませた状態で作り、
 * サブスクリプションは 'agency_client' プランの active として即付与する
 * （クライアント側に決済は発生しない＝代理店の契約に内包）。
 */
export async function createAgencyClient(params: {
  agencyUserId: number;
  email: string;
  passwordHash: string;
  name?: string | null;
  storeName?: string | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // ★セッションJWTは openId / appId / name がすべて非空でないと無効になる
  //   （sdk.verifySession の必須フィールド検証）。name が空だとログイン直後に
  //   401 になるため、未入力なら店舗名→メールのローカル部の順で必ず埋める。
  const displayName =
    params.name?.trim() || params.storeName?.trim() || params.email.split('@')[0];

  const user: InsertUser = {
    openId: `email_${params.email}`,
    email: params.email,
    name: displayName,
    storeName: params.storeName || null,
    passwordHash: params.passwordHash,
    authProvider: 'email',
    loginMethod: 'email',
    emailVerified: true,          // 代理店が本人確認する前提なので確認済みで発行
    isDemoMode: false,
    parentAgencyUserId: params.agencyUserId,
    lastSignedIn: new Date(),
    autoPostRequireApproval: true, // ★2026-12-10 新しく始める方は公開前の確認オンから
  };
  await db.insert(users).values(user);

  const created = await getUserByEmail(params.email);
  if (!created) throw new Error("クライアントアカウントの作成に失敗しました");

  await createSubscription({
    userId: created.id,
    planId: 'agency_client',
    status: 'active',
    // 代理店契約に内包されるため決済IDは持たない
  } as any);

  return created;
}

/** 代理店が発行したクライアントか検証する（他人のアカウントを操作させない） */
export async function isAgencyClientOf(agencyUserId: number, clientUserId: number): Promise<boolean> {
  const target = await getUserById(clientUserId);
  return !!target && target.parentAgencyUserId === agencyUserId;
}

// ── 代理店解約時の引き継ぎ（shared/takeover.ts に流れの説明） ──

/**
 * 代理店解約時: 配下クライアントを止めずに「引き継ぎ猶予」へ入れる。
 * すでに猶予中のクライアントは日時を上書きしない（猶予の起点を守る）。
 * 対象になったクライアント一覧を返す（運営への通知メールに使う）。
 */
export async function markAgencyClientsForTakeover(agencyUserId: number) {
  const db = await getDb();
  if (!db) return [];
  const clients = await listAgencyClients(agencyUserId);
  const marked: typeof clients = [];
  for (const c of clients) {
    const [u] = await db.select({ takeoverPendingAt: users.takeoverPendingAt })
      .from(users).where(eq(users.id, c.id));
    if (u?.takeoverPendingAt) continue;
    await db.update(users)
      .set({ takeoverPendingAt: new Date() })
      .where(eq(users.id, c.id));
    marked.push(c);
  }
  return marked;
}

/** 引き継ぎ待ちのクライアント一覧（管理画面用。契約状態も添える） */
export async function listTakeoverPendingClients() {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.select({
    id: users.id,
    email: users.email,
    name: users.name,
    storeName: users.storeName,
    parentAgencyUserId: users.parentAgencyUserId,
    takeoverPendingAt: users.takeoverPendingAt,
    subscriptionStatus: subscriptions.status,
    planId: subscriptions.planId,
  })
    .from(users)
    .leftJoin(subscriptions, eq(subscriptions.userId, users.id))
    .where(isNotNull(users.takeoverPendingAt))
    .orderBy(desc(users.takeoverPendingAt));
  return rows;
}

/**
 * 引き継ぎ完了: クライアントを通常プランの直接契約に切り替える。
 * 代理店との親子関係を外し、猶予フラグを消す。
 * 決済（UnivaPayリンク）の確認は運営が行ったうえで呼ぶ前提。
 */
export async function finalizeTakeover(clientUserId: number, planId: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(subscriptions)
    .set({ planId, status: 'active', planChangedAt: new Date() } as any)
    .where(eq(subscriptions.userId, clientUserId));
  await db.update(users)
    .set({ takeoverPendingAt: null, parentAgencyUserId: null })
    .where(eq(users.id, clientUserId));
}

/** 引き継ぎしない: クライアントを停止して猶予フラグを消す */
export async function stopTakeoverClient(clientUserId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await setAgencyClientActive(clientUserId, false);
  await db.update(users)
    .set({ takeoverPendingAt: null })
    .where(eq(users.id, clientUserId));
}

/** クライアントの利用を停止/再開する（サブスクのstatusで制御） */
export async function setAgencyClientActive(clientUserId: number, active: boolean): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(subscriptions)
    .set({ status: active ? 'active' : 'canceled' })
    .where(eq(subscriptions.userId, clientUserId));
  // 停止中は自動投稿も止める（課金されていない状態で投稿し続けないように）
  await db.update(users)
    .set({ autoPostEnabled: active })
    .where(eq(users.id, clientUserId));
}

export async function getUserByEmail(email: string) {
  const db = await getDb();
  if (!db) return null;

  const result = await db.select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  return result.length > 0 ? result[0] : null;
}

export async function updateUserPassword(userId: number, passwordHash: string) {
  const db = await getDb();
  if (!db) return false;

  await db.update(users)
    .set({ passwordHash })
    .where(eq(users.id, userId));

  return true;
}


// ============ Admin User Management Functions ============

export async function getAllUsers() {
  const db = await getDb();
  if (!db) return [];

  const userRows = await db.select({
    id: users.id,
    openId: users.openId,
    email: users.email,
    name: users.name,
    storeName: users.storeName,
    role: users.role,
    authProvider: users.authProvider,
    createdAt: users.createdAt,
    lastSignedIn: users.lastSignedIn,
    isMonitor: users.isMonitor,
    // 規約同意の記録（誰が・いつ・どの版に同意したか）
    termsAgreedAt: users.termsAgreedAt,
    termsVersion: users.termsVersion,
    // 「次にやること」の案内の状態（管理画面で、誰がどこで止まっているかを見るため）
    nextActionNotifyEnabled: users.nextActionNotifyEnabled,
    nextActionLastSentAt: users.nextActionLastSentAt,
  }).from(users).orderBy(desc(users.createdAt));

  if (userRows.length === 0) return [];

  // 各ユーザーの最新サブスク（createdAt 降順で先頭を採用）
  const subRows = await db.select({
    userId: subscriptions.userId,
    planId: subscriptions.planId,
    status: subscriptions.status,
    trialEndsAt: subscriptions.trialEndsAt,
  }).from(subscriptions).orderBy(desc(subscriptions.createdAt));
  const subByUser = new Map<number, { planId: string; status: string; trialEndsAt: Date | null }>();
  for (const s of subRows) {
    if (!subByUser.has(s.userId)) {
      subByUser.set(s.userId, { planId: s.planId, status: s.status, trialEndsAt: s.trialEndsAt ?? null });
    }
  }

  // 連携中（有効）Threadsアカウント。★数だけでなく、どのアカウントかを管理画面で見られるようにする
  //   （2026-09-05 三上様指示：誰がどのアカウントをつないでいるかをこちらから確認したい）。
  const acctRows = await db.select({
    id: threadsAccounts.id,
    userId: threadsAccounts.userId,
    username: threadsAccounts.threadsUsername,
    threadsUserId: threadsAccounts.threadsUserId,
    tokenExpiresAt: threadsAccounts.tokenExpiresAt,
    defaultProjectId: threadsAccounts.defaultProjectId,
    createdAt: threadsAccounts.createdAt,
  }).from(threadsAccounts).where(eq(threadsAccounts.isActive, true)).orderBy(threadsAccounts.createdAt);
  const projectRows = await db.select({ id: projects.id, storeName: projects.storeName, title: projects.title }).from(projects);
  const storeById = new Map<string, string>();
  for (const p of projectRows) storeById.set(String(p.id), String(p.storeName || p.title || ''));
  const acctsByUser = new Map<number, Array<{ id: number; username: string; storeName: string | null; tokenExpiresAt: Date | null; connectedAt: Date | null }>>();
  for (const a of acctRows) {
    const arr = acctsByUser.get(a.userId) || [];
    arr.push({
      id: a.id,
      username: String(a.username || a.threadsUserId || ''),
      storeName: a.defaultProjectId ? (storeById.get(String(a.defaultProjectId)) || null) : null,
      tokenExpiresAt: a.tokenExpiresAt ?? null,
      connectedAt: a.createdAt ?? null,
    });
    acctsByUser.set(a.userId, arr);
  }

  // 公式LINEとの連携（誰がLINEから操作できる状態か。2026-09-06 三上様指示で管理画面に表示）
  const lineRows = await db.select({ userId: userLineLinks.userId }).from(userLineLinks);
  const lineCount = new Map<number, number>();
  for (const l of lineRows) lineCount.set(l.userId, (lineCount.get(l.userId) ?? 0) + 1);

  return userRows.map((u) => {
    const sub = subByUser.get(u.id);
    const accts = acctsByUser.get(u.id) ?? [];
    return {
      ...u,
      planId: sub?.planId ?? null,
      subscriptionStatus: sub?.status ?? null,
      trialEndsAt: sub?.trialEndsAt ?? null,
      threadsAccountCount: accts.length,
      threadsAccounts: accts,
      lineLinkCount: lineCount.get(u.id) ?? 0,
    };
  });
}

export async function setUserMonitor(userId: number, isMonitor: boolean) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(users).set({ isMonitor }).where(eq(users.id, userId));
  return true;
}

export async function resetUserPassword(userId: number, newPasswordHash: string) {
  const db = await getDb();
  if (!db) {
    throw new Error("Database not available");
  }
  
  await db.update(users)
    .set({ passwordHash: newPasswordHash })
    .where(eq(users.id, userId));
  
  return true;
}


// ============ Referral Program Functions ============

export async function generateReferralCode(): Promise<string> {
  // Generate a random 8-character alphanumeric code
  const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += characters.charAt(Math.floor(Math.random() * characters.length));
  }
  
  // Check if code already exists
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  const existing = await db.select()
    .from(users)
    .where(eq(users.referralCode, code))
    .limit(1);
  
  // If code exists, generate a new one recursively
  if (existing.length > 0) {
    return generateReferralCode();
  }
  
  return code;
}

/**
 * Referral コードからユーザを引く（招待者の特定）
 */
export async function getUserByReferralCode(code: string): Promise<User | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select()
    .from(users)
    .where(eq(users.referralCode, code))
    .limit(1);
  return result.length > 0 ? result[0] : undefined;
}

/**
 * 紹介関係を作成し、両者にクレジットを付与する。
 *
 * 自己参照・重複適用は呼び出し側で防ぐ。
 */
export async function createReferralWithRewards(opts: {
  referrerId: number;
  referredUserId: number;
  referrerReward: number;
  referredReward: number;
}): Promise<void> {
  const db = await getDb();
  if (!db) return;

  // 既に紹介関係が登録されていないかチェック（重複防止）
  const existing = await db.select()
    .from(referrals)
    .where(eq(referrals.referredUserId, opts.referredUserId))
    .limit(1);
  if (existing.length > 0) return; // 既に紹介済み

  await db.insert(referrals).values({
    referrerId: opts.referrerId,
    referredUserId: opts.referredUserId,
    referrerReward: opts.referrerReward,
    referredReward: opts.referredReward,
  });

  // クレジットを付与（紹介者・被紹介者の両方）
  if (opts.referrerReward > 0) {
    await db.insert(creditTransactions).values({
      userId: opts.referrerId,
      amount: opts.referrerReward,
      type: 'referral_bonus',
      description: `紹介ボーナス: user #${opts.referredUserId} を招待`,
    });
    await db.update(users)
      .set({ credits: sql`${users.credits} + ${opts.referrerReward}` })
      .where(eq(users.id, opts.referrerId));
  }
  if (opts.referredReward > 0) {
    await db.insert(creditTransactions).values({
      userId: opts.referredUserId,
      amount: opts.referredReward,
      type: 'referred_bonus',
      description: `紹介経由ボーナス: 紹介リンクから登録`,
    });
    await db.update(users)
      .set({ credits: sql`${users.credits} + ${opts.referredReward}` })
      .where(eq(users.id, opts.referredUserId));
  }
}

export async function updateUserReferralCode(userId: number, referralCode: string) {
  const db = await getDb();
  if (!db) {
    throw new Error("Database not available");
  }

  await db.update(users)
    .set({ referralCode })
    .where(eq(users.id, userId));


  return true;
}

export async function getUserCredits(userId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  
  const user = await db.select({ credits: users.credits })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  
  return user[0]?.credits || 0;
}

export async function getCreditTransactions(userId: number) {
  const db = await getDb();
  if (!db) return [];
  
  return await db.select()
    .from(creditTransactions)
    .where(eq(creditTransactions.userId, userId))
    .orderBy(desc(creditTransactions.createdAt));
}

export async function getReferralsByReferrerId(referrerId: number) {
  const db = await getDb();
  if (!db) return [];
  
  return await db.select({
    id: referrals.id,
    referredUserId: referrals.referredUserId,
    referrerReward: referrals.referrerReward,
    referredReward: referrals.referredReward,
    createdAt: referrals.createdAt,
  })
    .from(referrals)
    .where(eq(referrals.referrerId, referrerId))
    .orderBy(desc(referrals.createdAt));
}

// ==================== Threads Profile Sync ====================

/**
 * Update Threads account profile information
 */
export async function updateThreadsAccountProfile(
  accountId: number,
  profileData: {
    threadsUsername?: string;
    profilePictureUrl?: string;
    biography?: string;
    followersCount?: number;
    followingCount?: number;
  }
) {
  const db = await getDb();
  if (!db) return undefined;

  await db
    .update(threadsAccounts)
    .set({
      ...profileData,
      lastSyncedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(threadsAccounts.id, accountId));

  return getThreadsAccountById(accountId);
}

// ==================== Password Reset Tokens ====================

/**
 * Create a password reset token
 */
export async function createPasswordResetToken(
  userId: number,
  token: string,
  expiresAt: Date
): Promise<PasswordResetToken | undefined> {
  const db = await getDb();
  if (!db) return undefined;

  const [result] = await db
    .insert(passwordResetTokens)
    .values({ userId, token, expiresAt });

  if (!result.insertId) return undefined;

  return await db
    .select()
    .from(passwordResetTokens)
    .where(eq(passwordResetTokens.id, Number(result.insertId)))
    .limit(1)
    .then(rows => rows[0]);
}

/**
 * Get password reset token by token string
 */
export async function getPasswordResetToken(
  token: string
): Promise<PasswordResetToken | undefined> {
  const db = await getDb();
  if (!db) return undefined;

  return await db
    .select()
    .from(passwordResetTokens)
    .where(eq(passwordResetTokens.token, token))
    .limit(1)
    .then(rows => rows[0]);
}

/**
 * Delete password reset token
 */
export async function deletePasswordResetToken(tokenId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db
    .delete(passwordResetTokens)
    .where(eq(passwordResetTokens.id, tokenId));
}

/**
 * Delete all password reset tokens for a user
 */
export async function deletePasswordResetTokensByUserId(userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db
    .delete(passwordResetTokens)
    .where(eq(passwordResetTokens.userId, userId));
}

/**
 * Update user's email verification status
 */
export async function updateEmailVerificationStatus(
  userId: number,
  verified: boolean
): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db
    .update(users)
    .set({ 
      emailVerified: verified,
      emailVerificationToken: verified ? null : undefined
    })
    .where(eq(users.id, userId));
}

/**
 * Update user's email verification token
 */
export async function updateEmailVerificationToken(
  userId: number,
  token: string | null
): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db
    .update(users)
    .set({ emailVerificationToken: token })
    .where(eq(users.id, userId));
}

/**
 * Get user by email verification token
 */
export async function getUserByEmailVerificationToken(token: string) {
  const db = await getDb();
  if (!db) return undefined;

  return await db
    .select()
    .from(users)
    .where(eq(users.emailVerificationToken, token))
    .limit(1)
    .then(rows => rows[0]);
}

/**
 * Delete a user by ID (for testing purposes)
 */
export async function deleteUser(userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db.delete(users).where(eq(users.id, userId));
}

// ============ Auto Post Functions ============

/**
 * Get all users eligible for auto-posting:
 * - autoPostEnabled = true
 * - Has active subscription (not free)
 * - Has at least one active Threads account
 */
export async function getAutoPostEligibleUsers(onlyUserId?: number) {
  const database = await getDb();
  if (!database) return [];

  const eligibleUsers = await database
    .select({
      id: users.id,
      autoPostEnabled: users.autoPostEnabled,
      autoPostFrequency: users.autoPostFrequency,
      autoPostRequireApproval: users.autoPostRequireApproval,
      lastAutoPostTypeIndex: users.lastAutoPostTypeIndex,
      lastAutoPurposeIndex: users.lastAutoPurposeIndex,
      // 投稿の長さ設定（shared/postLength.ts）。生成時の上限と指示に使う
      postLength: users.postLength,
      // ★案を確認しやすい時間（shared/reviewTime.ts・2026-09-24）。これが無いと夜の回が誰も対象にならない
      reviewHour: users.reviewHour,
    })
    .from(users)
    .innerJoin(subscriptions, eq(users.id, subscriptions.userId))
    .innerJoin(threadsAccounts, eq(users.id, threadsAccounts.userId))
    .where(
      and(
        // 共通設定がONか、いずれかのアカウントで個別にONにしている（アカウント別設定）
        sql`(${users.autoPostEnabled} = true OR ${threadsAccounts.autoPostEnabled} = true)`,
        sql`${subscriptions.status} IN ('active', 'trialing')`,
        // ★解約の予約の期限を過ぎたら、状態の切り替え（毎日の照合）を待たずに対象外（2026-10-03 氷見様）
        sql`NOT (${subscriptions.cancelAtPeriodEnd} = 1 AND ${subscriptions.currentPeriodEnd} IS NOT NULL AND ${subscriptions.currentPeriodEnd} <= UTC_TIMESTAMP())`,
        // ★クーポンの無料体験の終わり（決済の契約なし）を過ぎたら対象外（2026-10-03）
        sql`NOT (${subscriptions.status} = 'trialing' AND ${subscriptions.trialEndsAt} IS NOT NULL AND ${subscriptions.trialEndsAt} <= UTC_TIMESTAMP() AND COALESCE(${subscriptions.univapaySubscriptionId}, '') = '' AND COALESCE(${subscriptions.stripeSubscriptionId}, '') = '')`,
        eq(threadsAccounts.isActive, true),
        // 1人だけ対象にするとき（お申し込み直後の当日補充・「今すぐ作る」ボタン）
        ...(onlyUserId ? [eq(users.id, onlyUserId)] : []),
      )
    );

  // Deduplicate by user ID
  const seen = new Set<number>();
  return eligibleUsers.filter(u => {
    if (seen.has(u.id)) return false;
    seen.add(u.id);
    return true;
  });
}

/**
 * Get user's active Threads accounts
 */
export async function getActiveThreadsAccounts(userId: number) {
  const database = await getDb();
  if (!database) return [];

  return database
    .select()
    .from(threadsAccounts)
    .where(and(eq(threadsAccounts.userId, userId), eq(threadsAccounts.isActive, true)));
}

/**
 * Get user's projects ordered by most recent
 */
export async function getUserProjects(userId: number) {
  const database = await getDb();
  if (!database) return [];

  return database
    .select()
    .from(projects)
    .where(eq(projects.userId, userId))
    .orderBy(desc(projects.updatedAt))
    .limit(5);
}

/**
 * Update user's auto-post rotation indices
 */
export async function updateUserAutoPostIndices(userId: number, typeIndex: number, purposeIndex: number) {
  const database = await getDb();
  if (!database) return;

  await database
    .update(users)
    .set({ lastAutoPostTypeIndex: typeIndex, lastAutoPurposeIndex: purposeIndex })
    .where(eq(users.id, userId));
}

/**
 * Get user's auto-post settings
 */
export async function getAutoPostSettings(userId: number) {
  const database = await getDb();
  if (!database) return null;

  const result = await database
    .select({
      autoPostEnabled: users.autoPostEnabled,
      autoPostFrequency: users.autoPostFrequency,
      autoPostRequireApproval: users.autoPostRequireApproval,
      autoPublishIfNoResponse: users.autoPublishIfNoResponse,
      autoTopicTag: users.autoTopicTag,
      autoFollowUpEnabled: users.autoFollowUpEnabled,
      metaAiAskEnabled: users.metaAiAskEnabled,
      showcaseOptOut: users.showcaseOptOut,
      postLength: users.postLength,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  return result[0] || null;
}

/**
 * Update user's auto-post settings
 */
export async function updateAutoPostSettings(userId: number, settings: { autoPostEnabled?: boolean; autoPostFrequency?: "daily" | "twice_daily" | "three_daily"; autoPostRequireApproval?: boolean; autoPublishIfNoResponse?: boolean; autoTopicTag?: boolean; autoFollowUpEnabled?: boolean; metaAiAskEnabled?: boolean; showcaseOptOut?: boolean; postLength?: string }) {
  const database = await getDb();
  if (!database) return;

  await database
    .update(users)
    .set(settings)
    .where(eq(users.id, userId));
}

/**
 * Get recent auto-generated scheduled posts for a user
 */
export async function getAutoPostHistory(userId: number, limit: number = 20, threadsAccountId?: number) {
  const database = await getDb();
  if (!database) return [];

  return database
    .select()
    .from(scheduledPosts)
    .where(threadsAccountId != null
      ? and(eq(scheduledPosts.userId, userId), eq(scheduledPosts.threadsAccountId, threadsAccountId))
      : eq(scheduledPosts.userId, userId))
    .orderBy(desc(scheduledPosts.createdAt))
    .limit(limit);
}

// ==================== AI History Favorites ====================

export async function toggleHistoryFavorite(userId: number, historyId: number): Promise<boolean> {
  const database = await getDb();
  if (!database) return false;

  // Check if already favorited
  const existing = await database.select()
    .from(userHistoryFavorites)
    .where(and(
      eq(userHistoryFavorites.userId, userId),
      eq(userHistoryFavorites.historyId, historyId)
    ))
    .limit(1);

  if (existing.length > 0) {
    // Remove favorite
    await database.delete(userHistoryFavorites)
      .where(and(
        eq(userHistoryFavorites.userId, userId),
        eq(userHistoryFavorites.historyId, historyId)
      ));
    return false; // not favorited anymore
  } else {
    // Add favorite
    await database.insert(userHistoryFavorites).values({
      userId,
      historyId,
    });
    return true; // now favorited
  }
}

export async function getHistoryFavorites(userId: number): Promise<UserHistoryFavorite[]> {
  const database = await getDb();
  if (!database) return [];

  return database.select()
    .from(userHistoryFavorites)
    .where(eq(userHistoryFavorites.userId, userId))
    .orderBy(desc(userHistoryFavorites.createdAt));
}

// ==================== Weekly Report ====================

export async function getUserPostsLastWeek(userId: number) {
  const database = await getDb();
  if (!database) return [];

  const oneWeekAgo = new Date();
  oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

  return database.select()
    .from(aiGenerationHistory)
    .where(and(
      eq(aiGenerationHistory.userId, userId),
      sql`${aiGenerationHistory.createdAt} >= ${oneWeekAgo}`
    ))
    .orderBy(desc(aiGenerationHistory.createdAt));
}

export async function getScheduledPostsLastWeek(userId: number) {
  const database = await getDb();
  if (!database) return [];

  const oneWeekAgo = new Date();
  oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

  return database.select()
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.userId, userId),
      sql`${scheduledPosts.createdAt} >= ${oneWeekAgo}`
    ))
    .orderBy(desc(scheduledPosts.createdAt));
}

export async function getProPlusUsers() {
  const database = await getDb();
  if (!database) return [];

  return database
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      planId: subscriptions.planId,
    })
    .from(users)
    .innerJoin(subscriptions, eq(users.id, subscriptions.userId))
    .where(
      and(
        sql`${subscriptions.planId} NOT IN ('free', 'light')`,
        sql`${subscriptions.status} IN ('active', 'trialing')`,
        sql`NOT (${subscriptions.cancelAtPeriodEnd} = 1 AND ${subscriptions.currentPeriodEnd} IS NOT NULL AND ${subscriptions.currentPeriodEnd} <= UTC_TIMESTAMP())`,
        sql`NOT (${subscriptions.status} = 'trialing' AND ${subscriptions.trialEndsAt} IS NOT NULL AND ${subscriptions.trialEndsAt} <= UTC_TIMESTAMP() AND COALESCE(${subscriptions.univapaySubscriptionId}, '') = '' AND COALESCE(${subscriptions.stripeSubscriptionId}, '') = '')`
      )
    );
}

// ============ Post Analytics ============

export async function upsertPostAnalytics(data: InsertPostAnalytics): Promise<void> {
  const db = await getDb();
  if (!db) return;

  await db.insert(postAnalytics)
    .values(data)
    .onDuplicateKeyUpdate({
      set: {
        // 既存行にもアカウント帰属を書き込む（列追加以前の行のバックフィルを兼ねる）
        ...(data.threadsAccountId != null ? { threadsAccountId: data.threadsAccountId } : {}),
        impressions: data.impressions,
        likes: data.likes,
        replies: data.replies,
        reposts: data.reposts,
        postContent: data.postContent,
        postPermalink: data.postPermalink,
        postedAt: data.postedAt,
        fetchedAt: new Date(),
      },
    });
}

export async function getPostAnalyticsByUserId(userId: number): Promise<PostAnalytics[]> {
  const db = await getDb();
  if (!db) return [];

  return await db.select()
    .from(postAnalytics)
    .where(eq(postAnalytics.userId, userId))
    .orderBy(desc(postAnalytics.fetchedAt));
}

export async function getPostAnalyticsWithEngagement(userId: number, threadsAccountId?: number) {
  const db = await getDb();
  if (!db) return { posts: [], avgEngagement: 0 };

  const posts = await db.select()
    .from(postAnalytics)
    .where(threadsAccountId != null
      ? and(eq(postAnalytics.userId, userId), eq(postAnalytics.threadsAccountId, threadsAccountId))
      : eq(postAnalytics.userId, userId))
    .orderBy(desc(postAnalytics.postedAt));

  // Calculate engagement for each post: likes + replies + reposts
  const postsWithEngagement = posts.map(p => ({
    ...p,
    engagement: p.likes + p.replies + p.reposts,
    engagementRate: p.impressions > 0
      ? ((p.likes + p.replies + p.reposts) / p.impressions) * 100
      : 0,
  }));

  const totalEngagement = postsWithEngagement.reduce((sum, p) => sum + p.engagement, 0);
  const avgEngagement = postsWithEngagement.length > 0
    ? totalEngagement / postsWithEngagement.length
    : 0;

  return { posts: postsWithEngagement, avgEngagement };
}

// ==================== 成果の見える化・ヒット投稿アーカイブ ====================

/** フォロワー数の日次スナップショットをupsert（同一アカウント×日は上書き＝冪等） */
export async function upsertFollowerSnapshot(data: {
  userId: number;
  threadsAccountId: number;
  followersCount: number;
  capturedOn: string; // 'YYYY-MM-DD'(JST)
}): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(followerSnapshots)
    .values(data)
    .onDuplicateKeyUpdate({ set: { followersCount: data.followersCount } });
}

/**
 * ユーザーのフォロワー推移（日別合計）。直近days日分を昇順で返す。
 * 複数アカウント連携時は同日の合計値。
 */
export async function getFollowerTrend(
  userId: number,
  days: number = 14,
  threadsAccountId?: number,
): Promise<{ capturedOn: string; followers: number }[]> {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.select({
    capturedOn: followerSnapshots.capturedOn,
    followers: sql<number>`SUM(${followerSnapshots.followersCount})`,
  })
    .from(followerSnapshots)
    .where(threadsAccountId != null
      ? and(eq(followerSnapshots.userId, userId), eq(followerSnapshots.threadsAccountId, threadsAccountId))
      : eq(followerSnapshots.userId, userId))
    .groupBy(followerSnapshots.capturedOn)
    .orderBy(desc(followerSnapshots.capturedOn))
    .limit(days);
  return rows
    .map((r) => ({ capturedOn: r.capturedOn, followers: Number(r.followers) }))
    .reverse();
}

/** ヒット投稿を全ユーザー横断アーカイブへupsert（threadsPostIdでユニーク・数値は最新に更新） */
export async function upsertHitPostArchive(data: {
  userId: number;
  threadsPostId: string;
  businessType: string | null;
  postContent: string | null;
  impressions: number;
  likes: number;
  replies: number;
  reposts: number;
  engagement: number;
  postedAt: Date | null;
}): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(hitPostArchive)
    .values(data)
    .onDuplicateKeyUpdate({
      set: {
        impressions: data.impressions,
        likes: data.likes,
        replies: data.replies,
        reposts: data.reposts,
        engagement: data.engagement,
        businessType: data.businessType,
      },
    });
}

/** ヒット投稿アーカイブ一覧（管理者用。エンゲージメント降順） */
export async function listHitPostArchive(opts: {
  businessType?: string;
  limit: number;
  offset: number;
}): Promise<{ rows: HitPostArchive[]; total: number }> {
  const db = await getDb();
  if (!db) return { rows: [], total: 0 };
  const cond = opts.businessType
    ? sql`${hitPostArchive.businessType} LIKE ${'%' + opts.businessType + '%'}`
    : sql`1=1`;
  const rows = await db.select().from(hitPostArchive)
    .where(cond)
    .orderBy(desc(hitPostArchive.engagement))
    .limit(opts.limit)
    .offset(opts.offset);
  const cnt = await db.select({ c: sql<number>`COUNT(*)` }).from(hitPostArchive).where(cond);
  return { rows, total: Number(cnt[0]?.c ?? 0) };
}

/** 解約理由を保存 */
export async function createCancellationFeedback(data: {
  userId: number;
  planId: string | null;
  reason: string;
  detail: string | null;
}): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(cancellationFeedback).values(data);
}

/** 予定時刻を過ぎた承認待ち投稿（全ユーザー分。リマインド＋翌日スライド用） */
export async function getOverdueAwaitingApprovalPosts(): Promise<ScheduledPost[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.status, 'awaiting_approval'),
      lte(scheduledPosts.scheduledAt, new Date()),
      // ★固定投稿の下書きは翌日へスライドしない（2026-09-11：9/4の下書き3件が毎日繰り越され、通常の承認一覧に混ざっていた）
      sql`(${scheduledPosts.angle} IS NULL OR ${scheduledPosts.angle} <> 'pinned')`,
      // ★「見送りしなければ公開」の方は、ずらさずに公開される（promoteSoftApprovedDuePosts）。
      //   ただし3案は自動公開の対象外にしたので、この設定でもリマインドの対象に含める
      //   （含めないと、選んでいただけないまま黙って日付が変わり、お声がけも無くなる）。
      sql`(${scheduledPosts.choiceGroupId} IS NOT NULL
           OR ${scheduledPosts.userId} NOT IN (SELECT id FROM users WHERE autoPublishIfNoResponse = 1))`,
    ));
}

/** 7日以上前に作られたまま承認されていない固定投稿の下書きを取り下げる（通常の一覧に混ざり続けないため） */
export async function cancelStalePinnedDrafts(days: number = 7): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows: any = await db.execute(sql`
    UPDATE scheduledPosts SET status = 'canceled', errorMessage = '固定投稿の下書きが${sql.raw(String(days))}日以上承認されなかったため取り下げ（固定投稿を作るから作り直せます）'
    WHERE status = 'awaiting_approval' AND angle = 'pinned' AND createdAt < DATE_SUB(NOW(), INTERVAL ${sql.raw(String(days))} DAY)`);
  return Number((rows as any)?.[0]?.affectedRows ?? 0);
}

/** 予約投稿の時刻だけを更新（承認待ちの翌日スライド用） */
export async function updateScheduledPostTime(postId: number, scheduledAt: Date): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(scheduledPosts).set({ scheduledAt }).where(eq(scheduledPosts.id, postId));
}

// ==================== 非表示アイテム（初期プリセット・テンプレ集を隠す） ====================

/**
 * ユーザーの非表示アイテムを種類ごとに返す（{preset:[keys], template:[keys], comment:[ids]}）
 * comment＝コメント管理の画面で「返信しない（スルー）」を押したコメント（2026-09-19 三上様指示）
 */
export async function getHiddenItems(userId: number): Promise<{ preset: string[]; template: string[]; comment: string[] }> {
  const db = await getDb();
  if (!db) return { preset: [], template: [], comment: [] };
  const rows = await db.select().from(hiddenItems).where(eq(hiddenItems.userId, userId));
  const out: { preset: string[]; template: string[]; comment: string[] } = { preset: [], template: [], comment: [] };
  for (const r of rows) {
    if (r.itemType === 'preset') out.preset.push(r.itemKey);
    else if (r.itemType === 'template') out.template.push(r.itemKey);
    else if (r.itemType === 'comment') out.comment.push(r.itemKey);
  }
  return out;
}

/** 非表示に追加（重複は無視＝冪等） */
export async function addHiddenItem(userId: number, itemType: string, itemKey: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(hiddenItems)
    .values({ userId, itemType, itemKey })
    .onDuplicateKeyUpdate({ set: { itemKey } }); // no-op update to swallow duplicates
}

/**
 * 公式LINEのコメントカードに出した「返信の文案」を、そのまま保存する。
 * ★「この文で送る」は、必ずこの文だけを送る。送信側で作り直してはいけない
 *   （作り直すと毎回違う文になり、カードに出した文と違う返信が飛ぶ）。
 */
export async function saveCommentReplyDraft(threadsAccountId: number, commentId: string, draft: string): Promise<void> {
  const db = await getDb();
  if (!db || !draft) return;
  await db.insert(commentReplyDrafts)
    .values({ threadsAccountId, commentId, draft })
    .onDuplicateKeyUpdate({ set: { draft } });
}

/** カードに出した文案を取り出す（無ければ null＝そのまま送らない） */
export async function getCommentReplyDraft(threadsAccountId: number, commentId: string): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(commentReplyDrafts).where(and(
    eq(commentReplyDrafts.threadsAccountId, threadsAccountId),
    eq(commentReplyDrafts.commentId, commentId),
  )).limit(1);
  const d = rows[0]?.draft;
  return d ? String(d) : null;
}

/** 非表示を解除（元に戻す） */
export async function removeHiddenItem(userId: number, itemType: string, itemKey: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(hiddenItems).where(and(
    eq(hiddenItems.userId, userId),
    eq(hiddenItems.itemType, itemType),
    eq(hiddenItems.itemKey, itemKey),
  ));
}

// ==================== リーチ強化（コメント即応・当たり時間） ====================

/** コメント確認時刻を更新（通知の重複防止） */
export async function updateUserLastCommentCheck(userId: number, at: Date): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(users).set({ lastCommentCheckAt: at }).where(eq(users.id, userId));
}

/**
 * 本人の実績から「反応が高い投稿時間帯（JST）」を返す。
 * データが少ないうちは null（呼び出し側はデフォルト時刻を使う）。
 * 条件: postedAtのある投稿が8件以上・時間帯3種類以上。7〜22時のみ採用。
 */
export async function getUserBestPostingHours(userId: number): Promise<number[] | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select({
    hour: sql<number>`HOUR(DATE_ADD(${postAnalytics.postedAt}, INTERVAL 9 HOUR))`,
    posts: sql<number>`COUNT(*)`,
    avgEng: sql<number>`AVG(${postAnalytics.likes} + ${postAnalytics.replies} + ${postAnalytics.reposts})`,
  })
    .from(postAnalytics)
    .where(and(eq(postAnalytics.userId, userId), sql`${postAnalytics.postedAt} IS NOT NULL`))
    .groupBy(sql`HOUR(DATE_ADD(${postAnalytics.postedAt}, INTERVAL 9 HOUR))`);

  const total = rows.reduce((s, r) => s + Number(r.posts), 0);
  const usable = rows
    .map((r) => ({ hour: Number(r.hour), posts: Number(r.posts), avgEng: Number(r.avgEng) }))
    .filter((r) => r.hour >= 7 && r.hour <= 22 && r.posts >= 2);
  if (total < 8 || usable.length < 3) return null;

  return usable
    .sort((a, b) => b.avgEng - a.avgEng)
    .slice(0, 4)
    .map((r) => r.hour);
}

// ==================== 地域トレンド（参考投稿） ====================

/** プロジェクトの地域参考投稿一覧（新しい順） */
export async function listRegionalRefPosts(projectId: string): Promise<RegionalRefPost[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(regionalRefPosts)
    .where(eq(regionalRefPosts.projectId, projectId))
    .orderBy(desc(regionalRefPosts.createdAt))
    .limit(60);
}

/** 参考投稿を1件追加（手動/収集共通） */
export async function addRegionalRefPost(data: {
  userId: number; projectId: string; source: string; area?: string | null;
  keyword?: string | null; authorUsername?: string | null; text: string;
  permalink?: string | null; postedAt?: Date | null;
}): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(regionalRefPosts).values({
    userId: data.userId, projectId: data.projectId, source: data.source,
    area: data.area ?? null, keyword: data.keyword ?? null,
    authorUsername: data.authorUsername ?? null, text: data.text,
    permalink: data.permalink ?? null, postedAt: data.postedAt ?? null,
  });
}

/** 既存の参考投稿の permalink 集合（収集時の重複登録を避ける） */
export async function getRegionalRefPermalinks(projectId: string): Promise<Set<string>> {
  const rows = await listRegionalRefPosts(projectId);
  return new Set(rows.map((r) => r.permalink).filter((p): p is string => !!p));
}

/** 参考投稿を1件削除（本人のもののみ） */
export async function removeRegionalRefPost(id: number, userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(regionalRefPosts).where(and(eq(regionalRefPosts.id, id), eq(regionalRefPosts.userId, userId)));
}

// ==================== 契約時アンケート（興味のあるコンテンツ） ====================

/** 回答済みか（存在＝回答済み） */
export async function getContentInterestSurvey(userId: number): Promise<ContentInterestSurvey | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(contentInterestSurvey).where(eq(contentInterestSurvey.userId, userId)).limit(1);
  return rows[0];
}

/** アンケート回答を保存（1ユーザー1回・再回答は上書き） */
export async function upsertContentInterestSurvey(userId: number, interests: string, freeText: string | null, wantsInfo: boolean): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(contentInterestSurvey)
    .values({ userId, interests, freeText, wantsInfo })
    .onDuplicateKeyUpdate({ set: { interests, freeText, wantsInfo } });
}

// ==================== Processing Timeout ====================

/**
 * Get scheduled posts stuck in 'processing' state for longer than timeout
 */
export async function getStuckProcessingPosts(timeoutMs: number): Promise<ScheduledPost[]> {
  const database = await getDb();
  if (!database) return [];

  const cutoff = new Date(Date.now() - timeoutMs);
  return await database.select()
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.status, 'processing'),
      lte(scheduledPosts.updatedAt, cutoff)
    ));
}

// ============================================================
// Monitor Feedback
// ============================================================

export async function createMonitorFeedback(data: { userId: number; page: string; category: string; content: string; screenshotUrl?: string }) {
  const db = await getDb();
  if (!db) return null;
  const result = await db.insert(monitorFeedback).values({
    userId: data.userId,
    page: data.page,
    category: data.category as any,
    content: data.content,
    screenshotUrl: data.screenshotUrl || null,
  });
  return result[0].insertId;
}

export async function getMonitorFeedbackByUser(userId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(monitorFeedback).where(eq(monitorFeedback.userId, userId)).orderBy(desc(monitorFeedback.createdAt));
}

export async function getAllMonitorFeedback(limit = 50, offset = 0) {
  const db = await getDb();
  if (!db) return [];
  return db.select({
    feedback: monitorFeedback,
    userName: users.name,
    userEmail: users.email,
  }).from(monitorFeedback)
    .leftJoin(users, eq(monitorFeedback.userId, users.id))
    .orderBy(desc(monitorFeedback.createdAt))
    .limit(limit)
    .offset(offset);
}

export async function countMonitorFeedback() {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.select({ count: sql<number>`COUNT(*)` }).from(monitorFeedback);
  return result[0]?.count || 0;
}

export async function updateMonitorFeedbackStatus(id: number, status: string, adminNote?: string) {
  const db = await getDb();
  if (!db) return false;
  await db.update(monitorFeedback).set({
    status: status as any,
    adminNote: adminNote || null,
    updatedAt: new Date(),
  }).where(eq(monitorFeedback.id, id));
  return true;
}


// ==================== 送信メールログ ====================

/** 送信メールを記録する（失敗しても呼び出し元のメール送信は妨げない） */
export async function insertEmailLog(data: InsertEmailLog): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    await db.insert(emailLogs).values(data);
  } catch (e) {
    console.error('[EmailLog] 記録失敗:', e);
  }
}

/** 送信メールログ一覧（新しい順）。search指定で宛先メールを部分一致で絞る */
export async function listEmailLogs(limit: number = 100, search?: string): Promise<EmailLog[]> {
  const db = await getDb();
  if (!db) return [];
  const base = db.select().from(emailLogs);
  const rows = search && search.trim()
    ? await base.where(sql`${emailLogs.toEmail} LIKE ${'%' + search.trim() + '%'}`)
        .orderBy(desc(emailLogs.createdAt)).limit(limit)
    : await base.orderBy(desc(emailLogs.createdAt)).limit(limit);
  return rows;
}

// ==================== 投稿の切り口◯✕フィードバック ====================

/** 切り口ごとの◯✕集計（angle→{good,bad}）。自動投稿の重み付け選択に使う。
 *  ★店舗（projectId）単位で絞る：複数店舗ユーザーで店舗Aの好みが店舗Bに混入しないように */
export async function getAngleFeedbackStats(userId: number, projectId?: string): Promise<Record<string, { good: number; bad: number }>> {
  const db = await getDb();
  if (!db) return {};
  const rows = await db.select({
    angle: scheduledPosts.angle,
    rating: scheduledPosts.clientRating,
    count: sql<number>`count(*)`,
  })
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.userId, userId),
      ...(projectId ? [eq(scheduledPosts.projectId, projectId)] : []),
      sql`${scheduledPosts.angle} IS NOT NULL`,
      sql`${scheduledPosts.clientRating} IS NOT NULL`,
    ))
    .groupBy(scheduledPosts.angle, scheduledPosts.clientRating);
  const stats: Record<string, { good: number; bad: number }> = {};
  // ★案の◯✕も切り口の好みに入れる。方向性を選んでいただいたものなので2倍で数える（2026-09-24）
  const survey = projectId ? (await getSurveyAngleStats(projectId)).map((r) => ({ ...r, count: r.count * 2 })) : [];
  for (const r of [...rows, ...survey]) {
    if (!r.angle || !r.rating) continue;
    if (r.rating !== 'good' && r.rating !== 'bad') continue;
    if (!stats[r.angle]) stats[r.angle] = { good: 0, bad: 0 };
    stats[r.angle][r.rating as 'good' | 'bad'] += Number(r.count);
  }
  return stats;
}

/** いまの投稿IDの最大値（このあと作られる分だけを見分けるための目印） */
/**
 * sinceId より後にこのアカウントへ作られた自動投稿の数（3案の選択肢は除く）。
 * ★作り直しの前に「その枠はもう保存されているか」を確かめるため（2026-10-04 比嘉様 acc26）。
 *   保存の後の処理が失敗すると「作れなかった」と判定され、同じ枠をもう1件作って契約本数を超えていた。
 */
export async function countAccountAutoPostsSinceId(accountId: number, sinceId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows: any = await db.execute(sql`
    SELECT COUNT(*) AS n FROM scheduledPosts
    WHERE threadsAccountId = ${accountId} AND id > ${sinceId} AND source = 'auto'
      AND choiceGroupId IS NULL AND replyToThreadsId IS NULL
      AND status IN ('pending', 'awaiting_approval', 'posted', 'processing')`);
  return Number((rows as any)[0]?.[0]?.n ?? 0);
}

export async function getMaxScheduledPostId(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows: any = await db.execute(sql`SELECT COALESCE(MAX(id), 0) AS maxId FROM scheduledPosts`);
  return Number((rows as any)[0]?.[0]?.maxId ?? 0);
}

/**
 * 直近に作成された「承認待ち」投稿を返す（自動投稿の直後案内メール用）。
 * 生成した本人の分だけ・作成時刻で絞るので、過去の未承認分は混ざらない。
 *
 * ★afterId を渡すと「その回に作った分」だけになる（2026-09-12）。
 *   当日補充を続けて実行した日に、同じ承認カードが何度も届いてしまったため
 *   （香取様に3回届いた）。時刻だけで絞ると直前の回の分まで拾ってしまう。
 */
export async function getRecentAwaitingApprovalPosts(
  userId: number,
  sinceMinutes: number = 30,
  afterId?: number,
): Promise<ScheduledPost[]> {
  const db = await getDb();
  if (!db) return [];
  const since = new Date(Date.now() - sinceMinutes * 60 * 1000);
  return await db.select()
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.userId, userId),
      eq(scheduledPosts.status, 'awaiting_approval'),
      gte(scheduledPosts.createdAt, since),
      ...(typeof afterId === 'number' && afterId > 0 ? [gt(scheduledPosts.id, afterId)] : []),
      // 固定投稿の下書きは専用の流れでカードを出す（通常の承認カードに混ぜない）
      sql`(${scheduledPosts.angle} IS NULL OR ${scheduledPosts.angle} <> 'pinned')`,
    ))
    .orderBy(scheduledPosts.scheduledAt);
}

/**
 * 切り口ごとの「実際の伸び」を集計する（実績学習）。
 *
 * 予約投稿(scheduledPosts.publishedThreadsPostId)と実測値(postAnalytics)を
 * 突き合わせ、切り口ごとの平均インプレッションと全体平均を返す。
 * クライアントが◯✕を押さなくても、結果そのものから学習できるようにするのが目的。
 *
 * 注意：公開直後の投稿は数字が伸びきっていないため、
 * 公開から24時間未満のものは集計から除く。
 */
export async function getAnglePerformanceStats(
  userId: number,
  projectId?: string,
): Promise<{ perAngle: Record<string, { avgImpressions: number; count: number; avgReactions: number }>; overallAvg: number; overallAvgReactions: number }> {
  const db = await getDb();
  if (!db) return { perAngle: {}, overallAvg: 0, overallAvgReactions: 0 };

  const rows = await db.select({
    angle: scheduledPosts.angle,
    impressions: postAnalytics.impressions,
    likes: postAnalytics.likes,
    reposts: postAnalytics.reposts,
  })
    .from(scheduledPosts)
    .innerJoin(postAnalytics, and(
      eq(postAnalytics.threadsPostId, scheduledPosts.publishedThreadsPostId),
      eq(postAnalytics.userId, scheduledPosts.userId),
    ))
    .where(and(
      eq(scheduledPosts.userId, userId),
      ...(projectId ? [eq(scheduledPosts.projectId, projectId)] : []),
      sql`${scheduledPosts.angle} IS NOT NULL`,
      sql`${scheduledPosts.publishedThreadsPostId} IS NOT NULL`,
      sql`${scheduledPosts.postedAt} < DATE_SUB(NOW(), INTERVAL 24 HOUR)`,
    ));

  // ★反応（いいね＋再投稿）も集める（2026-10-02 三上様指示・shared/reactionBoost.ts）。
  //   返信数は自分のリンクのコメントも数えてしまうので入れない。
  const sums: Record<string, { total: number; count: number; reactions: number }> = {};
  let grandTotal = 0;
  let grandCount = 0;
  let grandReactions = 0;
  for (const r of rows) {
    if (!r.angle) continue;
    const imp = Number(r.impressions) || 0;
    const re = (Number(r.likes) || 0) + (Number(r.reposts) || 0);
    if (!sums[r.angle]) sums[r.angle] = { total: 0, count: 0, reactions: 0 };
    sums[r.angle].total += imp;
    sums[r.angle].count += 1;
    sums[r.angle].reactions += re;
    grandTotal += imp;
    grandCount += 1;
    grandReactions += re;
  }

  const perAngle: Record<string, { avgImpressions: number; count: number; avgReactions: number }> = {};
  for (const [angle, v] of Object.entries(sums)) {
    perAngle[angle] = { avgImpressions: Math.round(v.total / v.count), count: v.count, avgReactions: v.reactions / v.count };
  }
  return {
    perAngle,
    overallAvg: grandCount > 0 ? Math.round(grandTotal / grandCount) : 0,
    overallAvgReactions: grandCount > 0 ? grandReactions / grandCount : 0,
  };
}

/** ◯（good）/✕（bad）が付いた投稿本文のサンプルを新しい順に返す（プロンプトの好み学習用）。
 *  ★店舗（projectId）単位で絞る：別店舗の投稿文が「このお店の好み」として混入しないように */
export async function getRatedPostSamples(userId: number, rating: 'good' | 'bad', limit: number = 3, projectId?: string): Promise<string[]> {
  const db = await getDb();
  if (!db) return [];
  // ★案の◯✕（draftSurveyItems）を先に入れる（2026-09-24 三上様指示「◯が付いたものを中心に作る」）。
  //   お客様が方向性として選んだ案なので、日々の投稿の◯✕より優先する。
  const survey = projectId ? await getSurveyRatedContents(projectId, rating, limit) : [];
  if (survey.length >= limit) return survey;
  const rows = await db.select({ content: scheduledPosts.postContent })
    .from(scheduledPosts)
    .where(and(
      eq(scheduledPosts.userId, userId),
      ...(projectId ? [eq(scheduledPosts.projectId, projectId)] : []),
      eq(scheduledPosts.clientRating, rating),
    ))
    .orderBy(desc(scheduledPosts.ratedAt))
    .limit(limit);
  const posts = rows.map((r) => r.content).filter((c): c is string => !!c);
  return [...survey, ...posts].slice(0, limit);
}

// ==================== 案の◯✕（draftSurveyItems・2026-09-24） ====================

/** そのお店の案で、◯（good）か✕（bad）が付いた本文（新しい順） */
export async function getSurveyRatedContents(projectId: string, rating: 'good' | 'bad', limit: number = 3): Promise<string[]> {
  const database = await getDb();
  if (!database) return [];
  try {
    const rows: any = await database.execute(sql`
      SELECT content FROM draftSurveyItems WHERE projectId = ${projectId} AND rating = ${rating}
      ORDER BY ratedAt DESC LIMIT ${limit}`);
    return (((rows as any)[0] ?? []) as any[]).map((r) => String(r.content)).filter(Boolean);
  } catch { return []; } // 表がまだ無い環境（マイグレーション前）でも生成は止めない
}

/** そのお店の案のうち◯✕が付いたもの（題名つき・✕の題材を外すため） */
export async function getSurveyRatedItems(projectId: string): Promise<Array<{ label: string; content: string; rating: 'good' | 'bad' }>> {
  const database = await getDb();
  if (!database) return [];
  try {
    const rows: any = await database.execute(sql`
      SELECT label, content, rating FROM draftSurveyItems WHERE projectId = ${projectId} AND rating IS NOT NULL`);
    return (((rows as any)[0] ?? []) as any[]).map((r) => ({ label: String(r.label ?? ''), content: String(r.content ?? ''), rating: r.rating === 'good' ? 'good' as const : 'bad' as const }));
  } catch { return []; }
}

/** 案の◯✕を切り口ごとに数える（getAngleFeedbackStats に足す） */
async function getSurveyAngleStats(projectId: string): Promise<Array<{ angle: string; rating: string; count: number }>> {
  const database = await getDb();
  if (!database) return [];
  try {
    const rows: any = await database.execute(sql`
      SELECT angle, rating, COUNT(*) AS count FROM draftSurveyItems
      WHERE projectId = ${projectId} AND angle IS NOT NULL AND rating IS NOT NULL GROUP BY angle, rating`);
    return (((rows as any)[0] ?? []) as any[]).map((r) => ({ angle: String(r.angle), rating: String(r.rating), count: Number(r.count) }));
  } catch { return []; }
}

// ============================================================================
// 固定投稿ウィザード通知バナー
// ============================================================================

/**
 * ウィザード通知バナーを「確認済み」にする。
 * ユーザーがバナーを閉じたときに呼び出す。
 */
export async function markWizardNotificationSeen(userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db
    .update(users)
    .set({ wizardNotificationSeenAt: new Date() })
    .where(eq(users.id, userId));
}

/**
 * ウィザード通知バナーが未確認かどうかを返す。
 * true = 未確認（バナーを表示すべき）
 */
export async function isWizardNotificationUnseen(userId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const rows = await db
    .select({ wizardNotificationSeenAt: users.wizardNotificationSeenAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (rows.length === 0) return false;
  return rows[0].wizardNotificationSeenAt === null;
}

/**
 * 実例ショーケースの候補を取り出す（公開ページ /tour 用）。
 *
 * postAnalytics（実測の閲覧数・いいね）を軸に、投稿した本人の
 * プロジェクト情報を添えて返す。伏せ字化に必要なためで、
 * **その利用者が登録している全プロジェクトの店名・商圏を渡す**。
 * 自動投稿は scheduledPosts 経由でどのプロジェクトの投稿か分かるが、
 * 手動投稿は分からない。分からない側を切り捨てると実例がほぼ出ないため、
 * 「その人に紐づく固有語はすべて伏せる」方針で安全側に寄せる。
 *
 * 掲載を拒否した利用者は SQL 段階で除外する。
 * 最終的な掲載可否と伏せ字化は server/showcase.ts が行う。
 */
export async function getShowcaseCandidates(limit = 60) {
  const db = await getDb();
  if (!db) return [];

  const rows = await db
    .select({
      userId: postAnalytics.userId,
      postContent: postAnalytics.postContent,
      impressions: postAnalytics.impressions,
      likes: postAnalytics.likes,
      replies: postAnalytics.replies,
      postedAt: postAnalytics.postedAt,
    })
    .from(postAnalytics)
    .innerJoin(users, eq(users.id, postAnalytics.userId))
    .where(and(eq(users.showcaseOptOut, false), gte(postAnalytics.impressions, 800)))
    .orderBy(desc(postAnalytics.impressions))
    .limit(limit);

  if (rows.length === 0) return [];

  // 候補を出した利用者のプロジェクトをまとめて引き、伏せ字用の語をユーザー単位で集約する
  const userIds = Array.from(new Set(rows.map((r) => r.userId)));
  const projectRows = await db
    .select({
      userId: projects.userId,
      storeName: projects.storeName,
      businessType: projects.businessType,
      area: projects.area,
      localTerms: projects.localTerms,
    })
    .from(projects)
    .where(inArray(projects.userId, userIds));

  const byUser = new Map<number, {
    storeNames: string[]; localTerms: string[]; areas: string[];
    businessType: string | null; area: string | null;
  }>();
  for (const p of projectRows) {
    const cur = byUser.get(p.userId) ?? {
      storeNames: [], localTerms: [], areas: [], businessType: null, area: null,
    };
    if (p.storeName) cur.storeNames.push(p.storeName);
    if (p.localTerms) cur.localTerms.push(p.localTerms);
    if (p.area) cur.areas.push(p.area);
    // 表示ラベルは最初に見つかったものを使う（同一利用者の業種はほぼ同じ）
    cur.businessType ??= p.businessType;
    cur.area ??= p.area;
    byUser.set(p.userId, cur);
  }

  return rows.map((r) => {
    const agg = byUser.get(r.userId);
    return {
      postContent: r.postContent,
      impressions: r.impressions,
      likes: r.likes,
      replies: r.replies,
      postedAt: r.postedAt,
      // 伏せ字対象は全プロジェクト分をまとめて渡す（多いほど安全側）
      storeName: agg?.storeNames.join("\n") ?? null,
      localTerms: [...(agg?.localTerms ?? []), ...(agg?.areas ?? [])].join("\n"),
      businessType: agg?.businessType ?? null,
      area: agg?.area ?? null,
      showcaseOptOut: false,
      ownerKey: r.userId,
    };
  });
}

// ── LINE通知連携 ─────────────────────────────────────────────

/** 連携コードを発行して保存する（既存コードは上書き。10分で失効） */
export async function setLineLinkCode(userId: number, code: string, expiresAt: Date): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(users)
    .set({ lineLinkCode: code, lineLinkCodeExpiresAt: expiresAt })
    .where(eq(users.id, userId));
}

// LINE連携は userLineLinks テーブルで多対1管理（1アカウントに複数のLINE）。
// users.lineUserId 列は旧仕様の残置で、もう読み書きしない（migration 0058 で移行済み）。

/**
 * LINEを紐づける共通処理。
 * 同じLINEが別アカウントに紐づいていたら付け替える（1つのLINEは1アカウントにだけ属する）。
 */
async function upsertLineLink(userId: number, lineUserId: string, displayName?: string | null): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(userLineLinks).where(eq(userLineLinks.lineUserId, lineUserId));
  await db.insert(userLineLinks).values({ userId, lineUserId, displayName: displayName ?? null });
  // ★連携できたら、友だち追加だけの方への案内は止める。
  //   （6桁コード・LIFF・メール、どの経路で連携しても必ずここを通る）
  try {
    await db.execute(sql.raw(
      `UPDATE \`lineFollowers\` SET \`linkedAt\` = NOW() WHERE \`lineUserId\` = ${escapeSql(lineUserId)}`
    ));
  } catch { /* 記録の更新は失敗しても連携そのものは成立させる */ }
}

/**
 * プランごとのLINE連携枠（limit=-1は無制限）。
 * 上限は原価防御ではなくプラン差別化（ライト1人・プロ2人・ビジネス無制限）。
 */
export async function getLineLinkCapacity(userId: number): Promise<{ limit: number; used: number; canAdd: boolean }> {
  const { getMaxLineLinks, resolveEffectivePlanId } = await import('../shared/plans');
  const sub = await getSubscriptionByUserId(userId);
  const limit = getMaxLineLinks(resolveEffectivePlanId(sub?.planId, sub?.status));
  const used = (await listLineLinks(userId)).length;
  return { limit, used, canAdd: limit < 0 || used < limit };
}

/**
 * 6桁コードでLINEユーザーを紐づける。
 * 成功したらコードを消し込み、二重使用を防ぐ。
 * 戻り値: 'linked'=成功 / 'limit'=プランの連携上限 / 'invalid'=コード不正・期限切れ
 */
export async function linkLineByCode(
  code: string,
  lineUserId: string,
  displayName?: string | null,
): Promise<'linked' | 'limit' | 'invalid'> {
  const db = await getDb();
  if (!db) return 'invalid';
  const rows = await db.select({ id: users.id, exp: users.lineLinkCodeExpiresAt })
    .from(users)
    .where(eq(users.lineLinkCode, code))
    .limit(1);
  const row = rows[0];
  if (!row) return 'invalid';
  if (!row.exp || new Date(row.exp).getTime() < Date.now()) return 'invalid';
  // すでに同じLINEがこのアカウントに紐づいているなら上限に数えない（付け直し）
  const existing = await listLineLinks(row.id);
  const isRelink = existing.some((l) => l.lineUserId === lineUserId);
  if (!isRelink) {
    const cap = await getLineLinkCapacity(row.id);
    if (!cap.canAdd) return 'limit';
  }
  await upsertLineLink(row.id, lineUserId, displayName);
  await db.update(users)
    .set({ lineLinkCode: null, lineLinkCodeExpiresAt: null })
    .where(eq(users.id, row.id));
  return 'linked';
}

/** LINE userId からユーザーを引く（LIFFの自動ログインに使う） */
export async function getUserByLineUserId(lineUserId: string) {
  const db = await getDb();
  if (!db) return null;
  const links = await db.select({ userId: userLineLinks.userId })
    .from(userLineLinks)
    .where(eq(userLineLinks.lineUserId, lineUserId))
    .limit(1);
  if (!links[0]) return null;
  return getUserById(links[0].userId);
}

/**
 * LIFF内から直接紐づける（LIFFはLINE本人のIDトークンを持っているため、
 * 6桁コードを介さずそのまま紐づけてよい）。
 */
export async function linkLineDirect(userId: number, lineUserId: string, displayName?: string | null): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await upsertLineLink(userId, lineUserId, displayName);
  await db.update(users)
    .set({ lineLinkCode: null, lineLinkCodeExpiresAt: null })
    .where(eq(users.id, userId));
}

/** あるアカウントに連携中のLINE一覧（設定画面の表示用） */
export async function listLineLinks(userId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select({
    lineUserId: userLineLinks.lineUserId,
    displayName: userLineLinks.displayName,
    createdAt: userLineLinks.createdAt,
  })
    .from(userLineLinks)
    .where(eq(userLineLinks.userId, userId))
    .orderBy(userLineLinks.createdAt);
}

/** 通知の宛先LINE userId一覧（連携者全員に配信する） */
/** 連携してから今日までに作られた自動投稿（公開済み・予約中・承認待ち）の数。慣らし運転の補填の計算用 */
export async function countAccountAutoPostsSinceConnect(accountId: number): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  const rows: any = await database.execute(sql`
    SELECT COUNT(*) AS n FROM scheduledPosts sp JOIN threadsAccounts ta ON ta.id = sp.threadsAccountId
    WHERE sp.threadsAccountId = ${accountId} AND sp.source = 'auto' AND sp.replyToThreadsId IS NULL
      AND sp.angle <> 'meta_ai_call' AND sp.status IN ('posted','pending','awaiting_approval','processing')
      AND sp.scheduledAt >= ta.createdAt
      AND DATE(CONVERT_TZ(sp.scheduledAt,'+00:00','+09:00')) < DATE(CONVERT_TZ(NOW(),'+00:00','+09:00'))`);
  return Number((rows as any)[0]?.[0]?.n ?? 0);
}

/**
 * そのアカウントの直近の投稿本文（新しい順）。
 * 生成のときに「この言い回しは直近で使ったから繰り返さない」の材料に使う。
 * 2026-09-09、切り口は毎回変えているのに書き出しの決め台詞だけが同じ投稿が
 * 5本続き、お客様が5本とも「✕ 違う」を付けられた（shared/jpQualityGuard.ts）。
 */
/**
 * 直近の投稿の本文（同じ言い回しを繰り返さないために生成へ渡す）。
 *
 * ★お客様が「見送る」「✕ 違う」を押された下書きも入れる（2026-09-11）。
 *   これまで canceled を外していたため、断られた切り口が次の生成から見えず、
 *   ほぼ同じ投稿がもう一度届いていた（9/9〜9/10：香取様は同じ決め台詞で5本、
 *   岩根様は「着物は敷居が高い」＋「本物の正絹」でほぼ同じ内容が2本）。
 *   運営側の取り下げ（評価が付いていない canceled）は含めない。
 */
/**
 * アカウントの直近の投稿の切り口（新しい順）。同じ切り口に偏らない抽選に使う（2026-09-18）。
 * お客様が見送った下書きも数える（断られた切り口をすぐ再び出さない）。
 */
export async function getRecentAngles(accountId: number, limit: number = 12): Promise<string[]> {
  const database = await getDb();
  if (!database) return [];
  try {
    const rows: any = await database.execute(sql`
      SELECT angle FROM scheduledPosts
      WHERE threadsAccountId = ${accountId} AND angle IS NOT NULL AND source = 'auto'
        AND status IN ('posted','pending','awaiting_approval','processing','canceled')
      ORDER BY id DESC LIMIT ${limit}`);
    return (((rows as any)[0] ?? []) as any[]).map((r) => String(r.angle || "")).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 少し前までの公開・公開待ちの投稿（本文と日時）。直近10本より前の投稿と「ほぼ同じ文」を書かないための比べる相手
 * （shared/oldPostCopy.ts・2026-10-16 夜間整備）。
 */
export async function getOlderPostContents(accountId: number, days: number = 45, limit: number = 200): Promise<Array<{ content: string; at: Date | null }>> {
  const database = await getDb();
  if (!database) return [];
  try {
    const rows: any = await database.execute(sql`
      SELECT postContent, scheduledAt FROM scheduledPosts
      WHERE threadsAccountId = ${accountId} AND postContent IS NOT NULL AND postContent <> ''
        AND status IN ('posted','pending','awaiting_approval','processing')
        AND scheduledAt >= DATE_SUB(NOW(), INTERVAL ${days} DAY)
      ORDER BY scheduledAt DESC LIMIT ${limit}`);
    return (((rows as any)[0] ?? []) as any[]).map((r) => ({ content: String(r.postContent || ""), at: r.scheduledAt ?? null })).filter((r) => r.content);
  } catch {
    return [];
  }
}

/**
 * ご本人が✕を付けた「地元の会話」（直近 days 日・新しい順）。
 * 2026-11-24 夜間整備：acc25 が「岡山もすっかり秋ですね…食べたくなるもの」（11/19 #7241）に✕を付けたのに、
 *   5日後に「岡山もすっかり秋ですね…秋の味覚」（#7588）が作られ、また✕。直近の投稿（10本＝3日ほど）からは外れていて、
 *   「季節の食べ物はもう聞いた」の判定（recentSeasonFoodTalk）に入っていなかった。
 */
export async function getDislikedLocalTalks(accountId: number, days: number = 30, limit: number = 4): Promise<string[]> {
  const database = await getDb();
  if (!database) return [];
  try {
    const rows: any = await database.execute(sql`
      SELECT postContent FROM scheduledPosts
      WHERE threadsAccountId = ${accountId} AND clientRating = 'bad' AND angle = 'local_talk'
        AND postContent IS NOT NULL AND postContent <> ''
        AND scheduledAt >= DATE_SUB(NOW(), INTERVAL ${days} DAY)
      ORDER BY scheduledAt DESC LIMIT ${limit}`);
    return (((rows as any)[0] ?? []) as any[]).map((r) => String(r.postContent || "")).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 地元の会話（local_talk）への、ご本人の直近の反応（shared/localTalk.ts localTalkRejectedByOwner・2026-12-13）。
 * bad＝✕の数、good＝◯の数、posted＝公開した本数。読めなければ null（＝止めない）。
 */
/** 切り口ごとの、ご本人の見送り（✕）と公開の数（直近 days 日・固定投稿などは除く） */
/** 見送りの理由ごとの回数（postSkipFeedback・直近 days 日）。sceneCooldown の厳しくするかの判定に使う（2026-12-21） */
export async function countSkipReason(accountId: number, reason: string, days: number = 30): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  try {
    const rows: any = await database.execute(sql`
      SELECT COUNT(*) AS n FROM postSkipFeedback
       WHERE threadsAccountId = ${accountId} AND reason = ${reason}
         AND createdAt >= DATE_SUB(NOW(), INTERVAL ${sql.raw(String(Math.max(1, Math.floor(days))))} DAY)`);
    return Number(((rows as any)[0] ?? [])[0]?.n ?? 0);
  } catch {
    return 0;
  }
}

export async function getAngleDeclineStats(accountId: number, days: number = 30): Promise<Array<{ angle: string | null; bad: number; posted: number }>> {
  const database = await getDb();
  if (!database) return [];
  try {
    const rows: any = await database.execute(sql`
      SELECT angle, COALESCE(SUM(clientRating = 'bad'), 0) AS bad, COALESCE(SUM(status = 'posted'), 0) AS posted
      FROM scheduledPosts
      WHERE threadsAccountId = ${accountId} AND angle IS NOT NULL AND angle NOT IN ('pinned','meta_ai_call')
        AND createdAt >= DATE_SUB(NOW(), INTERVAL ${sql.raw(String(Math.max(1, Math.floor(days))))} DAY)
      GROUP BY angle`);
    return (((rows as any)[0] ?? []) as any[]).map((r) => ({ angle: r.angle ? String(r.angle) : null, bad: Number(r.bad) || 0, posted: Number(r.posted) || 0 }));
  } catch {
    return [];
  }
}

export async function getLocalTalkVerdict(accountId: number, days: number = 30): Promise<{ bad: number; good: number; posted: number } | null> {
  const database = await getDb();
  if (!database) return null;
  try {
    const rows: any = await database.execute(sql`
      SELECT COALESCE(SUM(clientRating = 'bad'), 0) AS bad, COALESCE(SUM(clientRating = 'good'), 0) AS good,
             COALESCE(SUM(status = 'posted'), 0) AS posted
      FROM scheduledPosts
      WHERE threadsAccountId = ${accountId} AND angle = 'local_talk'
        AND createdAt >= DATE_SUB(NOW(), INTERVAL ${sql.raw(String(Math.max(1, Math.floor(days))))} DAY)`);
    const r = ((rows as any)[0] ?? [])[0];
    if (!r) return null;
    return { bad: Number(r.bad) || 0, good: Number(r.good) || 0, posted: Number(r.posted) || 0 };
  } catch {
    return null;
  }
}

/**
 * @param expiredDays 承認されずに日をまたいだ（公開されていない）案を、何日分まで「直近の投稿」に数えるか。
 *   ふだんは7日。枠が空く手前の保証パスだけ1日にする（2027-01-01 夜間整備：acc25 は 12/31 に公開されなかった3本と
 *   「同じ話」として、翌朝にネタ帳の同じネタがすべて落ち、4枠とも0本になった）。
 */
export async function getRecentPostContents(accountId: number, limit: number = 10, expiredDays: number = 7): Promise<string[]> {
  const database = await getDb();
  if (!database) return [];
  try {
    const rows: any = await database.execute(sql`
      SELECT postContent FROM scheduledPosts
      WHERE threadsAccountId = ${accountId} AND postContent IS NOT NULL AND postContent <> ''
        AND (status IN ('posted','pending','awaiting_approval','processing')
             OR (status = 'canceled' AND (clientRating = 'bad' OR ratedAt IS NOT NULL))
             -- ★承認されずに日をまたいだ案も、ご本人は承認カードで読んでいる（2026-10-15 acc21：外していたため
             --   前日に読んだ「24時間急患」を翌日も書き、12本中4本が同じ話になっていた）。直近7日分だけ数える
             OR (status = 'canceled' AND errorMessage LIKE '承認されないまま日をまたいだ%'
                 AND scheduledAt >= DATE_SUB(NOW(), INTERVAL ${Math.max(0, Math.floor(expiredDays))} DAY)))
      ORDER BY scheduledAt DESC LIMIT ${limit}`);
    return (((rows as any)[0] ?? []) as any[]).map((r) => String(r.postContent || "")).filter(Boolean);
  } catch {
    return [];
  }
}

/** 直近 days 日に公開した（または公開待ちの）自動・手動の投稿の本文（1行目の重なりの検査用・shared/accountStyle.ts） */
/**
 * そのアカウントの、期間内（scheduledAt）に予約・公開されている投稿（見送り・失敗は除く・3案の候補も除く）。
 * 「何のお店か」の1日の本数と、地元の会話の週の本数を数えるため（shared/businessIdentity.ts・2026-12-14）。読むだけ。
 */
export async function getAccountPostsBetween(accountId: number, from: Date, to: Date): Promise<Array<{ id: number; content: string; angle: string | null; scheduledAt: Date | null }>> {
  const database = await getDb();
  if (!database) return [];
  try {
    const rows: any = await database.execute(sql`
      SELECT id, postContent, angle, scheduledAt FROM scheduledPosts
      WHERE threadsAccountId = ${accountId}
        AND status IN ('posted','pending','awaiting_approval','processing')
        AND choiceGroupId IS NULL
        AND scheduledAt >= ${from} AND scheduledAt < ${to}
      ORDER BY scheduledAt ASC LIMIT 500`);
    return (((rows as any)[0] ?? []) as any[]).map((r) => ({
      id: Number(r.id), content: String(r.postContent || ""), angle: r.angle ? String(r.angle) : null,
      scheduledAt: r.scheduledAt ? new Date(r.scheduledAt) : null,
    }));
  } catch {
    return [];
  }
}

/** お店のネタ帳の文をつないだもの（投稿に付いた実際の返信を含む・作り話の判定に使う）。読むだけ */
export async function getProjectMaterialText(projectId: string): Promise<string> {
  const database = await getDb();
  if (!database) return "";
  try {
    const rows: any = await database.execute(sql`
      SELECT content FROM materialItems WHERE projectId = ${projectId} ORDER BY id DESC LIMIT 300`);
    return (((rows as any)[0] ?? []) as any[]).map((r) => String(r.content || "")).join("\n").slice(0, 60000);
  } catch {
    return "";
  }
}

/** 直近 days 日に実際に公開された投稿の本文（承認待ち・予約は含めない）。読むだけ */
export async function getPublishedContentsSince(accountId: number, days: number): Promise<string[]> {
  const database = await getDb();
  if (!database) return [];
  const rows: any = await database.execute(sql`
    SELECT postContent FROM scheduledPosts
    WHERE threadsAccountId = ${accountId} AND status = 'posted' AND postContent IS NOT NULL AND postContent <> ''
      AND scheduledAt >= DATE_SUB(NOW(), INTERVAL ${days} DAY)
    ORDER BY scheduledAt DESC LIMIT 500`);
  return (((rows as any)[0] ?? []) as any[]).map((r) => String(r.postContent || "")).filter(Boolean);
}

export async function getPostContentsSince(accountId: number, days: number): Promise<string[]> {
  const database = await getDb();
  if (!database) return [];
  try {
    const rows: any = await database.execute(sql`
      SELECT postContent FROM scheduledPosts
      WHERE threadsAccountId = ${accountId} AND postContent IS NOT NULL AND postContent <> ''
        AND status IN ('posted','pending','awaiting_approval','processing')
        AND scheduledAt >= DATE_SUB(NOW(), INTERVAL ${days} DAY)
      ORDER BY scheduledAt DESC LIMIT 3000`);
    return (((rows as any)[0] ?? []) as any[]).map((r) => String(r.postContent || "")).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * お客様がご自分で直した投稿（直す前・直した後）を新しい順に取る。
 * 翌日以降の投稿を、その方の好みに寄せるための材料（shared/postPreference.ts）。
 */
export async function getUserEditedPosts(userId: number, limit = 5): Promise<Array<{ originalContent: string | null; postContent: string | null }>> {
  const database = await getDb();
  if (!database) return [];
  const n = Math.min(Math.max(limit, 1), 20);
  const rows: any = await database.execute(sql`
    SELECT originalContent, postContent FROM scheduledPosts
    WHERE userId = ${userId} AND editedByUserAt IS NOT NULL
      AND originalContent IS NOT NULL AND postContent IS NOT NULL
    ORDER BY editedByUserAt DESC LIMIT ${n}`);
  return ((rows as any)[0] ?? []).map((r: any) => ({
    originalContent: r.originalContent ?? null,
    postContent: r.postContent ?? null,
  }));
}

/** お客様がいちばん最後に投稿を直した時刻（無ければ null）。お知らせに「直した内容をもとに作っています」を添えるかの判定 */
export async function getLatestUserEditAt(userId: number): Promise<Date | null> {
  const database = await getDb();
  if (!database) return null;
  const rows: any = await database.execute(sql`SELECT MAX(editedByUserAt) AS m FROM scheduledPosts WHERE userId = ${userId} AND editedByUserAt IS NOT NULL`);
  const m = ((rows as any)[0] ?? [])[0]?.m;
  return m ? new Date(m) : null;
}

/** そのアカウントで実際に公開された自動投稿の数（最初の3本は運営が先に確認する、の判定に使う） */
export async function countAccountPublishedAutoPosts(accountId: number): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  const rows: any = await database.execute(sql`
    SELECT COUNT(*) AS n FROM scheduledPosts
    WHERE threadsAccountId = ${accountId} AND source = 'auto' AND status = 'posted' AND replyToThreadsId IS NULL`);
  return Number((rows as any)[0]?.[0]?.n ?? 0);
}

/**
 * 直近 days 日（JST）の「作られた数」と「公開できた数」。
 * 3案からお選びいただく形（shared/threeChoice.ts）の発動判定に使う。
 *
 * ・作られた数 … その日に作られた自動投稿（自己返信・引用・Meta AI呼びかけ・固定投稿は除く）
 * ・公開できた数 … その日にThreadsへ公開でき、いまも 'posted' のまま残っている数
 *   （公開後にThreads側で消えたものは健全性点検が 'failed' にするので、ここには入らない）
 */
export async function getAccountRecentDayOutcomes(
  accountId: number,
  days: number = 3,
): Promise<Array<{ date: string; created: number; published: number }>> {
  const database = await getDb();
  if (!database) return [];
  const n = Math.max(1, Math.min(30, Math.floor(days)));
  const rows: any = await database.execute(sql`
    SELECT d.date,
           COALESCE(c.created, 0) AS created,
           COALESCE(p.published, 0) AS published
    FROM (
      SELECT DATE(CONVERT_TZ(NOW(),'+00:00','+09:00') - INTERVAL seq DAY) AS date
      FROM (SELECT 0 AS seq UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3
            UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7
            UNION ALL SELECT 8 UNION ALL SELECT 9 UNION ALL SELECT 10 UNION ALL SELECT 11
            UNION ALL SELECT 12 UNION ALL SELECT 13 UNION ALL SELECT 14 UNION ALL SELECT 15
            UNION ALL SELECT 16 UNION ALL SELECT 17 UNION ALL SELECT 18 UNION ALL SELECT 19
            UNION ALL SELECT 20 UNION ALL SELECT 21 UNION ALL SELECT 22 UNION ALL SELECT 23
            UNION ALL SELECT 24 UNION ALL SELECT 25 UNION ALL SELECT 26 UNION ALL SELECT 27
            UNION ALL SELECT 28 UNION ALL SELECT 29) s
      WHERE seq < ${sql.raw(String(n))}
    ) d
    LEFT JOIN (
      -- ★「何日の分か」は forDate（前の晩に翌日分を作ったとき）、無ければ作った日（2026-09-24）
      SELECT COALESCE(forDate, DATE(CONVERT_TZ(createdAt,'+00:00','+09:00'))) AS date,
             COUNT(DISTINCT COALESCE(choiceGroupId, CAST(id AS CHAR))) AS created
      FROM scheduledPosts
      WHERE threadsAccountId = ${accountId} AND source = 'auto'
        AND replyToThreadsId IS NULL AND quotePostId IS NULL
        AND (angle IS NULL OR angle NOT IN ('meta_ai_call','pinned'))
        AND createdAt >= DATE_SUB(NOW(), INTERVAL ${sql.raw(String(n + 1))} DAY)
      GROUP BY 1
    ) c ON c.date = d.date
    LEFT JOIN (
      SELECT DATE(CONVERT_TZ(postedAt,'+00:00','+09:00')) AS date, COUNT(*) AS published
      FROM scheduledPosts
      WHERE threadsAccountId = ${accountId} AND source = 'auto' AND status = 'posted'
        AND replyToThreadsId IS NULL AND quotePostId IS NULL
        AND postedAt >= DATE_SUB(NOW(), INTERVAL ${sql.raw(String(n + 1))} DAY)
      GROUP BY 1
    ) p ON p.date = d.date
    ORDER BY d.date DESC`);
  const list: any[] = (rows as any)[0] ?? [];
  return list.map((r) => ({
    date: String(r.date).slice(0, 10),
    created: Number(r.created ?? 0),
    published: Number(r.published ?? 0),
  }));
}

/**
 * 3案のうち1案が選ばれたので、同じ枠の残りを見送りにする。
 * ★これが動かないと、3案が3件とも公開される（9/12 の追い投稿事故と同じ筋）。
 * 戻り値は取り下げた件数。
 */
export async function cancelChoiceSiblings(choiceGroupId: string, keepPostId: number): Promise<number> {
  const database = await getDb();
  if (!database || !choiceGroupId) return 0;
  const rows: any = await database.execute(sql`
    UPDATE scheduledPosts
    SET status = 'canceled', errorMessage = '3案のうち別の案が選ばれたため見送り'
    WHERE choiceGroupId = ${choiceGroupId} AND id <> ${keepPostId}
      AND status IN ('awaiting_approval','pending')`);
  return Number((rows as any)?.[0]?.affectedRows ?? 0);
}

/**
 * 3案を見送った理由を残す（2026-09-24 三上様指示・0095）。
 * 記録に失敗してもお客様への返事は止めない（呼び出し側で握りつぶす）。
 */
export async function createSkipFeedback(row: {
  userId: number; threadsAccountId: number; choiceGroupId?: string | null; postId?: number | null;
  reason: string; reasonText?: string | null;
}): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.execute(sql`
    INSERT INTO postSkipFeedback (userId, threadsAccountId, choiceGroupId, postId, reason, reasonText)
    VALUES (${row.userId}, ${row.threadsAccountId}, ${row.choiceGroupId ?? null}, ${row.postId ?? null},
            ${row.reason.slice(0, 20)}, ${row.reasonText ? row.reasonText.slice(0, 2000) : null})`);
}

/** 直近 days 日に届いた見送りの理由（新しい順） */
export async function getRecentSkipFeedback(accountId: number, days: number = 14): Promise<Array<{ reason: string; reasonText: string | null; createdAt: string }>> {
  const database = await getDb();
  if (!database) return [];
  const rows: any = await database.execute(sql`
    SELECT reason, reasonText, createdAt FROM postSkipFeedback
    WHERE threadsAccountId = ${accountId} AND createdAt >= DATE_SUB(NOW(), INTERVAL ${sql.raw(String(Math.max(1, Math.floor(days))))} DAY)
    ORDER BY id DESC LIMIT 10`);
  return ((rows as any)[0] ?? []) as any[];
}

/**
 * オーナーが見送った投稿の本文（新しい順）。見送りの共通点を読み取るために使う。
 * ・ご本人が「見送る」「✕」を押したもの（clientRating='bad'）
 * ・3案をまとめて見送ったもの（押した1枚以外は評価が付かないので、理由の文で拾う）
 * ★仕組みの見送り（日またぎ・3案で別の案が選ばれた）は含めない。ご本人の意思ではないため。
 */
export async function getRecentDeclinedContents(accountId: number, days: number = 21, limit: number = 10): Promise<string[]> {
  const database = await getDb();
  if (!database) return [];
  const rows: any = await database.execute(sql`
    SELECT postContent FROM scheduledPosts
    WHERE threadsAccountId = ${accountId} AND status = 'canceled'
      AND postContent IS NOT NULL AND postContent <> ''
      AND (angle IS NULL OR angle NOT IN ('pinned','meta_ai_call'))
      AND (clientRating = 'bad' OR errorMessage = ${CHOICE_ALL_SKIPPED_REASON})
      AND createdAt >= DATE_SUB(NOW(), INTERVAL ${sql.raw(String(Math.max(1, Math.floor(days))))} DAY)
    ORDER BY id DESC LIMIT ${sql.raw(String(Math.max(1, Math.floor(limit))))}`);
  return (((rows as any)[0] ?? []) as any[]).map((r) => String(r.postContent || "")).filter(Boolean);
}

/**
 * 「言っていることが違う」（postSkipFeedback.reason='claim'）で見送られた投稿の本文（新しい順・2026-11-07）。
 */
export async function getRecentClaimDeclinedContents(accountId: number, days: number = 30, limit: number = 10): Promise<string[]> {
  const database = await getDb();
  if (!database) return [];
  const rows: any = await database.execute(sql`
    SELECT sp.postContent FROM postSkipFeedback f
    JOIN scheduledPosts sp ON sp.id = f.postId
    WHERE f.threadsAccountId = ${accountId} AND f.reason = 'claim'
      AND sp.postContent IS NOT NULL AND sp.postContent <> ''
      AND f.createdAt >= DATE_SUB(NOW(), INTERVAL ${sql.raw(String(Math.max(1, Math.floor(days))))} DAY)
    ORDER BY f.id DESC LIMIT ${sql.raw(String(Math.max(1, Math.floor(limit))))}`);
  return (((rows as any)[0] ?? []) as any[]).map((r) => String(r.postContent || "")).filter(Boolean);
}

/** 3案をまとめて見送る（「見送る」＝本日は公開しない。三上様のご指示の文どおり） */
export const CHOICE_ALL_SKIPPED_REASON = '3案すべてを見送り（本日は公開しない）';

export async function cancelChoiceGroupAll(choiceGroupId: string): Promise<number> {
  const database = await getDb();
  if (!database || !choiceGroupId) return 0;
  const rows: any = await database.execute(sql`
    UPDATE scheduledPosts
    SET status = 'canceled', errorMessage = ${CHOICE_ALL_SKIPPED_REASON}
    WHERE choiceGroupId = ${choiceGroupId} AND status IN ('awaiting_approval','pending')`);
  return Number((rows as any)?.[0]?.affectedRows ?? 0);
}

/** まとめて見送った3案を元に戻す（押し間違いの「取り消す」） */
export async function restoreChoiceGroup(choiceGroupId: string): Promise<number> {
  const database = await getDb();
  if (!database || !choiceGroupId) return 0;
  const rows: any = await database.execute(sql`
    UPDATE scheduledPosts
    SET status = 'awaiting_approval', errorMessage = NULL
    WHERE choiceGroupId = ${choiceGroupId} AND status = 'canceled'
      AND errorMessage = ${CHOICE_ALL_SKIPPED_REASON}`);
  return Number((rows as any)?.[0]?.affectedRows ?? 0);
}

/**
 * 3案の印を外す（3案として成立しなかったとき）。
 * 印が残ったままだと自動公開の対象から外れ、誰にも選ばれないまま消えてしまう。
 */
/** 同じ枠の3案の本文（作った順）。2案目以降を前の案と違う話題にするために使う（2026-10-04） */
export async function getChoiceGroupContents(choiceGroupId: string): Promise<string[]> {
  const database = await getDb();
  if (!database || !choiceGroupId) return [];
  const rows: any = await database.execute(sql`
    SELECT postContent FROM scheduledPosts WHERE choiceGroupId = ${choiceGroupId} ORDER BY id`);
  return (((rows as any)?.[0] ?? []) as any[]).map((r) => String(r.postContent ?? '')).filter(Boolean);
}

export async function clearChoiceGroup(choiceGroupId: string): Promise<number> {
  const database = await getDb();
  if (!database || !choiceGroupId) return 0;
  const rows: any = await database.execute(sql`
    UPDATE scheduledPosts SET choiceGroupId = NULL WHERE choiceGroupId = ${choiceGroupId}`);
  return Number((rows as any)?.[0]?.affectedRows ?? 0);
}

/** 同じ枠の3案のうち、まだ選ばれていない（承認待ちの）件数 */
export async function countChoiceSiblingsAwaiting(choiceGroupId: string, excludePostId?: number): Promise<number> {
  const database = await getDb();
  if (!database || !choiceGroupId) return 0;
  const rows: any = await database.execute(sql`
    SELECT COUNT(*) AS n FROM scheduledPosts
    WHERE choiceGroupId = ${choiceGroupId} AND status = 'awaiting_approval'
      ${excludePostId ? sql`AND id <> ${excludePostId}` : sql``}`);
  return Number((rows as any)[0]?.[0]?.n ?? 0);
}

/** 運営の確認待ちの投稿（新規のお客様の最初の3本）。お名前つき */
export async function listAdminReviewPosts(): Promise<any[]> {
  const database = await getDb();
  if (!database) return [];
  const rows: any = await database.execute(sql`
    SELECT sp.id, sp.userId, sp.threadsAccountId, sp.angle, sp.status, sp.scheduledAt, sp.postContent, sp.createdAt,
           u.name AS userName, u.email AS userEmail, ta.threadsUsername
    FROM scheduledPosts sp
    LEFT JOIN users u ON u.id = sp.userId
    LEFT JOIN threadsAccounts ta ON ta.id = sp.threadsAccountId
    WHERE sp.adminReviewRequired = 1 AND sp.adminReviewAt IS NULL
      AND sp.status IN ('awaiting_approval','pending')
    ORDER BY sp.scheduledAt ASC LIMIT 50`);
  return ((rows as any)[0] ?? []) as any[];
}

/**
 * お客様が貼った「理想の投稿」を文体のお手本に足す（新しいものを優先し、最大8本）。
 * 連携時に本人の過去投稿が取れなかった方（投稿が無い新しいアカウント）向け。
 */
export async function appendStyleSamples(projectId: string, samples: string[]): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  const [pj]: any[] = await database.select({ styleSamples: projects.styleSamples }).from(projects).where(eq(projects.id, projectId)).limit(1);
  const existing = String(pj?.styleSamples || "").split(/\n---\n/).map((s) => s.trim()).filter(Boolean);
  const fresh = samples.map((s) => s.trim()).filter((s) => Array.from(s).length >= 20);
  const merged: string[] = [];
  for (const s of [...fresh, ...existing]) if (!merged.includes(s)) merged.push(s);
  const kept = merged.slice(0, 8);
  await database.update(projects).set({ styleSamples: kept.join("\n---\n") } as any).where(eq(projects.id, projectId));
  return kept.length;
}

export async function getLineUserIdsForUser(userId: number): Promise<string[]> {
  const links = await listLineLinks(userId);
  return links.map((l) => l.lineUserId);
}

/** LINE userId から連携を解除する（「解除」コマンド・ブロック時） */
export async function unlinkLineByLineUserId(lineUserId: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(userLineLinks).where(eq(userLineLinks.lineUserId, lineUserId));
}

/** アプリ側（設定画面）から特定のLINEだけ解除する */
export async function unlinkLineLink(userId: number, lineUserId: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(userLineLinks)
    .where(and(eq(userLineLinks.userId, userId), eq(userLineLinks.lineUserId, lineUserId)));
}

/** アプリ側（設定画面）からの全解除 */
export async function unlinkLineByUserId(userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(userLineLinks).where(eq(userLineLinks.userId, userId));
  await db.update(users)
    .set({ lineLinkCode: null, lineLinkCodeExpiresAt: null })
    .where(eq(users.id, userId));
}


/* ===================== イベント告知（shared/eventCountdown.ts） ===================== */

export async function createEvent(data: typeof events.$inferInsert) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(events).values(data);
  const rows = await db.select().from(events)
    .where(and(eq(events.userId, data.userId), eq(events.title, data.title)))
    .orderBy(desc(events.id)).limit(1);
  return rows[0];
}

export async function listEvents(userId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(events).where(eq(events.userId, userId)).orderBy(desc(events.eventDate));
}

export async function getEventById(userId: number, eventId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(events)
    .where(and(eq(events.id, eventId), eq(events.userId, userId))).limit(1);
  return rows[0];
}

/** イベントを中止し、未投稿の告知（pending/awaiting_approval）を取り消す。戻り値=取り消した投稿数 */
export async function cancelEvent(userId: number, eventId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  await db.update(events).set({ status: "canceled" })
    .where(and(eq(events.id, eventId), eq(events.userId, userId)));
  const result: any = await db.update(scheduledPosts)
    .set({ status: "canceled" })
    .where(and(
      eq(scheduledPosts.eventId, eventId),
      eq(scheduledPosts.userId, userId),
      inArray(scheduledPosts.status, ["pending", "awaiting_approval"]),
    ));
  return Number(result?.[0]?.affectedRows ?? 0);
}

/** イベントに紐づく告知投稿の状況（画面表示用） */
export async function listEventPosts(userId: number, eventId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select({
    id: scheduledPosts.id,
    scheduledAt: scheduledPosts.scheduledAt,
    status: scheduledPosts.status,
    postContent: scheduledPosts.postContent,
  })
    .from(scheduledPosts)
    .where(and(eq(scheduledPosts.eventId, eventId), eq(scheduledPosts.userId, userId)))
    .orderBy(scheduledPosts.scheduledAt);
}

// ── LINEトーク内チャット操作の途中状態 ─────────────────────────
/**
 * 「はじめの設定」の途中経過の控えを置く場所。
 * この表は1LINEユーザー1件しか持てないため、別の操作（NGワード登録など）を
 * されると設定の回答がそのまま消えていた。消える前にここへ写しておく。
 */
export function counselingBackupKey(lineUserId: string): string {
  return `${lineUserId}#counseling`;
}

/** 次に届くテキストの意味を保存する（書き直しの指示待ち等）。1LINEユーザー1件。 */
export async function setLineChatState(lineUserId: string, state: string, payload?: string): Promise<void> {
  const database = await getDb();
  if (!database) return;
  // ★設定の途中で別の操作をされたとき、回答を消さずに控えへ写す。
  //   （10問答えたあとに「NGワードを追加」を押しただけで、全部消えていた）
  if (state !== "counseling" && !lineUserId.includes("#")) {
    try {
      const cur = await getLineChatStateIgnoringTtl(lineUserId);
      if (cur?.state === "counseling" && cur.payload) {
        await setLineChatState(counselingBackupKey(lineUserId), "counseling", cur.payload);
      }
    } catch (e) {
      console.error("[LineChat] 設定の途中経過の控えに失敗:", e);
    }
  }
  await database.execute(sql.raw(
    `INSERT INTO \`lineChatStates\` (\`lineUserId\`, \`state\`, \`payload\`) VALUES (${escapeSql(lineUserId)}, ${escapeSql(state)}, ${payload === undefined ? 'NULL' : escapeSql(payload)})
     ON DUPLICATE KEY UPDATE \`state\` = VALUES(\`state\`), \`payload\` = VALUES(\`payload\`)`
  ));
}

/**
 * 保存済みの状態を取り出す。
 * 有効期限は用途で変える: はじめの設定(counseling)は回答に10〜15分かかるので長め、
 * それ以外（書き直しの指示待ち等）は取り違えを防ぐため短くする。
 */
export async function getLineChatState(lineUserId: string): Promise<{ state: string; payload: string | null } | null> {
  const database = await getDb();
  if (!database) return null;
  const rows: any = await database.execute(sql.raw(
    `SELECT \`state\`, \`payload\`, TIMESTAMPDIFF(MINUTE, \`updatedAt\`, NOW()) AS ageMin
     FROM \`lineChatStates\` WHERE \`lineUserId\` = ${escapeSql(lineUserId)} LIMIT 1`
  ));
  const r = rows?.[0]?.[0];
  if (!r) return null;
  const ttl = r.state === "counseling" ? 180 : 15;
  if (Number(r.ageMin) > ttl) return null;
  return { state: r.state, payload: r.payload ?? null };
}

/**
 * 有効期限を無視して、保存されている状態をそのまま取り出す。
 *
 * ★「はじめの設定」の途中でお客様が施術に入り、数時間後に戻ってくることがある。
 *   そのとき getLineChatState は null を返すため、続きの回答が「ご質問」として
 *   扱われ、せっかくの回答が失われていた（2026-09-02に実際に発生）。
 *   続きから再開できるように、期限切れでも中身を読めるようにする。
 */
export async function getLineChatStateIgnoringTtl(
  lineUserId: string,
): Promise<{ state: string; payload: string | null; ageMin: number } | null> {
  const database = await getDb();
  if (!database) return null;
  const rows: any = await database.execute(sql.raw(
    `SELECT \`state\`, \`payload\`, TIMESTAMPDIFF(MINUTE, \`updatedAt\`, NOW()) AS ageMin
     FROM \`lineChatStates\` WHERE \`lineUserId\` = ${escapeSql(lineUserId)} LIMIT 1`
  ));
  const r = rows?.[0]?.[0];
  if (!r) return null;
  return { state: r.state, payload: r.payload ?? null, ageMin: Number(r.ageMin) };
}

/** 中身は変えずに、最終更新だけを今にする（続きから再開したときに期限を延ばす） */
export async function touchLineChatState(lineUserId: string): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.execute(sql.raw(
    `UPDATE \`lineChatStates\` SET \`updatedAt\` = NOW() WHERE \`lineUserId\` = ${escapeSql(lineUserId)}`
  ));
}

/** 状態を消す（1ステップ終わったら必ず呼ぶ） */
export async function clearLineChatState(lineUserId: string): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.execute(sql.raw(`DELETE FROM \`lineChatStates\` WHERE \`lineUserId\` = ${escapeSql(lineUserId)}`));
}

/** SQL文字列リテラルのエスケープ（このファイル内の生SQL用） */
function escapeSql(v: string): string {
  return `'${String(v).replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
}


/** 直近 days 日で公開に失敗した投稿の件数（社内報告で「投稿が止まっている方」を拾う） */
export async function countFailedPostsSince(userId: number, days: number): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  const rows: any = await database.execute(sql.raw(
    `SELECT COUNT(*) AS c FROM \`scheduledPosts\`
      WHERE \`userId\` = ${Number(userId)} AND \`status\` = 'failed'
        AND \`scheduledAt\` >= DATE_SUB(NOW(), INTERVAL ${Number(days)} DAY)`
  ));
  return Number(rows?.[0]?.[0]?.c ?? 0);
}

/** 直近 days 日にThreadsへ公開できた投稿の件数（朝の報告で「投稿は出ているか」を見る） */
export async function countPostedPostsSince(userId: number, days: number): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  const rows: any = await database.execute(sql.raw(
    `SELECT COUNT(*) AS c FROM \`scheduledPosts\` WHERE \`userId\` = ${Number(userId)} AND \`status\` = 'posted'
       AND \`postedAt\` >= DATE_SUB(NOW(), INTERVAL ${Number(days)} DAY)`
  ));
  return Number(rows?.[0]?.[0]?.c ?? 0);
}

/**
 * そのLINEから最後にボタン・文章が届いた時刻を記録する（1時間に1回だけ更新。2026-09-25）。
 * 動いていないお客様のフォローで「最後にLINEを操作した日」を事実として出すため。
 */
export async function touchLineActivity(lineUserId: string): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.execute(sql`UPDATE userLineLinks SET lastActiveAt = CURRENT_TIMESTAMP
    WHERE lineUserId = ${lineUserId} AND (lastActiveAt IS NULL OR lastActiveAt < DATE_SUB(NOW(), INTERVAL 1 HOUR))`);
}

/** Threadsに公開できた投稿の件数（0なら、まだ1件もThreadsに出ていない） */
export async function countPostedPosts(userId: number): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  const rows: any = await database.execute(sql.raw(
    `SELECT COUNT(*) AS c FROM \`scheduledPosts\` WHERE \`userId\` = ${Number(userId)} AND \`status\` = 'posted'`
  ));
  return Number(rows?.[0]?.[0]?.c ?? 0);
}

// ── 固定投稿のピン留め確認 ───────────────────────────────────
/** 「Threadsでピン留めしました」を記録する */
export async function confirmPinnedPost(userId: number): Promise<void> {
  const database = await getDb();
  if (!database) return;
  const { users } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await database.update(users).set({ pinnedPostConfirmedAt: new Date() } as any).where(eq(users.id, userId));
}

/** ピン留め済みとして申告されているか */
export async function isPinnedPostConfirmed(userId: number): Promise<boolean> {
  const database = await getDb();
  if (!database) return false;
  const { users } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const rows = await database.select({ v: users.pinnedPostConfirmedAt }).from(users).where(eq(users.id, userId)).limit(1);
  return Boolean(rows?.[0]?.v);
}

/**
 * このアカウントで「公開を承認ずみ・公開待ち」の固定投稿の予定時刻（無ければ null）。
 * 2026-09-28 川邊様 acc35：承認した固定投稿が1時間後の予定だったため、出ないと思って
 * もう1件作って公開し、2件とも出た。作る前にこれを見て、予定をお伝えする。
 */
export async function getQueuedPinnedPostAt(userId: number, accountId: number): Promise<Date | null> {
  const database = await getDb();
  if (!database) return null;
  const rows: any = await database.execute(sql.raw(
    `SELECT MIN(\`scheduledAt\`) AS at FROM \`scheduledPosts\`
     WHERE \`userId\` = ${Number(userId)} AND \`threadsAccountId\` = ${Number(accountId)}
       AND \`angle\` = 'pinned' AND \`status\` = 'pending' AND \`approvedAt\` IS NOT NULL`
  ));
  const v = rows?.[0]?.[0]?.at;
  return v ? new Date(v) : null;
}

// ── 固定投稿の進み具合（アカウント単位） ─────────────────────
/**
 * このアカウントの固定投稿が「作られた」「Threadsに出た」か。
 * ★複数アカウント運用では、固定投稿はアカウント（＝お店）ごとに必要。
 *   ユーザー単位で数えると、片方に作っただけでもう片方も完了扱いになり、
 *   2つ目のアカウントの抜けが見えなくなる（2026-09-03）。
 * 作成の判定は、LINEで作った下書き（scheduledPosts.angle='pinned'）と
 * アプリで作った生成履歴（aiGenerationHistory.postType='pinned'・お店の情報単位）の両方を見る。
 */
export async function getAccountPinnedProgress(
  userId: number,
  accountId: number,
  projectId?: string | null,
): Promise<{ created: boolean; posted: boolean }> {
  const database = await getDb();
  if (!database) return { created: false, posted: false };
  const rows: any = await database.execute(sql.raw(
    `SELECT
       SUM(CASE WHEN \`angle\` = 'pinned' THEN 1 ELSE 0 END) AS created,
       SUM(CASE WHEN \`angle\` = 'pinned' AND \`status\` = 'posted' THEN 1 ELSE 0 END) AS posted
     FROM \`scheduledPosts\`
     WHERE \`userId\` = ${Number(userId)} AND \`threadsAccountId\` = ${Number(accountId)}`
  ));
  const r = rows?.[0]?.[0] ?? {};
  let created = Number(r.created ?? 0) > 0;
  let posted = Number(r.posted ?? 0) > 0;
  if (!created && projectId) {
    created = await hasGeneratedPinnedPost(userId, projectId).catch(() => false);
    // アプリ経由で公開した固定投稿は angle を持たないので、そのお店の公開済み投稿があれば公開済みとみなす
    if (created && !posted) {
      const pr: any = await database.execute(sql.raw(
        `SELECT COUNT(*) AS c FROM \`scheduledPosts\`
         WHERE \`userId\` = ${Number(userId)} AND \`threadsAccountId\` = ${Number(accountId)} AND \`status\` = 'posted'`
      ));
      posted = Number(pr?.[0]?.[0]?.c ?? 0) > 0;
    }
  }
  return { created, posted };
}

/** このアカウントの固定投稿を「ピン留めしました」と記録する */
export async function confirmPinnedPostForAccount(accountId: number): Promise<void> {
  const database = await getDb();
  if (!database) return;
  const { threadsAccounts } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await database.update(threadsAccounts).set({ pinnedPostConfirmedAt: new Date() } as any).where(eq(threadsAccounts.id, accountId));
}

/** このアカウントでピン留め済みと申告されているか */
export async function isPinnedPostConfirmedForAccount(accountId: number): Promise<boolean> {
  const database = await getDb();
  if (!database) return false;
  const { threadsAccounts } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const rows = await database.select({ v: threadsAccounts.pinnedPostConfirmedAt }).from(threadsAccounts).where(eq(threadsAccounts.id, accountId)).limit(1);
  return Boolean(rows?.[0]?.v);
}

// ── 公式LINEに先に友だち追加した方 ─────────────────────────────
/** 友だち追加を記録する（すでにあれば何もしない） */
export async function recordLineFollow(lineUserId: string): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.execute(sql.raw(
    `INSERT INTO \`lineFollowers\` (\`lineUserId\`) VALUES (${escapeSql(lineUserId)})
     ON DUPLICATE KEY UPDATE \`lineUserId\` = \`lineUserId\``
  ));
}

/** ブロックされたら記録を消す（送っても届かないため） */
export async function removeLineFollower(lineUserId: string): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.execute(sql.raw(`DELETE FROM \`lineFollowers\` WHERE \`lineUserId\` = ${escapeSql(lineUserId)}`));
}

/** 連携できたことを記録する（以後はご案内の対象外） */
export async function markLineFollowerLinked(lineUserId: string): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.execute(sql.raw(
    `UPDATE \`lineFollowers\` SET \`linkedAt\` = NOW() WHERE \`lineUserId\` = ${escapeSql(lineUserId)}`
  ));
}

/** 「もう不要」と言われたら送らない */
export async function setLineFollowerOptOut(lineUserId: string, optOut: boolean): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.execute(sql.raw(
    `UPDATE \`lineFollowers\` SET \`optOut\` = ${optOut ? 1 : 0} WHERE \`lineUserId\` = ${escapeSql(lineUserId)}`
  ));
}

/** 友だち追加だけで、まだ連携していない方（ご案内の対象） */
export async function listUnlinkedLineFollowers(): Promise<Array<{
  lineUserId: string; followedAt: Date; stage: number; lastSentAt: Date | null;
}>> {
  const database = await getDb();
  if (!database) return [];
  const rows: any = await database.execute(sql.raw(
    `SELECT f.\`lineUserId\` AS lineUserId, f.\`followedAt\` AS followedAt,
            f.\`nudgeStage\` AS stage, f.\`nudgeLastSentAt\` AS lastSentAt
     FROM \`lineFollowers\` f
     LEFT JOIN \`userLineLinks\` l ON l.\`lineUserId\` = f.\`lineUserId\`
     WHERE f.\`linkedAt\` IS NULL AND l.\`id\` IS NULL
       AND f.\`optOut\` = 0 AND f.\`nudgeStage\` < 2`
  ));
  return (rows?.[0] ?? []).map((r: any) => ({
    lineUserId: String(r.lineUserId),
    followedAt: new Date(r.followedAt),
    stage: Number(r.stage ?? 0),
    lastSentAt: r.lastSentAt ? new Date(r.lastSentAt) : null,
  }));
}

/** ご案内を送ったことを記録する */
export async function recordLineFollowerNudge(lineUserId: string, stage: number): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.execute(sql.raw(
    `UPDATE \`lineFollowers\` SET \`nudgeStage\` = ${Number(stage)}, \`nudgeLastSentAt\` = NOW()
     WHERE \`lineUserId\` = ${escapeSql(lineUserId)}`
  ));
}

// ── ご案内メール（登録したまま止まっている方へ）────────────────────
/** ご案内メールの配信停止／再開 */
export async function setEmailOptOut(userId: number, optOut: boolean): Promise<void> {
  const database = await getDb();
  if (!database) return;
  const { users } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await database.update(users).set({ emailOptOut: optOut ? 1 : 0 } as any).where(eq(users.id, userId));
}

/**
 * ご案内メールの対象者。
 * ・配信停止していない
 * ・メールアドレスがある
 * ・LINE未連携（LINE連携済みの方には、トークでお伝えするのでメールは送らない）
 * ・まだ2通送りきっていない
 */
export async function listUsersForOnboardingEmail(): Promise<Array<{
  userId: number; email: string; name: string | null;
  stage: number; createdAt: Date; lastSentAt: Date | null;
}>> {
  const database = await getDb();
  if (!database) return [];
  const rows: any = await database.execute(sql.raw(
    `SELECT u.\`id\` AS userId, u.\`email\` AS email, u.\`name\` AS name,
            u.\`onboardingEmailStage\` AS stage, u.\`createdAt\` AS createdAt,
            u.\`onboardingEmailLastSentAt\` AS lastSentAt
     FROM \`users\` u
     LEFT JOIN \`userLineLinks\` l ON l.\`userId\` = u.\`id\`
     WHERE u.\`emailOptOut\` = 0
       AND u.\`nextActionNotifyEnabled\` = 1
       AND u.\`email\` IS NOT NULL AND u.\`email\` <> ''
       AND l.\`id\` IS NULL
       AND u.\`onboardingEmailStage\` < 2`
  ));
  return (rows?.[0] ?? []).map((r: any) => ({
    userId: Number(r.userId),
    email: String(r.email),
    name: r.name ?? null,
    stage: Number(r.stage ?? 0),
    createdAt: new Date(r.createdAt),
    lastSentAt: r.lastSentAt ? new Date(r.lastSentAt) : null,
  }));
}

/** ご案内メールを送ったことを記録する */
export async function recordOnboardingEmailSent(userId: number, stage: number): Promise<void> {
  const database = await getDb();
  if (!database) return;
  const { users } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await database.update(users)
    .set({ onboardingEmailStage: stage, onboardingEmailLastSentAt: new Date() } as any)
    .where(eq(users.id, userId));
}

// ── 「次にやること」のご案内 ───────────────────────────────
/** ご自身で承認して公開した投稿の件数（0なら、まだ承認の流れを体験していない） */
export async function countApprovedPosts(userId: number): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  const rows: any = await database.execute(sql.raw(
    `SELECT COUNT(*) AS c FROM \`scheduledPosts\` WHERE \`userId\` = ${Number(userId)} AND \`status\` = 'posted'`
  ));
  return Number(rows?.[0]?.[0]?.c ?? 0);
}

/** 「次にやること」の案内を送ってよいユーザー（LINE連携済み・案内をONにしている）*/
export async function listUsersForNextActionNotify(): Promise<Array<{ userId: number; lineUserId: string; lastKey: string | null; lastSentAt: Date | null }>> {
  const database = await getDb();
  if (!database) return [];
  // ★1アカウントに複数のLINEが紐づく（オーナー＋スタッフ）ことがある。
  //   設定のご案内はオーナーにだけ届けたいので、最初に連携した1件を選ぶ。
  const rows: any = await database.execute(sql.raw(
    `SELECT u.\`id\` AS userId, l.\`lineUserId\` AS lineUserId,
            u.\`nextActionLastKey\` AS lastKey, u.\`nextActionLastSentAt\` AS lastSentAt,
            u.\`lastAnnouncementKey\` AS lastAnnouncementKey
     FROM \`users\` u
     JOIN \`userLineLinks\` l ON l.\`id\` = (
       SELECT MIN(l2.\`id\`) FROM \`userLineLinks\` l2 WHERE l2.\`userId\` = u.\`id\`
     )
     WHERE u.\`nextActionNotifyEnabled\` = 1`
  ));
  return (rows?.[0] ?? []).map((r: any) => ({
    userId: Number(r.userId),
    lineUserId: String(r.lineUserId),
    lastKey: r.lastKey ?? null,
    lastSentAt: r.lastSentAt ? new Date(r.lastSentAt) : null,
    lastAnnouncementKey: r.lastAnnouncementKey ?? null,
  }));
}

/** その日のお知らせを送ったことを記録する（1人1回。shared/announcements.ts の key） */
export async function recordAnnouncementSent(userId: number, key: string): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.update(users).set({ lastAnnouncementKey: key } as any).where(eq(users.id, userId));
}

/** 送った案内を記録する（同じものを毎日送らないため）*/
export async function recordNextActionSent(userId: number, key: string): Promise<void> {
  const database = await getDb();
  if (!database) return;
  const { users } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await database.update(users)
    .set({ nextActionLastKey: key, nextActionLastSentAt: new Date() } as any)
    .where(eq(users.id, userId));
}

/** 「次にやること」の案内を止める／再開する */
export async function setNextActionNotifyEnabled(userId: number, enabled: boolean): Promise<void> {
  const database = await getDb();
  if (!database) return;
  const { users } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await database.update(users)
    .set({ nextActionNotifyEnabled: enabled ? 1 : 0 } as any)
    .where(eq(users.id, userId));
}

/** いま案内がONかどうか */
export async function isNextActionNotifyEnabled(userId: number): Promise<boolean> {
  const database = await getDb();
  if (!database) return false;
  const { users } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const rows = await database.select({ v: users.nextActionNotifyEnabled }).from(users).where(eq(users.id, userId)).limit(1);
  return Number(rows?.[0]?.v ?? 1) === 1;
}

/**
 * 公式LINEの通知の受け取りを切り替える（2026-11-04・server/settingRequestFlow.ts）。
 *   昨日の投稿結果（dailyResultNotifyEnabled）・次にやること（nextActionNotifyEnabled）・交流の案内（engagementCoachEnabled）
 */
export async function setUserNoticeFlag(
  userId: number,
  column: "dailyResultNotifyEnabled" | "nextActionNotifyEnabled" | "engagementCoachEnabled",
  on: boolean,
): Promise<void> {
  const database = await getDb();
  if (!database) return;
  const set: Record<string, number> = { [column]: on ? 1 : 0 };
  // 交流の案内は、戻したときに「やったが続けて無い回数」も0にする（engagementCoachJob の ec=on と同じ）
  if (column === "engagementCoachEnabled" && on) set.engagementCoachMiss = 0;
  await database.update(users).set(set as any).where(eq(users.id, userId));
}

/** 週1回の読み物を止めているか（newsletterOptOuts に行があるか） */
export async function getNewsletterOptOut(userId: number): Promise<{ optedOut: boolean; note: string | null }> {
  const database = await getDb();
  if (!database) return { optedOut: false, note: null };
  const rows: any = await database.execute(sql`SELECT note FROM newsletterOptOuts WHERE userId = ${userId} LIMIT 1`).catch(() => [[]]);
  const r = (rows?.[0] ?? [])[0];
  return r ? { optedOut: true, note: r.note ?? null } : { optedOut: false, note: null };
}

/** 公式LINEでお客様ご本人が止めた読み物の印（戻すときに、この印の行だけを消す） */
export const NEWSLETTER_SELF_OPTOUT_NOTE = "ご本人がLINEで停止";

/**
 * 読み物を止める／戻す。止める＝行を足す（すでにあれば何もしない）。
 * 戻す＝ご本人がLINEで止めた行（NEWSLETTER_SELF_OPTOUT_NOTE）だけを消す。担当者が入れた行は消さない（blocked=true）。
 */
export async function setNewsletterOptOut(userId: number, optOut: boolean): Promise<{ changed: boolean; blocked: boolean }> {
  const database = await getDb();
  if (!database) return { changed: false, blocked: false };
  const cur = await getNewsletterOptOut(userId);
  if (optOut) {
    if (cur.optedOut) return { changed: false, blocked: false };
    await database.execute(sql`INSERT IGNORE INTO newsletterOptOuts (userId, note) VALUES (${userId}, ${NEWSLETTER_SELF_OPTOUT_NOTE})`);
    return { changed: true, blocked: false };
  }
  if (!cur.optedOut) return { changed: false, blocked: false };
  if (cur.note !== NEWSLETTER_SELF_OPTOUT_NOTE) return { changed: false, blocked: true };
  await database.execute(sql`DELETE FROM newsletterOptOuts WHERE userId = ${userId} AND note = ${NEWSLETTER_SELF_OPTOUT_NOTE}`);
  return { changed: true, blocked: false };
}

/**
 * 時刻を動かせる予約（ご本人の投稿・確認待ち／予約中・返信と固定投稿の下書きと3案は除く）。
 * from〜to の予定のものを、早い順に（2026-11-04 公式LINEの「15時の予約を12時に」）。
 */
export async function listMovablePosts(userId: number, from: Date, to: Date): Promise<ScheduledPost[]> {
  const database = await getDb();
  if (!database) return [];
  return await database.select().from(scheduledPosts).where(and(
    eq(scheduledPosts.userId, userId),
    sql`${scheduledPosts.status} IN ('pending','awaiting_approval')`,
    sql`${scheduledPosts.replyToThreadsId} IS NULL`,
    sql`(${scheduledPosts.angle} IS NULL OR ${scheduledPosts.angle} <> 'pinned')`,
    sql`${scheduledPosts.choiceGroupId} IS NULL`,
    gte(scheduledPosts.scheduledAt, from),
    lte(scheduledPosts.scheduledAt, to),
  )).orderBy(scheduledPosts.scheduledAt).limit(60);
}

// ── お客様からのご質問（自動応答・担当者対応・よくある質問への反映）─────────
/** ご質問を1件記録する。戻り値は採番されたID。 */
export async function createSupportQuestion(q: {
  userId?: number | null;
  lineUserId?: string | null;
  source: string;
  question: string;
  aiAnswer?: string | null;
  aiConfident?: number;
  needsHuman?: number;
  category?: string | null;
}): Promise<number | undefined> {
  const database = await getDb();
  if (!database) return undefined;
  const { supportQuestions } = await import("../drizzle/schema");
  const res: any = await database.insert(supportQuestions).values({
    userId: q.userId ?? null,
    lineUserId: q.lineUserId ?? null,
    source: q.source,
    question: q.question,
    aiAnswer: q.aiAnswer ?? null,
    aiConfident: q.aiConfident ?? 0,
    needsHuman: q.needsHuman ?? 0,
    category: q.category ?? null,
  } as any);
  return res?.[0]?.insertId ?? res?.insertId;
}

/** 「担当者に聞く」を選ばれたことを記録する。 */
export async function markSupportQuestionNeedsHuman(id: number): Promise<void> {
  const database = await getDb();
  if (!database) return;
  const { supportQuestions } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await database.update(supportQuestions).set({ needsHuman: 1 } as any).where(eq(supportQuestions.id, id));
}

/** ご質問の一覧（新着順）。needsHumanOnly で「担当者対応が必要なもの」に絞る。 */
export async function listSupportQuestions(opts?: { needsHumanOnly?: boolean; limit?: number }): Promise<any[]> {
  const database = await getDb();
  if (!database) return [];
  const { supportQuestions, users } = await import("../drizzle/schema");
  const { desc, eq } = await import("drizzle-orm");
  const limit = Math.min(Math.max(opts?.limit ?? 200, 1), 500);
  // ★どなたからのご質問かが分かるように、お名前とメールを一緒に取る。
  //   userId が無いご質問（連携前など）もあるので、必ず leftJoin にする。
  const base = database
    .select({
      id: supportQuestions.id,
      userId: supportQuestions.userId,
      lineUserId: supportQuestions.lineUserId,
      source: supportQuestions.source,
      question: supportQuestions.question,
      aiAnswer: supportQuestions.aiAnswer,
      aiConfident: supportQuestions.aiConfident,
      needsHuman: supportQuestions.needsHuman,
      category: supportQuestions.category,
      staffReply: supportQuestions.staffReply,
      repliedAt: supportQuestions.repliedAt,
      handledAt: supportQuestions.handledAt,
      handledBy: supportQuestions.handledBy,
      faqPublished: supportQuestions.faqPublished,
      faqQuestion: supportQuestions.faqQuestion,
      faqAnswer: supportQuestions.faqAnswer,
      faqPublishedAt: supportQuestions.faqPublishedAt,
      createdAt: supportQuestions.createdAt,
      updatedAt: supportQuestions.updatedAt,
      userName: users.name,
      userEmail: users.email,
    })
    .from(supportQuestions)
    .leftJoin(users, eq(users.id, supportQuestions.userId));
  const q = opts?.needsHumanOnly
    ? base.where(eq(supportQuestions.needsHuman, 1))
    : base;
  return await q.orderBy(desc(supportQuestions.createdAt)).limit(limit);
}

/**
 * この方の直近のご質問（担当者とのやりとり）を新しい順に。Zoomの日程のお返事を見分けるのに使う（2026-09-28）。
 */
export async function getRecentSupportQuestionsByUser(userId: number, hours = 96, limit = 5): Promise<any[]> {
  const database = await getDb();
  if (!database) return [];
  const { supportQuestions } = await import("../drizzle/schema");
  const { and, eq, gte, desc } = await import("drizzle-orm");
  const since = new Date(Date.now() - hours * 3600 * 1000);
  return await database.select().from(supportQuestions)
    .where(and(eq(supportQuestions.userId, userId), gte(supportQuestions.createdAt, since)))
    .orderBy(desc(supportQuestions.createdAt)).limit(limit);
}

/** ご質問を1件取り出す。 */
export async function getSupportQuestionById(id: number): Promise<any | null> {
  const database = await getDb();
  if (!database) return null;
  const { supportQuestions } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const rows = await database.select().from(supportQuestions).where(eq(supportQuestions.id, id)).limit(1);
  return rows?.[0] ?? null;
}

/** ご質問の内容を更新する（担当者の返信・よくある質問への掲載）。 */
export async function updateSupportQuestion(id: number, patch: Record<string, any>): Promise<void> {
  const database = await getDb();
  if (!database) return;
  const { supportQuestions } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await database.update(supportQuestions).set(patch as any).where(eq(supportQuestions.id, id));
}

/** よくある質問に掲載中のQ&A（公開ページ用）。 */
export async function listPublishedFaqQuestions(): Promise<any[]> {
  const database = await getDb();
  if (!database) return [];
  const { supportQuestions } = await import("../drizzle/schema");
  const { desc, eq } = await import("drizzle-orm");
  return await database
    .select()
    .from(supportQuestions)
    .where(eq(supportQuestions.faqPublished, 1))
    .orderBy(desc(supportQuestions.faqPublishedAt))
    .limit(100);
}

/** 連携済みのLINEユーザーIDを全件返す（リッチメニューの一括是正用） */
export async function listAllLinkedLineUserIds(): Promise<string[]> {
  const database = await getDb();
  if (!database) return [];
  const rows: any = await database.execute(sql.raw("SELECT `lineUserId` FROM `userLineLinks`"));
  return (rows?.[0] ?? []).map((r: any) => r.lineUserId).filter(Boolean);
}

/**
 * 規約同意の記録（登録時に1回）。
 * 「誰が・いつ・どの版に・どの端末から同意したか」を残し、後日の確認に備える。
 */
export async function recordTermsAgreement(
  userId: number,
  info: { version: string; ip?: string; userAgent?: string },
): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.update(users)
    .set({
      termsAgreedAt: new Date(),
      termsVersion: info.version,
      termsAgreedIp: info.ip || null,
      termsAgreedUa: info.userAgent || null,
    } as any)
    .where(eq(users.id, userId));
}

/** 「自動（確認なし）にしませんか」の対象（LINE連携・案内ON・公開前の確認ON・自動投稿ON） */
export async function listUsersForAutoModeNudge(): Promise<Array<{ userId: number; lineUserId: string; nudgeCount: number; lastNudgeAt: Date | null }>> {
  const database = await getDb();
  if (!database) return [];
  const rows: any = await database.execute(sql.raw(
    `SELECT u.\`id\` AS userId, l.\`lineUserId\` AS lineUserId, u.\`autoModeNudgeCount\` AS nudgeCount, u.\`autoModeNudgeAt\` AS lastNudgeAt
     FROM \`users\` u
     JOIN \`userLineLinks\` l ON l.\`id\` = (SELECT MIN(l2.\`id\`) FROM \`userLineLinks\` l2 WHERE l2.\`userId\` = u.\`id\`)
     WHERE u.\`nextActionNotifyEnabled\` = 1 AND u.\`autoPostEnabled\` = 1 AND u.\`autoPostRequireApproval\` = 1
       AND u.\`autoModeNudgeCount\` < 3`
  ));
  return (rows?.[0] ?? []).map((r: any) => ({
    userId: Number(r.userId), lineUserId: String(r.lineUserId),
    nudgeCount: Number(r.nudgeCount ?? 0), lastNudgeAt: r.lastNudgeAt ? new Date(r.lastNudgeAt) : null,
  }));
}

/** 承認の習慣（自動投稿だけ）：累計・最初の承認日・直近14日の承認／見送り／手直し */
export async function approvalStatsForUser(userId: number): Promise<{ approvedTotal: number; firstApprovedAt: Date | null; approvedRecent: number; declinedRecent: number; editedRecent: number }> {
  const database = await getDb();
  if (!database) return { approvedTotal: 0, firstApprovedAt: null, approvedRecent: 0, declinedRecent: 0, editedRecent: 0 };
  const uid = Number(userId);
  const rows: any = await database.execute(sql.raw(
    `SELECT
       SUM(\`status\` = 'posted') AS approvedTotal,
       MIN(CASE WHEN \`status\` = 'posted' THEN \`scheduledAt\` END) AS firstApprovedAt,
       SUM(\`status\` IN ('posted','pending') AND \`createdAt\` >= DATE_SUB(NOW(), INTERVAL 14 DAY)) AS approvedRecent,
       SUM(\`status\` = 'canceled' AND \`clientRating\` = 'bad' AND \`createdAt\` >= DATE_SUB(NOW(), INTERVAL 14 DAY)) AS declinedRecent,
       SUM(\`status\` IN ('posted','pending') AND \`editedByUserAt\` IS NOT NULL AND \`createdAt\` >= DATE_SUB(NOW(), INTERVAL 14 DAY)) AS editedRecent
     FROM \`scheduledPosts\` WHERE \`userId\` = ${uid} AND \`source\` = 'auto'`
  ));
  const r = rows?.[0]?.[0] ?? {};
  return {
    approvedTotal: Number(r.approvedTotal ?? 0),
    firstApprovedAt: r.firstApprovedAt ? new Date(r.firstApprovedAt) : null,
    approvedRecent: Number(r.approvedRecent ?? 0),
    declinedRecent: Number(r.declinedRecent ?? 0),
    editedRecent: Number(r.editedRecent ?? 0),
  };
}

/** お声がけを送った記録（count=3 で打ち止め。「このまま確認する」は 3 にする） */
export async function recordAutoModeNudge(userId: number, stop = false): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.execute(sql.raw(
    `UPDATE \`users\` SET \`autoModeNudgeAt\` = NOW(), \`autoModeNudgeCount\` = ${stop ? 3 : "`autoModeNudgeCount` + 1"} WHERE \`id\` = ${Number(userId)}`
  ));
}



// ==================== 案を確認しやすい時間（reviewHour・2026-09-24） ====================

/** お客様の「確認しやすい時間」を保存する（null＝未設定＝今までどおり朝6時） */
export async function setUserReviewHour(userId: number, hour: number | null): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.update(users).set({ reviewHour: hour } as any).where(eq(users.id, userId));
}

/** その時間を選んだお客様（夜の生成の対象を探す） */
export async function listUserIdsByReviewHour(hour: number): Promise<number[]> {
  const database = await getDb();
  if (!database) return [];
  const rows: any = await database.execute(sql`SELECT id FROM users WHERE reviewHour = ${hour}`);
  return (((rows as any)[0] ?? []) as any[]).map((r) => Number(r.id));
}

/** 前の晩に作った翌日分に「何日の分か」を付ける（afterId より後にそのアカウントで作った自動投稿） */
export async function markForDate(threadsAccountId: number, afterId: number, forDate: string): Promise<number> {
  const database = await getDb();
  if (!database) return 0;
  const r: any = await database.execute(sql`
    UPDATE scheduledPosts SET forDate = ${forDate}
    WHERE threadsAccountId = ${threadsAccountId} AND id > ${afterId} AND source = 'auto' AND forDate IS NULL`);
  return Number((r as any)?.[0]?.affectedRows ?? 0);
}


/**
 * 全アカウントの実測：切り口ごとの反応（いいね＋再投稿）の比（2026-10-02・shared/reactionBoost.ts）。
 * 直近45日・公開から24時間以上たった自動投稿。6時間だけ覚えておく（朝の生成で何十回も呼ばれるため）。
 */
let pooledReactionsCache: { at: number; value: import("../shared/reactionBoost").PooledReactions } | null = null;
export async function getPooledAngleReactions(): Promise<import("../shared/reactionBoost").PooledReactions> {
  if (pooledReactionsCache && Date.now() - pooledReactionsCache.at < 6 * 3600_000) return pooledReactionsCache.value;
  const database = await getDb();
  if (!database) return {};
  const res: any = await database.execute(sql`
    SELECT sp.threadsAccountId AS accountId, sp.angle AS angle, (pa.likes + pa.reposts) AS reactions
    FROM scheduledPosts sp
    JOIN postAnalytics pa ON pa.threadsPostId = sp.publishedThreadsPostId AND pa.userId = sp.userId
    WHERE sp.angle IS NOT NULL AND sp.threadsAccountId IS NOT NULL
      AND sp.postedAt >= DATE_SUB(NOW(), INTERVAL 45 DAY)
      AND sp.postedAt < DATE_SUB(NOW(), INTERVAL 24 HOUR)`);
  const rows: any[] = Array.isArray(res?.[0]) ? res[0] : (res ?? []);
  const { computePooledReactions } = await import("../shared/reactionBoost");
  const value = computePooledReactions(rows.map((r) => ({ accountId: Number(r.accountId), angle: r.angle ? String(r.angle) : null, reactions: Number(r.reactions) || 0 })));
  pooledReactionsCache = { at: Date.now(), value };
  return value;
}

/**
 * 全アカウントの実測：切り口ごとに「普段の何倍見られたか」（2026-10-25・shared/pooledViews.ts）。
 * 直近30日・公開から24時間以上たった自動投稿。6時間だけ覚えておく。
 */
let pooledViewsCache: { at: number; value: import("../shared/pooledViews").PooledViews } | null = null;
export async function getPooledAngleViews(): Promise<import("../shared/pooledViews").PooledViews> {
  if (pooledViewsCache && Date.now() - pooledViewsCache.at < 6 * 3600_000) return pooledViewsCache.value;
  const database = await getDb();
  if (!database) return {};
  const res: any = await database.execute(sql`
    SELECT sp.threadsAccountId AS accountId, COALESCE(sp.angle, sp.experimentKey) AS angle, pa.impressions AS impressions
    FROM scheduledPosts sp
    JOIN postAnalytics pa ON pa.threadsPostId = sp.publishedThreadsPostId
    WHERE sp.source = 'auto' AND sp.threadsAccountId IS NOT NULL
      AND sp.postedAt >= DATE_SUB(NOW(), INTERVAL 30 DAY)
      AND sp.postedAt < DATE_SUB(NOW(), INTERVAL 24 HOUR)`);
  const rows: any[] = Array.isArray(res?.[0]) ? res[0] : (res ?? []);
  const { computePooledViews } = await import("../shared/pooledViews");
  const value = computePooledViews(rows.map((r) => ({ accountId: Number(r.accountId), angle: r.angle ? String(r.angle) : null, impressions: Number(r.impressions) || 0 })));
  pooledViewsCache = { at: Date.now(), value };
  return value;
}

/** アカウントの連携日数と、直近30日の投稿数・反応（いいね＋再投稿）の合計（反応が取れていないかの判定用） */
export async function getAccountReactionStatus(threadsAccountId: number): Promise<import("../shared/reactionBoost").ReactionStatus | null> {
  const database = await getDb();
  if (!database) return null;
  const res: any = await database.execute(sql`
    SELECT DATEDIFF(NOW(), ta.createdAt) AS linkedDays,
      (SELECT COUNT(*) FROM postAnalytics pa WHERE pa.threadsAccountId = ta.id AND pa.postedAt >= DATE_SUB(NOW(), INTERVAL 30 DAY)) AS posts,
      (SELECT COALESCE(SUM(pa.likes + pa.reposts), 0) FROM postAnalytics pa WHERE pa.threadsAccountId = ta.id AND pa.postedAt >= DATE_SUB(NOW(), INTERVAL 30 DAY)) AS reactions
    FROM threadsAccounts ta WHERE ta.id = ${threadsAccountId} LIMIT 1`);
  const rows: any[] = Array.isArray(res?.[0]) ? res[0] : (res ?? []);
  const r = rows[0];
  if (!r) return null;
  return { linkedDays: Number(r.linkedDays) || 0, posts: Number(r.posts) || 0, reactions: Number(r.reactions) || 0 };
}

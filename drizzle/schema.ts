import { int, mysqlEnum, mysqlTable, text, timestamp, varchar, boolean, bigint, tinyint, uniqueIndex, index, date, mediumtext, customType } from "drizzle-orm/mysql-core";

const mediumblob = customType<{ data: Buffer }>({ dataType() { return "mediumblob"; } });

/**
 * Core user table backing auth flow.
 */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).unique(),
  name: text("name"),
  // 店舗名・屋号（セミナー情報配信・本人確認のために取得。任意・後から変更可）
  storeName: varchar("storeName", { length: 255 }),
  email: varchar("email", { length: 320 }).unique(),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  // Authentication provider: 'manus' (OAuth) or 'email' (email+password)
  authProvider: mysqlEnum("authProvider", ["manus", "email"]).default("manus").notNull(),
  // Password hash for email+password authentication (null for OAuth users)
  passwordHash: varchar("passwordHash", { length: 255 }),
  // Email verification status
  emailVerified: boolean("emailVerified").default(false).notNull(),
  // Email verification token
  emailVerificationToken: varchar("emailVerificationToken", { length: 64 }),
  // Stripe customer ID for payment integration
  stripeCustomerId: varchar("stripeCustomerId", { length: 255 }),
  // Onboarding tour completion status
  onboardingCompleted: boolean("onboardingCompleted").default(false).notNull(),
  // Setup wizard progress: 0=not started, 1=welcome, 2=threads, 3=project, 4=ai_generate, 5=completed
  setupStep: int("setupStep").default(0).notNull(),
  // Demo mode: true if user is in demo mode (no real Threads connection required)
  isDemoMode: boolean("isDemoMode").default(true).notNull(),
  // Auto-post settings
  autoPostEnabled: boolean("autoPostEnabled").default(true).notNull(),
  autoPostFrequency: mysqlEnum("autoPostFrequency", ["daily", "twice_daily", "three_daily"]).default("daily").notNull(),
  // 自動投稿を「公開前承認」にする（ON: awaiting_approval で作成し、ユーザー承認後に投稿）
  autoPostRequireApproval: boolean("autoPostRequireApproval").default(false).notNull(),
  // 承認ONのまま「見送りを押さなければ予定時刻に公開する」（忙しくて押せない方向け。2026-09-12）
  autoPublishIfNoResponse: boolean("autoPublishIfNoResponse").default(true).notNull(),
  // ★お客様が案を確認しやすい時間（JSTの時・0〜23。NULL＝未設定＝朝6時に作ってすぐお届け）。2026-09-24 三上様指示。
  //   昼までの時間 → 朝に作り、その時間より後に公開する。夕方以降 → 前の晩のその時間に翌日分を作ってお届けする
  //   （shared/reviewTime.ts）。公開前確認（autoPostRequireApproval）のお客様にだけ効く。
  reviewHour: tinyint("reviewHour"),
  // 投稿にトピックタグ（地域名・悩みワード）を自動でつける（発見性UP）
  autoTopicTag: boolean("autoTopicTag").default(true).notNull(),
  // 追い投稿：自動投稿の約6時間後に、自分の投稿へひとこと返信して再浮上させる
  autoFollowUpEnabled: boolean("autoFollowUpEnabled").default(false).notNull(),
  // 「Meta AIに聞く」返信（2026-09-05）。公開直後に自分の投稿へ「@meta.ai ＋質問」を1件返信し、
  // Meta AIの公開回答でスレッドに会話を作る。既定ON（2026-09-06〜。止めたい方はOFF）。
  metaAiAskEnabled: boolean("metaAiAskEnabled").default(true).notNull(),
  // コメント即応通知：最後に新着コメントを確認した時刻（通知の重複防止）
  lastCommentCheckAt: timestamp("lastCommentCheckAt"),
  // Last auto-post type index (for rotation)
  lastAutoPostTypeIndex: int("lastAutoPostTypeIndex").default(0).notNull(),
  lastAutoPurposeIndex: int("lastAutoPurposeIndex").default(0).notNull(),
  // 「Threadsでピン留めしました」というご本人の確認（APIでは確認できないため申告制）
  pinnedPostConfirmedAt: timestamp("pinnedPostConfirmedAt"),
  // 登録したまま止まっている方へのメール案内（2通で打ち止め）
  onboardingEmailStage: int("onboardingEmailStage").default(0).notNull(),
  onboardingEmailLastSentAt: timestamp("onboardingEmailLastSentAt"),
  // ご案内メールの配信停止（お手続き・お支払いに関するメールは対象外）
  emailOptOut: tinyint("emailOptOut").default(0).notNull(),
  // 「次にやること」の公式LINE通知。ご本人が「もう不要」と言えばOFFにできる。
  nextActionNotifyEnabled: tinyint("nextActionNotifyEnabled").default(1).notNull(),
  // 朝のまとめの「昨日の投稿結果」を受け取るか（0115）。0＝出さない（お知らせ・承認待ちの件数は届く）
  dailyResultNotifyEnabled: tinyint("dailyResultNotifyEnabled").default(1).notNull(),
  // 毎日5分の「交流」の案内（shared/engagementCoach.ts・0110）。受け取るか／最後に送った日時／「やった」が続けて無い回数／次の案内の番号
  engagementCoachEnabled: tinyint("engagementCoachEnabled").default(1).notNull(),
  engagementCoachLastAt: timestamp("engagementCoachLastAt"),
  engagementCoachMiss: int("engagementCoachMiss").default(0).notNull(),
  engagementCoachStep: int("engagementCoachStep").default(0).notNull(),
  // 8:30の案内と一緒に送る「その日のお知らせ」を1人1回にするための記録（shared/announcements.ts の key）
  lastAnnouncementKey: varchar("lastAnnouncementKey", { length: 64 }),
  // 直近に送った案内の種類と日時（同じ案内を毎日送らないため）
  nextActionLastKey: varchar("nextActionLastKey", { length: 40 }),
  nextActionLastSentAt: timestamp("nextActionLastSentAt"),
  // 「自動（確認なし）にしませんか」のお声がけ（shared/autoModeNudge.ts）。3回まで・21日おき。
  autoModeNudgeAt: timestamp("autoModeNudgeAt"),
  autoModeNudgeCount: int("autoModeNudgeCount").default(0).notNull(),
  // Referral code for referral program
  referralCode: varchar("referralCode", { length: 16 }).unique(),
  // User's credit balance (for referral rewards)
  credits: int("credits").default(0).notNull(),
  // Monitor program participant
  isMonitor: boolean("isMonitor").default(false).notNull(),
  // 適用中のキャンペーン種別（クーポンで出し分け）: 'seminar' | 'monitor' | null
  campaignTier: varchar("campaignTier", { length: 20 }),
  // ── BYOA（Bring Your Own App）: 利用者自身のMetaアプリでThreads連携する ──
  //   弊社アプリがMeta審査未承認でも、自分で作ったアプリなら自分のアカウントに
  //   対して審査なしで全権限が使える。両方セットされているときだけ有効。
  //   Secretは encryption.ts で暗号化して保存する（平文で持たない）。
  threadsAppId: varchar("threadsAppId", { length: 64 }),
  threadsAppSecretEnc: text("threadsAppSecretEnc"),
  // ── 代理店プラン: クライアントへ個別IDを発行する ──
  //   代理店が発行したクライアントアカウントには、この列に代理店のuserIdが入る。
  //   代理店本人は null。代理店が解約されると配下クライアントは「引き継ぎ猶予」に入る。
  parentAgencyUserId: int("parentAgencyUserId"),
  // 代理店解約でこのクライアントが「運営引き継ぎ待ち」になった日時。
  // null=通常状態。猶予日数は shared/takeover.ts の TAKEOVER_GRACE_DAYS。
  takeoverPendingAt: timestamp("takeoverPendingAt"),
  // 固定投稿ウィザード通知バナーを確認した日時。null=未確認（バナー表示）
  wizardNotificationSeenAt: timestamp("wizardNotificationSeenAt"),
  // ── LINE通知連携（段階1: 承認依頼・コメント通知を公式LINEで受け取る）──
  // 【旧】連携済みユーザーのLINE userId。複数LINE対応で userLineLinks テーブルへ移行済み。
  // この列はもう読まない（migration 0058 で移行・後方互換のため残置）。
  lineUserId: varchar("lineUserId", { length: 64 }),
  // ── 規約同意の記録（後日の紛争に備えて「誰が・いつ・どの版に」同意したかを残す）──
  // 同意なしには登録できないため、通常は登録時刻と同じ値が入る。
  termsAgreedAt: timestamp("termsAgreedAt"),
  termsVersion: varchar("termsVersion", { length: 20 }),
  termsAgreedIp: varchar("termsAgreedIp", { length: 64 }),
  termsAgreedUa: varchar("termsAgreedUa", { length: 255 }),
  // 連携用の6桁コード（設定画面で発行→LINEトークに送って照合。10分で失効）
  lineLinkCode: varchar("lineLinkCode", { length: 10 }),
  lineLinkCodeExpiresAt: timestamp("lineLinkCodeExpiresAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
  // 投稿の長さ（'short'=既定 / 'long'=300字程度）。shared/postLength.ts
  postLength: varchar("postLength", { length: 10 }).default("short").notNull(),
  // 実例ショーケース（/tour に匿名で掲載）の掲載拒否。
  // 既定 false＝掲載可。利用規約で同意を得たうえで、設定からいつでも止められる。
  showcaseOptOut: boolean("showcaseOptOut").default(false).notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/**
 * LINE連携（1アカウントに複数のLINEを紐づけられる）。
 * オーナーと店長など、複数人で同じアカウントの通知受け取り・LIFF自動ログインができる。
 * lineUserId はサービス全体で一意（1つのLINEは1アカウントにだけ属する）。
 */
export const userLineLinks = mysqlTable("userLineLinks", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  lineUserId: varchar("lineUserId", { length: 64 }).notNull().unique(),
  // LINEの表示名（連携時にプロフィールAPIから取得。設定画面の一覧表示用・取れなくても可）
  displayName: varchar("displayName", { length: 120 }),
  // ★そのLINEから最後にボタン・文章が届いた時刻（1時間に1回だけ更新。2026-09-25 動いていないお客様のフォロー用）
  lastActiveAt: timestamp("lastActiveAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("idx_userLineLinks_userId").on(table.userId),
]);

/**
 * Subscription plans configuration
 */
export const plans = mysqlTable("plans", {
  id: varchar("id", { length: 50 }).primaryKey(), // e.g., 'free', 'light', 'pro', 'business'
  name: varchar("name", { length: 100 }).notNull(),
  description: text("description"),
  priceMonthly: int("priceMonthly").notNull(), // Price in JPY
  stripePriceId: varchar("stripePriceId", { length: 255 }), // Stripe Price ID for paid plans
  // Feature limits
  maxProjects: int("maxProjects").notNull().default(3),
  maxThreadsAccounts: int("maxThreadsAccounts").notNull().default(0),
  maxScheduledPosts: int("maxScheduledPosts").notNull().default(0),
  maxAiGenerations: int("maxAiGenerations").notNull().default(0), // -1 for unlimited, 0 for none
  hasPrioritySupport: boolean("hasPrioritySupport").notNull().default(false),
  isActive: boolean("isActive").notNull().default(true),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Plan = typeof plans.$inferSelect;
export type InsertPlan = typeof plans.$inferInsert;

/**
 * User subscriptions - stores only essential Stripe identifiers
 */
export const subscriptions = mysqlTable("subscriptions", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  planId: varchar("planId", { length: 50 }).notNull().references(() => plans.id),
  stripeSubscriptionId: varchar("stripeSubscriptionId", { length: 255 }),
  univapaySubscriptionId: varchar("univapaySubscriptionId", { length: 255 }),
  // Cache subscription status for performance (updated via webhook)
  status: mysqlEnum("status", ["trialing", "active", "canceled", "past_due", "unpaid", "incomplete"]).default("trialing").notNull(),
  // Trial period
  trialEndsAt: timestamp("trialEndsAt"),
  // Current billing period end (cached for quick access checks)
  currentPeriodEnd: timestamp("currentPeriodEnd"),
  cancelAtPeriodEnd: boolean("cancelAtPeriodEnd").notNull().default(false),
  // キャンペーンプランの実課金回数。規定回数(campaignCharges)に達したらアプリ側で
  // 自動解約する（Univapay側が自動停止しない場合の過剰課金防止）。
  campaignChargeCount: int("campaignChargeCount").notNull().default(0),
  /**
   * 次回の請求から切り替える予定のプラン（2026-09-22）。
   * ★プラン変更は「金額も機能も次回の請求から」。押した時点では planId を変えず、
   *   UnivaPayの次回課金額だけ変え、ここに予定を控える。次の課金が通ったときに
   *   planId へ移す。下げる変更で、払った期間のうちに機能だけ減るのを防ぐ。
   */
  // プランを変えた日時（0111）。月の投稿の上限は、月の初めとこの日時の遅い方から数える（月の途中で下げても止まらないように）
  planChangedAt: timestamp("planChangedAt"),
  pendingPlanId: varchar("pendingPlanId", { length: 50 }),
  /** 切り替わる予定日（UnivaPayの次回課金日）。ご案内に出す */
  pendingPlanEffectiveAt: timestamp("pendingPlanEffectiveAt"),
  // 最後に処理した課金イベントID。Webhook再送時の二重カウントを防ぐ（冪等性）。
  lastChargeEventId: varchar("lastChargeEventId", { length: 255 }),
  // ── 決済失敗フォローアップ（dunning）─────────────────────────────
  // カード決済に連続で失敗した回数。成功課金で0にリセット。メールの
  // トーン段階付け・自動停止の判定に使う。
  failedPaymentCount: int("failedPaymentCount").notNull().default(0),
  // 最初に失敗した日時（猶予期間の起点）。成功でnullに戻す。
  firstFailedPaymentAt: timestamp("firstFailedPaymentAt"),
  // 直近で失敗した日時。
  lastFailedPaymentAt: timestamp("lastFailedPaymentAt"),
  // 直近でフォロー（督促）メールを送った日時。日次cronの多重送信防止。
  lastDunningReminderAt: timestamp("lastDunningReminderAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("idx_sub_userId").on(table.userId),
  index("idx_sub_status").on(table.status),
]);

export type Subscription = typeof subscriptions.$inferSelect;
export type InsertSubscription = typeof subscriptions.$inferInsert;

/**
 * バックグラウンドジョブの実行記録。
 * デプロイ再起動とcron時刻が重なって「その日のジョブが丸ごと飛ぶ」事故を防ぐため、
 * 各ジョブの最終実行を記録し、サーバ起動時に未実行分をキャッチアップする。
 */
export const jobRuns = mysqlTable("jobRuns", {
  jobName: varchar("jobName", { length: 100 }).primaryKey(),
  lastRunAt: timestamp("lastRunAt").notNull(),
  lastStatus: varchar("lastStatus", { length: 20 }).notNull().default("success"), // success | error
  lastError: text("lastError"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type JobRun = typeof jobRuns.$inferSelect;

/**
 * フォロワー数の日次スナップショット。
 * 「増えている実感」を見せるためのダッシュボード推移グラフ・週次レポートに使う。
 * capturedOn は JST の 'YYYY-MM-DD'。アカウント×日でユニーク（日次冪等）。
 */
export const followerSnapshots = mysqlTable("followerSnapshots", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  threadsAccountId: int("threadsAccountId").notNull().references(() => threadsAccounts.id, { onDelete: "cascade" }),
  followersCount: int("followersCount").notNull().default(0),
  capturedOn: varchar("capturedOn", { length: 10 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uniq_snapshot_account_day").on(table.threadsAccountId, table.capturedOn),
  index("idx_snapshot_user").on(table.userId),
]);

export type FollowerSnapshot = typeof followerSnapshots.$inferSelect;

/**
 * 伸びた投稿の全ユーザー横断アーカイブ。
 * プロダクト改善（プロンプト・バズ型のアップデート）の学習素材として、
 * 平均超えエンゲージメントの投稿を毎日自動で貯める。管理者のみ閲覧。
 * ユーザー退会時は cascade で削除（プライバシー配慮）。
 */
export const hitPostArchive = mysqlTable("hitPostArchive", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  threadsPostId: varchar("threadsPostId", { length: 255 }).notNull(),
  businessType: varchar("businessType", { length: 255 }),
  postContent: text("postContent"),
  impressions: int("impressions").notNull().default(0),
  likes: int("likes").notNull().default(0),
  replies: int("replies").notNull().default(0),
  reposts: int("reposts").notNull().default(0),
  engagement: int("engagement").notNull().default(0),
  postedAt: timestamp("postedAt"),
  archivedAt: timestamp("archivedAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  uniqueIndex("uniq_hit_post").on(table.threadsPostId),
  index("idx_hit_business").on(table.businessType),
]);

export type HitPostArchive = typeof hitPostArchive.$inferSelect;

/**
 * 解約時アンケート。理由をワンタップで集めて改善に活かす。
 */
export const cancellationFeedback = mysqlTable("cancellationFeedback", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  planId: varchar("planId", { length: 50 }),
  reason: varchar("reason", { length: 50 }).notNull(),
  detail: text("detail"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type CancellationFeedback = typeof cancellationFeedback.$inferSelect;

/**
 * ユーザーが「非表示」にした共有アイテム（初期プリセット・デザインテンプレート集）。
 * これらは全ユーザー共通の静的/管理データで削除はできないため、
 * ユーザーごとに「使わないものを隠す」ためのマッピング。
 *   itemType: 'preset'（AI生成プリセット）| 'template'（投稿テンプレート集）
 *   itemKey: そのアイテムの安定ID（preset.id / template.id）を文字列化したもの
 */
export const hiddenItems = mysqlTable("hiddenItems", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  itemType: varchar("itemType", { length: 20 }).notNull(),
  itemKey: varchar("itemKey", { length: 100 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uniq_hidden_user_item").on(table.userId, table.itemType, table.itemKey),
  index("idx_hidden_user").on(table.userId),
]);

export type HiddenItem = typeof hiddenItems.$inferSelect;

/**
 * 公式LINEのコメントカードに出した「返信の文案」。
 * ★「この文で送る」は、必ずここに保存した文だけを送る。
 *   保存せずに送信側で作り直していたため、カードに出した文と違う文が
 *   返信されていた（2026-09-19 三上様ご指摘）。
 */
export const commentReplyDrafts = mysqlTable("commentReplyDrafts", {
  id: int("id").autoincrement().primaryKey(),
  threadsAccountId: int("threadsAccountId").notNull().references(() => threadsAccounts.id, { onDelete: "cascade" }),
  commentId: varchar("commentId", { length: 64 }).notNull(),
  draft: text("draft").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull().onUpdateNow(),
}, (table) => [
  uniqueIndex("uniq_comment_reply_draft").on(table.threadsAccountId, table.commentId),
]);

export type CommentReplyDraft = typeof commentReplyDrafts.$inferSelect;

/**
 * 契約時（利用開始時）の「興味のあるコンテンツ」アンケート。
 * どんな投稿ネタに興味があるかを把握し、運営の改善・提案に活かす。
 * ユーザーごとに1回（存在＝回答済み）。
 */
export const contentInterestSurvey = mysqlTable("contentInterestSurvey", {
  userId: int("userId").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  interests: text("interests"), // カンマ区切りの選択サービス
  freeText: text("freeText"),   // 自由記述
  wantsInfo: boolean("wantsInfo").notNull().default(true), // 登録メールに案内を送ってよいか
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type ContentInterestSurvey = typeof contentInterestSurvey.$inferSelect;

/**
 * 地域トレンド：その地域で反応の高い（Threads人気順=TOP）投稿の参考ストック。
 * これを素材に「丸写しではない、似た切り口の地域ネタ投稿」を生成する。
 *   source: 'collected'（キーワード検索APIで自動収集）| 'manual'（クライアントが手動登録）
 * ※他人の投稿の正確な閲覧数はAPIで取得できないため、Threadsの人気順(TOP)を指標にする。
 */
export const regionalRefPosts = mysqlTable("regionalRefPosts", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: varchar("projectId", { length: 50 }).notNull().references(() => projects.id, { onDelete: "cascade" }),
  source: varchar("source", { length: 20 }).notNull().default("collected"),
  area: varchar("area", { length: 255 }),
  keyword: varchar("keyword", { length: 255 }), // 収集に使ったキーワード
  authorUsername: varchar("authorUsername", { length: 255 }),
  text: text("text"),
  permalink: text("permalink"),
  postedAt: timestamp("postedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("idx_regional_project").on(table.projectId),
]);

export type RegionalRefPost = typeof regionalRefPosts.$inferSelect;

/**
 * Threads account connections (mock implementation for now)
 */
export const threadsAccounts = mysqlTable("threadsAccounts", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  threadsUserId: varchar("threadsUserId", { length: 255 }).notNull(),
  threadsUsername: varchar("threadsUsername", { length: 255 }),
  profilePictureUrl: text("profilePictureUrl"),
  biography: text("biography"),
  followersCount: int("followersCount").default(0),
  followingCount: int("followingCount").default(0),
  lastSyncedAt: timestamp("lastSyncedAt"),
  accessToken: text("accessToken").notNull(),
  tokenExpiresAt: timestamp("tokenExpiresAt"),
  isActive: boolean("isActive").notNull().default(true),
  // 連携トークンが返信作成権限(threads_manage_replies)付きで取得されたか。
  // 2026-08-30の審査でこの権限のみ非承認→新規連携では要求しないため false。
  // 返信を伴う機能（ツリー2件目以降・追い投稿・計測コメント・コメント返信送信）の出し分けに使う。
  hasReplyScope: boolean("hasReplyScope").notNull().default(false),
  // 連携時に求めた追加の権限（カンマ区切り：threads_location_tagging,threads_share_to_instagram）。
  //   審査の承認前は録画用のユーザーだけが持つ（server/threadsAuth.ts wantsExtraScopes）
  grantedExtraScopes: varchar("grantedExtraScopes", { length: 255 }),
  // 投稿に付ける場所のタグ（location_search で選んだもの）。null なら付けない
  locationId: varchar("locationId", { length: 64 }),
  locationName: varchar("locationName", { length: 200 }),
  // 投稿をInstagramストーリーズにも同時にシェアするか（連携しているInstagramがあるときだけ働く）
  shareToIgStories: boolean("shareToIgStories"),
  // どの店舗(プロジェクト)の内容を自動投稿するか。複数店舗運用時に
  // 「店舗Aのアカウントに店舗Bの内容」を防ぐための紐付け。
  // null の場合は全プロジェクトを日替わりローテーション（従来挙動）。
  defaultProjectId: varchar("defaultProjectId", { length: 50 }).references(() => projects.id, { onDelete: "set null" }),
  // このアカウントの固定投稿を「Threadsでピン留めした」とご本人が申告した時刻。
  // ピン留めはAPIで操作も確認もできないため申告制。複数アカウント運用ではアカウントごとに持つ。
  pinnedPostConfirmedAt: timestamp("pinnedPostConfirmedAt"),
  // 投稿設定のアカウント別の上書き（NULL＝共通設定に従う）。shared/accountSettings.ts で合成する。
  autoPostEnabled: boolean("autoPostEnabled"),
  autoPostRequireApproval: boolean("autoPostRequireApproval"),
  autoPostFrequency: varchar("autoPostFrequency", { length: 20 }),
  postLength: varchar("postLength", { length: 20 }),
  // Meta AI呼びかけ文で強調する得意分野（例：ダイエット・産後骨盤矯正）。同じお店で
  // メニュー別にアカウントを分けている場合に、アカウントごとに変える（2026-09-06 三上様指示）
  callFocus: varchar("callFocus", { length: 60 }),
  // 届かなかった投稿の補填（2026-09-10 三上様指示）。extraPostsUntil（JSTの日付）までの間、
  // 1日の本数に extraPostsPerDay を足す。理由は 7:40 の件数報告にそのまま出す。
  extraPostsPerDay: int("extraPostsPerDay").notNull().default(0),
  extraPostsUntil: date("extraPostsUntil"),
  extraPostsReason: varchar("extraPostsReason", { length: 200 }),
  // Meta AI呼びかけ文を7日間使っていない → 送るのをやめた時刻（設定の「再開する」で消える）
  metaAiCallPausedAt: timestamp("metaAiCallPausedAt"),
  // Meta AI呼びかけを再開した日（再開から7日間は止めない・0106）
  metaAiCallResumedAt: timestamp("metaAiCallResumedAt"),
  // Meta AI呼びかけを3日に1回に減らした日（7日間使われなかった。使われたら消える・0107）
  metaAiCallLightAt: timestamp("metaAiCallLightAt"),
  // お客様が自分で足す「書き方の決まり」（1行1つ・最大10件・0109）。生成の最後で、手直しの決まりと同じ位置で渡す
  ownerRules: text("ownerRules"),
  // 自動投稿の時刻を決めておく（カンマ区切りの時・JST。例 "12,15"・NULL＝今まで通り・0114・shared/fixedPostHours.ts）
  fixedPostHours: varchar("fixedPostHours", { length: 20 }),
  /**
   * 「このアカウントのお店の情報が登録されていません」とLINEでご案内した日時。
   * ★アカウントが2つ以上あって紐づけが無いときは、もう一方の情報で文章を作らず止める。
   *   （2026-09-19 プレステージ様：サロン用のアカウントに求人の投稿が回っていた）
   */
  projectMissingNoticeAt: timestamp("projectMissingNoticeAt"),
  // 届かなかった分の自動補填（2026-09-10）。6時の生成で落ちた枠を shortfall に記録し、翌朝 carry として足す（＋2まで）
  shortfallDate: date("shortfallDate"),
  shortfallCount: int("shortfallCount").notNull().default(0),
  carryDate: date("carryDate"),
  carryCount: int("carryCount").notNull().default(0),
  // 投稿がThreads側で消された（スパム判定）アカウントの冷却期間。この日まで1日1件・自己返信とリンクコメントなし（2026-09-12）
  cooldownUntil: date("cooldownUntil"),
  // ★Threads側で消された投稿の補填（2026-09-13 三上様決定 R6）。冷却明けから1日＋1件で返し、1件ごとに減らす。
  //   連携30日以内は compensationCount が同じ不足を拾うので、30日を過ぎたアカウントの分だけここで見る
  deletedShortfall: int("deletedShortfall").notNull().default(0),
  // ★材料が尽きて「直近の投稿と同じ言い回し」で書き直した回数（2026-09-18 三上様指示）。
  //   お客様に追記をお願いするとき、「なぜ必要か」を数えた事実で示すために残す。
  dupRejectDate: date("dupRejectDate"),
  dupRejectCount: int("dupRejectCount").notNull().default(0),
  // ★1件だけ消えたときに「ご自身で消されましたか？」と伺った日時（2026-09-19 三上様ご判断）。
  //   お返事が「消していない」か、7日以内に2件目が消えたときだけ冷却に入る。
  singleDeleteAskedAt: timestamp("singleDeleteAskedAt"),
  singleDeletePostId: varchar("singleDeletePostId", { length: 64 }),
  /**
   * ★投稿が1本も届かなかった日が何日続いているか（2026-09-21 三上様指示）。
   *   香取様（1日1件のご契約）は、材料が尽きて毎回同じ言い回しに戻り、
   *   9/20・9/21 と2日続けて1本も作れなかった。黙って翌日に回していたため、
   *   お客様からは「投稿が来ていません」というお問い合わせになっていた（2度目）。
   *   2日続いたら、こちらからお詫びし、何を送っていただきたいかを名指しでお願いする。
   */
  zeroPostDays: int("zeroPostDays").notNull().default(0),
  zeroPostDate: date("zeroPostDate"),
  /** 「この追加情報を送ってください」とお願いした日時（同じお願いを毎日くり返さない） */
  materialAskedAt: timestamp("materialAskedAt"),
  /**
   * ★お詫びの補填（2026-09-21 三上様指示「お詫びで補填するように」）。
   *   こちらの都合でお届けできなかった本数をためて、1日＋1件ずつ必ずお返しする。
   *   deletedShortfall（Threadsに消された分）とは分けて持つ。混ぜると
   *   「スパム判定の可能性」という別の説明がお客様に伝わってしまうため。
   */
  apologyShortfall: int("apologyShortfall").notNull().default(0),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type ThreadsAccount = typeof threadsAccounts.$inferSelect;
export type InsertThreadsAccount = typeof threadsAccounts.$inferInsert;

/**
 * Projects - stores user's thread projects
 */
export const projects = mysqlTable("projects", {
  id: varchar("id", { length: 50 }).primaryKey(),
  // プロジェクトの種別: 'store'=店舗集客（既定） / 'personal'=個人ブランディング
  // （経営者・専門家・フリーランスが個人にファンをつける発信）。shared/personalBrand.ts
  mode: varchar("mode", { length: 10 }).default("store").notNull(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  title: varchar("title", { length: 255 }).notNull(),
  templateId: varchar("templateId", { length: 100 }),
  inputs: text("inputs"), // JSON string of input values
  posts: text("posts"), // JSON string of posts array
  tags: text("tags"), // JSON string of tags array
  // 店舗情報フィールド
  storeName: varchar("storeName", { length: 100 }), // 店名（一度登録すれば毎回再入力不要）
  businessType: varchar("businessType", { length: 100 }), // 業種
  area: varchar("area", { length: 100 }), // 地域（市区町村レベル）
  // 地元の人に伝わる呼び方（最寄り駅・通称/町名・ランドマーク等）を改行区切りで保持。
  // AIが投稿ごとに使い分け、ローカル集客の精度を上げる。事実のみ（AI提案→本人確認で確定）。
  localTerms: text("localTerms"),
  // 商圏（最寄り駅・徒歩分数）を本人が確認した日時。null=未承認で投稿には使わない
  localTermsConfirmedAt: timestamp("localTermsConfirmedAt"),
  target: text("target"), // ターゲット
  mainProblem: text("mainProblem"), // 主な悩み
  strength: text("strength"), // 強み/特徴
  proof: text("proof"), // 実績/証拠
  ctaLink: text("ctaLink"), // 誘導先URL（後方互換用 — 新規はlinksを使う）
  // 複数のURL（LINE/Web予約/HP/Instagram等）をJSON配列で保持。
  // フォーマット: [{ id, type, label, url, isDefault }]
  // type: 'line' | 'reservation' | 'website' | 'instagram' | 'youtube' | 'other'
  links: text("links"),
  usp: text("usp"), // USP（第13回：独自の強み）
  n1Customer: text("n1Customer"), // N1分析：実在の1人の顧客像（第11回）
  belief: text("belief"), // 主張・信念（業界常識への自分の立場。一度登録すれば毎回利用）
  catchphrase: text("catchphrase"), // 口癖・方言・決めゼリフ（キャラ付け。一度登録すれば毎回利用）
  customerWords: text("customerWords"), // お客さんが実際に使った言葉ストック（最優先で投稿に使う）
  // 過去の良かった/バズった投稿（お手本）。文体（口調・絵文字・改行・1文の長さ）の模倣に使う。
  styleSamples: text("styleSamples"),
  // 業種と登録内容のズレを最後に運営へ通知したときの指紋（同じ内容を何度も送らない。2026-09-08）
  industryMismatchNoticeKey: varchar("industryMismatchNoticeKey", { length: 64 }),
  // AIカウンセリング結果（JSON）。事実ベース投稿のためにユーザから取得した
  // 「使ってよい実績」「実在の顧客エピソード」「絶対に書きたくないこと」など。
  // null の場合は未カウンセリング状態。フォーマット: shared/counseling.ts CounselingResult。
  counselingResult: text("counselingResult"),
  // Threadsマーケティング技法（強い1行目・心理トリガー等）をAI生成で使うか。
  // true: 既存のフルプロンプト  / false: 自然・事実ベース寄りのライト版プロンプト
  // null/未設定時はtrue扱い（既存挙動）
  useThreadsKnowhow: boolean("useThreadsKnowhow").default(true),
  // スタイル校正結果（サンプル投稿選択結果）。JSON。
  // shared/styleSamples.ts StylePreferenceProfile 形式。
  // null=未校正（AI生成は既存挙動）
  stylePreference: text("stylePreference"),
  // 投稿に入れたくないワード（NGワード）。改行/カンマ/読点区切りのテキストで保持。
  // 生成プロンプトで禁止し、生成後に shared/ngwords.ts で機械的に除去して必ず含めないようにする。
  ngWords: text("ngWords"),
  // 固定投稿ウィザードStep3の好みフィードバック。JSON。
  // { dislikes: string[], updatedAt: string } 形式。AI生成プロンプトに反映する。
  pinnedPostFeedback: text("pinnedPostFeedback"),
  // LINE問い合わせ計測（Keiro連携）。投稿別の合言葉ヒット数を集計するための
  // Keiro側 inquiry-hits エンドポイントURLとAPIキー。null=連携なし（計測セクション非表示）。
  keiroHitsUrl: text("keiroHitsUrl"),
  keiroHitsKey: text("keiroHitsKey"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Project = typeof projects.$inferSelect;
export type InsertProject = typeof projects.$inferInsert;

/**
 * Scheduled posts for Threads
 */
/**
 * イベント告知（開催日から逆算した告知投稿を自動生成・予約する。shared/eventCountdown.ts）
 */
export const events = mysqlTable("events", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  projectId: varchar("projectId", { length: 50 }),
  threadsAccountId: int("threadsAccountId").notNull(),
  title: varchar("title", { length: 120 }).notNull(),
  // 開催日（JSTの日付を 'YYYY-MM-DD' で保持。逆算はこの日付基準）
  eventDate: varchar("eventDate", { length: 10 }).notNull(),
  // 開始時刻など画面・本文表示用の自由記述（例: 14:00〜16:00）
  eventTime: varchar("eventTime", { length: 40 }),
  venue: varchar("venue", { length: 200 }),
  description: text("description"),
  // 参加方法・特典など（本文の事実として使う）
  offer: varchar("offer", { length: 300 }),
  status: mysqlEnum("status", ["active", "canceled"]).default("active").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("idx_events_userId").on(table.userId),
]);

export const scheduledPosts = mysqlTable("scheduledPosts", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: varchar("projectId", { length: 50 }).notNull().references(() => projects.id, { onDelete: "cascade" }),
  threadsAccountId: int("threadsAccountId").notNull().references(() => threadsAccounts.id, { onDelete: "cascade" }),
  scheduledAt: timestamp("scheduledAt").notNull(),
  status: mysqlEnum("status", ["pending", "processing", "posted", "failed", "canceled", "awaiting_approval"]).default("pending").notNull(),
  // 自動投稿の「切り口」ID（shared/postAngles.ts）。手動投稿はnull
  angle: varchar("angle", { length: 50 }),
  // クライアントの◯✕評価（good=いい/bad=違う）。切り口の重み付け学習に使う
  clientRating: mysqlEnum("clientRating", ["good", "bad"]),
  ratedAt: timestamp("ratedAt"),
  // イベント告知から生成された投稿はイベントIDを持つ（イベント中止時に未投稿分を取り消す）
  eventId: int("eventId"),
  // 投稿の生成元：manual=ユーザーが手動で予約 / auto=自動投稿エンジンが生成。
  // 「予約中」が手動か自動か区別がつかない混乱を解消するため。
  source: mysqlEnum("source", ["manual", "auto"]).default("manual").notNull(),
  // 追い投稿：この値があるときは新規投稿ではなく、このThreads投稿IDへの
  // 「返信」として公開する（自分の投稿へのひとこと追加＝再浮上ブースト）。
  replyToThreadsId: varchar("replyToThreadsId", { length: 255 }),
  // その投稿を作ったときの長さ設定（short/long）。A/Bテストの集計に使う。
  // 設定は後から変わるため、投稿時点の条件をここに残す。
  postLength: varchar("postLength", { length: 10 }),
  // 公開後のThreads投稿ID。postAnalytics と突き合わせて
  // 「どの切り口が実際に伸びたか」を学習するために使う。
  publishedThreadsPostId: varchar("publishedThreadsPostId", { length: 255 }),
  postedAt: timestamp("postedAt"),
  // 写真・動画（mediaItems.id・0112）。あれば1本目を写真・動画つきで出す
  mediaItemId: int("mediaItemId"),
  errorMessage: text("errorMessage"),
  // Store the post content snapshot at scheduling time
  postContent: text("postContent"),
  // ★お客様がご自分で直した投稿の「直す前」。何をどう直されたかを翌日以降の投稿に活かすために残す
  //   （2026-09-08 三上様指示。以前は上書きしていたので、毎日直しても投稿は変わらなかった）
  originalContent: text("originalContent"),
  editedByUserAt: timestamp("editedByUserAt"),
  // ★新規のお客様の最初の3本は運営が先に目を通す（2026-09-08）。1 かつ adminReviewAt が空なら公開しない
  adminReviewRequired: tinyint("adminReviewRequired").default(0).notNull(),
  adminReviewAt: timestamp("adminReviewAt"),
  adminReviewBy: varchar("adminReviewBy", { length: 120 }),
  // ★承認の記録（2026-09-13 三上様決定 R7）。いつ・どの経路で公開に進んだか。
  //   line_one=LINE「これで投稿する」／line_all=LINE「すべて承認」／web=アプリの承認／auto_soft=「見送らなければ公開」で自動
  approvedAt: timestamp("approvedAt"),
  approvedVia: varchar("approvedVia", { length: 20 }),
  // 公開直後に自分の投稿へ返信する「@meta.ai ＋質問」。無ければ返信しない（shared/metaAiAsk.ts）
  metaAiAskText: text("metaAiAskText"),
  // 引用投稿：この投稿IDを引用して公開する（週1回の固定投稿の再露出。2026-09-07）
  quotePostId: varchar("quotePostId", { length: 64 }),
  // ★契約本数を守るための保証パスで作った投稿（2026-09-18 三上様指示「プロプランは必ず3投稿」）。
  //   材料が尽きて似た言い回ししか作れなかった枠。捨てずにお届けするが、必ず承認カードにする。
  materialGuarantee: tinyint("materialGuarantee").default(0).notNull(),
  // ★3案からお選びいただく形（2026-09-22 三上様指示。shared/threeChoice.ts）。
  //   同じ印を持つ投稿は「1つの枠に対する選択肢」で、公開されるのは選ばれた1件だけ。
  //   1日の本数を数えるときも1件として数える。NULL は今までどおりの1件ずつの投稿。
  choiceGroupId: varchar("choiceGroupId", { length: 40 }),
  // ★この投稿が「何日の分」か（JSTの日付）。前の晩に翌日分を作ったときだけ入れる（2026-09-24・reviewHour）。
  //   NULL のときは作った日（createdAt の JST日付）が「その日の分」＝今までどおり。
  //   日をまたいだ承認待ちの見送り・当日の本数・3案の判定は COALESCE(forDate, 作った日) で見る。
  forDate: date("forDate", { mode: "string" }),
  // ★他店の当たり型（hitPatterns）で作った投稿なら、その型のID（2026-09-28・型ごとの効果を測る）
  hitPatternId: int("hitPatternId"),
  // 学習用アカウントの試しの条件（shared/learningAccounts.ts の LEARNING_TRIALS の key・0108）
  experimentKey: varchar("experimentKey", { length: 40 }),
  // アンケートの選択肢（JSON配列・shared/threadsFeatures.ts）。null ならアンケートなし
  pollOptions: text("pollOptions"),
  // ★ネタ帳のどのネタから作った投稿か（2026-09-30・shared/materialLedger.ts）。使った記録はこの列だけで持つ
  materialItemId: int("materialItemId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("idx_sp_status_scheduledAt").on(table.status, table.scheduledAt),
  index("idx_sp_userId").on(table.userId),
  index("idx_scheduledPosts_choiceGroup").on(table.choiceGroupId),
]);

export type ScheduledPost = typeof scheduledPosts.$inferSelect;
export type InsertScheduledPost = typeof scheduledPosts.$inferInsert;

/**
 * Coupons - promotional codes for discounts and trials
 */
export const coupons = mysqlTable("coupons", {
  id: int("id").autoincrement().primaryKey(),
  code: varchar("code", { length: 50 }).notNull().unique(),
  type: mysqlEnum("type", ["forever_free", "trial_30", "trial_14", "discount_50", "discount_30", "special_price", "monitor", "monitor_only"]).notNull(),
  description: text("description"),
  maxUses: int("maxUses"), // null = unlimited
  usedCount: int("usedCount").notNull().default(0),
  expiresAt: timestamp("expiresAt"),
  isActive: boolean("isActive").notNull().default(true),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Coupon = typeof coupons.$inferSelect;
export type InsertCoupon = typeof coupons.$inferInsert;

/**
 * User coupons - tracks which users have used which coupons
 */
export const userCoupons = mysqlTable("userCoupons", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  couponId: int("couponId").notNull().references(() => coupons.id, { onDelete: "cascade" }),
  appliedAt: timestamp("appliedAt").defaultNow().notNull(),
});

export type UserCoupon = typeof userCoupons.$inferSelect;
export type InsertUserCoupon = typeof userCoupons.$inferInsert;

/**
 * Templates - pre-built post templates for different industries
 */
export const templates = mysqlTable("templates", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 200 }).notNull(),
  description: text("description"),
  category: varchar("category", { length: 50 }).notNull(), // e.g., 'beauty', 'clinic', 'restaurant', 'gym', 'cafe'
  content: text("content").notNull(), // Template content with placeholders
  previewText: text("previewText"), // Short preview of the template
  tags: text("tags"), // Comma-separated tags for filtering
  usageCount: int("usageCount").notNull().default(0),
  isPopular: boolean("isPopular").notNull().default(false),
  isPremium: boolean("isPremium").notNull().default(false), // Requires paid plan
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Template = typeof templates.$inferSelect;
export type InsertTemplate = typeof templates.$inferInsert;

/**
 * User favorite templates - tracks which templates users have favorited
 */
export const userFavorites = mysqlTable("userFavorites", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  templateId: int("templateId").notNull().references(() => templates.id, { onDelete: "cascade" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type UserFavorite = typeof userFavorites.$inferSelect;
export type InsertUserFavorite = typeof userFavorites.$inferInsert;

// AI生成回数トラッキング
export const aiGenerationUsage = mysqlTable("aiGenerationUsage", {
  id: int("id").primaryKey().autoincrement(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  month: varchar("month", { length: 7 }).notNull(), // YYYY-MM format
  count: int("count").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => ({
  userMonthIdx: uniqueIndex("user_month_idx").on(table.userId, table.month),
}));

export type AiGenerationUsage = typeof aiGenerationUsage.$inferSelect;
export type InsertAiGenerationUsage = typeof aiGenerationUsage.$inferInsert;

/**
 * AI Generation History - stores past AI-generated posts for reuse
 */
export const aiGenerationHistory = mysqlTable("aiGenerationHistory", {
  id: int("id").primaryKey().autoincrement(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: varchar("projectId", { length: 50 }).references(() => projects.id, { onDelete: "set null" }),
  postType: varchar("postType", { length: 50 }).notNull(), // 'promotional', 'educational', 'engagement', 'seasonal', 'testimonial'
  content: text("content").notNull(), // JSON string of the generated post (array of thread posts)
  metadata: text("metadata"), // JSON string of generation parameters (business type, target audience, etc.)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => ({
  userIdIdx: index("user_id_idx").on(table.userId),
  projectIdIdx: index("project_id_idx").on(table.projectId),
  createdAtIdx: index("created_at_idx").on(table.createdAt),
}));

export type AiGenerationHistory = typeof aiGenerationHistory.$inferSelect;
export type InsertAiGenerationHistory = typeof aiGenerationHistory.$inferInsert;

/**
 * User favorite AI generation history items
 */
export const userHistoryFavorites = mysqlTable("userHistoryFavorites", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  historyId: int("historyId").notNull().references(() => aiGenerationHistory.id, { onDelete: "cascade" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => ({
  userHistoryIdx: uniqueIndex("user_history_favorite_idx").on(table.userId, table.historyId),
}));

export type UserHistoryFavorite = typeof userHistoryFavorites.$inferSelect;
export type InsertUserHistoryFavorite = typeof userHistoryFavorites.$inferInsert;

/**
 * AI Generation Templates - stores reusable generation patterns
 */
export const aiGenerationTemplates = mysqlTable("aiGenerationTemplates", {
  id: int("id").primaryKey().autoincrement(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 100 }).notNull(),
  description: text("description"),
  postType: varchar("postType", { length: 50 }).notNull(),
  generationParams: text("generationParams").notNull(), // JSON string of generation parameters
  isPublic: boolean("isPublic").notNull().default(false),
  usageCount: int("usageCount").notNull().default(0),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => ({
  userIdIdx: index("template_user_id_idx").on(table.userId),
  usageCountIdx: index("template_usage_count_idx").on(table.usageCount),
}));

export type AiGenerationTemplate = typeof aiGenerationTemplates.$inferSelect;
export type InsertAiGenerationTemplate = typeof aiGenerationTemplates.$inferInsert;

/**
 * AI Generation Presets - system-defined and custom presets for quick generation
 */
export const aiGenerationPresets = mysqlTable("aiGenerationPresets", {
  id: int("id").primaryKey().autoincrement(),
  userId: int("userId").references(() => users.id, { onDelete: "cascade" }), // null for system presets
  category: varchar("category", { length: 50 }).notNull(), // 'industry', 'purpose', 'post_type', 'custom'
  name: varchar("name", { length: 100 }).notNull(),
  description: text("description"),
  icon: varchar("icon", { length: 50 }), // lucide icon name
  postType: varchar("postType", { length: 50 }).notNull(),
  defaultParams: text("defaultParams").notNull(), // JSON string of default parameters
  isSystem: boolean("isSystem").notNull().default(true), // system preset or custom preset
  isPinned: boolean("isPinned").notNull().default(false),
  displayOrder: int("displayOrder").notNull().default(0),
  usageCount: int("usageCount").notNull().default(0),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => ({
  categoryIdx: index("preset_category_idx").on(table.category),
  displayOrderIdx: index("preset_display_order_idx").on(table.displayOrder),
  usageCountIdx: index("preset_usage_count_idx").on(table.usageCount),
  userIdx: index("preset_user_idx").on(table.userId),
}));

export type AiGenerationPreset = typeof aiGenerationPresets.$inferSelect;
export type InsertAiGenerationPreset = typeof aiGenerationPresets.$inferInsert;

/**
 * AI Chat Conversations - stores chat sessions with AI assistant
 */
export const aiChatConversations = mysqlTable("aiChatConversations", {
  id: int("id").primaryKey().autoincrement(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  title: varchar("title", { length: 255 }), // Auto-generated or user-defined title
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => ({
  userIdIdx: index("chat_conversation_user_id_idx").on(table.userId),
}));

export type AiChatConversation = typeof aiChatConversations.$inferSelect;
export type InsertAiChatConversation = typeof aiChatConversations.$inferInsert;

/**
 * AI Chat Messages - stores individual messages in chat conversations
 */
export const aiChatMessages = mysqlTable("aiChatMessages", {
  id: int("id").primaryKey().autoincrement(),
  conversationId: int("conversationId").notNull().references(() => aiChatConversations.id, { onDelete: "cascade" }),
  role: mysqlEnum("role", ["user", "assistant", "system"]).notNull(),
  content: text("content").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => ({
  conversationIdIdx: index("chat_message_conversation_id_idx").on(table.conversationId),
}));

export type AiChatMessage = typeof aiChatMessages.$inferSelect;
export type InsertAiChatMessage = typeof aiChatMessages.$inferInsert;


/**
 * Referrals - tracks referral relationships between users
 */
export const referrals = mysqlTable("referrals", {
  id: int("id").primaryKey().autoincrement(),
  referrerId: int("referrerId").notNull().references(() => users.id, { onDelete: "cascade" }),
  referredUserId: int("referredUserId").notNull().references(() => users.id, { onDelete: "cascade" }),
  referrerReward: int("referrerReward").default(0).notNull(), // Credits awarded to referrer
  referredReward: int("referredReward").default(0).notNull(), // Credits awarded to referred user
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => ({
  referrerIdIdx: index("referral_referrer_id_idx").on(table.referrerId),
  referredUserIdIdx: index("referral_referred_user_id_idx").on(table.referredUserId),
}));

export type Referral = typeof referrals.$inferSelect;
export type InsertReferral = typeof referrals.$inferInsert;

/**
 * Credit Transactions - tracks credit balance changes for users
 */
export const creditTransactions = mysqlTable("creditTransactions", {
  id: int("id").primaryKey().autoincrement(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  amount: int("amount").notNull(), // Positive for credits added, negative for credits used
  type: mysqlEnum("type", ["referral_bonus", "referred_bonus", "purchase", "usage", "referral_reward"]).notNull(),
  description: text("description"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => ({
  userIdIdx: index("credit_transaction_user_id_idx").on(table.userId),
}));

export type CreditTransaction = typeof creditTransactions.$inferSelect;
export type InsertCreditTransaction = typeof creditTransactions.$inferInsert;

/**
 * Password Reset Tokens - stores temporary tokens for password reset
 */
export const passwordResetTokens = mysqlTable("passwordResetTokens", {
  id: int("id").primaryKey().autoincrement(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  token: varchar("token", { length: 64 }).notNull().unique(),
  expiresAt: timestamp("expiresAt").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => ({
  userIdIdx: index("password_reset_token_user_id_idx").on(table.userId),
  tokenIdx: index("password_reset_token_token_idx").on(table.token),
}));

export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;
export type InsertPasswordResetToken = typeof passwordResetTokens.$inferInsert;

/**
 * Post Analytics - stores fetched Threads post insight metrics
 */
export const postAnalytics = mysqlTable("postAnalytics", {
  id: int("id").primaryKey().autoincrement(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  // どの連携アカウントの投稿か（アカウント切替でデータを絞るため）。
  // 2026-08-14追加のためそれ以前の行はNULL（複数アカウントの既存行は帰属不明）。
  threadsAccountId: int("threadsAccountId"),
  threadsPostId: varchar("threadsPostId", { length: 255 }).notNull(),
  postContent: text("postContent"), // Snapshot of the post text
  postPermalink: text("postPermalink"),
  postedAt: timestamp("postedAt"), // When the post was originally published
  impressions: int("impressions").default(0).notNull(),
  likes: int("likes").default(0).notNull(),
  replies: int("replies").default(0).notNull(),
  reposts: int("reposts").default(0).notNull(),
  fetchedAt: timestamp("fetchedAt").defaultNow().notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => ({
  userIdIdx: index("post_analytics_user_id_idx").on(table.userId),
  threadsPostIdIdx: index("post_analytics_threads_post_id_idx").on(table.threadsPostId),
  userPostIdx: uniqueIndex("post_analytics_user_post_idx").on(table.userId, table.threadsPostId),
}));

export type PostAnalytics = typeof postAnalytics.$inferSelect;
export type InsertPostAnalytics = typeof postAnalytics.$inferInsert;

/**
 * Monitor Feedback - stores feedback from monitor program participants
 */
export const monitorFeedback = mysqlTable("monitorFeedback", {
  id: int("id").primaryKey().autoincrement(),
  userId: int("userId").notNull().references(() => users.id, { onDelete: "cascade" }),
  // Which page/feature the feedback is about
  page: varchar("page", { length: 100 }).notNull(),
  // Feedback category
  category: mysqlEnum("category", ["bug", "usability", "feature_request", "other"]).default("other").notNull(),
  // The feedback content
  content: text("content").notNull(),
  // Screenshot URL (optional)
  screenshotUrl: text("screenshotUrl"),
  // Admin response
  adminNote: text("adminNote"),
  // Status
  status: mysqlEnum("status", ["new", "in_progress", "resolved", "wont_fix"]).default("new").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => ({
  userIdIdx: index("monitor_feedback_user_id_idx").on(table.userId),
  statusIdx: index("monitor_feedback_status_idx").on(table.status),
}));

export type MonitorFeedback = typeof monitorFeedback.$inferSelect;
export type InsertMonitorFeedback = typeof monitorFeedback.$inferInsert;

// ==================== 送信メールログ ====================
// アプリから顧客へ送ったメールの記録（管理画面「契約・メール」で閲覧）。
// sendEmail() が成功・失敗を問わず1通ごとに残す。過去分（この機能追加以前）は無い。
export const emailLogs = mysqlTable("email_logs", {
  id: int("id").primaryKey().autoincrement(),
  toEmail: varchar("toEmail", { length: 320 }).notNull(),
  subject: varchar("subject", { length: 500 }).notNull(),
  // 送信したHTML本文（管理画面でそのまま表示する）
  body: text("body"),
  status: mysqlEnum("status", ["sent", "failed", "skipped"]).notNull(),
  // 失敗時のエラー内容
  error: text("error"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => ({
  toEmailIdx: index("email_logs_to_email_idx").on(table.toEmail),
  createdAtIdx: index("email_logs_created_at_idx").on(table.createdAt),
}));

export type EmailLog = typeof emailLogs.$inferSelect;
export type InsertEmailLog = typeof emailLogs.$inferInsert;

/**
 * LINEトーク内チャット操作の途中状態（自由文の入力待ち）。
 * 「書き直す→指示待ち」「NGワード追加→単語待ち」のように、
 * 次に届くテキストを何として扱うかを1行だけ保持する（LINEユーザー単位）。
 */
/**
 * 公式LINEに先に友だち追加した方の記録。
 * アプリ登録前の方は users にも userLineLinks にも行が無く、
 * メールアドレスも分からないため、LINEのトークでしか追いかけられない。
 */
export const lineFollowers = mysqlTable("lineFollowers", {
  lineUserId: varchar("lineUserId", { length: 64 }).primaryKey(),
  followedAt: timestamp("followedAt").defaultNow().notNull(),
  linkedAt: timestamp("linkedAt"),
  nudgeStage: int("nudgeStage").default(0).notNull(),
  nudgeLastSentAt: timestamp("nudgeLastSentAt"),
  optOut: tinyint("optOut").default(0).notNull(),
}, (table) => [
  index("idx_lineFollowers_linkedAt").on(table.linkedAt),
]);

/**
 * お客様からのご質問と、自動応答・担当者の回答の記録。
 * 「自動で答える」「答えられないものは担当者へ」「集まった質問をよくある質問へ」を1つの表で扱う。
 */
export const supportQuestions = mysqlTable("supportQuestions", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId"),
  lineUserId: varchar("lineUserId", { length: 64 }),
  source: varchar("source", { length: 16 }).default("line").notNull(),
  question: text("question").notNull(),
  aiAnswer: text("aiAnswer"),
  aiConfident: tinyint("aiConfident").default(0).notNull(),
  needsHuman: tinyint("needsHuman").default(0).notNull(),
  category: varchar("category", { length: 40 }),
  staffReply: text("staffReply"),
  repliedAt: timestamp("repliedAt"),
  // ★お電話や個人のLINEなど、この画面を通さずにお答えした分にも印を付けられるようにする。
  //   repliedAt はこの画面から送った返信にしか入らないため、それだけでは対応済みか分からない。
  handledAt: timestamp("handledAt"),
  handledBy: varchar("handledBy", { length: 120 }),
  faqPublished: tinyint("faqPublished").default(0).notNull(),
  faqQuestion: varchar("faqQuestion", { length: 255 }),
  faqAnswer: text("faqAnswer"),
  faqPublishedAt: timestamp("faqPublishedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("idx_supportQuestions_created").on(table.createdAt),
  index("idx_supportQuestions_needsHuman").on(table.needsHuman),
  index("idx_supportQuestions_faq").on(table.faqPublished),
]);

export const lineChatStates = mysqlTable("lineChatStates", {
  lineUserId: varchar("lineUserId", { length: 64 }).primaryKey(),
  state: varchar("state", { length: 40 }).notNull(),
  payload: text("payload"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/**
 * 品質ガードで作り直しになった理由の記録（2026-09-22）。
 *
 * ★なぜDBに持つか：夜間整備の §3.45 は「その日に作り直しで落ちた理由を数える」ことになっているが、
 *   本番のログは再デプロイのたびに消える（9/19 20時・9/21 01:16 に実際に消えている）。
 *   9/22 未明の整備では、6時の生成のログが 09:52 の再デプロイで消えており、1件も数えられなかった。
 *   「同じ理由で3回落ちて投稿ゼロになった人がいないか」は、お客様にその日の投稿が届くかどうかに
 *   直結するので、ログではなくDBに印を残す（docs/night-todo.md「忘れると事故になること」）。
 *
 *   guard    … どの検査で落ちたか（voiceGuard / identityGuard / naturalnessReview /
 *               healthClaimGuard / fabricatedNumberGuard / angleGuard / duplicatePhrase / duplicateHookNumber）
 *   detail   … 落ちた中身を短く（「痛い場所だけ揉んでも」「2/5」など）。数えるときの内訳に使う
 *   gaveUp   … この作り直しでその枠を捨てたか（＝1本減った）。投稿ゼロの追跡に使う
 */
export const postRejectLog = mysqlTable("postRejectLog", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  threadsAccountId: int("threadsAccountId").notNull(),
  guard: varchar("guard", { length: 40 }).notNull(),
  detail: varchar("detail", { length: 255 }),
  gaveUp: tinyint("gaveUp").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("idx_postRejectLog_created").on(table.createdAt),
  index("idx_postRejectLog_account").on(table.threadsAccountId, table.createdAt),
]);

export type PostRejectLog = typeof postRejectLog.$inferSelect;

/**
 * 3案を見送ったときに、公式LINEでお聞きした理由（2026-09-24 三上様指示・0095）。
 * 翌朝の生成が読み、同じ理由で見送られない投稿を作る（shared/declinedPatterns.ts）。
 */
export const postSkipFeedback = mysqlTable("postSkipFeedback", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  threadsAccountId: int("threadsAccountId").notNull(),
  choiceGroupId: varchar("choiceGroupId", { length: 40 }),
  postId: int("postId"),
  // same / claim / tone / length / today / text
  reason: varchar("reason", { length: 20 }).notNull(),
  reasonText: text("reasonText"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("idx_postSkipFeedback_account").on(table.threadsAccountId, table.createdAt),
]);

export type PostSkipFeedback = typeof postSkipFeedback.$inferSelect;

/**
 * クライアント全体の「その店の普段の2倍以上読まれた投稿」から取り出した型（2026-09-28 三上様指示・0100）。
 * 本文・店名・数字は持たない（他のお客様の文がそのまま出る・他店の事実を書く、を防ぐ）。shared/hitPatterns.ts
 */
export const hitPatterns = mysqlTable("hitPatterns", {
  id: int("id").autoincrement().primaryKey(),
  sourceThreadsPostId: varchar("sourceThreadsPostId", { length: 255 }).notNull(),
  sourceAccountId: int("sourceAccountId").notNull(),
  businessGroup: varchar("businessGroup", { length: 20 }).notNull(),
  impressions: int("impressions").notNull().default(0),
  ratio: int("ratio").notNull().default(0),
  pattern: text("pattern").notNull(),
  status: varchar("status", { length: 20 }).notNull().default("active"),
  note: varchar("note", { length: 255 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uniq_hitPatterns_source").on(table.sourceThreadsPostId),
]);

export type HitPattern = typeof hitPatterns.$inferSelect;

/**
 * 見送りが続くお客様への「足す材料」の案（2026-09-24 三上様指示・0096）。
 * 三上様がLINEで「足す」を押したものだけ反映する（server/declineFollowup.ts）。
 */
export const materialProposals = mysqlTable("materialProposals", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  projectId: varchar("projectId", { length: 50 }).notNull(),
  threadsAccountId: int("threadsAccountId").notNull(),
  sourceUrl: varchar("sourceUrl", { length: 500 }),
  proposal: text("proposal"),
  beforeSnapshot: mediumtext("beforeSnapshot"),
  status: varchar("status", { length: 20 }).default("pending").notNull(),
  declines: int("declines").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  decidedAt: timestamp("decidedAt"),
  decidedBy: int("decidedBy"),
}, (table) => [
  index("idx_materialProposals_project").on(table.projectId, table.createdAt),
]);

export type MaterialProposalRow = typeof materialProposals.$inferSelect;

/**
 * 動いていないお客様のフォロー（2026-09-25 三上様指示・server/clientFollowup.ts）。
 * clientStallState … いま止まっている工程と、いつからその工程のままか
 * clientFollowups  … 三上様へお送りしたフォローの案（押したものだけお客様へ届く）
 */
export const clientStallState = mysqlTable("clientStallState", {
  userId: int("userId").primaryKey(),
  stepKey: varchar("stepKey", { length: 80 }).notNull(),
  stepSince: timestamp("stepSince").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export const clientFollowups = mysqlTable("clientFollowups", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  reason: varchar("reason", { length: 40 }).notNull(),
  stepKey: varchar("stepKey", { length: 80 }),
  daysStalled: int("daysStalled").default(0).notNull(),
  level: int("level").default(1).notNull(),
  message: text("message").notNull(),
  status: varchar("status", { length: 20 }).default("pending").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  decidedAt: timestamp("decidedAt"),
  decidedBy: int("decidedBy"),
}, (table) => [
  index("idx_clientFollowups_user").on(table.userId, table.createdAt),
]);

/**
 * ネタ帳（2026-09-30 三上様指示・shared/materialLedger.ts）。
 * お客様がフォームで教えてくださった話・よくある質問を1件ずつ持つ。
 * 使った記録は scheduledPosts.materialItemId（ここには回数を持たない＝ずれない）。
 */
export const materialItems = mysqlTable("materialItems", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  projectId: varchar("projectId", { length: 50 }).notNull(),
  // episode＝実際にあった話／faq＝よくある質問と答え／topic＝書いてほしい話題
  kind: varchar("kind", { length: 12 }).notNull(),
  content: text("content").notNull(),
  // form＝フォーム／counseling＝はじめの設定から移した／manual＝運営
  source: varchar("source", { length: 12 }).notNull().default("form"),
  // active＝使う／retired＝使わない
  status: varchar("status", { length: 12 }).notNull().default("active"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  index("idx_mi_project").on(table.projectId, table.status),
]);
export type MaterialItem = typeof materialItems.$inferSelect;


/**
 * 写真・動画の置き場（2026-10-26・shared/mediaPosts.ts）。
 *  写真は公式LINEで送っていただいたものを data に持ち、/m/<token>.jpg で公開（Threads が取りに来る）。
 *  動画はマカセルで作ったものの URL（externalUrl）。
 */
export const mediaItems = mysqlTable("mediaItems", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  /** どのアカウント用か（NULL＝未定。2026-12-25・drizzle/0120） */
  threadsAccountId: int("threadsAccountId"),
  token: varchar("token", { length: 40 }).notNull().unique(),
  kind: varchar("kind", { length: 10 }).notNull(),
  mime: varchar("mime", { length: 40 }).notNull(),
  data: mediumblob("data"),
  externalUrl: text("externalUrl"),
  description: text("description"),
  source: varchar("source", { length: 20 }).notNull(),
  sourceRef: varchar("sourceRef", { length: 120 }),
  enabled: tinyint("enabled").default(1).notNull(),
  usedCount: int("usedCount").default(0).notNull(),
  lastUsedAt: timestamp("lastUsedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [index("idx_mediaItems_user").on(table.userId)]);

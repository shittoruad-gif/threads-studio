/**
 * 日次運用ジョブ2本（jobRunner管理・起動時キャッチアップ対応）
 *
 * ① analytics_snapshot（毎日 7:00 JST = 22:00 UTC）
 *    全ユーザーのThreadsインサイトを自動取得して postAnalytics を更新し、
 *    フォロワー数を日次スナップショット、平均超えのヒット投稿を
 *    全ユーザー横断アーカイブ（hitPostArchive）へ保存する。
 *    → 先生が何もしなくても「成果の見える化」データが毎日たまる。
 *
 * ② approval_reminder（毎日 8:00 JST = 23:00 UTC）
 *    予定時刻を過ぎた「承認待ち」投稿を持つユーザーへメールでリマインドし、
 *    投稿時刻を翌日の同時刻へスライドする（承認した瞬間に意味のある時刻で
 *    投稿されるように）。承認忘れで自動投稿が黙って止まる事故を防ぐ。
 */
import cron from "node-cron";
import {
  getAllUsers,
  getThreadsAccountsByUserId,
  getUserProjects,
  getUserById,
  upsertPostAnalytics,
  upsertFollowerSnapshot,
  upsertHitPostArchive,
  getPostAnalyticsWithEngagement,
  getOverdueAwaitingApprovalPosts,
  updateScheduledPostTime,
  updateUserLastCommentCheck,
  cancelStalePinnedDrafts,
} from "./db";
import { sendEmail } from "./_core/notification";
import { sendApprovalDigestEmail } from "./approvalEmail";

/** JSTの 'YYYY-MM-DD' を返す */
function jstDateString(d: Date = new Date()): string {
  return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

/**
 * 1ユーザー分のインサイト取得＋postAnalytics更新。
 * stats.fetchAndStoreAnalytics（手動ボタン）と同じ処理を共通化。
 */
export async function fetchAndStoreAnalyticsForUser(userId: number): Promise<number> {
  const { getThreadsUserPosts, getThreadsPostInsights } = await import("./threadsApi");
  const accounts = await getThreadsAccountsByUserId(userId);
  let totalFetched = 0;
  for (const account of accounts) {
    // アカウント単位で隔離：1アカウントのトークン失効等が他アカウントや
    // 後続処理（フォロワー記録・ヒット投稿アーカイブ）を巻き込まないようにする。
    let posts: Awaited<ReturnType<typeof getThreadsUserPosts>>;
    try {
      posts = await getThreadsUserPosts(account.accessToken, account.threadsUserId, 25);
    } catch (e) {
      console.error(`[DailyOps] 投稿一覧取得失敗 user=${userId} account=${account.id}:`, e);
      continue;
    }
    for (const post of posts) {
      // 投稿単位でも隔離：1投稿のインサイト取得失敗で残りを落とさない。
      try {
        const insights = await getThreadsPostInsights(account.accessToken, post.id);
        await upsertPostAnalytics({
          userId,
          threadsAccountId: account.id,
          threadsPostId: post.id,
          postContent: post.text || null,
          postPermalink: post.permalink || null,
          postedAt: post.timestamp ? new Date(post.timestamp) : null,
          impressions: insights.views,
          likes: insights.likes,
          replies: insights.replies,
          reposts: insights.reposts,
          fetchedAt: new Date(),
        });
        totalFetched++;
      } catch (e) {
        console.error(`[DailyOps] インサイト取得失敗 user=${userId} post=${post.id}:`, e);
      }
    }
  }
  return totalFetched;
}

/** 1ユーザー分のフォロワー数スナップショット */
async function snapshotFollowersForUser(userId: number): Promise<void> {
  const { getThreadsUserCounts } = await import("./threadsApi");
  const accounts = await getThreadsAccountsByUserId(userId);
  const today = jstDateString();
  for (const account of accounts) {
    try {
      const counts = await getThreadsUserCounts(account.accessToken, account.threadsUserId);
      // ★2026-09-21：取れての0（開設直後は実在する）と、取れなくての0を区別する。
      //   以前は区別が無く、取り口の誤り（threadsApi参照）で全件0になり、
      //   ここで毎回 continue していたため followerSnapshots が空のままだった。
      //   取得に失敗したときだけ、連携時に保存済みの値をフォールバックに使う。
      const followers = counts.ok ? counts.followersCount : (account.followersCount ?? -1);
      if (followers < 0) continue; // 取得も復元もできないときだけ記録しない
      await upsertFollowerSnapshot({
        userId,
        threadsAccountId: account.id,
        followersCount: followers,
        capturedOn: today,
      });
    } catch (e) {
      console.error(`[DailyOps] フォロワー取得失敗 user=${userId} account=${account.id}:`, e);
    }
  }
}

/**
 * 1ユーザー分のヒット投稿を全体アーカイブへ。
 * ヒット判定＝既存のstats.hitPostsと同じ「平均エンゲージメント超え」
 * ＋ノイズ対策（投稿5本以上・エンゲージメント10以上）。
 */
async function archiveHitPostsForUser(userId: number): Promise<number> {
  const { posts, avgEngagement } = await getPostAnalyticsWithEngagement(userId);
  if (posts.length < 5) return 0;
  const projects = await getUserProjects(userId);
  const businessType = projects?.[0]?.businessType ?? null;
  let archived = 0;
  for (const p of posts) {
    if (p.engagement <= avgEngagement || p.engagement < 10) continue;
    await upsertHitPostArchive({
      userId,
      threadsPostId: p.threadsPostId,
      businessType,
      postContent: p.postContent,
      impressions: p.impressions,
      likes: p.likes,
      replies: p.replies,
      reposts: p.reposts,
      engagement: p.engagement,
      postedAt: p.postedAt,
    });
    archived++;
  }
  return archived;
}

/** ① 日次アナリティクス収集ジョブ本体 */
export async function runAnalyticsSnapshotJob(): Promise<void> {
  const users = await getAllUsers();
  let processed = 0, fetched = 0, archivedTotal = 0;
  const { isSubscribed } = await import("./endedGuard");
  for (const user of users) {
    try {
      const accounts = await getThreadsAccountsByUserId(user.id);
      if (!accounts || accounts.length === 0) continue;
      // ★お申し込み前・ご契約が終わった方の数字は取りに行かない（2026-10-03）
      if (!(await isSubscribed(user.id))) continue;
      processed++;
      fetched += await fetchAndStoreAnalyticsForUser(user.id);
      await snapshotFollowersForUser(user.id);
      archivedTotal += await archiveHitPostsForUser(user.id);
    } catch (e) {
      console.error(`[DailyOps] analytics失敗 user=${user.id}:`, e);
    }
  }
  console.log(`[DailyOps] analytics_snapshot完了: ${processed}ユーザー / インサイト${fetched}件 / ヒット投稿アーカイブ${archivedTotal}件`);
}

/** ② 承認待ち放置防止ジョブ本体 */
export async function runApprovalReminderJob(): Promise<void> {
  // 固定投稿の下書きが7日以上放置されていれば取り下げる（通常の一覧に混ざり続けない。2026-09-11）
  try { const n = await cancelStalePinnedDrafts(7); if (n > 0) console.log(`[DailyOps] 古い固定投稿の下書きを取り下げ ${n}件`); } catch { /* 無視 */ }
  const overdue = await getOverdueAwaitingApprovalPosts();
  if (overdue.length === 0) {
    console.log("[DailyOps] 期限切れの承認待ちなし");
    return;
  }

  // ユーザーごとにまとめる
  const byUser = new Map<number, typeof overdue>();
  for (const post of overdue) {
    const list = byUser.get(post.userId) ?? [];
    list.push(post);
    byUser.set(post.userId, list);
  }

  for (const [userId, posts] of Array.from(byUser.entries())) {
    try {
      // 投稿時刻を「翌日の同時刻」へスライド（承認後に過去時刻で即投稿になるのを防ぐ）
      for (const post of posts) {
        if (!post.scheduledAt) continue;
        const next = new Date(post.scheduledAt);
        while (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
        await updateScheduledPostTime(post.id, next);
        // メールに載せる時刻がスライド前のままにならないよう手元も更新する
        post.scheduledAt = next;
      }
      const user = await getUserById(userId);
      if (!user?.email) continue;
      // メール内で本文を読み、その場で承認できる形に（放置による投稿ゼロを防ぐ）
      await sendApprovalDigestEmail({
        to: user.email,
        userId,
        // 3案（choiceGroupId）はメール側で「お選びください」の文面に切り替わる
        posts: posts.map((p) => ({ id: p.id, postContent: p.postContent, scheduledAt: p.scheduledAt, choiceGroupId: (p as any).choiceGroupId ?? null })),
        overdue: true,
      });
      console.log(`[DailyOps] 承認リマインド送信: user=${userId} ${posts.length}件`);
    } catch (e) {
      console.error(`[DailyOps] 承認リマインド失敗 user=${userId}:`, e);
    }
  }
}

/**
 * ③ コメント即応通知ジョブ本体（3時間おき）
 *
 * Threadsは「コメントへの返信が早いほど投稿が伸びる」仕組みのため、
 * 新着コメントに気づかず放置するのが一番もったいない。
 * 新着があれば本人へメールで知らせ、コメント管理ページ（AI返信つき）へ誘導する。
 */
export async function runCommentWatchJob(): Promise<void> {
  const { getThreadsComments } = await import("./threadsApi");
  const base = process.env.APP_BASE_URL || "https://threads-studio.com";
  const users = await getAllUsers();
  let notified = 0;

  const { isSubscribed } = await import("./endedGuard");
  for (const u of users) {
    try {
      const accounts = await getThreadsAccountsByUserId(u.id);
      if (!accounts || accounts.length === 0) continue;
      // ★お申し込み前・ご契約が終わった方にはコメントの通知・返信の文案を作らない（2026-10-03）。
      //   契約の判定はアカウントがある方だけにする（15分ごとに全員分を数えないように・2026-10-04 点検）
      if (!(await isSubscribed(u.id))) continue;
      const fullUser = await getUserById(u.id);
      if (!fullUser?.email) continue;

      // 前回確認以降のコメントだけを対象（初回は直近24時間）
      const since = fullUser.lastCommentCheckAt
        ? new Date(fullUser.lastCommentCheckAt)
        : new Date(Date.now() - 24 * 60 * 60 * 1000);

      const newComments: { text: string; username?: string; parent?: string; id?: string; shortcode?: string; accountId?: number; accountUsername?: string; hasReplyScope?: boolean }[] = [];
      for (const account of accounts) {
        try {
          const comments = await getThreadsComments(account.accessToken, account.threadsUserId, 30);
          for (const c of comments) {
            // 自分の返信・確認済み分は除外
            if (c.username && c.username === account.threadsUsername) continue;
            // ★Meta AI（@meta.ai）の公開返信は通知しない（2026-09-06 三上様指示）。
            //   「Meta AIに聞く返信」で自分から呼んだ回答や、第三者が呼んだ回答が
            //   毎回「コメントが届きました」になるのを防ぐ。
            if (c.username && /^meta\.ai$/i.test(String(c.username))) continue;
            if (!c.timestamp || new Date(c.timestamp) <= since) continue;
            newComments.push({
              text: c.text,
              username: c.username,
              parent: c.parent_post_text ?? undefined,
              id: c.id,
              shortcode: (c as any).shortcode ?? undefined,
              accountId: Number(account.id),
              accountUsername: String(account.threadsUsername || ""),
              hasReplyScope: (account as any).hasReplyScope !== false && (account as any).hasReplyScope !== 0,
            });
          }
        } catch (e) {
          console.error(`[CommentWatch] 取得失敗 user=${u.id} account=${account.id}:`, e);
        }
      }

      // 確認時刻は毎回更新（通知の重複防止）
      await updateUserLastCommentCheck(u.id, new Date());

      if (newComments.length === 0) continue;

      const previews = newComments.slice(0, 3).map((c) => `
        <div style="border-left:3px solid #10b981;padding:8px 12px;margin:8px 0;background:#f0fdf4;border-radius:0 8px 8px 0;">
          <p style="margin:0;font-size:14px;color:#111;">${(c.username ? '@' + c.username + '：' : '') + (c.text || '').slice(0, 120).replace(/</g, '&lt;')}</p>
          ${c.parent ? `<p style="margin:4px 0 0;font-size:11px;color:#6b7280;">（あなたの投稿「${c.parent.slice(0, 40).replace(/</g, '&lt;')}…」へのコメント）</p>` : ''}
        </div>`).join('');

      await sendEmail({
        to: fullUser.email,
        subject: `【Threads Studio】あなたの投稿にコメントが${newComments.length}件届いています`,
        html: `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;">
          <h2>コメントが届いています</h2>
          <p>あなたの投稿に新しいコメントが <strong>${newComments.length}件</strong> 届きました。</p>
          ${previews}
          <p style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:10px 14px;font-size:13px;">
            <strong>返信が早いほど、投稿はもっと多くの人に表示されます。</strong><br/>
            返信の文案はAIが作ります。文案をコピーして、Threadsアプリから返信してください。<br/>
            <span style="color:#6b7280;">※ ここから直接送信する機能は、Meta社の追加審査の承認待ちです。承認され次第、ボタンひとつで送れるようになります。</span>
          </p>
          <a href="${base}/comment-manager" style="display:inline-block;background:#10b981;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;margin:12px 0;">返信の文案を作る</a>
        </div>`,
      });
      notified++;

      // ★LINEには「返信の文案つきカード」を送り、1タップで返信できるようにする（2026-09-07）。
      //   返信権限があれば「この文で送る」（API）、無ければ「Threadsアプリで返信する」（投稿インテント）。
      try {
        const { getLineUserIdsForUser } = await import('./db');
        const lineIds = await getLineUserIdsForUser(u.id);
        if (lineIds.length > 0) {
          const { draftCommentReply, buildCommentReplyCards } = await import('./commentReply');
          const { pushMessages, sendCommentPush, liffUrl } = await import('./lineNotify');
          const storeName = (fullUser as any).storeName ?? null;
          const items: any[] = [];
          const { looksLikeSpamComment } = await import('../shared/commentSpam');
          for (const c of newComments.slice(0, 5)) {
            if (!c.id || !c.accountId) continue;
            // ★勧誘・出会い系には文案を作らない（AIも呼ばない）。2026-09-17 ご質問 #37
            const spam = looksLikeSpamComment(c.text, c.username ?? null);
            let draft = "";
            if (!spam) {
              try { draft = await draftCommentReply({ commentText: c.text, commenter: c.username ?? null, parentText: c.parent ?? null, storeName }); } catch { draft = ""; }
              if (!draft) continue;
            }
            items.push({ accountId: c.accountId, accountUsername: c.accountUsername, hasReplyScope: !!c.hasReplyScope, commentId: c.id, shortcode: c.shortcode ?? null, commenter: c.username ?? null, commentText: c.text, parentText: c.parent ?? null, draft, spam });
          }
          if (items.length > 0) {
            const msgs = await buildCommentReplyCards(items);
            for (const lineId of lineIds) await pushMessages(lineId, msgs);
          } else {
            const previews = newComments.slice(0, 3).map((c) => (c.username ? '@' + c.username + '：' : '') + (c.text || ''));
            const url = liffUrl('/comment-manager', base);
            for (const lineId of lineIds) await sendCommentPush(lineId, newComments.length, previews, url);
          }
        }
      } catch (e) {
        console.error(`[CommentWatch] LINE通知失敗 user=${u.id}:`, e);
      }
    } catch (e) {
      console.error(`[CommentWatch] 処理エラー user=${u.id}:`, e);
    }
  }
  console.log(`[CommentWatch] 完了: ${notified}ユーザーに新着コメント通知`);
}

/**
 * 代理店解約の引き継ぎ猶予が切れたクライアントを停止する。
 * 猶予中（takeoverPendingAt から TAKEOVER_GRACE_DAYS 以内）は何もしない。
 */
export async function runTakeoverExpiryJob(): Promise<void> {
  const { listTakeoverPendingClients, stopTakeoverClient } = await import("./db");
  const { takeoverExpired } = await import("../shared/takeover");
  const pending = await listTakeoverPendingClients();
  const now = new Date();
  const stopped: string[] = [];
  for (const c of pending) {
    if (!c.takeoverPendingAt || !takeoverExpired(c.takeoverPendingAt, now)) continue;
    try {
      await stopTakeoverClient(c.id);
      stopped.push(`${c.storeName || c.name || ''} <${c.email}>`);
    } catch (e) {
      console.error(`[TakeoverExpiry] 停止失敗 user=${c.id}:`, e);
    }
  }
  if (stopped.length > 0) {
    console.log(`[TakeoverExpiry] 猶予切れ${stopped.length}件を停止`);
    const { notifyOwner } = await import("./_core/notification");
    await notifyOwner({
      title: `引き継ぎ猶予切れ: クライアント${stopped.length}件を停止しました`,
      content: stopped.map((s) => `・${s}`).join("\n"),
    });
  }
}

/** スケジューラ初期化（_core/index.tsから呼ぶ） */
export function initDailyOpsSchedulers(): void {
  // 6:40 JST = 21:40 UTC — アカウント健全性（制限・停止の兆候／公開した投稿の消失）を自動投稿の前に点検
  cron.schedule("40 21 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runAccountHealthJob } = await import("./accountHealthJob");
    await runTrackedJob("account_health", runAccountHealthJob);
  });
  // 7:00 JST = 22:00 UTC
  cron.schedule("0 22 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    await runTrackedJob("analytics_snapshot", runAnalyticsSnapshotJob);
  });
  // 7:10 JST = 22:10 UTC — 代理店解約の引き継ぎ猶予切れチェック
  cron.schedule("10 22 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    await runTrackedJob("takeover_expiry", runTakeoverExpiryJob);
  });
  // 7:20 JST = 22:20 UTC — Univapayとの課金状態の照合（Webhook取りこぼしの保険）
  cron.schedule("20 22 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runBillingReconcileJob } = await import("./billingReconcile");
    await runTrackedJob("billing_reconcile", runBillingReconcileJob);
  });
  // 8:00 JST = 23:00 UTC
  cron.schedule("0 23 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    await runTrackedJob("approval_reminder", runApprovalReminderJob);
  });
  // 9:00 JST = 0:00 UTC — 登録したまま止まっている方へのメール案内（LINE未連携の方のみ）
  cron.schedule("0 0 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runOnboardingEmailJob } = await import("./onboardingEmailJob");
    await runTrackedJob("onboarding_email", runOnboardingEmailJob);
  });
  // 9:10 JST = 0:10 UTC — 友だち追加だけで止まっている方へのLINEご案内
  cron.schedule("10 0 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runLineFollowerNudgeJob } = await import("./lineFollowerNudgeJob");
    await runTrackedJob("line_follower_nudge", runLineFollowerNudgeJob);
  });
  // 7:40 JST = 22:40 UTC — 朝のまとめ通知（昨日の結果／お知らせ／きょうやること1つ／承認待ち）を1人1通。
  // ★2026-09-10 三上様指示「朝のLINEを2通にまとめる」：以前の 7:40 件数報告・8:30 次にやること・8:35 自動にしませんか を統合
  cron.schedule("40 22 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runMorningDigestJob } = await import("./morningDigestJob");
    await runTrackedJob("morning_digest", runMorningDigestJob);
  });
  // （停止）水曜 11:00 の「固定投稿の引用」再露出は、2026-09-11 三上様指示
  //   「通常の投稿に固定投稿のようなもの・リンク先へ促すものを入れない」により止めた。
  //   再開するときは quoteBoostJob.ts をここに戻す。
  // 10:00 JST = 1:00 UTC — 今日のMeta AI呼びかけ文を「Threadsアプリで投稿する」ボタン付きでお届け
  //   （APIからの投稿では @meta.ai がメンションにならないため、アプリから出していただく）
  cron.schedule("0 1 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runMetaAiCallPromptJob } = await import("./metaAiCallPrompt");
    await runTrackedJob("meta_ai_call_prompt", runMetaAiCallPromptJob);
  });
  // 9:30 JST = 0:30 UTC — しっとる社内への朝の報告（お客様には送らない）
  cron.schedule("30 0 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runOpsDigestJob } = await import("./opsDigestJob");
    await runTrackedJob("ops_digest", runOpsDigestJob);
  });
  // コメント即応：3時間おき（8〜23時JSTのみ＝深夜は通知しない）。
  // 高頻度ジョブなので起動時キャッチアップの対象外（次の回がすぐ来るため。
  // jobRunnerのレジストリには登録しない）。失敗通報はrunTrackedJobが担う。
  // ★2026-09-11 三上様指示「コメントは返信が早いほうがいい。入ったら即時通知」：3時間おき→15分おき（7:00〜21:45 JST）。
  //   本当の即時は Threads Webhook（/api/threads/webhook。Meta App Dashboard での登録が必要）。それまでの保険。
  cron.schedule("*/15 22-23,0-12 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    await runTrackedJob("comment_watch", runCommentWatchJob);
  });
  // ★期間限定の告知に付いたコメントへ予約ページを返す（5分おき・7:00〜21:55 JST・2026-10-11 三上様・server/promoCommentReply.ts）。
  //   期間（PROMOS）の外では何もしない。
  cron.schedule("*/5 22-23,0-12 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runPromoCommentReplyJob } = await import("./promoCommentReply");
    await runTrackedJob("promo_comment_reply", () => runPromoCommentReplyJob());
  });
  // ★承認待ちのまま時刻を過ぎた投稿を、その日の後ろへずらす（30分おき・7:00〜21:30 JST）。2026-09-11 三上様指示
  cron.schedule("*/30 22-23,0-12 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runAwaitingSlideJob } = await import("./awaitingSlideJob");
    await runTrackedJob("awaiting_slide", runAwaitingSlideJob);
  });
  // 月曜 9:05 JST = 0:05 UTC — 代理店向け：配下クライアントの週次まとめ（2026-09-11 三上様指示）
  cron.schedule("5 0 * * 1", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runAgencyWeeklyReportJob } = await import("./agencyReportJob");
    await runTrackedJob("agency_weekly_report", runAgencyWeeklyReportJob);
  });
  // 月曜 9:10 JST = 0:10 UTC — 同じ投稿に見せないルールの週次の見張り（2026-10-05 三上様「厳格にルール化」・server/repetitionMonitor.ts）。
  //   基準（shared/repetitionRules.ts M1〜M3）を超えたアカウントを運営にだけ知らせる。お客様には何も送らない。
  cron.schedule("10 0 * * 1", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runRepetitionMonitorJob } = await import("./repetitionMonitor");
    await runTrackedJob("repetition_monitor", runRepetitionMonitorJob);
  });
  // 毎朝 5:20 JST = 20:20 UTC — ネタの補充（2026-11-19 三上様「ネタ切れで同じような投稿ばかり…ならない仕組みを早急に」・server/materialHarvest.ts）。
  //   似た投稿が続く／ネタ帳が残り少ないアカウントだけ、ご本人の手直し投稿からお店の事実を拾ってネタ帳に足す。運営にだけ知らせる。
  cron.schedule("20 20 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runMaterialHarvestJob } = await import("./materialHarvest");
    await runTrackedJob("material_harvest", runMaterialHarvestJob);
  });
  // 月曜 4:40 JST = 日曜 19:40 UTC — 当たり型の週次の取り込み（2026-11-11・server/hitPatterns.ts）。よく読まれた・コメントが多い投稿から型だけを足す
  cron.schedule("40 19 * * 0", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runHitPatternRefreshJob } = await import("./hitPatterns");
    await runTrackedJob("hit_pattern_refresh", runHitPatternRefreshJob);
  });
  // 毎時5分（JST 6:05〜22:05 = UTC 21:05〜13:05）— 学習用アカウントの次の1時間分の投稿（1日30本・2026-10-10 三上様・server/learningBurstJob.ts）
  cron.schedule("5 21-23,0-13 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runLearningBurstJob } = await import("./learningBurstJob");
    await runTrackedJob("learning_burst", runLearningBurstJob);
  });
  // 毎日 9:20 JST = 0:20 UTC — リーチの傾向のまとめ（2026-10-07 三上様「傾向を早く」・10/10から毎日・server/learningReportJob.ts）。運営にだけ送る
  cron.schedule("20 0 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runLearningReportJob } = await import("./learningReportJob");
    await runTrackedJob("learning_report", runLearningReportJob);
  });
  // 8:10 JST = 23:10 UTC — 毎日5分の「交流」の案内（2026-10-20・server/engagementCoachJob.ts）。最初は運営の学習用アカウントの持ち主だけ
  cron.schedule("10 23 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runEngagementCoachJob } = await import("./engagementCoachJob");
    await runTrackedJob("engagement_coach", async () => { await runEngagementCoachJob(); });
  });
  // 18:00 JST = 9:00 UTC — まだ承認待ちの方へ「今日中に承認すれば今日公開できます」を1通
  cron.schedule("0 9 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runEveningApprovalReminderJob } = await import("./awaitingSlideJob");
    await runTrackedJob("evening_approval_reminder", runEveningApprovalReminderJob);
  });
  // 11:00 JST = 2:00 UTC — 動いていないお客様のフォロー（2026-09-25 三上様指示・server/clientFollowup.ts）。12/4〜 7日ごとに自動で送る（上限8回・CLIENT_FOLLOWUP_AUTO_OFF=1 で案を届ける形に戻る）。
  //   ご契約中で「投稿が出ない工程のまま3日」「設定は終わっているのに3日公開ゼロ」の方を、
  //   事実のまとめと送る文の案つきで三上様のLINEへ。三上様が「この文で送る」を押したものだけお客様へ届く。
  // ★Threads の機能の試し：日曜12:30（日本時間）に、よく読まれた自分の投稿を1本再投稿（shared/threadsFeatures.ts・10/28〜）
  cron.schedule("30 3 * * 0", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runWeeklyRepostJob } = await import("./threadsFeatureJobs");
    await runTrackedJob("weekly_repost", () => runWeeklyRepostJob());
  });

  cron.schedule("0 2 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runClientFollowupJob } = await import("./clientFollowup");
    await runTrackedJob("client_followup", runClientFollowupJob);
  });
  // 火曜 11:00 JST = 2:00 UTC — 有料会員向けの読み物（2026-09-29 三上様指示・server/newsletter.ts）。
  //   次の回の下見を三上様のLINEへ。「送る」を押した回だけ、有料会員（無料・解約ずみ・解約予約ありは除く）へ届く。
  //   9/29（火）を起点に1週間おき（同日「今日を起点として1週間おきに」。当初は木曜）。
  cron.schedule("0 2 * * 2", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runNewsletterJob } = await import("./newsletter");
    await runTrackedJob("newsletter_preview", runNewsletterJob);
  });
  // 水曜 11:30 JST = 2:30 UTC — 「できるようになったこと」の週1回のお知らせ（2026-11-02 三上様・server/featureUpdates.ts）。
  //   本番で動いたことを確かめた（verifiedAt あり）・まだ送っていない項目だけを三上様のLINEへ下見。0件の週は何もしない。
  //   「この内容で送る」を押した週だけお客様へ届く（読み物＝火曜11:00・◯✕＝月曜11:30・フォロー＝毎日11:00 と重ならない）。
  cron.schedule("30 2 * * 3", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runFeatureUpdatesJob } = await import("./featureUpdates");
    await runTrackedJob("feature_updates_preview", runFeatureUpdatesJob);
  });
  // 月曜 11:30 JST = 2:30 UTC — 案の◯✕アンケートを週1回（2026-09-29 三上様指示「型Bを定期的に」・server/draftSurveyWeekly.ts）。
  //   見送りが続き、公開もある方に8案を作り、三上様のLINEへ下見。「この8案を送る」を押したものだけお客様へ届く。
  cron.schedule("30 2 * * 1", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runWeeklySurveyJob } = await import("./draftSurveyWeekly");
    await runTrackedJob("weekly_draft_survey", runWeeklySurveyJob);
  });
  // 20:30 JST = 11:30 UTC — 見送りが続くお客様の徹底フォロー（2026-09-24 三上様指示）。
  //   共通点・理由をまとめ、ホームページから足す材料の案を作って三上様のLINEへ（押したものだけ反映）。
  //   夜に届けるのは、翌朝6時の生成までに「足す」を押せるようにするため。
  cron.schedule("30 11 * * *", async () => {
    const { runTrackedJob } = await import("./jobRunner");
    const { runDeclineFollowupJob } = await import("./declineFollowup");
    await runTrackedJob("decline_followup", runDeclineFollowupJob);
  });
  console.log("[DailyOps] Schedulers initialized (analytics 7:00 / approval 8:00 / next-action 8:30 / onboarding-mail 9:00 / line-nudge 9:10 / ops-digest 9:30 / comments 8:20-20:20 JST)");
}

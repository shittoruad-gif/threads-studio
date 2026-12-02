/**
 * Scheduled Post Executor
 *
 * Automatically executes scheduled posts at the specified time
 */

import * as db from "./db";
import { createAndPublishThread, splitThreadSegments, PartialThreadError } from "./threadsPost";
import { notifyOwner, sendEmail } from "./_core/notification";
import { refreshAccessToken } from "./threadsAuth";
import { toPublicErrorMessage, escapeHtml } from "../shared/sanitize";

const APP_BASE_URL = process.env.APP_BASE_URL || "https://threads-studio.com";

/**
 * 投稿失敗をユーザーへメール通知（欠点#5の解消）。
 * これがないと自動投稿が静かに失敗し、ユーザーは履歴を見ない限り気づけない。
 * ベストエフォート（送信失敗は握りつぶす）。
 */
type FailureKind = 'failed' | 'reauth' | 'partial';

async function notifyUserPostFailure(
  userId: number,
  errorMessage: string,
  kind: FailureKind = 'failed',
): Promise<void> {
  try {
    const user = await db.getUserById(userId);
    if (!user?.email) return;

    let subject: string;
    let heading: string;
    let body: string;
    let cta: { label: string; href: string };

    if (kind === 'reauth') {
      // トークン失効・更新失敗：再連携しないと自動投稿が止まり続ける
      subject = "【Threads Studio】Threads連携が切れ、投稿が公開できませんでした（再連携のお願い）";
      heading = "Threads連携が切れています";
      body = `予約・自動投稿をThreadsに公開できませんでした。Threads連携の有効期限切れ、またはThreads側で連携が解除された可能性があります。<br>このままだと<strong>以降の自動投稿も停止</strong>します。お手数ですが再連携をお願いします。`;
      cta = { label: "再連携する", href: `${APP_BASE_URL}/threads-connect` };
    } else if (kind === 'partial') {
      // 連続投稿の部分成功：メインは公開済み。再投稿は不要（二重投稿防止）
      subject = "【Threads Studio】連続投稿の一部が公開されませんでした";
      heading = "連続投稿の続きが一部公開されませんでした";
      body = `メイン（1件目）の投稿は<strong>正常に公開されています</strong>が、続き（2件目以降）の一部が公開できませんでした。<br><strong>同じ投稿を作り直して再投稿しないでください</strong>（メインが二重に投稿されます）。続きを足したい場合は、Threads上で該当投稿に手動で返信する形をおすすめします。`;
      cta = { label: "投稿履歴を確認", href: `${APP_BASE_URL}/post-history` };
    } else {
      subject = "【Threads Studio】投稿の公開に失敗しました";
      heading = "投稿の公開に失敗しました";
      body = `予約・自動投稿のThreadsへの公開に失敗しました。一時的なエラーのことが多いです。ダッシュボードからご確認ください。`;
      cta = { label: "投稿履歴を確認", href: `${APP_BASE_URL}/post-history?status=failed` };
    }

    // 生のAPIエラー（コード番号・JSON）をそのまま見せず、行動できる日本語文言に変換する。
    // 元のエラーは呼び出し側の console.error / notifyOwner に残る（運用追跡用）。
    const friendlyDetail = escapeHtml(toPublicErrorMessage(errorMessage));

    await sendEmail({
      to: user.email,
      subject,
      html: `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;">
        <h2>${heading}</h2>
        <p>${body}</p>
        <p style="color:#666;font-size:13px;">詳細: ${friendlyDetail}</p>
        <a href="${cta.href}" style="display:inline-block;background:#10b981;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;margin:16px 0;">${cta.label}</a>
      </div>`,
    });
  } catch (err: any) {
    console.error(`[Scheduled Post] Failed to notify user ${userId}:`, err?.message);
  }
}

// 「処理中」のまま放置された投稿を pending に戻すまでの猶予。
// 連続投稿(ツリー)はセグメント間に遅延＋トークン更新で時間がかかるため、
// 実際の処理時間より十分長く取り、処理中の投稿を誤って再投入して二重投稿になる
// レースを避ける。
const PROCESSING_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Reset stuck processing posts back to pending
 */
async function resetStuckProcessingPosts() {
  try {
    const stuckPosts = await db.getStuckProcessingPosts(PROCESSING_TIMEOUT_MS);
    for (const post of stuckPosts) {
      await db.updateScheduledPost(post.id, { status: 'pending' });
      console.log(`[Scheduled Post] Reset stuck post ${post.id} from processing to pending`);
    }
  } catch (error) {
    console.error('[Scheduled Post] Error resetting stuck posts:', error);
  }
}

/**
 * Execute pending scheduled posts
 */
export async function executePendingPosts() {
  const now = new Date();

  try {
    // Reset posts stuck in processing state
    await resetStuckProcessingPosts();

    // ★「見送りを押さなければ公開する」設定の方は、予定時刻を過ぎた承認待ちをそのまま公開へ（2026-09-12）
    try {
      const r = await db.promoteSoftApprovedDuePosts();
      if (r.promoted > 0 || r.expired > 0) console.log(`[Scheduled Post] 見送りなしのため公開へ: ${r.promoted}件／日をまたいだ承認待ちを見送り: ${r.expired}件`);
    } catch (e) { console.warn(`[Scheduled Post] soft-approval promote failed: ${(e as Error)?.message}`); }

    // Get all pending posts that are due
    const posts = await db.getPendingScheduledPosts();

    if (!posts || posts.length === 0) {
      return { executed: 0, failed: 0 };
    }

    let executed = 0;
    let failed = 0;

    // ★同じアカウントの投稿どうしを25分あける（shared/publishTiming.ts deferForSpacing・2026-12-02）。
    //   予定の早いものから公開し、この回で公開に進めたアカウントは覚えておく（同じ回の2本目をずらす）。
    posts.sort((a, b) => new Date(a.scheduledAt as any).getTime() - new Date(b.scheduledAt as any).getTime());
    const startedInThisRun = new Map<number, Date>();
    const { deferForSpacing } = await import("../shared/publishTiming");

    for (const post of posts) {
      try {
        // 自動の投稿だけをずらす（ご本人が手で出す投稿・固定投稿・返信は、押した時刻のまま）
        if (post.source === 'auto' && post.angle !== 'pinned' && !post.replyToThreadsId && post.threadsAccountId) {
          const acc = Number(post.threadsAccountId);
          const inRun = startedInThisRun.get(acc) ?? null;
          let last = inRun;
          // 調べられなければ今まで通り公開する（この守りで公開を止めない）
          if (!last) { try { last = await db.getAccountLastPublishedAt(acc); } catch { last = null; } }
          const to = deferForSpacing(new Date(), last);
          if (to) {
            await db.updateScheduledPost(post.id, { scheduledAt: to });
            console.log(`[Scheduled Post] 同じアカウントの直前の公開から25分あけるため後ろへ: post=${post.id} account=${acc} → ${new Date(to.getTime() + 9 * 3600_000).toISOString().slice(11, 16)}（JST）`);
            continue;
          }
        }
        // ★2026-09-10 三上様指示「ユーザーがOKを出したら、そのまま投稿される形に」。
        //   以前は新規の最初の3本を運営が「送る」を押すまで公開しなかったが、押す人がいない日に
        //   承認済みの投稿が3本止まったため撤廃。adminReviewRequired は管理画面の「参考に読む」印としてだけ残す。
        // ★#3 アトミック CAS で処理権を取得（他のワーカーと競合した場合は false）。
        //   失敗（既に他で処理済み）ならこの投稿はスキップ → 二重送信を防止。
        const claimed = await db.claimScheduledPost(post.id);
        if (!claimed) {
          console.log(`[Scheduled Post] Post ${post.id} already claimed by another worker, skipping`);
          continue;
        }

        // Get Threads account
        const account = await db.getThreadsAccountById(post.threadsAccountId);

        if (!account) {
          await db.updateScheduledPost(post.id, {
            status: 'failed',
            errorMessage: 'Threads account not found'
          });
          failed++;
          // 連携アカウントが見つからない＝連携が外れている。再連携を促す。
          await notifyUserPostFailure(post.userId, 'Threads連携が見つかりませんでした', 'reauth');
          continue;
        }

        // ★連携を解除されたアカウント（isActive=0）の予約は、公開を試みずに見送る（2026-09-18）。
        //   連携解除は deleteThreadsAccount が isActive=0 にしてアクセストークンを空にするだけで、
        //   行は残る。getThreadsAccountById は isActive を見ないため、上の !account をすり抜けて
        //   空のトークンで公開しに行き、Threads から
        //   「Invalid OAuth 2.0 Access Token」という、お客様には意味の分からない失敗が返っていた。
        //   （森様・2026-09-17 の投稿 #1573。別のアカウントにつなぎ替えようと解除された直後だった）
        if (!account.isActive) {
          await db.updateScheduledPost(post.id, {
            status: 'canceled',
            errorMessage: 'Threadsアカウントの連携が解除されているため見送り',
          });
          console.log(`[Scheduled Post] 連携解除ずみのため見送り: post=${post.id} account=${account.id}`);
          continue;
        }

        // ★アカウントごとの書かない言葉（shared/accountBannedWords.ts・2026-10-18）。自動の投稿に残っていたら公開しない。
        //   Moveact 玉島（acc10）の「マシン」。生成の時点でも止めているが、承認待ちに残っていた分・他の経路の分の最後の関門。
        //   ご本人が手で書いた投稿（manual など）は止めない。
        if (post.source === 'auto') {
          const { findAccountBannedWord } = await import('../shared/accountBannedWords');
          const hit = findAccountBannedWord(account.id, post.postContent);
          if (hit) {
            await db.updateScheduledPost(post.id, {
              status: 'canceled',
              errorMessage: `このアカウントでは書かない言葉「${hit}」が入っていたため公開を見送り（運営の方針）`,
            });
            console.warn(`[Scheduled Post] 書かない言葉「${hit}」のため見送り: post=${post.id} account=${account.id}`);
            continue;
          }
        }

        // ★使える契約が無い方の投稿は公開しない（2026-10-03）。
        //   氷見様：解約後に自動の投稿が2本公開されていた。フリープラン廃止（三上様「1で進めて」）で、
        //   お申し込み前の方にも投稿の機能は無いため、自動・手動・固定投稿・イベント告知を問わず止める。
        //   ただしお支払い確認中（決済失敗）の方は、今までどおり公開する（2026-10-04 点検）。
        if (!(await db.hasServiceAccess(post.userId)) && !(await db.isInDunning(post.userId))) {
          const ended = await db.isEndedCustomer(post.userId);
          await db.updateScheduledPost(post.id, {
            status: 'canceled',
            errorMessage: ended ? 'ご契約が終了しているため投稿を見送り' : 'お申し込み前のため投稿を見送り',
          });
          console.log(`[Scheduled Post] 使える契約が無いため見送り: post=${post.id} user=${post.userId}`);
          continue;
        }

        // Check token expiration and attempt refresh if expiring soon (within 24 hours)
        let accessToken = account.accessToken;
        const expiresAt = account.tokenExpiresAt ? new Date(account.tokenExpiresAt) : null;

        if (expiresAt) {
          const hoursUntilExpiry = (expiresAt.getTime() - now.getTime()) / (1000 * 60 * 60);

          if (hoursUntilExpiry <= 0) {
            // Token already expired - attempt refresh
            try {
              const refreshed = await refreshAccessToken(account.accessToken);
              if (refreshed) {
                accessToken = refreshed.access_token;
                // ★#5 リフレッシュしたトークンを必ず DB にも保存する。
                //   これがないと毎回失効トークンで refresh しに行く無限ループになる。
                await db.updateThreadsAccountToken(
                  account.id,
                  refreshed.access_token,
                  refreshed.expires_in,
                );
                console.log(`[Scheduled Post] Refreshed expired token for account ${account.id} (persisted)`);
              } else {
                await db.updateScheduledPost(post.id, {
                  status: 'failed',
                  errorMessage: 'Access token expired and refresh failed'
                });
                failed++;
                // ★無音失敗を防ぐ：トークン失効＋更新失敗は再連携が必要
                await notifyUserPostFailure(post.userId, 'アクセストークンが失効し、自動更新にも失敗しました', 'reauth');
                continue;
              }
            } catch {
              await db.updateScheduledPost(post.id, {
                status: 'failed',
                errorMessage: 'Access token expired and refresh failed'
              });
              failed++;
              // ★無音失敗を防ぐ：トークン失効＋更新失敗は再連携が必要
              await notifyUserPostFailure(post.userId, 'アクセストークンが失効し、自動更新にも失敗しました', 'reauth');
              continue;
            }
          } else if (hoursUntilExpiry <= 24) {
            // Token expiring soon - refresh proactively
            try {
              const refreshed = await refreshAccessToken(account.accessToken);
              if (refreshed) {
                accessToken = refreshed.access_token;
                // ★#5 同上：DB にも保存
                await db.updateThreadsAccountToken(
                  account.id,
                  refreshed.access_token,
                  refreshed.expires_in,
                );
                console.log(`[Scheduled Post] Proactively refreshed token for account ${account.id} (persisted)`);
              }
            } catch {
              // Continue with existing token if refresh fails
            }
          }
        }

        // ユーザー設定（トピックタグ・追い投稿）と店舗情報を取得
        const postUser = await db.getUserById(post.userId);
        const postProject = await db.getProjectById(post.projectId);

        // 返信作成権限の有無（2026-08-30審査で threads_manage_replies のみ非承認。
        // 新規連携のトークンには権限が無いため、返信を伴う処理は出し分ける）
        const canReply = (account as any).hasReplyScope !== false;

        // ★1日の上限（2026-09-13 三上様決定 R1）。全アカウントに「契約本数＋補填分」の上限を掛ける。
        //   9/12 に Moveact 10件・しっとる公式 8件・滝本様 8件・岩根様 8件が公開された（歴の長いアカウントに上限が無かった）。
        //   慣らし運転中・冷却中は今までどおり Threads の実測（ご本人の手動投稿を含む）で見る。
        //   上限を超えた分は見送りにせず翌日の同じ時刻へ送る（翌朝の生成は「翌日へ送られた分」を先に数える）。
        //   R8：冷却中の通知は「投稿が消されたため◯/◯まで1日1件」（「連携1日目の慣らし運転」と出ていた誤りを直す）。
        if (post.source === 'auto' && !(post as any).replyToThreadsId && !(post as any).quotePostId) {
          try {
            const { dailyCapDecision, threadsPostsTodayCount, sendDeferredNotice } = await import('./dailyCapCheck');
            const dc = await dailyCapDecision({ ...(account as any), accessToken }, post.userId);
            let todayCount = 0;
            if (dc.strict) {
              todayCount = await threadsPostsTodayCount(accessToken, account.threadsUserId);
            } else {
              todayCount = await db.countAccountAutoPostsPostedToday(account.id);
            }
            if (todayCount >= dc.cap) {
              // ★時刻を決めてあるアカウント（fixedPostHours）は翌日の決めた時刻へ。決めていなければ nextDaySameTime と同じ
              const { deferredPostTime } = await import('./fixedPostHoursCheck');
              const at = await deferredPostTime(account as any, post.scheduledAt, post.id, Date.now());
              const { jstDateString } = await import('../shared/accountRamp');
              await db.moveScheduledPostToDay(post.id, at, jstDateString(0, at.getTime()));
              // 取り出した時点で「処理中」にしているので、公開待ちに戻す（戻さないと10分間「処理中」と表示される）
              await db.updateScheduledPost(post.id, { status: 'pending' } as any);
              console.log(`[Scheduled Post] daily cap (${dc.reason}): account ${account.id} today=${todayCount} cap=${dc.cap} → post ${post.id} moved to ${new Date(at.getTime() + 9 * 3600e3).toISOString().slice(0, 16)} JST`);
              // ★お知らせはやさしい言葉で1日1通（shared/approvalLead.ts・先に回す処理 deferOverCapToday と共有・2026-11-01）
              await sendDeferredNotice(account, post.userId, dc, todayCount, [{ head: String(post.postContent ?? ''), from: post.scheduledAt, to: at }]);
              continue;
            }
          } catch (e) { console.warn(`[Scheduled Post] daily cap check skipped: ${(e as Error)?.message}`); }
        }

        let result: { id: string };
        // ★ローカルQA（QA_SAFE_MODE=1）では本物のThreadsへ出さない（返信も含む・2026-12-02 夜間整備）。
        //   ローカルのDBに本番から写した連携の鍵が残っており、検証で実行ジョブを直接呼んだら
        //   自社の玉島アカウントへ試験の文が公開された。サーバーの定期ジョブは止めてあったが、直接の呼び出しは素通りだった。
        if (process.env.QA_SAFE_MODE === '1') {
          await db.updateScheduledPost(post.id, { status: 'pending' });
          console.log(`[Scheduled Post] QA_SAFE_MODE のため公開しません: post=${post.id}`);
          continue;
        }
        if ((post as any).replyToThreadsId) {
          if (!canReply) {
            // 権限の無いアカウントで返信を試みるとAPIエラーになるだけなので、静かに取り下げる
            await db.updateScheduledPost(post.id, {
              status: 'canceled',
              errorMessage: '返信機能はMeta審査の承認待ちのため、この投稿（返信）は取り消しました。',
            });
            console.log(`[Scheduled Post] reply post ${post.id} canceled (返信権限なし account=${account.id})`);
            continue;
          }
          // ★追い投稿：新規投稿ではなく、元投稿への「返信」として公開する
          //   （自分の投稿にひとこと足すと、タイムラインで再浮上しやすくなる）
          const { createAndPublishPost } = await import('./threadsPost');
          result = await createAndPublishPost({
            accessToken,
            threadsUserId: account.threadsUserId,
            text: (post.postContent || '').slice(0, 480),
            mediaType: 'TEXT',
            replyToId: (post as any).replyToThreadsId,
          });
        } else {
          // Post to Threads
          // ★ツリー（続きの投稿）は本物の返信チェーンとして連続投稿する。
          //   postContent が区切りを含めば複数投稿に分割、無ければ単一投稿。
          //   各セグメントは個別投稿なので500字制限による切り捨ては起きない。
          let segments = splitThreadSegments(post.postContent || '');
          if (!canReply && segments.length > 1) {
            // ツリーの2本目以降は「返信」として作られる。権限が無い間は1本目だけ公開する
            console.log(`[Scheduled Post] post ${post.id}: ツリー${segments.length}本→権限承認待ちのため1本目のみ公開`);
            segments = segments.slice(0, 1);
          }
          // ★ツリーの試し（2026-11-02 三上様・shared/treeTrial.ts）：学習用の3アカウントだけ、期間中は id の偶奇で
          //   「最初の1文を1本目・残りを返信」の形と、ふつうの1本を交互に出す。お客様のアカウントは変えない。
          //   写真・動画・アンケート・クイズの投稿と、分けられない本文はふつうのまま。
          if (segments.length === 1 && canReply && post.source === 'auto'
            && !(post as any).mediaItemId && !(post as any).pollOptions && !(post as any).quotePostId
            && (post as any).angle !== 'spoiler_quiz') {
            const { inTreeTrial, treeArm, treeSplit } = await import('../shared/treeTrial');
            if (inTreeTrial(Number(post.threadsAccountId)) && treeArm(Number(post.id)) === 'tree') {
              const split = treeSplit(segments[0]);
              if (split) {
                segments = split;
                console.log(`[Scheduled Post] post ${post.id}: ツリーの試し→2本に分けて公開`);
              }
            }
          }
          // ★ツリーの利点を生かした投稿の試し（2026-11-21 三上様・shared/treeDesign.ts）：学習用の3アカウントだけ、
          //   ツリー向けの型で書いた投稿（experimentKey=tree_*）を、id で「フック／中身／（案内）に分ける・1本のまま」を交互に出す。
          //   お客様のアカウントは対象外（treeDesignSegments がアカウントの番号と目印の両方を見て null を返す）。
          if (segments.length === 1 && post.source === 'auto' && !(post as any).mediaItemId && !(post as any).pollOptions && !(post as any).quotePostId) {
            const { treeDesignSegments } = await import('../shared/treeDesign');
            const td = treeDesignSegments({ experimentKey: (post as any).experimentKey, threadsAccountId: Number(post.threadsAccountId), id: Number(post.id), text: segments[0] });
            if (td && (td.segments.length === 1 || canReply)) {
              segments = td.segments;
              console.log(`[Scheduled Post] post ${post.id}: ツリー設計の試し→${td.arm === 'tree' ? `${td.segments.length}本に分けて公開` : '1本のまま'}${td.offer ? '（案内あり）' : ''}`);
            }
          }
          // トピックタグ：お客様には付けない。学習用アカウントだけ期間中に「本文に合う言葉を付ける／付けない」を交互に
          //   （2026-10-18 三上様・shared/topicTagTrial.ts。7/5〜は店舗の悩みワードを全投稿に同じく付けていた）
          const topicTag = (await import('../shared/topicTagTrial')).scheduledPostTopicTag({
            threadsAccountId: Number(post.threadsAccountId),
            postId: Number(post.id),
            text: segments[0] ?? '',
            area: (postProject as any)?.area ?? null,
            userAutoTopicTag: postUser?.autoTopicTag,
          });
          // ★Threads の機能（2026-09-28・shared/threadsFeatures.ts）：アンケートの選択肢／クイズの答えを隠す。
          //   決まりに合わなければ付けずに、ふつうの投稿として出す（投稿そのものは止めない）。
          const { parsePollOptions, pollAttachment, spoilerEntities, SPOILER_QUIZ_ANGLE_ID } = await import('../shared/threadsFeatures');
          let pollOpts: string[] | null = null;
          try { pollOpts = (post as any).pollOptions ? parsePollOptions(JSON.parse((post as any).pollOptions)) : null; } catch { pollOpts = null; }
          const spoilers = (post as any).angle === SPOILER_QUIZ_ANGLE_ID ? spoilerEntities(segments[0] ?? '') : null;
          if (!post.replyToThreadsId) startedInThisRun.set(Number(post.threadsAccountId), new Date());
          result = await createAndPublishThread(
            {
              accessToken, threadsUserId: account.threadsUserId, topicTag, quotePostId: (post as any).quotePostId || undefined,
              // ★写真・動画（2026-10-26・server/mediaItems.ts）。取り出せなければ文章だけ
              media: await (async () => {
                const mid = Number((post as any).mediaItemId || 0);
                if (!mid) return null;
                const mi = await import('./mediaItems');
                const m = await mi.getMediaForPost(mid).catch(() => null);
                return m ? { kind: m.kind === 'video' ? 'video' as const : 'image' as const, url: mi.mediaPublicUrl(m) } : null;
              })(),
              pollAttachment: pollOpts ? pollAttachment(pollOpts) : undefined,
              textEntities: spoilers ?? undefined,
              // 場所のタグ・Instagramストーリーズ同時シェア（その権限で連携したアカウントだけ）
              ...(await (async () => {
                const { hasExtraScope, LOCATION_SCOPE, IG_SHARE_SCOPE } = await import('./threadsAuth');
                const a: any = account;
                return {
                  locationId: a.locationId && hasExtraScope(a.grantedExtraScopes, LOCATION_SCOPE) ? String(a.locationId) : undefined,
                  crossreshareToIg: a.shareToIgStories && hasExtraScope(a.grantedExtraScopes, IG_SHARE_SCOPE) ? true : undefined,
                };
              })()),
            },
            segments,
          );
        }

        // Update status to posted
        await db.updateScheduledPost(post.id, {
          status: 'posted',
          postedAt: now,
          // 実績学習用：どの切り口の投稿がどれだけ見られたかを後から突き合わせる
          publishedThreadsPostId: result.id,
        });

        executed++;
        console.log(`[Scheduled Post] Successfully published post ${post.id} to Threads (${result.id})`);

        // ★「Meta AIに聞く」返信（shared/metaAiAsk.ts）：本文の公開直後に、
        //   自分の投稿へ「@meta.ai ＋一般的な質問」を1件返信する。
        //   Meta AIが公開で答え、スレッドに会話ができる。付加機能なので失敗しても本体は成功扱い。
        if ((post as any).metaAiAskText && !(post as any).replyToThreadsId) {
          if (canReply) {
            try {
              const { createAndPublishPost } = await import('./threadsPost');
              const ask = await createAndPublishPost({
                accessToken,
                threadsUserId: account.threadsUserId,
                text: String((post as any).metaAiAskText).slice(0, 480),
                mediaType: 'TEXT',
                replyToId: result.id,
              });
              console.log(`[Scheduled Post] Meta AIに聞く返信を投稿 post=${post.id} (reply=${ask.id})`);
            } catch (e) {
              console.error(`[Scheduled Post] Meta AIに聞く返信に失敗 post=${post.id}:`, e);
            }
          } else {
            console.log(`[Scheduled Post] Meta AIに聞く返信をスキップ post=${post.id}（返信権限の承認待ち）`);
          }
        }

        // ★固定投稿のLINE URLコメント：固定投稿（angle='pinned'）の公開直後に、
        //   自分の投稿へ1件だけ返信し、公式LINEのURLを添付する。
        //   本文にURLを貼るとThreadsで到達が落ちるため、本文は「コメント欄から」へ誘導し、
        //   実際のURLはこのコメントに置く（固定投稿の集客導線の要）。
        //   公式LINEが未登録なら出さない（辿り着けない窓口へ誘導しない）。
        if ((post as any).angle === 'pinned' && !(post as any).replyToThreadsId) {
          try {
            const { attachLineUrlComment } = await import('./pinnedPostFlow');
            if (canReply) {
              const replyId = await attachLineUrlComment({
                accessToken,
                threadsUserId: account.threadsUserId,
                rootThreadsPostId: result.id,
                project: postProject as any,
              });
              if (replyId) console.log(`[Scheduled Post] Pinned LINE comment posted for post ${post.id} (reply=${replyId})`);
              else console.log(`[Scheduled Post] pinned LINE comment skipped for post ${post.id} (公式LINE未登録)`);
            } else {
              // ★返信権限（threads_manage_replies）がMeta審査の承認待ちのアカウントでは
              //   自動でコメントを付けられない。黙ってスキップすると本文が
              //   「コメント欄のリンクから」と案内しているのにリンクが無い投稿になるため、
              //   コピーして貼るだけのコメント文をLINEでお渡しし、手動1回で済むようにする。
              const { parseProjectLinks, pickPinnedDestination } = await import('../shared/projectLinks');
              const links = parseProjectLinks((postProject as any)?.links || null);
              // ★公式LINEに限らず、登録されている案内先（予約ページ・HP等）を使う（2026-09-04）
              const dest = pickPinnedDestination(links);
              if (dest) {
                const { pushMessages } = await import('./lineNotify');
                const targets = await db.getLineUserIdsForUser(post.userId);
                for (const to of targets) {
                  await pushMessages(to, [
                    { type: 'text', text:
                      '固定投稿を公開しました。あとひとつだけお願いがあります。\n\n' +
                      `${dest.channelName}へのリンクを自動でコメントする機能が、現在Meta社の審査の承認待ちです。\n` +
                      'お手数ですが、Threadsアプリで先ほどの固定投稿を開き、下の文をそのままコメントしてください。' },
                    { type: 'text', text: `${dest.commentLead}\n${dest.link.url}` },
                    // ★「返信を追加」という言葉はアプリに無く、どこを押すのか聞かれた（2026-10-05 #53）。押す場所を書く
                    { type: 'text', text: `やり方：上の文を長押しでコピー → Threadsアプリで固定投稿の下にある吹き出しのマーク（返信）を押す → 入力欄に貼り付けて「投稿する」、で完了です。\nこのコメントが、固定投稿から${dest.channelName}へつながる入口になります。` },
                  ]);
                }
                console.log(`[Scheduled Post] 固定投稿のコメント: 手動用の案内を送付 post=${post.id} 案内先=${dest.link.type} (返信権限の承認待ち)`);
              }
            }
          } catch (e) {
            // コメントは付加機能。失敗しても本体投稿は成功として扱う。
            console.error(`[Scheduled Post] pinned LINE comment failed for post ${post.id}:`, e);
          }
        }

        // ★流入計測コメント：自動投稿のメイン公開直後に、自分の投稿へ1件だけ返信し、
        //   お問い合わせキーワードを案内する。
        //   - キーワードは自然な一言をローテーション（数字コードは違和感があるため不使用）。
        //     同日の3投稿は連番IDのため必ず別の言葉になり、「言葉×日付」で
        //     どの投稿から何人来たかをLINE受信箱から判別できる。
        //   - 各キーワードにはLINE側（Keiro）の部分一致自動応答を用意しておくこと。
        if (post.source === 'auto' && !(post as any).replyToThreadsId &&
          (post as any).angle !== 'meta_ai_call' && (post as any).angle !== 'quote_pinned' // ★Meta AI呼びかけ・引用投稿には計測コメントを付けない
        ) {
          try {
            const { inquiryCommentText } = await import('../shared/inquiryKeywords');
            const { parseProjectLinks } = await import('../shared/projectLinks');
            const { isLocalCatchmentBusiness } = await import('../shared/businessScope');

            // ★案内先は登録済みリンクから判断する。
            //   公式LINEが登録されていなければコメント自体を出さない
            //   （辿り着けない窓口へ誘導しない）。合言葉も業種で出し分け、
            //   来店を伴わない事業者に「予約」「空き状況」と言わせない。
            if (!canReply) throw new Error('__NO_LINE_LINK__'); // 返信権限が無い間は計測コメントを出さない（正常スキップ扱い）
            // ★リンク付きの自己コメントは1アカウント1日1回まで・冷却期間中は出さない（2026-09-12 スパム判定対策）
            {
              const { inCooldown } = await import('../shared/accountRamp');
              const fullAcct: any = await db.getThreadsAccountById(Number(post.threadsAccountId)).catch(() => null);
              if (fullAcct && inCooldown(fullAcct)) throw new Error('__NO_LINE_LINK__');
              const postedToday = await db.countAccountPostsPostedToday(Number(post.threadsAccountId)).catch(() => 99);
              if (postedToday > 1) { console.log(`[Scheduled Post] inquiry comment skipped for post ${post.id}（本日2件目以降）`); throw new Error('__NO_LINE_LINK__'); }
            }
            const links = parseProjectLinks((postProject as any)?.links || null);
            const hasLineLink = links.some((l) => l.type === 'line' && !!l.url);
            const commentText = inquiryCommentText(post.id, {
              hasLineLink,
              isLocalBusiness: isLocalCatchmentBusiness((postProject as any)?.businessType),
            });
            if (!commentText) {
              console.log(`[Scheduled Post] inquiry comment skipped for post ${post.id} (公式LINE未登録)`);
              throw new Error('__NO_LINE_LINK__');
            }
            const { createAndPublishPost } = await import('./threadsPost');
            const reply = await createAndPublishPost({
              accessToken,
              threadsUserId: account.threadsUserId,
              text: commentText,
              mediaType: 'TEXT',
              replyToId: result.id,
            });
            console.log(`[Scheduled Post] Inquiry comment posted for post ${post.id} (reply=${reply.id})`);
          } catch (e) {
            if ((e as Error)?.message === '__NO_LINE_LINK__') { /* 案内先が無いので出さない（正常） */ } else
            // コメントは計測用の付加機能。失敗しても本体投稿は成功として扱う。
            console.error(`[Scheduled Post] inquiry comment failed for post ${post.id}:`, e);
          }
        }

        // ★追い投稿の自動作成：自動投稿のメイン投稿が公開できたら、
        //   公開20〜35分後に「ひとこと返信」を予約（設定ONのユーザーのみ。2026-09-07 6時間後から変更）。
        //   承認モードONの人は承認待ちに入れて、勝手に公開しない。
        if (
          post.source === 'auto' &&
          !(post as any).replyToThreadsId &&
          (post as any).angle !== 'meta_ai_call' && (post as any).angle !== 'quote_pinned' && // ★Meta AI呼びかけ・引用投稿には追い投稿を付けない
          postUser?.autoFollowUpEnabled !== false &&
          canReply
        ) {
          try {
            const { buildFollowUpContent, computeFollowUpTime } = await import('./reachBoost');
            await db.createScheduledPost({
              userId: post.userId,
              projectId: post.projectId,
              threadsAccountId: post.threadsAccountId,
              postContent: buildFollowUpContent(postProject?.mainProblem, post.id),
              scheduledAt: computeFollowUpTime(now),
              status: postUser?.autoPostRequireApproval ? 'awaiting_approval' : 'pending',
              source: 'auto',
              replyToThreadsId: result.id,
            } as any);
            console.log(`[Scheduled Post] Follow-up bump scheduled for post ${post.id} (root=${result.id})`);
          } catch (e) {
            console.error(`[Scheduled Post] follow-up creation failed for post ${post.id}:`, e);
          }
        }

      } catch (error) {
        console.error(`[Scheduled Post] Failed to publish post ${post.id}:`, error);

        // ★連続投稿の途中失敗：メイン投稿は公開済みなので「投稿済み(一部欠け)」として扱い、
        //   再試行でメインを二重投稿しないようにする（冪等性 / 欠点#5対策）。
        if (error instanceof PartialThreadError) {
          await db.updateScheduledPost(post.id, {
            status: 'posted',
            postedAt: now,
            publishedThreadsPostId: error.rootId,
            errorMessage: `メイン投稿は公開済みですが、続きの投稿が一部失敗しました（${error.message}）。重複投稿を避けるため再試行は行いません。`,
          });
          executed++;
          console.warn(`[Scheduled Post] Post ${post.id} partially published (root=${error.rootId}).`);
          // ユーザーには「メインは公開済み・続きが一部失敗（再投稿しないで）」を正確に通知
          await notifyUserPostFailure(post.userId, error.message, 'partial');
          continue;
        }

        const errMsg = error instanceof Error ? error.message : 'Unknown error';

        // ★追い投稿の親投稿が消えている場合（Threads側のスパム判定削除等）は、
        //   返信のしようがないので静かに取り消す。失敗メールは送らない。
        //   このケースで毎日「実行に失敗しました」メールが届き続けていた
        //   （2026-08-26 三上さん指摘・エラーsubcode 4279009 = メディアが見つかりません）。
        if ((post as any).replyToThreadsId && (errMsg.includes('4279009') || errMsg.includes('does not exist'))) {
          await db.updateScheduledPost(post.id, {
            status: 'canceled',
            errorMessage: `親投稿がThreads上に存在しないため取り消し（${errMsg.slice(0, 120)}）`,
          });
          console.warn(`[Scheduled Post] follow-up ${post.id} canceled: parent post missing on Threads`);
          continue;
        }

        await db.updateScheduledPost(post.id, {
          status: 'failed',
          errorMessage: errMsg
        });

        failed++;

        // ★Meta側の制限・停止らしいエラーなら、そのアカウントの自動投稿を止めて本人と運営に知らせる
        //   （止まらずに投稿し続けると判定が悪化する。2026-09-06 梅原様の停止を受けて）
        try {
          const { classifyThreadsError, restrictionNoticeForUser } = await import('../shared/accountRestriction');
          if (classifyThreadsError(errMsg) === 'restricted') {
            const acc: any = await db.getThreadsAccountById(post.threadsAccountId);
            if (acc) {
              await db.updateThreadsAccount(acc.id, { autoPostEnabled: false } as any);
              const targets = await db.getLineUserIdsForUser(post.userId);
              const { pushMessages } = await import('./lineNotify');
              for (const to of targets) await pushMessages(to, [{ type: 'text', text: restrictionNoticeForUser(String(acc.threadsUsername)) }]);
              await notifyOwner({ title: 'Threadsアカウントに制限の兆候（自動投稿を停止）', content: `@${acc.threadsUsername}（user ${post.userId}）投稿ID ${post.id}\n${errMsg.slice(0, 300)}` });
              continue;
            }
          }
        } catch { /* 分類失敗は通常の失敗通知へ */ }

        // Notify owner about failed post
        await notifyOwner({
          title: '予約投稿の実行に失敗しました',
          content: `投稿ID: ${post.id}\nエラー: ${errMsg}`
        });
        // ★ユーザー本人にも通知（無音失敗を防ぐ）
        await notifyUserPostFailure(post.userId, errMsg);
      }
    }

    if (executed > 0 || failed > 0) {
      console.log(`[Scheduled Post] Execution complete: ${executed} succeeded, ${failed} failed`);
    }

    return { executed, failed };

  } catch (error) {
    console.error('[Scheduled Post Executor] Error:', error);
    return { executed: 0, failed: 0 };
  }
}

/**
 * Start scheduled post executor
 * Runs every minute to check for pending posts
 */
export function startScheduledPostExecutor() {
  console.log('[Scheduled Post Executor] Starting...');

  // Run immediately
  executePendingPosts();

  // Run every minute
  const interval = setInterval(() => {
    executePendingPosts();
  }, 60 * 1000);

  return () => {
    clearInterval(interval);
    console.log('[Scheduled Post Executor] Stopped');
  };
}

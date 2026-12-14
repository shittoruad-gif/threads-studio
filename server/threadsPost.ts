/**
 * Threads Post API Helper
 * 
 * Handles posting to Threads via Graph API
 */

import { THREAD_SEGMENT_DELIMITER } from "../shared/const";

const THREADS_GRAPH_URL = "https://graph.threads.net/v1.0";

/** Threads 1投稿の文字数上限（安全側）。各セグメントはこれを超えないよう切り詰める。 */
const PER_POST_SAFETY_LIMIT = 480;

export interface CreatePostParams {
  accessToken: string;
  threadsUserId: string;
  text: string;
  mediaType?: "TEXT" | "IMAGE" | "VIDEO" | "CAROUSEL";
  imageUrl?: string;
  videoUrl?: string;
  children?: string[]; // For carousel posts
  replyToId?: string; // 返信チェーン（ツリー）用：この投稿IDへの返信として作成
  /**
   * トピックタグ（Threadsの「トピック」）。フォロワー外の同じ話題を見ている人に
   * 届きやすくなる。ルート投稿にのみ付与する（返信には付けない）。
   * 制約: 1〜50文字、ピリオド(.)とアンパサンド(&)は不可。
   */
  topicTag?: string;
  /** 引用投稿：この投稿IDを引用する（自分の固定投稿の再露出などに使う） */
  quotePostId?: string;
  /** アンケート：{ option_a, option_b, option_c?, option_d? }（shared/threadsFeatures.ts） */
  pollAttachment?: Record<string, string>;
  /** ネタバレなど、本文の一部に付ける印（text_entities） */
  textEntities?: Array<{ entity_type: string; offset: number; length: number }>;
  /** 場所のタグ（threads_location_tagging が必要） */
  locationId?: string;
  /** Instagramストーリーズへの同時シェア（threads_share_to_instagram が必要） */
  crossreshareToIg?: boolean;
}

/** topic_tag のAPI制約に合わせて整形（不正なら null＝付けない） */
export function sanitizeTopicTag(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const clean = tag.replace(/[.&#\s]+/g, '').trim();
  if (clean.length < 1 || Array.from(clean).length > 50) return null;
  return clean;
}

export interface MediaContainer {
  id: string;
}

export interface PublishResponse {
  id: string;
}

/**
 * Step 1: Create media container
 */
export async function createMediaContainer(
  params: CreatePostParams
): Promise<MediaContainer> {
  const { accessToken, threadsUserId, text, mediaType = "TEXT", imageUrl, videoUrl, children, replyToId, topicTag, quotePostId, pollAttachment, textEntities, locationId, crossreshareToIg } = params;

  const body: Record<string, string> = {
    media_type: mediaType,
    access_token: accessToken,
  };
  if (quotePostId) body.quote_post_id = quotePostId;
  // アンケート（テキストのみの投稿・選択肢2〜4個）とネタバレ（text_entities）。shared/threadsFeatures.ts
  if (pollAttachment && mediaType === "TEXT" && !replyToId) body.poll_attachment = JSON.stringify(pollAttachment);
  if (textEntities && textEntities.length > 0) body.text_entities = JSON.stringify(textEntities);
  // 場所のタグ・Instagramストーリーズへの同時シェア（ルート投稿だけ）
  if (locationId && !replyToId) body.location_id = locationId;
  if (crossreshareToIg && !replyToId) body.crossreshare_to_ig = "true";

  // Add text content
  if (text) {
    body.text = text;
  }

  // 返信チェーン（ツリー）: 親投稿への返信として作成
  if (replyToId) {
    body.reply_to_id = replyToId;
  }

  // トピックタグ（ルート投稿のみ。返信には付けない）
  const cleanTag = !replyToId ? sanitizeTopicTag(topicTag) : null;
  if (cleanTag) {
    body.topic_tag = cleanTag;
  }

  // Add media URLs
  if (mediaType === "IMAGE" && imageUrl) {
    body.image_url = imageUrl;
  } else if (mediaType === "VIDEO" && videoUrl) {
    body.video_url = videoUrl;
  } else if (mediaType === "CAROUSEL" && children) {
    body.children = children.join(",");
  }

  // ★下書き（コンテナ）を作る段階でも、Threads 側の一時的なエラーならやり直す（2026-11-24）。
  //   acc36 の予約が「An unexpected error has occurred. Please retry your request later.（code 2・is_transient:true）」で
  //   1回で失敗扱いになっていた。公開の段階（publish）は待ってやり直していたが、作る段階には無かった。
  //   作るだけでは公開されない（使われなかった下書きは Threads 側で消える）ので、やり直しても二重投稿にならない。
  let lastError = "";
  for (let attempt = 0; attempt <= CREATE_RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, CREATE_RETRY_DELAYS_MS[attempt - 1]));
    const response = await fetch(
      `${THREADS_GRAPH_URL}/${threadsUserId}/threads`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      }
    );
    if (response.ok) return response.json();
    lastError = await response.text();
    if (!isTransientCreateError(response.status, lastError)) break;
    console.warn(`[ThreadsPost] 下書きの作成が一時的なエラー（${attempt + 1}回目）${attempt < CREATE_RETRY_DELAYS_MS.length ? "→ やり直す" : "→ あきらめる"}: ${lastError.slice(0, 160)}`);
  }
  throw new Error(`Failed to create media container: ${lastError}`);
}

/** 下書きを作る段階のやり直しの待ち時間（2回まで）。テストで 0 にする */
export const CREATE_RETRY_DELAYS_MS: number[] = [3000, 8000];

/** Threads 側の一時的なエラーか（トークン切れ・権限・文字数などの恒久的なエラーはやり直さない） */
export function isTransientCreateError(status: number, errorText: string): boolean {
  if (/is_transient\D*true/i.test(errorText)) return true;
  if (/OAuth|access token|permission|Invalid parameter|code\D*(10|100|190|200)\b/i.test(errorText) && !/unexpected error/i.test(errorText)) return false;
  if (/unexpected error|Please retry|temporarily|timeout|"code"\s*:\s*(1|2)\b/i.test(errorText)) return true;
  return status >= 500;
}

/**
 * Step 2: Publish media container
 */
export async function publishMediaContainer(
  threadsUserId: string,
  creationId: string,
  accessToken: string
): Promise<PublishResponse> {
  const body = {
    creation_id: creationId,
    access_token: accessToken,
  };

  const response = await fetch(
    `${THREADS_GRAPH_URL}/${threadsUserId}/threads_publish`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to publish media container: ${error}`);
  }

  return response.json();
}

/**
 * メディアコンテナの処理状態を取得する。
 * status: EXPIRED | ERROR | FINISHED | IN_PROGRESS | PUBLISHED
 */
async function getContainerStatus(
  containerId: string,
  accessToken: string,
): Promise<{ status: string; error_message?: string }> {
  const params = new URLSearchParams({
    fields: "status,error_message",
    access_token: accessToken,
  });
  const response = await fetch(`${THREADS_GRAPH_URL}/${containerId}?${params.toString()}`, {
    method: "GET",
  });
  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to get container status: ${error}`);
  }
  return response.json();
}

/**
 * コンテナが公開可能（status=FINISHED）になるまで待つ。
 *
 * Threads はコンテナ作成直後はまだ処理中（IN_PROGRESS）のことがあり、
 * その状態で publish すると「The requested resource does not exist (code:24)」で
 * 失敗する。テキストでも連続投稿が増えると顕在化するため、FINISHED を待ってから公開する。
 *
 * - FINISHED:     公開可能 → return
 * - IN_PROGRESS:  待って再確認
 * - ERROR/EXPIRED: 復旧不能 → throw
 */
async function waitForContainerReady(
  containerId: string,
  accessToken: string,
  opts: { maxWaitMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const maxWaitMs = opts.maxWaitMs ?? 45000; // テキストは通常数秒。安全側で45秒上限
  const intervalMs = opts.intervalMs ?? 1500;
  const start = Date.now();
  // 直後は処理中のことが多いので、まず少し待ってから確認する
  await new Promise((r) => setTimeout(r, 800));
  while (true) {
    let info: { status: string; error_message?: string };
    try {
      info = await getContainerStatus(containerId, accessToken);
    } catch {
      // ステータス取得が一時的に失敗しても、上限内ならリトライ
      if (Date.now() - start > maxWaitMs) return; // 取得不能でも publish 側のリトライに委ねる
      await new Promise((r) => setTimeout(r, intervalMs));
      continue;
    }
    const status = (info.status || "").toUpperCase();
    if (status === "FINISHED" || status === "PUBLISHED") return;
    if (status === "ERROR" || status === "EXPIRED") {
      throw new Error(`コンテナの処理に失敗しました (status=${status}${info.error_message ? `: ${info.error_message}` : ""})`);
    }
    if (Date.now() - start > maxWaitMs) {
      // タイムアウト：FINISHED にならなくても publish を試す（直後に通ることがある）
      return;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/**
 * メディアコンテナを公開する。Threads が「まだ存在しない（code:24）」等の
 * 一時的エラーを返すことがあるため、指数バックオフで数回リトライする。
 */
/**
 * 公開の段階のエラーが一時的なものか。
 * ★2026-12-14 朝 05:03〜06:08 に6アカウント（acc10・28・37・43・44・45）の公開が
 *   「An unknown error has occurred.（code 1・type は OAuthException）」で1回で失敗扱いになった。
 *   6本とも Threads 上には出ていなかった（12/14 夜に本文で照合）。下書きを作る段階は code 1・2 をやり直していたが、
 *   公開の段階には無かった。type が OAuthException でも code 1・2 はトークンの問題ではない。
 */
export function isTransientPublishError(msg: string): boolean {
  if (/does not exist|code\D*24|is_transient\D*true|処理中|temporarily|timeout/i.test(msg)) return true;
  if (/unknown error|unexpected error/i.test(msg)) return true;
  return /"code"\s*:\s*[12]\b/.test(msg);
}

/** 公開のやり直しの待ち時間の基準（テストで 0 にする） */
export const PUBLISH_RETRY_BASE_MS = { value: 1500 };

async function publishWithRetry(
  threadsUserId: string,
  creationId: string,
  accessToken: string,
  attempts = 4,
): Promise<PublishResponse> {
  let lastErr: any;
  for (let i = 0; i < attempts; i++) {
    try {
      return await publishMediaContainer(threadsUserId, creationId, accessToken);
    } catch (err: any) {
      lastErr = err;
      const msg = String(err?.message || err);
      // 「存在しない(code:24)」や transient は、コンテナ処理完了待ちでリトライ
      if (!isTransientPublishError(msg) || i === attempts - 1) throw err;
      // ★二重投稿を避ける：エラーが返っても実は公開されていることがある。
      //   同じ下書き（creation_id）は2回公開されないが、念のため PUBLISHED なら公開し直さない。
      try {
        const st = await getContainerStatus(creationId, accessToken);
        if ((st.status || "").toUpperCase() === "PUBLISHED") {
          throw new Error(`公開の返事はエラーでしたが、Threads上では公開済みです（やり直しません）: ${msg}`);
        }
      } catch (e: any) {
        if (/公開済みです/.test(String(e?.message))) throw e;
        // 状態が取れないときは、下の待ち（FINISHED 待ち）に任せる
      }
      console.warn(`[ThreadsPost] 公開が一時的なエラー（${i + 1}回目）→ やり直す: ${msg.slice(0, 160)}`);
      // 公開前にもう一度 FINISHED を待ってから再試行
      await waitForContainerReady(creationId, accessToken, { maxWaitMs: 15000, intervalMs: 2000 });
      await new Promise((r) => setTimeout(r, PUBLISH_RETRY_BASE_MS.value * (i + 1)));
    }
  }
  throw lastErr;
}

/**
 * Combined function: Create and publish post
 */
export async function createAndPublishPost(
  params: CreatePostParams
): Promise<PublishResponse> {
  // Step 1: Create media container
  const container = await createMediaContainer(params);

  // Step 2: コンテナの処理完了を待つ（IN_PROGRESS のまま publish して code:24 になるのを防ぐ）
  await waitForContainerReady(container.id, params.accessToken);

  // Step 3: Publish media container（一時エラーはリトライ）
  const result = await publishWithRetry(
    params.threadsUserId,
    container.id,
    params.accessToken
  );

  return result;
}

/**
 * 投稿本文を「連続投稿（ツリー）」のセグメント配列に分解する。
 * THREAD_SEGMENT_DELIMITER で区切られていれば各セグメントに分割。
 * 区切りが無ければ単一要素。各セグメントは安全側で480字に切り詰める。
 */
export function splitThreadSegments(content: string): string[] {
  const raw = (content || '').split(THREAD_SEGMENT_DELIMITER);
  const segments = raw
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => (Array.from(s).length > PER_POST_SAFETY_LIMIT
      ? Array.from(s).slice(0, PER_POST_SAFETY_LIMIT - 1).join('') + '…'
      : s));
  return segments.length > 0 ? segments : [''];
}

/**
 * 連続投稿（ツリー）を返信チェーンとして投稿する。
 * 先頭=ルート投稿、以降=直前の投稿への返信、という本物のスレッドを作る。
 * segments が1件なら単一投稿と同じ。
 */
/**
 * 連続投稿(ツリー)の途中で失敗したことを表すエラー。
 * ルート投稿は公開済みなので、呼び出し側はこれを見て「投稿済み（一部欠け）」と扱い、
 * 再試行でルートを二重投稿しないようにする（冪等性の確保 / 欠点#5対策）。
 */
export class PartialThreadError extends Error {
  rootId: string;
  publishedReplyIds: string[];
  failedAtIndex: number;
  constructor(message: string, rootId: string, publishedReplyIds: string[], failedAtIndex: number) {
    super(message);
    this.name = 'PartialThreadError';
    this.rootId = rootId;
    this.publishedReplyIds = publishedReplyIds;
    this.failedAtIndex = failedAtIndex;
  }
}

export async function createAndPublishThread(
  base: {
    accessToken: string; threadsUserId: string; topicTag?: string; quotePostId?: string;
    pollAttachment?: Record<string, string>; textEntities?: Array<{ entity_type: string; offset: number; length: number }>;
    locationId?: string; crossreshareToIg?: boolean;
    /** 1本目に付ける写真・動画（2026-10-26） */
    media?: { kind: 'image' | 'video'; url: string } | null;
  },
  segments: string[],
): Promise<{ id: string; replyIds: string[] }> {
  const clean = segments.map((s) => (s || '').trim()).filter(Boolean);
  if (clean.length === 0) throw new Error('No content to post');

  // ルート投稿（失敗時は何も公開されていないので通常エラー＝再試行可能）
  const rootParams: CreatePostParams = {
    accessToken: base.accessToken,
    threadsUserId: base.threadsUserId,
    text: clean[0],
    mediaType: base.media ? (base.media.kind === 'video' ? 'VIDEO' : 'IMAGE') : 'TEXT',
    imageUrl: base.media?.kind === 'image' ? base.media.url : undefined,
    videoUrl: base.media?.kind === 'video' ? base.media.url : undefined,
    topicTag: base.topicTag,
    quotePostId: base.quotePostId, // 引用投稿（固定投稿の再露出）
    pollAttachment: base.pollAttachment,
    textEntities: base.textEntities,
    locationId: base.locationId,
    crossreshareToIg: base.crossreshareToIg,
  };
  let root: PublishResponse;
  try {
    root = await createAndPublishPost(rootParams);
  } catch (err) {
    // ★場所のタグ・同時シェア・ネタバレ・アンケートは「付け足し」。これが原因で投稿そのものが止まらないよう、
    //   付け足しがある投稿は外して1回だけ出し直す（コンテナ作成で弾かれた＝まだ何も公開されていない）。
    // ★写真・動画で作れなかったときは、文章だけで出す（枠を捨てない・2026-10-26）
    if (base.media && /create media container|container/i.test(String((err as Error)?.message ?? ''))) {
      console.warn(`[ThreadsPost] 写真・動画つきで出せなかったため文章だけで出し直し: ${String((err as Error)?.message).slice(0, 200)}`);
      root = await createAndPublishPost({ ...rootParams, mediaType: 'TEXT', imageUrl: undefined, videoUrl: undefined });
    } else {
      const extras = rootParams.locationId || rootParams.crossreshareToIg || rootParams.textEntities || rootParams.pollAttachment;
      if (!extras || !/create media container/i.test(String((err as Error)?.message ?? ''))) throw err;
      // ★どの付け足しが弾かれたか・Threads側の理由（error_user_title）が読めるよう、付いていたものと本文を長めに残す
      //   （2026-11-09 acc12 のアンケートが1回弾かれたが、200字では理由の手前で切れていて原因を追えなかった）
      const attached = [
        rootParams.locationId ? '場所' : '', rootParams.crossreshareToIg ? '同時シェア' : '',
        rootParams.textEntities ? 'ネタバレ' : '', rootParams.pollAttachment ? `アンケート${JSON.stringify(Object.values(rootParams.pollAttachment))}` : '',
      ].filter(Boolean).join('/');
      console.warn(`[ThreadsPost] 付け足し（${attached}）付きで作れなかったため外して出し直し: ${String((err as Error)?.message).slice(0, 600)}`);
      root = await createAndPublishPost({ ...rootParams, locationId: undefined, crossreshareToIg: undefined, textEntities: undefined, pollAttachment: undefined });
    }
  }

  // ルート投稿後に失敗した場合は PartialThreadError を投げる（再試行で二重投稿しない）
  const replyIds: string[] = [];
  let prevId = root.id;
  for (let i = 1; i < clean.length; i++) {
    try {
      // 直前の公開が反映されるまで少し待つ（順序保証・レート回避）
      await new Promise((r) => setTimeout(r, 1500));
      const container = await createMediaContainer({
        accessToken: base.accessToken,
        threadsUserId: base.threadsUserId,
        text: clean[i],
        mediaType: 'TEXT',
        replyToId: prevId,
      });
      // 返信コンテナの処理完了を待ってから公開（code:24「メディアが見つかりません」対策）
      await waitForContainerReady(container.id, base.accessToken);
      const published = await publishWithRetry(base.threadsUserId, container.id, base.accessToken);
      replyIds.push(published.id);
      prevId = published.id;
    } catch (err: any) {
      throw new PartialThreadError(
        `連続投稿の${i + 1}件目で失敗: ${err?.message || err}`,
        root.id,
        replyIds,
        i,
      );
    }
  }

  return { id: root.id, replyIds };
}

/**
 * Get post details
 */
export async function getPost(postId: string, accessToken: string) {
  const params = new URLSearchParams({
    fields: "id,text,timestamp,media_type,media_url,permalink",
    access_token: accessToken,
  });

  const response = await fetch(
    `${THREADS_GRAPH_URL}/${postId}?${params.toString()}`,
    {
      method: "GET",
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to get post: ${error}`);
  }

  return response.json();
}

/**
 * Check publishing rate limit
 */
export async function checkPublishingLimit(
  threadsUserId: string,
  accessToken: string
) {
  const params = new URLSearchParams({
    fields: "quota_usage,config",
    access_token: accessToken,
  });

  const response = await fetch(
    `${THREADS_GRAPH_URL}/${threadsUserId}/threads_publishing_limit?${params.toString()}`,
    {
      method: "GET",
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to check publishing limit: ${error}`);
  }

  return response.json();
}

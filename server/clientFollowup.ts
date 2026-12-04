/**
 * 動いていないお客様のフォロー（2026-09-25 三上様指示・DB／LINE側）。判断と文面は shared/clientFollowup.ts。
 *
 * 毎日11:00（JST）に動く。ご契約中（有料）のお客様ごとに
 *   1. いまの工程（detectNextAction）と、いつからその工程のままかを clientStallState に記録
 *   2. 「投稿が出ない工程のまま3日」または「設定は終わっているのに3日公開ゼロ」なら
 *      三上様の公式LINEへ「事実のまとめ＋お客様へ送る文の案」を送る（同じ方へは3日あける）
 *   3. 三上様が「この文で送る」を押したものだけ、お客様のLINEへ届ける
 *
 * ★2026-12-04 三上様「できていないことは1週間ごとにきちんと送るようにして」：
 *   止まっている間は、決まった文面を7日ごとに自動でお客様のLINEへ送り、三上様へは「送りました」と報告する。
 *   上限は同じ工程につき8回。env CLIENT_FOLLOWUP_AUTO_OFF=1 で、案を三上様へ届けて押したものだけ送る形に戻る。
 * ★冷却期間・公開の失敗など、お客様の操作では直らないものは、送る文を作らず三上様への報告だけにする。
 */
import { sql } from "drizzle-orm";
import * as db from "./db";
import { detectNextAction, getSetupSteps } from "./nextAction";
import { connectGuideImages } from "./connectGuide";
import {
  OPS_IGNORE_USER_IDS, FOLLOWUP_AUTO_SKIP_USER_IDS, REPROPOSE_DAYS, TODO_GRACE_DAYS, SILENT_DAYS, AUTO_SEND_MAX_PER_STEP, autoSendDecision, autoSendMax, adminCard, decideStall, draftMessage, needsInternalFixOnly, internalNote,
  type SilentCause,
} from "@shared/clientFollowup";

const JST = 9 * 3600_000;
const jstDate = (d: Date | string | null | undefined) => (d ? new Date(new Date(d).getTime() + JST).toISOString().slice(0, 10) : null);
const daysSince = (d: Date | string | null | undefined) => (d ? Math.floor((Date.now() - new Date(d).getTime()) / 86400_000) : null);

async function one<T = any>(q: ReturnType<typeof sql>): Promise<T | undefined> {
  const database = await db.getDb();
  if (!database) return undefined;
  const rows: any = await database.execute(q);
  return ((rows as any)[0] ?? [])[0];
}

async function adminLineIds(): Promise<string[]> {
  const database = await db.getDb();
  if (!database) return [];
  const rows: any = await database.execute(sql`SELECT id FROM users WHERE role = 'admin'`);
  const ids: string[] = [];
  for (const r of ((rows as any)[0] ?? []) as any[]) ids.push(...(await db.getLineUserIdsForUser(Number(r.id)).catch(() => [])));
  return Array.from(new Set(ids));
}

/**
 * 工程が変わっていれば「いつから」を今にし直し、そのままなら据え置く。
 * 返り値は、その工程のままの日数とその開始日。
 */
export async function refreshStallState(userId: number, stepKey: string): Promise<{ days: number; since: Date }> {
  const database = await db.getDb();
  if (!database) return { days: 0, since: new Date() };
  const cur: any = await one(sql`SELECT stepKey, stepSince FROM clientStallState WHERE userId = ${userId}`);
  if (!cur) {
    await database.execute(sql`INSERT INTO clientStallState (userId, stepKey) VALUES (${userId}, ${stepKey})`);
    return { days: 0, since: new Date() };
  }
  if (cur.stepKey !== stepKey) {
    await database.execute(sql`UPDATE clientStallState SET stepKey = ${stepKey}, stepSince = CURRENT_TIMESTAMP WHERE userId = ${userId}`);
    return { days: 0, since: new Date() };
  }
  return { days: daysSince(cur.stepSince) ?? 0, since: new Date(cur.stepSince) };
}

/** 公開ゼロの理由（事実から。推測はしない） */
async function silentCauseOf(userId: number): Promise<{ cause: SilentCause; detail: string | null }> {
  const r: any = await one(sql`
    SELECT
      SUM(CASE WHEN status = 'canceled' AND errorMessage LIKE '承認されないまま日をまたいだ%' THEN 1 ELSE 0 END) AS expired,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
      MAX(CASE WHEN status = 'failed' THEN errorMessage END) AS lastError
    FROM scheduledPosts
    WHERE userId = ${userId} AND scheduledAt >= DATE_SUB(NOW(), INTERVAL ${sql.raw(String(SILENT_DAYS))} DAY)`);
  const cool: any = await one(sql`SELECT COUNT(*) AS n FROM threadsAccounts WHERE userId = ${userId} AND isActive = 1 AND cooldownUntil >= CURDATE()`);
  if (Number(cool?.n ?? 0) > 0) return { cause: "cooldown", detail: null };
  if (Number(r?.expired ?? 0) > 0) return { cause: "approval", detail: `承認されないまま見送りになった投稿 ${Number(r.expired)}件（直近${SILENT_DAYS}日）` };
  if (Number(r?.failed ?? 0) > 0) return { cause: "failed", detail: `失敗 ${Number(r.failed)}件：${String(r.lastError ?? "").slice(0, 60)}` };
  // ★予約が入っていて時刻がまだ来ていないだけなら「原因不明」にしない（2026-11-02 初回の公開の1時間前に「原因をまだ特定できていない」と出た）
  const up: any = await one(sql`
    SELECT
      SUM(CASE WHEN status = 'pending' AND scheduledAt >= NOW() THEN 1 ELSE 0 END) AS pending,
      MIN(CASE WHEN status = 'pending' AND scheduledAt >= NOW() THEN scheduledAt END) AS next,
      SUM(CASE WHEN status = 'awaiting_approval' THEN 1 ELSE 0 END) AS waiting
    FROM scheduledPosts WHERE userId = ${userId}`);
  const waiting = Number(up?.waiting ?? 0);
  if (Number(up?.pending ?? 0) > 0 && up?.next && new Date(up.next).getTime() - Date.now() <= 24 * 3600_000) {
    const at = new Date(new Date(up.next).getTime() + JST).toISOString();
    const when = `${Number(at.slice(5, 7))}/${Number(at.slice(8, 10))} ${at.slice(11, 16)}`;
    return { cause: "upcoming", detail: `次の公開予定 ${when}（予約 ${Number(up.pending)}件）${waiting > 0 ? `／確認待ちの下書き ${waiting}件` : ""}` };
  }
  return { cause: "unknown", detail: waiting > 0 ? `確認待ちの下書き ${waiting}件` : null };
}

export interface FollowupTarget {
  userId: number;
  userName: string;
  planName: string;
  proSupport: boolean;
  reason: "setup" | "silent" | "todo";
  stepKey: string | null;
  accountName: string | null;
  /** いま済んでいない工程の名前（済んでいるものは入れない） */
  undone: string[];
  days: number;
  stepSince: string | null;
  lastPostedAt: string | null;
  lastLineActiveDays: number | null;
  silentCause?: SilentCause;
  silentDetail?: string | null;
}

/** 止まっているお客様を洗い出す（clientStallState の更新も兼ねる） */
export async function listStalledClients(): Promise<FollowupTarget[]> {
  const database = await db.getDb();
  if (!database) return [];
  const { getPlan, resolveEffectivePlanId } = await import("@shared/plans");
  const { isInternalAccount } = await import("./opsDigestJob");
  const users: any[] = await db.getAllUsers().catch(() => [] as any[]);
  const out: FollowupTarget[] = [];
  for (const u of users) {
    try {
      if (isInternalAccount(u) || u.role === "admin" || OPS_IGNORE_USER_IDS.has(Number(u.id))) continue;
      const sub: any = await db.getSubscriptionByUserId(u.id).catch(() => null);
      const plan = getPlan(resolveEffectivePlanId(sub?.planId, sub?.status));
      if (!plan || plan.priceMonthly <= 0) continue; // ご契約中の方だけ

      const action = await detectNextAction(u.id).catch(() => null);
      const stepKey = action && action.key !== "approval_off" ? action.key : null;
      const st = await refreshStallState(u.id, stepKey ?? "ok");

      const acc: any = await one(sql`SELECT COUNT(*) AS n, MIN(createdAt) AS first FROM threadsAccounts WHERE userId = ${u.id} AND isActive = 1`);
      const posts: any = await one(sql`
        SELECT SUM(CASE WHEN postedAt >= DATE_SUB(NOW(), INTERVAL ${sql.raw(String(SILENT_DAYS))} DAY) THEN 1 ELSE 0 END) AS recent,
               MAX(postedAt) AS last
        FROM scheduledPosts WHERE userId = ${u.id} AND status = 'posted'`);
      const decision = decideStall({
        stepKey, stepDays: st.days,
        hasAccount: Number(acc?.n ?? 0) > 0,
        postedRecent: Number(posts?.recent ?? 0),
        daysSinceLastPost: daysSince(posts?.last),
        daysSinceConnect: daysSince(acc?.first),
      });
      // ★いまのアカウントの状態から、済んでいない工程だけを集める（12/4 三上様「できているかを確認して、できていないことだけを送る」）。
      //   プロフィール・連携は accountHealthJob が毎日Threadsから読み直した値、ピン留めは公開プロフィールで確かめた値。
      const undone = (await getSetupSteps(u.id).catch(() => [] as any[])).filter((s: any) => !s.done).map((s: any) => String(s.label));
      const oldEnough = (daysSince(u.createdAt) ?? 0) >= TODO_GRACE_DAYS;
      if (!decision && !(stepKey && undone.length > 0 && oldEnough)) continue;

      const line: any = await one(sql`SELECT MAX(lastActiveAt) AS m FROM userLineLinks WHERE userId = ${u.id}`);
      const t: FollowupTarget = {
        userId: u.id, userName: String(u.name || u.email || `#${u.id}`), planName: String(plan.name),
        proSupport: Number(plan.features?.maxAutoPostsPerDay ?? 0) >= 3,
        reason: decision ? decision.reason : "todo", stepKey, accountName: (action as any)?.accountName ?? null,
        days: decision ? decision.days : st.days, undone,
        stepSince: jstDate(st.since), lastPostedAt: jstDate(posts?.last), lastLineActiveDays: daysSince(line?.m),
      };
      if (decision?.reason === "silent") {
        const c = await silentCauseOf(u.id);
        t.silentCause = c.cause; t.silentDetail = c.detail;
      }
      out.push(t);
    } catch (e) {
      console.error(`[ClientFollowup] user=${u.id} の判定に失敗:`, (e as Error)?.message);
    }
  }
  return out;
}

/**
 * お客様のLINEへ1通届ける。ボタンは、いまの状態で作り直す（設定の工程＝その工程のボタン／
 * 承認待ちで流れている方＝「今日の投稿」と、確認なしへ切り替える2つ）。
 * 解約ずみ・LINE未連携・すでに次の工程へ進んだ方には送らない。
 */
async function deliverToCustomer(userId: number, reason: string, text: string): Promise<{ ok: number; why?: string }> {
  if (await db.isEndedCustomer(userId)) return { ok: 0, why: "ご契約が終了している" };
  const targets = await db.getLineUserIdsForUser(userId).catch(() => [] as string[]);
  if (targets.length === 0) return { ok: 0, why: "公式LINEがつながっていない" };
  let buttons: { label: string; data: string }[];
  // ★Threadsが1件もつながっていない方には、連携の手順書（画像2枚）を文の前に付ける（2026-12-04 三上様）
  let guide: unknown[] = [];
  if (reason === "setup" || reason === "todo") {
    const action = await detectNextAction(userId).catch(() => null);
    if (!action) return { ok: 0, why: "すでに次の工程に進まれている" };
    buttons = (action.buttons ?? []).slice(0, 3);
    if (action.key === "no_account") guide = connectGuideImages();
  } else {
    buttons = [
      { label: "今日の投稿", data: "m=posts" },
      { label: "確認なしで公開する", data: "c=automode&v=on" },
      { label: "見送らなければ公開", data: "s=softappr&v=on" },
    ];
  }
  const { pushMessages } = await import("./lineNotify");
  const { textWithQuick } = await import("./lineChat");
  let ok = 0;
  for (const to of targets) if (await pushMessages(to, [...guide, textWithQuick(text, buttons)])) ok++;
  return ok > 0 ? { ok } : { ok: 0, why: "LINEの送信に失敗" };
}

/** 毎日11:00：止まっているお客様ごとに、フォローを送る（7日ごと・自動）。運営側で直すものは三上様へ事実だけ届ける */
export async function runClientFollowup(opts: { dryRun?: boolean } = {}): Promise<{ checked: number; proposed: number; messages: string[] }> {
  const database = await db.getDb();
  if (!database) return { checked: 0, proposed: 0, messages: [] };
  const targets = await listStalledClients();
  const admins = opts.dryRun ? [] : await adminLineIds();
  const messages: string[] = [];
  let proposed = 0;
  const autoOn = process.env.CLIENT_FOLLOWUP_AUTO_OFF !== "1";

  for (const t of targets) {
    try {
      const prevSame: any = await one(sql`
        SELECT COUNT(*) AS n FROM clientFollowups
        WHERE userId = ${t.userId} AND status = 'sent' AND reason = ${t.reason} AND (stepKey <=> ${t.stepKey})`);
      // 前回のご連絡：自動・手動のフォローに加えて、運営が個別にお返事した日も数える（個別の連絡の直後に重ねない）
      const lastAny: any = await one(sql`
        SELECT GREATEST(
          COALESCE((SELECT MAX(decidedAt) FROM clientFollowups WHERE userId = ${t.userId} AND status = 'sent'), '2000-01-01'),
          COALESCE((SELECT MAX(repliedAt) FROM supportQuestions WHERE userId = ${t.userId}), '2000-01-01')) AS last`);
      if (lastAny && new Date(lastAny.last).getFullYear() <= 2000) lastAny.last = null;
      const internal = needsInternalFixOnly({ reason: t.reason, silentCause: t.silentCause });
      if (autoOn && !internal && !FOLLOWUP_AUTO_SKIP_USER_IDS.has(Number(t.userId))) {
        const lv = Number(prevSame?.n ?? 0) + 1;
        const verdict = autoSendDecision({ sentSameStep: Number(prevSame?.n ?? 0), daysSinceLastSent: daysSince(lastAny?.last), stepKey: t.stepKey });
        if (verdict === "wait") continue;
        const autoCard = adminCard({ ...t, level: lv, lastSentAt: jstDate(lastAny?.last) });
        if (verdict === "capped") {
          if (autoSendMax(t.stepKey) < AUTO_SEND_MAX_PER_STEP) continue; // ご自分でOFFにした方は、1度お送りしたらそのままにする
          // 上限まで送っても動かない方は、7日に1度だけ三上様へ事実を届ける（お客様へは送らない）
          const told: any = await one(sql`
            SELECT COUNT(*) AS n FROM clientFollowups WHERE userId = ${t.userId} AND status = 'skipped'
              AND createdAt >= DATE_SUB(NOW(), INTERVAL 7 DAY)`);
          if (Number(told?.n ?? 0) > 0) continue;
          messages.push(`${autoCard}\n（${AUTO_SEND_MAX_PER_STEP}回お送りしても進んでいません。自動の送信は止めています）`);
          if (opts.dryRun) continue;
          await database.execute(sql`
            INSERT INTO clientFollowups (userId, reason, stepKey, daysStalled, level, message, status, decidedAt)
            VALUES (${t.userId}, ${t.reason}, ${t.stepKey}, ${t.days}, ${lv}, ${autoCard}, 'skipped', NOW())`);
          for (const lineId of admins) {
            await (await import("./lineNotify")).pushMessages(lineId, [{ type: "text", text: `${autoCard}\n\n${AUTO_SEND_MAX_PER_STEP}回お送りしても進んでいません。自動の送信は止めています。直接のご連絡か、ご契約の扱いをご判断ください。` }]);
          }
          continue;
        }
        const text = draftMessage({
          userName: t.userName, reason: t.reason, stepKey: t.stepKey, accountName: t.accountName,
          days: t.days, level: lv, proSupport: t.proSupport, silentCause: t.silentCause, undone: t.undone,
        });
        messages.push(`${autoCard}\n──── 自動で送る文（${lv}回目）\n${text}`);
        if (opts.dryRun) continue;
        const sent = await deliverToCustomer(t.userId, t.reason, text);
        if (sent.ok > 0) {
          // 押されないまま残っている古い案は閉じる（あとから押されて二重に届くのを防ぐ）
          await database.execute(sql`UPDATE clientFollowups SET status = 'skipped', decidedAt = NOW() WHERE userId = ${t.userId} AND status = 'pending'`);
          await database.execute(sql`
            INSERT INTO clientFollowups (userId, reason, stepKey, daysStalled, level, message, status, decidedAt)
            VALUES (${t.userId}, ${t.reason}, ${t.stepKey}, ${t.days}, ${lv}, ${text}, 'sent', NOW())`);
          proposed++;
        }
        const note = sent.ok > 0
          ? `上の方へ、フォロー（${lv}回目）を自動でお送りしました。進まなければ7日後にまたお送りします。`
          : `上の方へのフォローは送れませんでした（${sent.why}）。`;
        for (const lineId of admins) {
          await (await import("./lineNotify")).pushMessages(lineId, [{ type: "text", text: `${autoCard}\n\n${note}` }, ...(sent.ok > 0 ? [{ type: "text", text }] : [])]);
        }
        console.log(`[ClientFollowup] user=${t.userId} ${t.reason} ${t.stepKey ?? ""} ${t.days}日 → 自動送信 ${sent.ok}件（${lv}回目）${sent.why ?? ""}`);
        continue;
      }

      if (FOLLOWUP_AUTO_SKIP_USER_IDS.has(Number(t.userId)) || t.reason === "todo") continue; // 案も作らない
      // ── ここから下は、自動で送らない場合（運営側で直すもの／CLIENT_FOLLOWUP_AUTO_OFF=1）──
      // 判断待ちがある、または REPROPOSE_DAYS 日以内に案を出していれば出し直さない
      const recent: any = await one(sql`
        SELECT COUNT(*) AS n FROM clientFollowups WHERE userId = ${t.userId}
          AND (status = 'pending' OR createdAt >= DATE_SUB(NOW(), INTERVAL ${sql.raw(String(REPROPOSE_DAYS))} DAY))`);
      if (Number(recent?.n ?? 0) > 0) continue;
      const prev: any = await one(sql`
        SELECT COUNT(*) AS n, MAX(decidedAt) AS last FROM clientFollowups
        WHERE userId = ${t.userId} AND status = 'sent' AND reason = ${t.reason} AND (stepKey <=> ${t.stepKey})`);
      const level = Number(prev?.n ?? 0) + 1;

      const card = adminCard({ ...t, level, lastSentAt: jstDate(prev?.last) });
      const internalOnly = needsInternalFixOnly({ reason: t.reason, silentCause: t.silentCause });
      const draft = internalOnly ? "" : draftMessage({
        userName: t.userName, reason: t.reason, stepKey: t.stepKey, accountName: t.accountName,
        days: t.days, level, proSupport: t.proSupport, silentCause: t.silentCause,
      });
      messages.push(card + (draft ? `\n────\n${draft}` : `\n${internalNote(t.silentCause)}`));
      if (opts.dryRun) continue;

      const ins: any = await database.execute(sql`
        INSERT INTO clientFollowups (userId, reason, stepKey, daysStalled, level, message, status)
        VALUES (${t.userId}, ${t.reason}, ${t.stepKey}, ${t.days}, ${level}, ${draft || card}, ${internalOnly ? "skipped" : "pending"})`);
      const id = Number((ins as any)[0]?.insertId ?? 0);

      const { pushMessages } = await import("./lineNotify");
      const { textWithQuick } = await import("./lineChat");
      const msgs: unknown[] = internalOnly
        ? [{ type: "text", text: `${card}\n\n${internalNote(t.silentCause)}` }]
        : [
            { type: "text", text: `${card}\n\n次の文でお客様にお送りしますか？（押すまで送りません）` },
            textWithQuick(draft, [
              { label: "この文で送る", data: `adm=cf&id=${id}&v=send` },
              { label: "送らない", data: `adm=cf&id=${id}&v=skip` },
            ]),
          ];
      for (const lineId of admins) await pushMessages(lineId, msgs);
      proposed++;
      console.log(`[ClientFollowup] user=${t.userId} ${t.reason} ${t.stepKey ?? ""} ${t.days}日 → 案 #${id}（${level}回目）`);
    } catch (e) {
      console.error(`[ClientFollowup] user=${t.userId} の案の作成に失敗:`, (e as Error)?.message);
    }
  }
  return { checked: targets.length, proposed, messages };
}

/** 三上様が押した「この文で送る／送らない」を反映する。返り値は三上様へお返しする文 */
export async function decideFollowup(id: number, action: "send" | "skip", adminUserId: number): Promise<string> {
  const database = await db.getDb();
  if (!database) return "いまは処理できませんでした。";
  const row: any = await one(sql`SELECT * FROM clientFollowups WHERE id = ${id} LIMIT 1`);
  if (!row) return "その案が見つかりませんでした。";
  if (row.status !== "pending") return `この案はすでに「${row.status === "sent" ? "送信ずみ" : "送らない"}」になっています。`;

  if (action === "skip") {
    await database.execute(sql`UPDATE clientFollowups SET status = 'skipped', decidedAt = NOW(), decidedBy = ${adminUserId} WHERE id = ${id}`);
    return "送らずにおきました。3日後も止まっていれば、また事実をお知らせします。";
  }

  // ★案を作ったあとに解約された方には送らない（2026-10-03）
  if (await db.isEndedCustomer(Number(row.userId))) {
    await database.execute(sql`UPDATE clientFollowups SET status = 'skipped', decidedAt = NOW(), decidedBy = ${adminUserId} WHERE id = ${id}`);
    return "このお客様はご契約が終了しているため、送りませんでした。";
  }
  const targets = await db.getLineUserIdsForUser(Number(row.userId)).catch(() => [] as string[]);
  if (targets.length === 0) return "このお客様は公式LINEがつながっていないため、送れませんでした（メールや電話でのご連絡をご検討ください）。";

  // ボタン：設定の工程はその工程のボタン（いまの状態で作り直す）、公開ゼロは「今日の投稿」
  let buttons: { label: string; data: string }[] = [];
  if (row.reason === "setup") {
    const action = await detectNextAction(Number(row.userId)).catch(() => null);
    if (!action) {
      await database.execute(sql`UPDATE clientFollowups SET status = 'skipped', decidedAt = NOW(), decidedBy = ${adminUserId} WHERE id = ${id}`);
      return "このお客様は、すでに次の工程に進まれていたため送りませんでした。";
    }
    buttons = (action.buttons ?? []).slice(0, 3);
  } else {
    buttons = [{ label: "今日の投稿", data: "m=posts" }];
  }
  const { pushMessages } = await import("./lineNotify");
  const { textWithQuick } = await import("./lineChat");
  let ok = 0;
  for (const to of targets) if (await pushMessages(to, [textWithQuick(String(row.message), buttons)])) ok++;
  await database.execute(sql`UPDATE clientFollowups SET status = ${ok > 0 ? "sent" : "pending"}, decidedAt = NOW(), decidedBy = ${adminUserId} WHERE id = ${id}`);
  return ok > 0 ? `お送りしました（${ok}件のLINEへ）。` : "送信に失敗しました。少し時間をおいてもう一度押してください。";
}

/** 毎日の定例（11:00 JST） */
export async function runClientFollowupJob(): Promise<void> {
  const r = await runClientFollowup();
  console.log(`[ClientFollowup] 止まっている方 ${r.checked}名・三上様へ ${r.proposed}件の案`);
}

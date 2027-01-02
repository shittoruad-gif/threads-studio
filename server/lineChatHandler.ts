/**
 * LINEトーク内チャット操作のハンドラ（postback・テキストを解釈して返信を組み立てる）。
 * ここで返した messages を webhook が reply API でそのまま返す（通数を消費しない）。
 *
 * 方針: Webビューを開かせない。承認・書き直し・見送り・設定変更・成績確認まで
 * すべてトーク内の往復で完結させる。
 */
import * as db from "./db";
import { tryDocsBind } from "./docsBind";
import { connectGuideImages, pinGuideImages, profileGuideImages, passwordGuideImages, PASSWORD_HELP_BUTTON, PASSWORD_HELP_TEXT } from "./connectGuide";
import { CONNECT_MAIL_BUTTON } from "./connectMail";
import { parseOwnerRuleMessage, parseOwnerRules, addOwnerRule, removeOwnerRule, OWNER_RULES } from "../shared/ownerRules";
import { buildPostCards, textWithQuick, textWithChoices, parsePostback, fmtJst, REWRITE_KINDS, MENU_ITEMS, announceGuideText, wantsAnnounce, HELP_TOPICS, helpQuick, settingsQuick, settingsSummary, shouldClearPendingInput, planUpgradeExitText } from "./lineChat";
import { COUNSELING_QUESTIONS, quickQuestions } from "../shared/counseling";
import { buildCounselingBrief, renderBriefText } from "../shared/counselingBrief";
import { applyIndustryOverrides } from "../shared/industryProfiles";
import { detectIndustryMismatch } from "../shared/industryMismatch";
import { prefillProposalText } from "./counselingPrefill";
import { applyPersonalOverrides } from "../shared/personalBrand";
import { saveCounselingAnswers } from "./counselingSave";
import { contractSummary, type ContractInfo } from "../shared/contractSummary";
import { classifyRequestKind as requestKind, isPastedContent, wantsTodayPosts, wantsCancelApproved, wantsNgWord, unwantedTopicWord, wantsPausePosting, looksLikeAnnouncement, isThanksOrGreeting, greetingOpener, looksLikeOwnPostMaterial, looksLikeMaterialOnly, looksLikeInvitationPhrase, isPlainStatement, wantsTopicPost, wantsHuman, isShortWish } from "../shared/requestKind";
import { missingAutoPostFields } from "../shared/autoPostRequirements";
import { parsePostRequest, dayButtonLabel, postRequestBookedText, type PostRequest } from "../shared/linePostRequest";

const MENU_HINT: { label: string; data: string }[] = MENU_ITEMS;

/**
 * 未連携ユーザーへの案内。
 * ★公式LINEから先に登録した方が戸惑わないよう、トーク内のボタンだけで
 *   連携まで進められるようにする（アプリ画面を探させない）。
 */
function notLinked(): unknown[] {
  return [textWithQuick(
    "ご利用にはアカウントの登録が必要です。\n\n" +
    "はじめての方は「会員登録する」から、3分ほどで作れます。\n" +
    "すでにご登録済みの方は「登録済みの方はこちら」を押してください。",
    [
      { label: "会員登録する", data: "m=signup" },
      { label: "登録済みの方はこちら", data: "m=link" },
      { label: "紹介コードをお持ちの方", data: "m=refcode" },
    ],
  )];
}

/** 連携の入口（登録メールアドレスを聞く） */
async function startLinking(lineUserId: string): Promise<unknown[]> {
  await db.setLineChatState(lineUserId, "link_email");
  return [textWithQuick(
    "Threads Studio にご登録のメールアドレスを、このトークに送ってください。\n" +
    "そのアドレス宛に6桁の番号をお送りします。\n\n" +
    "（まだアカウントをお持ちでない場合は「アカウントを持っていない」を押してください）",
    [{ label: "アカウントを持っていない", data: "m=signup" }, { label: "やめる", data: "m=cancel" }],
  )];
}

/** アカウント未作成の方への案内（作成はご本人にお願いする） */
function signupGuide(): unknown[] {
  const base = process.env.APP_BASE_URL || "https://threads-studio.com";
  return [textWithQuick(
    "こちらのページから、会員登録をお願いします（3分ほどで終わります）。\n" +
    `${base}/register\n\n` +
    "ご登録が終わると、そのまま料金プランの画面が開きます。\n" +
    "最初の7日間は無料です（期間中に解約すれば料金はかかりません）。\n\n" +
    "登録が終わったら、このトークで「登録済みの方はこちら」を押してください。",
    [
      { label: "紹介コードをお持ちの方", data: "m=refcode" },
      { label: "登録済みの方はこちら", data: "m=link" },
    ],
  )];
}

/** 紹介コードをお持ちの方: コードを受け取り、適用済みの登録リンクを返す */
async function askReferralCode(lineUserId: string): Promise<unknown[]> {
  await db.setLineChatState(lineUserId, "signup_code");
  return [{
    type: "text",
    text: "お持ちの紹介コードを、このトークに送ってください。\nそのコードが入った状態の登録ページのリンクをお返しします。",
  }];
}

/**
 * 紹介コードを受け取ったときの案内。
 *
 * ★決済リンクを先にお渡ししてはいけない。
 *   お支払いとアプリのアカウントは「決済時のメールアドレス」で結び付けているため、
 *   アプリ登録より先にお支払いされると、どなたの契約か分からず反映されない。
 *   そのため必ず「登録 → 料金プランを選ぶ」の順にご案内する。
 *   （登録直後は料金ページに着くようにしてあるので、実際の手数は変わらない）
 */
async function referralLink(lineUserId: string, code: string, userId?: number): Promise<unknown[]> {
  const base = process.env.APP_BASE_URL || "https://threads-studio.com";
  const { normalizeCouponCode } = await import("@shared/inputNormalize");
  const c = normalizeCouponCode(code).replace(/[^A-Z0-9_-]/g, "").slice(0, 32);
  if (!c) {
    return [{ type: "text", text: "コードを読み取れませんでした。もう一度送ってください。" }];
  }

  // そのコードが本当に使えるかを確かめる（間違ったコードで登録まで進ませない）
  let valid = false;
  let planLines = "";
  try {
    const { validateCoupon } = await import("./coupon");
    const v = await validateCoupon(c);
    valid = Boolean(v.valid);
    if (valid) {
      const { campaignTierForCode, getCampaignCounterpart } = await import("@shared/plans");
      const tier = campaignTierForCode(c);
      const rows = ["pro", "business"] // 2026-11 ライトは新規受付を終了
        .map((id) => getCampaignCounterpart(id, tier))
        .filter(Boolean)
        .map((p: any) => `・${p.name}：月額 ${p.priceMonthly.toLocaleString()}円（税込）`);
      if (rows.length) {
        planLines = "\n\nこのコードで、次の価格でお申し込みいただけます。\n" + rows.join("\n");
      }
    }
  } catch (e) {
    console.error("[LineChat] 紹介コードの確認に失敗:", e);
  }

  if (!valid) {
    const base2 = process.env.APP_BASE_URL || "https://threads-studio.com";
    return [textWithQuick(
      `「${c}」という紹介コードは見つかりませんでした。\n` +
      "お手元の案内をもう一度ご確認のうえ、お送りください。\n\n" +
      "コードをお持ちでなくても、通常価格でご登録いただけます。\n" +
      `${base2}/register`,
      [{ label: "担当者に聞く", data: "m=staff" }],
    )];
  }

  // すでにアカウントとつながっている方は、その場でコードを適用して
  // 料金ページ（キャンペーン価格が出た状態）へご案内する。
  if (userId) {
    let applied = false;
    let refusedMessage: string | null = null;
    try {
      const { applyCoupon } = await import("./coupon");
      const res = await applyCoupon(userId, c);
      applied = Boolean(res.success);
      // ★お一人さま1回（別のコードをすでに使っている）・有料のご契約中などで受け付けなかったときは、その理由をそのままお伝えする（2026-10-04）
      if (!res.success && /お一人さま1回|有料のご契約中/.test(res.message ?? "")) refusedMessage = res.message;
    } catch (e) {
      console.error("[LineChat] 紹介コードの適用に失敗:", e);
    }
    if (refusedMessage) return [textWithQuick(refusedMessage, MENU_HINT)];
    return [textWithQuick(
      (applied
        ? `紹介コード「${c}」を適用しました。`
        : `紹介コード「${c}」は、すでに適用されています。`) +
      planLines +
      "\n\n下のリンクから、お申し込みいただけます。\n" +
      `${base}/pricing?openExternalBrowser=1\n\n` +
      "※ キャンペーン価格でのお申し込みには無料トライアルは付かず、お申し込み時に初回のお支払いが発生します。",
      MENU_HINT,
    )];
  }

  return [textWithQuick(
    `紹介コード「${c}」を確認しました。` + planLines +
    "\n\nこちらのリンクから、コードが入った状態でご登録いただけます。\n" +
    `${base}/register?code=${encodeURIComponent(c)}\n\n` +
    "ご登録が終わると、そのまま料金プランの画面が開きます。そこでプランを選ぶと、お支払いに進めます。\n" +
    "※ キャンペーン価格でのお申し込みには無料トライアルは付かず、お申し込み時に初回のお支払いが発生します。\n\n" +
    "お申し込みのあとで、このトークの「連携する」を押してください。",
    [{ label: "連携する", data: "m=link" }, { label: "担当者に聞く", data: "m=staff" }],
  )];
}

/**
 * 入力されたメールアドレス宛に、連携用の6桁番号を送る。
 * ★存在しないアドレスでも同じ文面を返す（登録の有無を外から確かめられないようにするため）。
 */
async function sendLinkCodeByEmail(lineUserId: string, email: string): Promise<unknown[]> {
  await db.clearLineChatState(lineUserId);
  const { normalizeEmail } = await import("@shared/inputNormalize");
  const addr = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
    await db.setLineChatState(lineUserId, "link_email");
    return [{ type: "text", text: "メールアドレスの形式が正しくないようです。もう一度送ってください。" }];
  }
  // ★連携メールの連打対策：同じLINEから・同じアドレスへ、それぞれ1時間に3通まで（2026-10-09 点検）。
  //   上限のときも同じ文面を返す（登録の有無や制限の有無を外から確かめられないようにする）。
  const { takeLinkEmailSend } = await import("./lineLinkGuard");
  const allowed = takeLinkEmailSend(lineUserId, addr);
  try {
    const user = allowed ? await db.getUserByEmail(addr) : null;
    if (user) {
      const { generateLinkCode, LINK_CODE_TTL_MS } = await import("./lineNotify");
      const code = generateLinkCode();
      await db.setLineLinkCode(user.id, code, new Date(Date.now() + LINK_CODE_TTL_MS));
      const { sendEmail } = await import("./_core/notification");
      await sendEmail({
        to: addr,
        subject: "【Threads Studio】LINE連携の番号（6桁）",
        html:
          "<p>公式LINEとの連携をリクエストいただきました。</p>" +
          `<p>次の6桁の番号を、LINEのトークにそのまま送ってください。</p>` +
          `<p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p>` +
          "<p>この番号は10分間だけ有効です。<br>お心当たりがない場合は、このメールは破棄してください（連携は行われません）。</p>",
      });
    }
  } catch (e) {
    console.error("[LineChat] link code mail error:", e);
  }
  return [{
    type: "text",
    text:
      `${addr} 宛に6桁の番号をお送りしました。\n` +
      "届いた番号を、このトークにそのまま送ってください（10分間有効です）。\n\n" +
      "※ 数分待っても届かない場合は、ご登録のメールアドレスが違うか、迷惑メールフォルダに入っている可能性があります。",
  }];
}

/** 投稿にアカウント名（@username）を付ける。複数運用時にどれか分かるようにするため。 */
async function withAccountNames(userId: number, posts: any[]): Promise<any[]> {
  try {
    const accounts = await db.getThreadsAccountsByUserId(userId);
    const byId = new Map(accounts.map((a: any) => [a.id, a.threadsUsername]));
    // ★2アカウント以上の方は、カードでアカウント名を見出しとして大きく出す（押す前の取り違え防止）
    const emphasis = accounts.filter((a: any) => a.isActive !== false).length >= 2;
    return posts.map((p) => ({ ...p, accountName: byId.get(p.threadsAccountId) ?? null, accountEmphasis: emphasis }));
  } catch {
    return posts;
  }
}

/** 承認待ちを1件だけ出す（1件ずつモード。残り件数も伝える） */
async function replyOneWaiting(userId: number, headText?: string, extraQuick: Array<{ label: string; data: string }> = []): Promise<unknown[]> {
  const all = await db.getScheduledPostsByUserId(userId);
  const waiting = all
    .filter((p: any) => p.status === "awaiting_approval" && p.angle !== "pinned")
    .sort((a: any, b: any) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
  if (waiting.length === 0) {
    return [textWithQuick((headText ? headText + "\n\n" : "") + "確認をお待ちしている投稿は、これで全部です。おつかれさまでした。", [...extraQuick, ...MENU_HINT])];
  }
  const withNames = await withAccountNames(userId, waiting);
  const head = (headText ? headText + "\n\n" : "") +
    (waiting.length === 1 ? "残り1件です。" : `残り${waiting.length}件です。まずこの1件から。`);
  // ★見送り直後の「代わりを作る」など、次のカードの前に押せるボタンを頭の文に付ける
  //   3案のうちの1枚を単独で出すときは、選択肢だと分かる表記のままにする
  //   （「これで投稿する」に戻ると、ほかの案も公開されると思われてしまう）。
  const isChoiceOne = Boolean((withNames[0] as any)?.choiceGroupId);
  return [extraQuick.length > 0 ? textWithQuick(head, extraQuick) : { type: "text", text: head }, buildPostCards([withNames[0]], { one: true, choice: isChoiceOne })];
}

/** 承認待ちの投稿を出す（無ければ次の予定を伝える） */
async function repliesForPosts(userId: number, mode?: "one" | "all"): Promise<unknown[]> {
  const all = await db.getScheduledPostsByUserId(userId);
  // 固定投稿の下書きは「固定投稿を作る」の流れで扱う（通常の承認一覧に混ぜない。2026-09-11）
  const waiting = all
    .filter((p: any) => p.status === "awaiting_approval" && p.angle !== "pinned")
    .sort((a: any, b: any) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
  if (waiting.length === 0) {
    // ★時刻だけでなく、出る投稿の中身と「確認済み」かを見せる（2026-11-02・shared/approvalLead.ts noWaitingText）
    const upcoming = all
      .filter((p: any) => p.status === "pending" && p.angle !== "pinned" && new Date(p.scheduledAt).getTime() > Date.now()
        && new Date(p.scheduledAt).getTime() < Date.now() + 7 * 86400_000)
      .sort((a: any, b: any) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime())
      .slice(0, 3)
      .map((p: any) => ({ at: p.scheduledAt, text: String(p.postContent || ""), confirmed: Boolean(p.approvedVia) }));
    const owner: any = await db.getUserById(userId).catch(() => null);
    const { noWaitingText } = await import("@shared/approvalLead");
    return [textWithQuick(noWaitingText({ upcoming, reviewHour: owner?.reviewHour ?? null }), MENU_HINT)];
  }
  // ★3案からお選びいただく形（shared/threeChoice.ts）。
  //   待っているのが同じ枠の選択肢だけなら、「1件ずつ／まとめて／すべて承認する」の
  //   選択画面を出さずに、そのまま3案のカードをお見せする。
  //   ここで「すべて承認する」を出すと、選択肢のはずの3件をまとめて承認しようとされる。
  const groups = new Set(waiting.map((p: any) => p.choiceGroupId).filter(Boolean));
  const allSameChoice = waiting.length > 1
    && waiting.every((p: any) => p.choiceGroupId)
    && groups.size === 1;
  if (allSameChoice) {
    const { CHOICE_LEAD_TEXT } = await import("@shared/threeChoice");
    const names = await withAccountNames(userId, waiting);
    return [
      { type: "text", text: CHOICE_LEAD_TEXT },
      buildPostCards(names as any, { bulk: true }),
    ];
  }

  // 2件以上あるときは、まとめて見るか1件ずつ確認するかを選べるようにする。
  // （複数アカウント運用だと、まとめて出すとどれを処理したか分からなくなるため）
  if (waiting.length > 1 && !mode) {
    return [textWithQuick(
      `確認をお待ちしている投稿が${waiting.length}件あります。どちらで確認しますか？`,
      [
        { label: "1件ずつ確認する", data: "m=posts&one=1" },
        { label: "まとめて見る", data: "m=posts&all=1" },
        // ★選択肢（3案）が混ざっているときは「すべて承認する」を出さない
        ...(groups.size > 0 ? [] : [{ label: `すべて承認する（${waiting.length}件）`, data: "a=okall" }]),
      ],
    )];
  }
  if (mode === "one" || waiting.length === 1) return replyOneWaiting(userId);
  const withNames = await withAccountNames(userId, waiting);
  return [
    { type: "text", text: `確認をお待ちしている投稿が${waiting.length}件あります。内容を見て、下のボタンを押してください。`
      + (groups.size > 0 ? "" : "\n全部そのままでよければ「すべて承認する」で一度に終わります。") },
    buildPostCards(withNames as any, { bulk: true }),
  ];
}

/** ご契約プラン（実効プラン）を取得する。プランごとの上限判定に使う。 */
/** ご契約が終わった方か（判定に失敗したら止めない） */
async function isEndedCustomerSafe(userId: number): Promise<boolean> {
  try { return await db.isEndedCustomer(userId); } catch { return false; }
}

/** お支払い確認中で、使える契約が無い方か（判定に失敗したら false） */
async function isDunningOnlySafe(userId: number): Promise<boolean> {
  try { return await db.isInDunning(userId); } catch { return false; }
}

/** 使える契約があるか（判定に失敗したら止めない） */
async function isSubscribedSafe(userId: number): Promise<boolean> {
  // お支払い確認中（決済失敗）の方は、承認などの操作を今までどおり（2026-10-04 点検）
  try { return (await db.hasServiceAccess(userId)) || (await db.isInDunning(userId)); } catch { return true; }
}

/** お申し込み前の方へのお返事 */
function notSubscribedReply() {
  const base = process.env.APP_BASE_URL || "https://threads-studio.com";
  return textWithQuick(
    "この機能は、お申し込みのあとにお使いいただけます。\n" +
    "最初の7日間は無料です。お申し込みの翌朝6時に、1本目の投稿が届きます。\n\n" +
    `▼ 7日間無料で始める（1分）\n${base}/pricing?openExternalBrowser=1`,
    [
      { label: "担当者に聞く", data: "m=staff" },
      { label: "使い方", data: "m=help" },
    ],
  );
}

/** ご契約が終わった方へのお返事 */
function endedReply() {
  return textWithQuick(
    "ご契約が終了しているため、この機能はお使いいただけません。\n" +
    "再開をご希望の場合や、ご不明な点があれば「担当者に聞く」からお知らせください。",
    [
      { label: "ご契約内容", data: "s=plan" },
      { label: "担当者に聞く", data: "m=staff" },
      { label: "使い方", data: "m=help" },
    ],
  );
}

async function planOf(userId: number) {
  try {
    const sub = await db.getSubscriptionByUserId(userId);
    const { getPlan, resolveEffectivePlanId } = await import("@shared/plans");
    return { plan: getPlan(resolveEffectivePlanId(sub?.planId, sub?.status)) };
  } catch {
    return { plan: undefined as any };
  }
}

/** ご契約内容（プラン・金額・次回の請求日）。LINEで「請求額は？」に answering するため */
async function contractOf(userId: number): Promise<ContractInfo | null> {
  try {
    const sub = await db.getSubscriptionByUserId(userId);
    const { getPlan, resolveEffectivePlanId } = await import("@shared/plans");
    const plan = getPlan(resolveEffectivePlanId(sub?.planId, sub?.status));
    if (!plan) return null;
    // ★契約の「いまの」扱い（2026-10-04 点検：解約した方・猶予中の方に「お申し込み前」と答えていた）
    const state = (await db.isEndedCustomer(userId).catch(() => false)) ? "ended" as const
      : (await db.isInDunning(userId).catch(() => false)) ? "dunning" as const
      : (await db.isFreeGrace(userId).catch(() => false)) ? "grace" as const
      : null;
    const contractPlanName = sub?.planId ? (getPlan(sub.planId)?.name ?? null) : null;
    return {
      state,
      contractPlanName,
      planId: plan.id,
      hasPaymentContract: !!(sub?.univapaySubscriptionId || (sub as any)?.stripeSubscriptionId),
      planName: plan.name,
      priceMonthly: plan.priceMonthly,
      status: sub?.status ?? null,
      trialEndsAt: sub?.trialEndsAt ?? null,
      currentPeriodEnd: sub?.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? null,
      isCampaign: Boolean(plan.isCampaign),
      // ★次回の決済日は UnivaPay が正（currentPeriodEnd は1日遅い・2026-09-25）
      ...(await (async () => {
        try {
          const { nextPaymentForUser } = await import("./nextPayment");
          const np = await nextPaymentForUser(userId);
          return { nextPaymentDate: np?.dueDate ?? null, nextPaymentAmount: np?.amount ?? null };
        } catch { return {}; }
      })()),
    };
  } catch {
    return null;
  }
}

/** 投稿の所有者チェック付き取得 */
async function ownedPost(userId: number, postId: number) {
  const post = await db.getScheduledPostById(postId);
  if (!post || post.userId !== userId) return null;
  return post;
}

/** 書き直し（AIに指示を渡して作り直す） */
/**
 * 直している最中に予定時刻が来て先に公開されないよう、予定が30分以内なら1時間後ろへずらす
 * （「見送りしなければ公開」が既定になったため。2026-09-12）
 */
async function holdForEditing(post: any): Promise<void> {
  try {
    const at = post?.scheduledAt ? new Date(post.scheduledAt).getTime() : 0;
    if (at && at - Date.now() < 30 * 60 * 1000) {
      await db.updateScheduledPost(Number(post.id), { scheduledAt: new Date(Math.max(at, Date.now()) + 60 * 60 * 1000) } as any);
    }
  } catch { /* ずらせなくても直す作業は続ける */ }
}

async function rewritePost(userId: number, postId: number, instruction: string, one = false): Promise<unknown[]> {
  const post = await ownedPost(userId, postId);
  if (!post) return [{ type: "text", text: "その投稿が見つかりませんでした。" }];
  if (post.status !== "awaiting_approval") {
    return [textWithQuick("この投稿はすでに確認が終わっています。", MENU_HINT)];
  }
  await holdForEditing(post);
  try {
    const { invokeLLM } = await import("./_core/llm");
    // ★書き直しでも、お客様が自分で決めた書き方を守る（2026-10-21：自動の投稿にしか渡しておらず、「書き直す」で決まりが崩れることがあった）
    let ownerRulesNote = "";
    try {
      const acct: any = (post as any).threadsAccountId ? await db.getThreadsAccountById(Number((post as any).threadsAccountId)) : null;
      const { buildOwnerRulesNote } = await import("../shared/ownerRules");
      ownerRulesNote = buildOwnerRulesNote(parseOwnerRules(acct?.ownerRules));
    } catch { ownerRulesNote = ""; }
    const res = await invokeLLM({
      messages: [{
        role: "user",
        content:
          "次のSNS投稿を、指示に沿って書き直してください。\n" +
          "事実は元の文にあるものだけを使い、新しい数字・実績・料金を足さないでください。\n" +
          "ハッシュタグや絵文字は元の文の使い方に合わせてください。\n" +
          "出力は書き直した本文だけにしてください（説明や前置きは不要）。\n\n" +
          `【指示】${instruction}\n\n【元の文】\n${post.postContent || ""}` +
          ownerRulesNote,
      }],
    });
    const next = String((res as any)?.choices?.[0]?.message?.content ?? "").trim().replace(/^["「]|["」]$/g, "");
    if (!next) throw new Error("empty");
    // ★書き直しの指示も「直した内容」として残し、次に作る投稿に活かす（直す前の文は最初のAIの文を残す）
    await db.updateScheduledPost(postId, {
      postContent: next,
      ...((post as any).originalContent ? {} : { originalContent: post.postContent || null }),
      editedByUserAt: new Date(),
    } as any);
    const updated = await db.getScheduledPostById(postId);
    const [withName] = await withAccountNames(userId, [updated as any]);
    // ★3案のうちの1案を書き直したときは、選択肢の表記のままにする
    const rewroteChoice = Boolean((withName as any)?.choiceGroupId);
    return [
      { type: "text", text: (rewroteChoice
        ? "書き直しました。この案でよろしければ「この案にする」を押してください。"
        : "書き直しました。こちらでよろしければ「これで投稿する」を押してください。")
        + `\n${(await import("@shared/postPreference")).EDIT_LEARN_NOTE}` },
      buildPostCards([withName], { one, choice: rewroteChoice }),
    ];
  } catch {
    return [textWithQuick("うまく書き直せませんでした。もう一度お試しいただくか、別の言い方でお伝えください。", MENU_HINT)];
  }
}

/** 直近7日の成績（表示回数・いいねの内訳と、反応が良かった投稿） */
async function repliesForStats(userId: number): Promise<unknown[]> {
  try {
    const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const rows = await db.getPostAnalyticsByUserId(userId);
    const recent = rows.filter((r: any) => r.postedAt && new Date(r.postedAt).getTime() >= since);
    if (recent.length === 0) {
      const all = await db.getScheduledPostsByUserId(userId);
      const posted = all.filter((p: any) => p.status === "posted" && p.postedAt && new Date(p.postedAt).getTime() >= since);
      return [textWithQuick(
        posted.length > 0
          ? `この7日間で${posted.length}件を公開しました。\n反応の数字はThreadsから取り込み中です。数時間後にもう一度ご確認ください。`
          : "この7日間に公開された投稿はまだありません。",
        MENU_HINT,
      )];
    }
    const accounts = await db.getThreadsAccountsByUserId(userId);
    const nameOf = new Map<number, string>(accounts.map((a: any) => [a.id, a.threadsUsername]));
    const sum = (k: string) => recent.reduce((n: number, r: any) => n + (Number(r[k]) || 0), 0);
    const imp = sum("impressions"), likes = sum("likes"), rep = sum("replies"), rt = sum("reposts");
    const avg = Math.round(imp / recent.length);

    // アカウントが複数あるときは内訳も出す（どのアカウントが伸びたか分かるように）
    const byAcc = new Map<number, { imp: number; likes: number; n: number }>();
    for (const r of recent as any[]) {
      const key = r.threadsAccountId ?? 0;
      const cur = byAcc.get(key) || { imp: 0, likes: 0, n: 0 };
      cur.imp += Number(r.impressions) || 0;
      cur.likes += Number(r.likes) || 0;
      cur.n += 1;
      byAcc.set(key, cur);
    }
    const accLines = byAcc.size > 1
      ? "\n\n【アカウント別】\n" + Array.from(byAcc.entries())
          .sort((a, b) => b[1].imp - a[1].imp)
          .map(([id, v]) => `・@${nameOf.get(id) ?? "（不明）"}：${v.n}件／${v.imp.toLocaleString()}回表示／いいね${v.likes}`)
          .join("\n")
      : "";

    const top = [...recent]
      .sort((a: any, b: any) => (Number(b.impressions) || 0) - (Number(a.impressions) || 0))
      .slice(0, 3)
      .map((r: any, i: number) =>
        `${i + 1}. ${(r.postContent || "").replace(/\n/g, " ").slice(0, 40)}…\n　　${(Number(r.impressions) || 0).toLocaleString()}回表示／いいね${Number(r.likes) || 0}`)
      .join("\n");

    // ★フォロワーが増えた日と、その日の投稿（直近30日・shared/followerGain.ts・2026-12-27）。出せないときは何も足さない
    let gainLines = "";
    try {
      const { bestFollowerGainDay, followerGainLines, jstDate } = await import("../shared/followerGain");
      const since30 = Date.now() - 30 * 24 * 60 * 60 * 1000;
      const activeAccts = accounts.filter((a: any) => a.isActive !== false).slice(0, 5);
      let best: { g: any; name: string } | null = null;
      for (const a of activeAccts as any[]) {
        const trend = await db.getFollowerTrend(userId, 34, a.id);
        const posts = (rows as any[])
          .filter((r) => Number(r.threadsAccountId) === Number(a.id) && r.postedAt && new Date(r.postedAt).getTime() >= since30)
          .map((r) => ({ date: jstDate(r.postedAt), text: String(r.postContent || ""), impressions: Number(r.impressions) || 0 }));
        const g = bestFollowerGainDay(trend, posts);
        if (g && (!best || g.gain > best.g.gain)) best = { g, name: String(a.threadsUsername || "") };
      }
      if (best) gainLines = followerGainLines(best.g, activeAccts.length > 1 ? best.name : null);
    } catch { /* 足さない */ }

    return [textWithQuick(
      `直近7日の成績です。\n\n` +
      `・投稿数：${recent.length}件\n` +
      `・表示回数：${imp.toLocaleString()}回（1投稿あたり平均${avg.toLocaleString()}回）\n` +
      `・いいね：${likes}／返信：${rep}／リポスト：${rt}` +
      accLines +
      `\n\n【反応が良かった投稿】\n${top}` +
      gainLines,
      MENU_HINT,
    )];
  } catch {
    return [textWithQuick("成績の取得に失敗しました。時間をおいてお試しください。", MENU_HINT)];
  }
}

/**
 * Threadsアカウントの連携案内。
 * ★連携そのもの（Metaの認証）はブラウザでしか行えないため、
 *   トークでは「いま何件つないでいるか・あと何件つなげるか・どこから連携するか」を示す。
 */
async function repliesForConnect(userId: number): Promise<unknown[]> {
  const base = process.env.APP_BASE_URL || "https://threads-studio.com";
  try {
    const accounts = await db.getThreadsAccountsByUserId(userId);
    const active = accounts.filter((a: any) => a.isActive);
    const sub = await db.getSubscriptionByUserId(userId);
    const { getPlan, resolveEffectivePlanId } = await import("@shared/plans");
    const plan = getPlan(resolveEffectivePlanId(sub?.planId, sub?.status));
    const max = plan?.features.maxThreadsAccounts ?? 1;
    const maxLabel = max === -1 ? "無制限" : `${max}件`;
    const rest = max === -1 ? "無制限" : `${Math.max(0, max - active.length)}件`;
    const list = active.length > 0
      ? active.map((a: any, i: number) => `${i + 1}. @${a.threadsUsername}`).join("\n")
      : "（まだありません）";
    const full = max !== -1 && active.length >= max;
    // ★やることを先、状況をあと。リンクには add=1 を付けて、開いた直後に
    //   「追加」のボタンが画面のいちばん上に出るようにする（2026-09-17 お客様のご指摘。
    //   以前は連携済みの一覧と注意書きの下にボタンがあり、探し出せなかった）。
    // ★まだ1件もつながっていない方には、実際の画面に赤枠を付けた手順書（画像2枚）を先に送る
    //   （2026-12-04 三上様「連携でつまずく人が多いので、連携の手順を最初に送る。画像で」）。
    //   クイックリプライは最後の1通にしか出ないので、画像はテキストより前に置く。
    const guide = active.length === 0 ? connectGuideImages() : [];
    return [...guide, textWithQuick(
      full
        ? `いま連携しているThreadsアカウントです。\n\n${list}\n\n` +
          `ご契約のプラン：${plan?.name ?? "—"}（連携できる上限 ${maxLabel}）\n\n` +
          "上限に達しているため、追加するには不要なアカウントの連携を解除するか、上位プランへの変更が必要です。"
        : (active.length === 0 ? "上の画像が、連携の手順です（パソコンで約3分）。\n\n" : "") +
          "★連携は【パソコン】で行ってください。スマホではThreadsアプリが割り込み、止まりやすいです。\n" +
          "スマホでこのトークを見ている方は、下の「パソコン用リンクをメールで」を押すと、登録のメールに同じリンクが届きます。パソコンでそのメールを開いてください。\n" +
          "★先に、お店のInstagramのパスワードが分かるか確かめてください（Threadsも同じです）。分からなければ下の「パスワードが分からない」へ。\n\n" +
          "Threadsアカウントを追加します。下のリンクを開くと、画面のいちばん上に追加のボタンが出ます。\n" +
          `${base}/threads-connect?add=1&openExternalBrowser=1&from=line\n\n` +
          "【やること】\n" +
          "1. リンクを開く（ログイン画面が出たら、Threads Studioのメールアドレスとパスワードを入れてください。そのまま追加の画面に進みます）\n" +
          "2. いちばん上の緑色のボタンを1回押す\n" +
          "3. Threadsの画面で「許可」を押す\n\n" +
          `いま連携しているアカウント\n${list}\n\n` +
          `ご契約のプラン：${plan?.name ?? "—"}（連携できる上限 ${maxLabel}／あと ${rest}）\n\n` +
          "※ このリンクは、SafariやChromeなどいつものブラウザで自動的に開きます。LINEの中で開いてしまった場合は、画面右下の「…」から「他のブラウザで開く」を選んでください。\n" +
          "※ 追加したいアカウントでThreadsにログインした状態で開くと、そのアカウントがつながります。\n" +
          "※ 連携が終わったら、画面の「LINEに戻る」からこのトークへ戻れます。",
      full ? MENU_HINT : [CONNECT_MAIL_BUTTON, PASSWORD_HELP_BUTTON, ...MENU_HINT],
    )];
  } catch {
    return [textWithQuick(
      `Threadsアカウントの追加は、こちらから行えます。開くと画面のいちばん上に追加のボタンが出ます。\n${base}/threads-connect?add=1&openExternalBrowser=1&from=line\n\n` +
      "※ いつものブラウザで開きます。LINEの中で開いた場合は、右下の「…」から「他のブラウザで開く」を選んでください。",
      MENU_HINT,
    )];
  }
}

/** お店・自分の情報の要約 */
async function repliesForProfile(userId: number): Promise<unknown[]> {
  try {
    // ★複数店舗を登録していても1件目しか出していなかった（2026-09-04 三上様指摘）。
    //   登録済みのお店をすべて出し、どのThreadsアカウントに紐づいているかも添える。
    const projects = ((await db.getProjectsByUserId(userId)) || []).filter(
      (pj: any) => !String(pj.id).startsWith("demo_"),
    );
    if (projects.length === 0) {
      return [textWithQuick(
        "まだお店の情報が登録されていません。\nこのトークで質問にお答えいただくだけで登録できます。最初は5つだけです（URL1つと質問4つ・2分ほど）。",
        [{ label: "はじめの設定を始める", data: "m=setup" }, ...MENU_HINT],
      )];
    }
    const accounts = ((await db.getThreadsAccountsByUserId(userId).catch(() => [])) || [])
      .filter((a: any) => a.isActive !== false);
    // お店の情報 → それを使うアカウント名（複数アカウント運用のときだけ表示する）
    const usedBy = new Map<string, string[]>();
    for (const a of accounts as any[]) {
      if (!a.defaultProjectId) continue;
      const arr = usedBy.get(String(a.defaultProjectId)) || [];
      arr.push(`@${a.threadsUsername || a.threadsUserId}`);
      usedBy.set(String(a.defaultProjectId), arr);
    }
    const { parseProjectLinks, LINK_TYPES, getPrimaryLink, pickPinnedDestination } =
      await import("../shared/projectLinks");
    // どこへご案内しているか。お客様が選ばれていなければ「自動」と明記する。
    const destLine = (p: any): string | null => {
      const links = parseProjectLinks(p.links || null);
      if (links.filter((l) => !!l.url).length === 0) return "　・ご案内先：未登録";
      const dest = pickPinnedDestination(links);
      if (!dest) return "　・ご案内先：未登録";
      const nm = (LINK_TYPES as any)[dest.link.type]?.name ?? dest.link.label;
      const auto = getPrimaryLink(links) ? "" : "（自動）";
      return `　・ご案内先：${nm}${auto}　${dest.link.url}`;
    };
    const detail = (p: any) => [
      p.businessType ? `　・業種：${p.businessType}` : null,
      p.area ? `　・エリア：${p.area}` : null,
      p.target ? `　・届けたい方：${String(p.target).slice(0, 40)}` : null,
      p.strength ? `　・強み：${String(p.strength).slice(0, 60)}` : null,
      destLine(p),
    ].filter(Boolean).join("\n");

    if (projects.length === 1) {
      const p: any = projects[0];
      return [textWithQuick(
        "登録されている内容です。\n\n" + detail(p).replace(/^　/gm, "") +
        "\n\n登録し直したいときは「はじめの設定をやり直す」を押してください。",
        [{ label: "はじめの設定をやり直す", data: "m=setup" }, { label: "ご案内先を選ぶ", data: "c=pintgt" }, ...MENU_HINT],
      )];
    }

    const blocks = projects.slice(0, 10).map((p: any, i: number) => {
      const name = String(p.storeName || p.title || `お店${i + 1}`);
      const acc = usedBy.get(String(p.id));
      const head = `${i + 1}. ${name}` + (acc?.length ? `（${acc.join("・")} で使用）` : accounts.length > 1 ? "（アカウント未紐づけ）" : "");
      return head + "\n" + detail(p);
    });
    return [textWithQuick(
      `登録されているお店の情報は${projects.length}件です。\n\n` + blocks.join("\n\n") +
      "\n\n内容を直すときは「はじめの設定をやり直す」を押して、直したいアカウントを選んでください。",
      [
        { label: "はじめの設定をやり直す", data: "m=setup" },
        { label: "ご案内先を選ぶ", data: "c=pintgt" },
        { label: "アカウント連携", data: "m=connect" },
        ...MENU_HINT,
      ],
    )];
  } catch {
    return [textWithQuick("お店の情報を読み込めませんでした。", MENU_HINT)];
  }
}


// ══════════ はじめの設定（20問）をトーク内で1問ずつ聞く ══════════
// 状態: state="counseling" / payload={mode, step, answers, projectId}
/** a= で指定されたアカウント（本人のもの限定）。指定が無ければ null */
async function ownedAccountOrNull(userId: number, a?: string): Promise<any | null> {
  if (!a) return null;
  const acct: any = await db.getThreadsAccountById(Number(a)).catch(() => null);
  return acct && acct.userId === userId ? acct : null;
}

/**
 * 「@xxx の」という接頭辞（複数アカウント運用のときだけ。1つなら空文字）。
 * どのアカウントの操作かが常に分かるようにするため。
 */
async function accountLabel(userId: number, accountId: number): Promise<string> {
  try {
    const accts = (await db.getThreadsAccountsByUserId(userId)).filter((a: any) => a.isActive !== false);
    if (accts.length < 2) return "";
    const a: any = accts.find((x: any) => Number(x.id) === Number(accountId));
    return a ? `@${a.threadsUsername || a.threadsUserId} の` : "";
  } catch { return ""; }
}

interface CounselingState {
  mode: "store" | "personal";
  /** 確認画面で書き換えた「一言でいうと」。空なら回答から下書きする */
  oneLine?: string;
  /** 「一言でいうと」の書き直しを待っている状態 */
  awaitingOneLine?: boolean;
  /** どのアカウントの設定かの表示名（複数運用時のみ。質問の見出しに出す） */
  accountName?: string | null;
  step: number;
  answers: Record<string, string>;
  projectId: string;
  /**
   * ★「まず5問」モード（2026-09-08 三上様指示「ド素人でも自動投稿まで進める」）。
   *   業種・地域・店名・お客さん像・お悩みの5問だけで登録を終え、その場で最初の投稿を作る。
   *   残りは投稿が動き始めてから「1日1問」（c=more）で足す。
   */
  quick?: boolean;
  /** 「1日1問」で1問だけ答えて保存する途中（答えたら確認画面を出さずに保存して終わる） */
  moreOne?: boolean;
  /**
   * ★自動投稿に足りない必須項目（お客さん像・強み）を埋めている途中（2026-09-16）。
   *   「次にやること」で「あと2問にお答えください」と案内しておきながら、
   *   1問答えると `moreOne` でその場で終わっていた。お客様が続けて2問目を送っても
   *   はじめの設定の続きとして受け取られず、自動応答の的外れな返事になって答えが消えていた
   *   （2026-09-16 未明の通し確認で再現）。必須が残っているあいだは続けて聞く。
   */
  gating?: boolean;
  /** 確認画面から1問だけ直しているとき、その質問番号（0始まり）。直し終えたら確認画面へ戻る。 */
  editing?: number | null;
  /** どのThreadsアカウントの設定か（複数運用時。1つだけなら未設定） */
  accountId?: number | null;
  /**
   * 連携アカウントのプロフィールから先に読み取った答え（質問ID → 答え）。
   * 質問のときに「こう読み取りました」と出し、「これでOK」でそのまま採用する。
   */
  prefill?: Record<string, string>;
  /** 何から読み取ったか（例：「@name のプロフィール」「いまの登録内容」） */
  prefillSource?: string;
  /** saved＝前回の登録内容、profile＝連携アカウントのプロフィール */
  prefillKind?: "saved" | "profile";
  /**
   * 最初の「ホームページのURLを貼ってください」への返事を待っている（2026-09-10 三上様指示）。
   * URLが来たらページを読んで答えを先に入れ、そのあと質問に進む。「なし」なら、そのまま質問へ。
   */
  awaitingUrl?: boolean;
  /**
   * URLを聞いたのに、URLでも「無い」でもない返事が続いた回数。
   * ★ここで止まると「はじめの設定」に一歩も入れない。3回目からは質問に進む
   *   （2026-09-20 夜間整備の通し確認で、同じご案内が21回くり返るのを実測）。
   */
  urlTries?: number;
  /** ホームページから読み取れた項目のうち、「まず5つ」で聞かない分（保存時にそのまま登録する） */
  webExtras?: Record<string, string>;
  /** 読み取ったホームページのURL */
  websiteUrl?: string;
  /**
   * 時間が空いたあとに送られてきた文章。
   * 「続きから再開する」を選ばれたら、いま出している質問への回答として使う。
   * （再開の確認をしている間、お客様が書いた文章を捨てないため）
   */
  pending?: string | null;
}

/**
 * 「はじめの設定」を続きから再開できる猶予。
 * これを過ぎたものは、設定の途中ではなく通常のご質問として扱う。
 */
const COUNSELING_RESUME_LIMIT_MIN = 60 * 24 * 14;

/**
 * 中断している「はじめの設定」があれば、その中身を返す。
 * いまの状態が別の操作で上書きされている場合は、控えの方を見る。
 */
async function unfinishedCounseling(lineUserId: string): Promise<CounselingState | null> {
  const live = await db.getLineChatStateIgnoringTtl(lineUserId);
  const raw = live?.state === "counseling" && live.payload
    ? live
    : await db.getLineChatStateIgnoringTtl(db.counselingBackupKey(lineUserId));
  if (!raw || raw.state !== "counseling" || !raw.payload) return null;
  if (raw.ageMin > COUNSELING_RESUME_LIMIT_MIN) return null;
  try {
    const cs: CounselingState = JSON.parse(raw.payload);
    // 1問も答えていないものは、失うものが無いので再開を持ち出さない
    if (!cs || typeof cs.step !== "number" || cs.step <= 0) return null;
    return cs;
  } catch {
    return null;
  }
}

/** 途中経過の控えを片づける（登録が終わった・やり直すと決めたとき） */
async function clearCounselingBackup(lineUserId: string): Promise<void> {
  try {
    await db.clearLineChatState(db.counselingBackupKey(lineUserId));
  } catch (e) {
    console.error("[LineChat] 途中経過の控えの削除に失敗:", e);
  }
}

/**
 * 「続きから再開しますか？」とお尋ねする。
 * ★お客様がいま書いた文章は payload に預かっておき、再開を選ばれたら回答として使う。
 */
async function offerCounselingResume(
  lineUserId: string,
  cs: CounselingState,
  pending?: string,
): Promise<unknown[]> {
  const qs = questionsFor(cs.mode, cs.answers, cs.quick);
  const done = Math.min(cs.step, qs.length);
  if (pending !== undefined) {
    cs.pending = pending.slice(0, 500);
  }
  // 控えの方に残っていた場合もあるので、いまの状態として書き戻しておく
  await db.setLineChatState(lineUserId, "counseling", JSON.stringify(cs));
  const atReview = cs.step >= qs.length;
  const where = atReview
    ? "最後の確認まで進んでいます。"
    : `${qs.length}問のうち ${done}問目まで、お答えいただいています。`;
  const kept = pending !== undefined && !atReview
    ? "\n\nいま送っていただいた文章は、お預かりしています。「続きから」を選んでいただくと、そのまま次の回答として使います。"
    : "";
  return [textWithQuick(
    "「はじめの設定」が途中のままになっています。\n" + where + kept +
    "\n\nどちらになさいますか？",
    [
      { label: "続きから", data: "c=resume" },
      // ★どのアカウントの設定かを必ず引き継ぐ（R9）。ここで落とすと c=start 側で
      //   accountId なしになり、1件目のお店の情報を黙って上書きしてしまう
      //   （2026-09-16 梅原様：だいご接骨院の情報がダイエットの内容に置き換わった）。
      { label: "最初からやり直す", data: `c=start&mode=${cs.mode}&fresh=1${cs.accountId ? `&a=${cs.accountId}` : ""}` },
      { label: "設定はやめる", data: "m=cancel" },
    ],
  )];
}

/**
 * 「まず5つ」で聞く質問（URL1つ＋この4問）。優先順位の高い順（2026-09-10 三上様指示）。
 * 業種・地域・店名で「この店らしさ」が満たせ、お悩みで話題が決まる。
 * お客さん像はホームページから読めることが多く、読めなければ「きょうの1問」の最初に聞く。
 */
//   ★定義は shared/counseling.ts に1つだけ置く（アプリの画面 /ai-counseling と必ず同じにするため）

function questionsFor(mode: "store" | "personal", answers?: Record<string, string>, quick?: boolean) {
  // ★個人モードでも、まず業種で候補を差し替えてから個人向けの言い回しを重ねる。
  //   以前は個人モードだけ業種の差し替えを通しておらず、コンサルタントの方に
  //   「40〜60代の男性」「繰り返す腰痛」「夜遅くまで営業」（治療院の既定チップ）が出て、
  //   そのまま登録され、業種ズレの通知が運営に何度も届いていた（2026-09-08 佐々木様）。
  const full = mode === "personal"
    ? applyPersonalOverrides(applyIndustryOverrides(COUNSELING_QUESTIONS, answers?.businessTypeRaw))
    // ★1問目で答えていただいた業種に合わせて、候補と例文を出し分ける。
    //   これがないと、カフェや教室のお客様に「骨盤矯正」「痛い施術ですか？」が出る。
    : applyIndustryOverrides(COUNSELING_QUESTIONS, answers?.businessTypeRaw);
  if (!quick) return full;
  return quickQuestions(full);
}

/** お店の情報に、まだ答えていない質問（全20問のうち）の番号（0始まり）と id */
function unansweredQuestions(project: any): Array<{ index: number; id: string }> {
  let raw: Record<string, string> = {};
  try { raw = JSON.parse(project?.counselingResult || "{}")?.rawAnswers ?? {}; } catch { raw = {}; }
  // 列の値も答えとみなす（アプリ側で直した分）
  const colMap: Record<string, string | null | undefined> = {
    businessTypeRaw: project?.businessType, areaRaw: project?.area, storeNameRaw: project?.storeName,
    targetRaw: project?.target, mainProblemRaw: project?.mainProblem, strengthRaw: project?.strength, uspRaw: project?.usp,
  };
  const qs = questionsFor(project?.mode === "personal" ? "personal" : "store", raw);
  const out: Array<{ index: number; id: string }> = [];
  qs.forEach((q: any, index: number) => {
    const id = String(q.id);
    const v = String(raw[id] ?? colMap[id] ?? "").trim();
    if (!v) out.push({ index, id });
  });
  return out;
}

/** n問目を出す（選択肢はタップで送れるようにする） */
function askQuestion(st: CounselingState): unknown[] {
  const qs = questionsFor(st.mode, st.answers, st.quick);
  const q: any = qs[st.step];
  // ★「まず5つ」のときは、先に聞くURLを1問目として数える（2026-09-15）。
  //   URLの画面だけ「【1／5】」と書いてあり、その次から「【1／4】」に戻っていたので、
  //   数が減って見えていた（1／5 → 1／4 → 2／4 …）。URLを1つ目として 2／5 から続ける。
  const urlStep = st.quick ? 1 : 0;
  const total = qs.length + urlStep;
  const current = st.step + 1 + urlStep;
  const editing = st.editing !== null && st.editing !== undefined;
  const who = st.accountName ? `${st.accountName} の設定　` : "";
  // ★「きょうの1問」で聞くときは「4／20」を出さない（2026-09-11）。
  //   最初に「5つだけ」とお伝えしてあるので、20問の進み具合を見せると
  //   「5問に直したのに20問と案内される」（9/10 三上様のご指摘）と同じ受け取りになる。
  const head = editing
    ? `【${who}${current}問目を直します】\n${q.prompt}`
    : st.moreOne
      ? `【${who}きょうの1問】\n${q.prompt}`
      : `【${who}${current}／${total}】\n${q.prompt}`;
  const hint = q.helper ? `\n\n${q.helper}` : "";
  // ★例文を必ず出す。アプリ側には出ていたがLINEでは出ておらず、
  //   「どう答えたらいいか分からない」と手が止まる原因になっていた（2026-09-06 津の国や様）。
  const example = Array.isArray(q.examples) && q.examples[0] ? `\n\n${q.examples[0]}` : "";
  // 選択式は、ボタンの名前だけでは違いが分からないので説明も添える
  const choiceDesc = Array.isArray(q.choices)
    ? (() => {
        const lines = q.choices.filter((c: any) => c.description).map((c: any) => `${c.label}：${c.description}`);
        return lines.length ? `\n\n${lines.join("\n")}` : "";
      })()
    : "";
  // 「なし」で進める質問（任意、または必須でも allowEmptyShortcut）には、スキップの案内とボタンを出す
  const canSkip = !q.required || !!q.allowEmptyShortcut;
  const skip = canSkip ? "\n\n（なければ下の「スキップ」を押してください）" : "";
  const back = editing
    ? "\n\n（直すのをやめる場合は下の「戻る」を押してください）"
    : st.step > 0
      ? "\n\n（1つ前の質問に戻る場合は下の「戻る」を押してください）"
      : "";
  // ★プロフィールから先に読み取った答えがあれば、それを見せて「これでOK」で進めるようにする
  const proposed = st.prefill?.[q.id as string];
  const showProposal = !!proposed && !(q.id in st.answers);
  // 選択式は保存値（on／local,proof）ではなく、ボタンの名前で見せる
  const shownValue = showProposal && Array.isArray(q.choices)
    ? String(proposed).split(",").map((v) => {
        const c = q.choices.find((x: any) => x.value === v.trim() || x.label === v.trim());
        return c ? c.label : v.trim();
      }).filter(Boolean).join("、")
    : proposed;
  // ★前回の答え（または連携先から取った値）が、1問目の業種と合わないときは「これでOK」を出さず、
  //   その旨を伝えて新しい答えをもらう。出すと、治療院向けのチップがそのまま残り続ける（2026-09-08 佐々木様）。
  //   全体のズレ判定は「2項目以上」などの条件があるので、ここでは その項目に当たりがあるか だけを見る。
  let proposalMismatch = false;
  if (showProposal && shownValue) {
    try {
      const biz = st.answers.businessTypeRaw || st.prefill?.businessTypeRaw || "";
      const chk = detectIndustryMismatch(biz, { [q.id]: shownValue } as any);
      proposalMismatch = chk.hits.some((h) => h.field === q.id);
    } catch { proposalMismatch = false; }
  }
  const proposal = showProposal
    ? (proposalMismatch
        ? `\n\nいまの登録内容：\n「${shownValue}」\n\nこれは業種「${st.answers.businessTypeRaw || st.prefill?.businessTypeRaw || ""}」と合わない内容のため、そのままは使えません。上の候補をタップするか、新しい内容をそのまま送ってください。`
        : `\n\n${prefillProposalText(shownValue!, st.prefillSource || "連携アカウントのプロフィール", st.prefillKind || "profile")}`)
    : "";
  // ★長い答えを少しだけ直したい方が、全文を打ち直しておられた
  //   （2026-09-06 大木様「スクリーンショットをとってから、写真のアプリでコピペする形に
  //    なってます。そのままコピペできれば、修正しやすいです」）。
  //   LINEは長押しでメッセージ全体しかコピーできないため、質問文に混ぜて出すと
  //   その答えだけを取り出せない。打ち直しが負担になる長さの答えだけ、
  //   投稿の「一部修正」と同じように単独のメッセージで先にお出しする。
  const copyable = Boolean(
    showProposal && !proposalMismatch && shownValue
    && !Array.isArray(q.choices)
    && Array.from(String(shownValue)).length >= 25,
  );
  const copyHint = copyable ? "\n（上の文を長押し→「コピー」で、直したものを送り返せます）" : "";
  const choices: string[] = [];
  if (showProposal && !proposalMismatch) choices.push("これでOK");
  if (Array.isArray(q.choices)) for (const c of q.choices) choices.push(c.label);
  else if (Array.isArray(q.suggestions)) choices.push(...q.suggestions);
  if (canSkip) choices.push("スキップ");
  if (editing || st.step > 0) choices.push("戻る");
  const ask = textWithChoices(head + hint + example + choiceDesc + proposal + copyHint + skip + back, choices);
  return copyable ? [{ type: "text", text: String(shownValue) }, ask] : [ask];
}

/**
 * 最初の「ホームページのURL」への返事を受け取る。
 * URLならページを読んで答えを先に入れる。「なし」ならそのまま質問へ。
 * 読めなかったときは、その旨を正直に伝えて質問へ（推測で埋めない）。
 */
async function receiveWebsiteUrl(lineUserId: string, cs: CounselingState, text: string): Promise<unknown[]> {
  const t = text.trim();
  if (/^(やめる|中止|キャンセル)$/.test(t)) {
    await db.clearLineChatState(lineUserId);
    await clearCounselingBackup(lineUserId);
    return [textWithQuick("はじめの設定を中断しました。「はじめの設定」からいつでも再開できます。", MENU_HINT)];
  }
  const { extractUrl, buildPrefillFromWebsite } = await import("./websitePrefill");
  const url = extractUrl(t);
  if (!url) {
    // ★以前は「なし」「無い」などの一語だけを受けていた。お客様は文章で書かれるので
    //   「ホームページはありません」「持っていないです」は通らず、同じご案内がくり返された
    //   （2026-09-20 夜間整備の通し確認で21回。ここで止まると設定に一歩も入れない）。
    const 無いと言われた =
      /^(なし|無し|無い|ない|ないです|ありません|ございません|持ってない|持っていない|わかりません|分かりません|スキップ|とばす|飛ばす|URLは無い)[。．、！!？?]*$/.test(t)
      || /(ホームページ|ＨＰ|HP|サイト|ウェブ|ウエブ|URL|ＵＲＬ)[^。！？\n]{0,10}(ありません|ございません|ないです|無いです|無い|ない|持って(い)?ませ|持って(い)?ない|作って(い)?ませ|作って(い)?ない|やって(い)?ませ)/i.test(t)
      || /^(持って|作って|使って|やって)(い)?(ませ|ない|なく)/.test(t);
    const 諦めどき = (cs.urlTries ?? 0) >= 2;
    if (無いと言われた || 諦めどき) {
      cs.awaitingUrl = false;
      cs.urlTries = 0;
      await db.setLineChatState(lineUserId, "counseling", JSON.stringify(cs));
      return [
        { type: "text", text: 無いと言われた ? "分かりました。質問でお聞きします。" : "ホームページの読み取りはとばします。質問でお聞きしますので、そのままお答えください。" },
        ...askQuestion(cs),
      ];
    }
    cs.urlTries = (cs.urlTries ?? 0) + 1;
    await db.setLineChatState(lineUserId, "counseling", JSON.stringify(cs));
    return [textWithQuick(
      "URLが見つかりませんでした。\nhttps:// から始まるホームページのアドレスを、そのまま貼ってください。\n\nホームページが無い場合は下の「URLは無い」を押すか、「無い」と送ってください。",
      [{ label: "URLは無い", data: "c=nourl" }],
    )];
  }
  const r = await buildPrefillFromWebsite(url);
  cs.awaitingUrl = false;
  if (!r.ok) {
    await db.setLineChatState(lineUserId, "counseling", JSON.stringify(cs));
    return [
      { type: "text", text: `すみません、そのページは読み取れませんでした（${r.reason ?? "取得できず"}）。\n質問でお聞きしますので、そのままお答えください。` },
      ...askQuestion(cs),
    ];
  }
  // 聞く質問はプロフィールより優先して「こう読み取りました」に、聞かない分はそのまま登録する
  const asked = new Set(questionsFor(cs.mode, cs.answers, cs.quick).map((q: any) => String(q.id)));
  const prefill: Record<string, string> = { ...(cs.prefill ?? {}) };
  const extras: Record<string, string> = { ...(cs.webExtras ?? {}) };
  let filled = 0;
  for (const [k, v] of Object.entries(r.answers)) {
    if (!v) continue;
    filled++;
    if (asked.has(k)) prefill[k] = v; else extras[k] = v;
  }
  cs.prefill = prefill;
  cs.prefillSource = r.source;
  cs.prefillKind = "profile";
  cs.webExtras = extras;
  cs.websiteUrl = r.url;
  await db.setLineChatState(lineUserId, "counseling", JSON.stringify(cs));
  const askedCount = Object.keys(r.answers).filter((k) => asked.has(k) && r.answers[k as keyof typeof r.answers]).length;
  return [
    { type: "text", text: `${r.source}を読んで、${filled}項目を先に入れました。\n次の質問で「こう読み取りました」と出しますので、合っていれば「これでOK」、違えば正しい内容を送ってください${askedCount < asked.size ? "。読み取れなかった分は、そのままお答えください" : ""}。` },
    ...askQuestion(cs),
  ];
}

/**
 * 全問の回答を一覧で見せる確認画面。
 * ここから「◯番を直す」で1問だけ直せる（直したらまたこの画面に戻る）。
 */
function reviewCounseling(st: CounselingState): unknown[] {
  const qs = questionsFor(st.mode, st.answers, st.quick);
  const lines = qs.map((q: any, i: number) => {
    const v = (st.answers[q.id] ?? "").trim();
    const shown = v ? (v.length > 40 ? v.slice(0, 40) + "…" : v) : "（未記入）";
    // 質問文は1行目だけを見出しに使う（長い質問文をそのまま出すと読みにくいため）
    const title = String(q.prompt).split("\n")[0].replace(/[。？]$/, "").slice(0, 22);
    return `${i + 1}. ${title}\n　 ${shown}`;
  });
  // ★まず「AIはこう理解しました」の要旨をお見せする（2026-09-04 三上様指示）。
  //   20問の答えをそのまま並べても、何がどう使われるのかが伝わらなかった。
  //   「まず5問」のときは要旨に「（未記入）」が並んで不安にさせるので、5問の答えだけを見せる。
  if (st.quick) {
    const extras = Object.entries(st.webExtras ?? {}).filter(([, v]) => String(v || "").trim());
    const extraText = extras.length
      ? "\n\nホームページから読み取った次の項目も、一緒に登録します。\n" +
        extras.map(([k, v]) => {
          const q: any = COUNSELING_QUESTIONS.find((x) => String(x.id) === k);
          const title = q ? String(q.prompt).split("\n")[0].replace(/[。？]$/, "").slice(0, 22) : k;
          const val = String(v).length > 40 ? String(v).slice(0, 40) + "…" : String(v);
          return `・${title}\n　 ${val}`;
        }).join("\n") +
        "\n（違うところは、登録のあと「はじめの設定をやり直す」で直せます）"
      : "";
    return [
      textWithQuick(
        "ありがとうございました。入力いただいた内容です。\n\n" + lines.join("\n") + extraText +
        "\n\nこの内容でよろしければ「登録する」を押してください。\n直したい項目がある場合は「直す」を押して、番号を送ってください。",
        [
          { label: "この内容で登録する", data: "c=save" },
          { label: "直す", data: "c=edit" },
        ],
      ),
    ];
  }
  const brief = buildCounselingBrief(st.answers as any, st.oneLine);
  return [
    { type: "text", text: renderBriefText(brief) + "\n\nこの理解で合っていれば、そのまま登録できます。" },
    { type: "text", text: "入力いただいた内容です。ご確認ください。\n\n" + lines.slice(0, 10).join("\n") },
    textWithQuick(
      lines.slice(10).join("\n") +
      "\n\nこの内容でよろしければ「登録する」を押してください。\n直したい項目がある場合は「直す」を押して、番号を送ってください。",
      [
        { label: "この内容で登録する", data: "c=save" },
        { label: "一言を書き直す", data: "c=oneline" },
        { label: "直す", data: "c=edit" },
      ],
    ),
  ];
}

/** 回答を受け取り、次の質問へ進む。全問終わったら確認画面を出す。 */
async function advanceCounseling(userId: number, lineUserId: string, st: CounselingState, answer: string): Promise<unknown[]> {
  const qs = questionsFor(st.mode, st.answers, st.quick);
  const q: any = qs[st.step];
  const a = answer.trim();
  if (/^(やめる|中止|キャンセル)$/.test(a)) {
    await db.clearLineChatState(lineUserId);
    await clearCounselingBackup(lineUserId);
    return [textWithQuick("はじめの設定を中断しました。「はじめの設定」からいつでも再開できます。", MENU_HINT)];
  }
  // ★「戻る」＝1つ前の質問へ（直している最中なら確認画面へ戻る）
  if (/^(戻る|もどる|ひとつ前|1つ前)$/.test(a)) {
    if (st.editing !== null && st.editing !== undefined) {
      st.editing = null;
      st.step = qs.length; // 確認画面の位置に戻す
      await db.setLineChatState(lineUserId, "counseling", JSON.stringify(st));
      return reviewCounseling(st);
    }
    if (st.step === 0) {
      await db.clearLineChatState(lineUserId);
      // ★ここでも accountId を引き継ぐ（R9）。落とすと、もう一度始めたときに
      //   1件目のお店の情報を上書きしてしまう。
      return startCounseling(lineUserId, st.accountId ?? null);
    }
    st.step -= 1;
    await db.setLineChatState(lineUserId, "counseling", JSON.stringify(st));
    return askQuestion(st);
  }
  // ★「これでOK」＝プロフィールから先に読み取った答えをそのまま採用する
  if (/^これでOK$/i.test(a)) {
    const proposed = st.prefill?.[q.id as string];
    if (!proposed) {
      return [{ type: "text", text: "この質問には先に入れておいた内容がありません。答えをそのまま送ってください。" }, ...askQuestion(st)];
    }
    return advanceCounseling(userId, lineUserId, st, proposed);
  }
  const skipped = /^(スキップ|なし|特になし)$/.test(a);
  // ★「無ければ『なし』でOK」と案内している質問（allowEmptyShortcut）は、必須でも「なし」を受け取る。
  //   受け取らないと、特典が無いお店の方が「なし」→「必要な項目です」の堂々巡りから出られない
  //   （2026-09-06 に通しで確認して発覚。アプリ側はもともと「なし」で進めていた）。
  if (q.required && skipped && !q.allowEmptyShortcut) {
    return [{ type: "text", text: "こちらは必要な項目です。おおよそで構いませんので、お答えください。" }, ...askQuestion(st)];
  }
  // ★質問を丸ごとコピーして送り返された分（案内・例・「スキップ」の案内）は答えに入れない（2026-11-02 夜間整備 acc25）
  const { dropEchoedPromptLines } = await import("./lineChat");
  const askedText = skipped ? "" : askQuestion(st).map((m: any) => String(m?.text ?? "")).join("\n");
  let stored = skipped ? "" : dropEchoedPromptLines(a, askedText, st.prefill?.[q.id as string]).slice(0, 500);
  if (Array.isArray(q.choices) && !skipped) {
    const hit = q.choices.find((c: any) => c.label === a || c.value === a);
    if (hit) stored = hit.value;
  }
  st.answers[q.id] = stored;

  // 確認画面から1問だけ直していた場合は、直したら確認画面に戻る
  if (st.editing !== null && st.editing !== undefined) {
    st.editing = null;
    st.step = qs.length; // ★確認画面の位置に戻す（戻さないと次の入力が質問の続きになる）
    await db.setLineChatState(lineUserId, "counseling", JSON.stringify(st));
    return [{ type: "text", text: `${q.prompt.split("\n")[0].slice(0, 20)} を直しました。` }, ...reviewCounseling(st)];
  }

  st.step += 1;
  // ★「1日1問」：1問答えたら確認画面を出さずにそのまま保存して終わる
  if (st.moreOne) {
    await db.clearLineChatState(lineUserId);
    await clearCounselingBackup(lineUserId);
    const res = await saveCounselingAnswers({ userId, projectId: st.projectId, mode: st.mode, answers: st.answers as any, oneLine: st.oneLine ?? "" });
    if (!res.ok) return [textWithQuick("保存に失敗しました。時間をおいてもう一度お試しください。", MENU_HINT)];
    const pj: any = await db.getProjectById(st.projectId).catch(() => null);
    const remaining = pj ? unansweredQuestions(pj).length : 0;
    // ★自動投稿に足りない必須項目を埋めている途中なら、続けて次の1問を聞く（2026-09-16）。
    //   「あと2問にお答えください」と案内しておきながら1問で終わっていたため、
    //   続けて送られた2問目が自動応答に流れ、お答えがそのまま消えていた。
    if (st.gating && pj) {
      const { missingRequired } = await import("./nextAction");
      const required = missingRequired(pj);
      let raw: Record<string, string> = {};
      try { raw = JSON.parse(pj.counselingResult || "{}")?.rawAnswers ?? {}; } catch { raw = {}; }
      for (const [k, v] of Object.entries({ businessTypeRaw: pj.businessType, areaRaw: pj.area, storeNameRaw: pj.storeName, targetRaw: pj.target, mainProblemRaw: pj.mainProblem, strengthRaw: pj.strength, uspRaw: pj.usp })) {
        if (!raw[k] && v) raw[k] = String(v);
      }
      const missing = unansweredQuestions(pj);
      let next: { index: number; id: string } | null = null;
      if (required.length > 0) {
        const wanted = required[0].questionId;
        next = missing.find((m) => m.id === wanted) ?? null;
        if (!next) {
          // 列は空なのに、はじめの設定の答えだけ残っている場合も、その項目をそのまま聞く
          const all = questionsFor(st.mode, raw);
          const at = all.findIndex((x: any) => String(x.id) === wanted);
          if (at >= 0) next = { index: at, id: wanted };
        }
      }
      if (next) {
        const nextSt: CounselingState = {
          mode: st.mode, step: next.index, answers: raw, projectId: String(pj.id),
          accountId: null, accountName: null, moreOne: true, gating: true,
        };
        await db.setLineChatState(lineUserId, "counseling", JSON.stringify(nextSt));
        return [
          { type: "text", text: `ありがとうございます。あと${required.length}問です（${required.map((r) => r.label).join("・")}）。` },
          ...askQuestion(nextSt),
        ];
      }
      // ★「明日の朝から届く」は、自動投稿のあるプランでThreadsがつながっている方にだけ言う（2026-09-19）。
      //   フリープランの方（自動投稿なし）にも同じ文を返していて、届かない約束になっていた。
      {
        const { plan: pl } = await planOf(userId);
        const perDay = Number(pl?.features?.maxAutoPostsPerDay ?? 0);
        const linked = (await db.getThreadsAccountsByUserId(userId).catch(() => [])).length > 0;
        const base = process.env.APP_BASE_URL || "https://threads-studio.com";
        if (perDay <= 0) {
          return [textWithQuick(
            "ありがとうございます。これで投稿づくりの材料がそろいました。\n\n" + planUpgradeExitText(pl?.name ?? "お申し込み前", base),
            [{ label: "プランを見る", data: "s=plan" }, ...MENU_HINT],
          )];
        }
        if (!linked) {
          // ★連携を頼む最初の場面なので、手順書の画像を先に送る（2026-12-04）
          return [...connectGuideImages(), textWithQuick(
            "ありがとうございます。これで投稿づくりの材料がそろいました。\n" +
            "あとはThreadsのアカウントをつなぐだけで、翌朝から投稿が届きます。\n\n" +
            "連携は【パソコン】で行います（スマホではThreadsアプリが割り込んで止まりやすいため）。下の「パソコン用リンクをメールで」を押すと、登録のメールに連携のリンクが届きます。パソコンでそのメールを開き、上の画像の手順で進めてください。\n" +
            "いまパソコンでこのトークを見ている方は「アカウント連携」からどうぞ。\n\n" +
            "★先に、お店のInstagramのパスワードが分かるか確かめてください（Threadsも同じパスワードです）。分からないまま進むと、ログインに失敗して最初の画面に戻ってしまいます。",
            [CONNECT_MAIL_BUTTON, { label: "アカウント連携", data: "m=connect" }, PASSWORD_HELP_BUTTON, ...MENU_HINT],
          )];
        }
      }
      return [textWithQuick(
        "ありがとうございます。これで自動投稿の準備がそろいました。\n" +
        "明日の朝から、お店の情報をもとにした投稿が届きます。",
        [{ label: "次にやること", data: "m=next" }, ...MENU_HINT],
      )];
    }
    return [textWithQuick(
      `ありがとうございます。1問追加しました${remaining > 0 ? `（残り ${remaining} 問）` : "（これで全部そろいました）"}。\n` +
      "答えが増えるほど、投稿がお店らしくなります。明日の投稿から反映されます。",
      [...(remaining > 0 ? [{ label: "もう1問答える", data: `c=more&p=${st.projectId}` }] : []), ...MENU_HINT],
    )];
  }
  await db.setLineChatState(lineUserId, "counseling", JSON.stringify(st));
  if (st.step < qs.length) return askQuestion(st);
  return reviewCounseling(st);
}

/** 確認画面から「登録する」で保存する */
async function saveCounselingFromChat(userId: number, lineUserId: string, st: CounselingState): Promise<unknown[]> {
  await db.clearLineChatState(lineUserId);
  await clearCounselingBackup(lineUserId);
  // ★ホームページから読み取った「聞かなかった項目」も一緒に登録する（お客様の答えが優先）
  const answers = { ...(st.webExtras ?? {}), ...st.answers };
  const res = await saveCounselingAnswers({
    userId, projectId: st.projectId, mode: st.mode, answers: answers as any,
    oneLine: st.oneLine ?? "",
  });
  // 指定のアカウントに、いま登録したお店の情報を結びつける（そのアカウントの投稿に使われる）
  // ★書き込む前に、そのアカウントがご本人のものかを必ず確かめる。
  //   古いボタンを押されたときに、他の方のアカウントの参照先を書き換えてしまわないため。
  if (res.ok && st.accountId) {
    try {
      const acct: any = await db.getThreadsAccountById(st.accountId);
      if (!acct || acct.userId !== userId) {
        console.error("[LineChat] 他人のアカウントへの紐づけを防ぎました:", st.accountId, userId);
      } else {
        await db.updateThreadsAccount(st.accountId, { defaultProjectId: st.projectId } as any);
      }
    } catch (e) {
      console.error("[LineChat] アカウントと店舗情報の紐づけに失敗:", e);
    }
  }
  if (!res.ok) {
    return [textWithQuick("保存に失敗しました。時間をおいて「はじめの設定」からやり直してください。", MENU_HINT)];
  }
  // ★ここで「毎日投稿します」と言い切ってはいけない。
  //   Threads未連携／自動投稿のないプランでは実際には投稿されず、
  //   案内と実態が食い違って「動いていない」という問い合わせになる。
  //   いまの状態で本当に次に必要なことだけを案内する。
  let accounts: any[] = [];
  try { accounts = (await db.getThreadsAccountsByUserId(userId)) || []; } catch { accounts = []; }
  const { plan } = await planOf(userId);
  const maxPerDay = Number(plan?.features?.maxAutoPostsPerDay ?? 0);
  const base = process.env.APP_BASE_URL || "https://threads-studio.com";

  // ★業種と合わない答えがあれば、運営だけでなくご本人にもその場で伝える（2026-09-08 佐々木様）。
  //   運営への通知だけでは、お客様側は気づかず、別の業種の投稿が作られ続ける。
  const mismatchNote = (res as any).mismatchSummary
    ? `【ご確認ください】${String((res as any).mismatchSummary)}\n` +
      `このままだと別の業種の投稿が作られます。「はじめの設定」を押すと前回の答えが入った状態で開くので、` +
      `合わない項目（${(((res as any).mismatchFields as string[]) || []).join("・") || "該当の項目"}）だけ直してください。\n\n`
    : "";
  // ★投稿づくりに要る項目がまだ空でないか（shared/autoPostRequirements）。
  //   「まず5問」ではお客さん像と強みが空のまま終わるので、ここを見ずに
  //   「いま作ってお届けします」「明日から1日◯回」とお伝えすると、
  //   実際には1本も作られない（2026-09-12 夜間整備でローカルQAにより再現）。
  let gating: Array<{ id: string; label: string }> = [];
  let gatingProjectId = "";
  try {
    const pj: any = st.projectId ? await db.getProjectById(String(st.projectId)) : null;
    if (pj) { gating = missingAutoPostFields(pj); gatingProjectId = String(pj.id); }
  } catch { gating = []; }

  // ★「まず5問」で終えた方には、残りを1日1問で足すことを添える
  //   ★「いま作ります」はThreadsがつながっていて自動投稿のあるプランで、
  //     かつ投稿づくりに要る項目がそろっているときだけ言う。そうでないと嘘になる。
  const canMakeNow = accounts.length > 0 && maxPerDay > 0 && gating.length === 0;
  const quickNote = st.quick
    ? (canMakeNow
        ? "最初の投稿は、いまこの場で作ってお届けします（少しお待ちください）。\n"
        : gating.length > 0
          ? "最初の投稿は、このあとの質問にお答えいただいたらすぐお届けします。\n"
          : "Threadsがつながると、その場で最初の投稿を作ってお届けします。\n") +
      // ★以前は「投稿が動き始めてから」と添えていたが、投稿づくりに要る項目（お客さん像・強み）が
      //   空のうちは投稿が動き出さないため、順番が逆になっていた（2026-09-12）。
      "残りの質問は「きょうの1問」として少しずつお聞きします。すぐ続けたい方は、評価の直後に出る「設定を1問足す」からどうぞ。\n\n"
    : "";
  const head = "ありがとうございました。設定が終わりました。\n内容を直したくなったら、いつでも「お店の情報」から確認・修正できます。\n\n" + quickNote + mismatchNote;

  if (accounts.length === 0) {
    // ★連携を頼む最初の場面なので、手順書の画像を先に送る（2026-12-04）
    return [...connectGuideImages(), textWithQuick(
      head +
      "次にやることが1つあります。\n" +
      "まだThreadsのアカウントとつながっていないため、このままでは投稿ができません。\n" +
      "連携は【パソコン】で行います（スマホではThreadsアプリが割り込んで止まりやすいため）。下の「パソコン用リンクをメールで」を押すと、登録のメールに連携のリンクが届きます。パソコンでそのメールを開き、上の画像の手順で進めてください。\n" +
      "いまパソコンでこのトークを見ている方は「アカウント連携」からどうぞ。\n\n" +
      "★先に、お店のInstagramのパスワードが分かるか確かめてください（Threadsも同じパスワードです）。分からないまま進むと、ログインに失敗して最初の画面に戻ってしまいます。",
      [CONNECT_MAIL_BUTTON, { label: "アカウント連携", data: "m=connect" }, PASSWORD_HELP_BUTTON, ...MENU_HINT],
    )];
  }
  if (maxPerDay <= 0) {
    // ★断りで終わらせず、次の行動（7日間無料→明日の朝6時に1本目）を示す（2026-09-19）
    return [textWithQuick(
      head + planUpgradeExitText(plan?.name ?? "お申し込み前", base),
      [{ label: "プランを見る", data: "s=plan" }, ...MENU_HINT],
    )];
  }
  // ★契約中の方には、最後に「自動投稿を始めるか」をご本人に決めていただく。
  //   黙ってONで始めると、心の準備がないうちにお店の名前で投稿が公開される。
  //   逆に黙ってOFFだと「契約したのに何も起きない」になる。どちらも避ける。
  let curSettings: any = null;
  try { curSettings = await db.getAutoPostSettings(userId); } catch { curSettings = null; }
  const want = curSettings?.autoPostFrequency === "three_daily" ? 3
    : curSettings?.autoPostFrequency === "twice_daily" ? 2 : 1;
  const perDay = Math.min(want, maxPerDay);
  const approvalNote = curSettings?.autoPostRequireApproval
    ? "公開する前に、このトークで内容を確認できます。\n"
    : "確認なしでそのまま公開されます（「設定」で公開前の確認に変えられます）。\n";
  // ★投稿づくりに要る項目が空のときは、「明日から投稿します」と言い切らず、
  //   何が足りないかを名指しして、その場で答えられるようにする（2026-09-12）。
  if (gating.length > 0) {
    return [textWithQuick(
      head +
      "最後に1つだけ、お伺いします。\n\n" +
      "毎日の自動投稿を、いまから始めますか？\n\n" +
      `始めると、1日${perDay}回、この内容をもとにAIが投稿を作ります。\n` +
      approvalNote +
      `\nただ、いまはまだ「${gating.map((g) => g.label).join("」と「")}」が空いています。\n` +
      `ここが埋まるまでは投稿が作れないので、下の「あと${gating.length}問だけ答える」から続けてお願いします（1問30秒ほどです）。\n` +
      "あとから「設定」でいつでも切り替えられます。",
      [
        { label: `あと${gating.length}問だけ答える`, data: `c=more&p=${gatingProjectId}&f=${gating[0].id}` },
        { label: "自動投稿を始める", data: "c=setupauto&v=on" },
        { label: "いまは始めない", data: "c=setupauto&v=off" },
      ],
    )];
  }
  return [textWithQuick(
    head +
    "最後に1つだけ、お伺いします。\n\n" +
    "毎日の自動投稿を、いまから始めますか？\n\n" +
    `始めると、明日から1日${perDay}回、この内容をもとにAIが投稿を作ります。\n` +
    approvalNote +
    "\nあとから「設定」でいつでも切り替えられます。",
    [
      { label: "自動投稿を始める", data: "c=setupauto&v=on" },
      { label: "いまは始めない", data: "c=setupauto&v=off" },
    ],
  )];
}

/** はじめの設定を開始（まず目的を選んでもらう） */
async function startCounseling(lineUserId: string, accountId?: number | null, opts: { forceNew?: boolean } = {}): Promise<unknown[]> {
  // forceNew … 「新しく登録する」「このアカウントだけ変える」から来たとき。共有中のお店の情報を上書きせず、新しく作る
  const a = (accountId ? `&a=${accountId}` : "") + (opts.forceNew ? "&new=1" : "");
  // ★はじめての方は実際には「まず5問」で終わる（2026-09-10 デプロイの quick 経路）のに、
  //   この入口だけ「10〜15分・全20問」と告げていた。設定に入る前に諦める方が出るので、
  //   これから通る道と同じ案内にする。前回の登録内容がある方（やり直し）は従来どおり。
  let redo = false;
  try {
    const user = await db.getUserByLineUserId(lineUserId);
    if (user) {
      const { buildPrefillFromSavedProject } = await import("./counselingPrefill");
      const projects = ((await db.getProjectsByUserId(user.id)) || [])
        .filter((pj: any) => !String(pj.id).startsWith("demo_"));
      redo = projects.some((pj: any) => Object.keys(buildPrefillFromSavedProject(pj)).length >= 3);
    }
  } catch { redo = false; }
  const lead = redo
    ? "はじめの設定を始めます。前回の答えが入った状態でお出しするので、合っていれば「これでOK」を押すだけで進みます。\n\n"
    : "はじめの設定を始めます。最初は5つだけです（URL1つと質問4つ・2分ほど）。\n\n";
  // ★ここで待ち状態を作る（2026-09-11）。
  //   これが無いと、ボタンを押さずに「お店の集客」と打たれた方の設定が始まらず、
  //   打った文章はご質問として自動応答に流れていた（設定は始まっていないのに
  //   始まったつもりで進まれる＝「設定が途中で止まっている」方が出る一因）。
  try { await db.setLineChatState(lineUserId, "counseling_mode", JSON.stringify({ accountId: accountId ?? null })); } catch { /* 状態が作れなくてもボタンは使える */ }
  return [textWithQuick(
    lead +
    "まず、何のための発信かを選んでください。\n" +
    "・お店の集客：お客様に来てもらうための発信\n" +
    "・個人にファンをつける：ご自身の名前での発信\n\n" +
    "途中でやめたいときは「やめる」と送ってください。",
    [
      { label: "お店の集客", data: `c=start&mode=store${a}` },
      { label: "個人にファンをつける", data: `c=start&mode=personal${a}` },
    ],
  )];
}

/**
 * 文章の入力待ちのまま別のボタンを押されたときに、その待ち状態をやめる。
 * どの状態をやめるかの判断は shouldClearPendingInput（lineChat.ts）にある。
 */
async function clearPendingTextInput(lineUserId: string, q: Record<string, string>): Promise<void> {
  try {
    const st = await db.getLineChatState(lineUserId);
    if (shouldClearPendingInput(st?.state, q)) await db.clearLineChatState(lineUserId);
  } catch {
    // 状態を消せなくても、ボタンの処理そのものは続ける
  }
}

/**
 * postback（ボタン）を処理して返信メッセージを返す。
 */
export async function handlePostback(lineUserId: string, data: string): Promise<unknown[]> {
  const q = parsePostback(data);
  const user = await db.getUserByLineUserId(lineUserId);
  // 友だち追加だけの方へのご案内を止める（連携前でも押せる必要がある）
  if (q.f === "off") {
    await db.setLineFollowerOptOut(lineUserId, true);
    return [{ type: "text", text: "承知しました。ご案内は今後お送りしません。\nご利用になりたくなったら、いつでもこのトークからお進みいただけます。" }];
  }

  if (!user) {
    // 未連携でも、連携に関する操作だけは進められるようにする
    if (q.m === "link") return startLinking(lineUserId);
    if (q.m === "signup") return signupGuide();
    if (q.m === "refcode") return askReferralCode(lineUserId);
    if (q.m === "cancel") {
      await db.clearLineChatState(lineUserId);
      return notLinked();
    }
    return notLinked();
  }

  // ★文章の入力をお待ちしている途中で、別のボタンを押されたら、その待ち状態をやめる。
  //
  //   これが無いと、お客様が「NGワードを追加」を押したあと気が変わってメニューへ
  //   移られても待ち状態が残り、次に打たれた文章が言葉として登録されてしまう。
  //   実際に「プロプランは1日何回まで投稿できますか？」というご質問が、そのまま
  //   使わない言葉として登録される（＝以後の投稿がその言い回しを避ける）状態だった。
  //   公式LINEのURL待ちでも同じで、何を打っても「URLの形になっていない」と返り、
  //   「やめる」と打つまで抜け出せなかった。
  //
  //   「はじめの設定」(counseling) と連携の途中(link_email/signup_code)は、
  //   ボタン操作も含めて流れの一部なので消さない。
  await clearPendingTextInput(lineUserId, q);

  // ★ご契約が終わった方は、有料の機能を動かさない（2026-10-03 三上様「解約後は有料機能が全て使えないように徹底」）。
  //   ご契約内容・使い方・お問い合わせ・連携の解除・数字や登録内容を見ることだけは残す。
  if (await isEndedCustomerSafe(user.id)) {
    const allowed = q.s === "plan"
      || ["menu", "help", "support", "staff", "sendq", "cancel", "unlink", "stats", "profile", "refcode"].includes(String(q.m ?? ""))
      // よくある質問（カテゴリ hc=・質問 h=）と、案内を止めるボタン（n=off）は使える（2026-10-04 点検）
      || q.hc != null || q.h != null || q.n === "off" || q.ec === "off"
      // お知らせを止めるボタン（2026-11-04・止めるほうだけ）
      || (q.s === "ntset" && q.v === "off");
    if (!allowed) {
      await db.clearLineChatState(lineUserId).catch(() => undefined);
      return [endedReply()];
    }
  } else if (await isDunningOnlySafe(user.id)) {
    // ★お支払い確認中の方は、予約ずみの投稿の承認・見送り・取り消しだけ（新しく作る操作はAIを使うので止める・2026-10-04 点検）
    const NEW_WORK = ["alt", "rw", "rw2"];
    if (NEW_WORK.includes(String(q.a ?? "")) || (q.cr && q.cr !== "ignore") || q.m === "makepin") {
      return [textWithQuick("お支払いの確認ができていないため、この操作は一時的にお使いいただけません。カード情報を更新いただくと、すぐに再開します（予約ずみの投稿はそのまま公開されます）。", [{ label: "ご契約内容", data: "s=plan" }, { label: "担当者に聞く", data: "m=staff" }])];
    }
  } else if (!(await isSubscribedSafe(user.id))) {
    // ★お申し込み前の方は、はじめの設定と連携だけ（2026-10-03 三上様「フリープランは不要」）。
    //   投稿の操作（a=）・固定投稿の案（m=makepin）・コメント返信の文案（cr=）はAIで作るので動かさない。
    //   ★a= はアカウントIDとしても使われる（c=start&a=ID など）ので、投稿の操作の値だけを止める（2026-10-04 点検）
    const POST_ACTIONS = ["ok", "okall", "alt", "rw", "rw2", "selfedit", "revertedit", "skip", "skipwhy", "undo", "undoall", "rate"];
    if (POST_ACTIONS.includes(String(q.a ?? "")) || (q.cr && q.cr !== "ignore") || q.m === "makepin") return [notSubscribedReply()];
  }

  // ── メニュー ──
  // ★連携済みの方が、切り替え前の登録用メニューの「紹介コードを入力」を押したとき。
  //   連携後はコードをそのまま送れば適用されるので、その案内だけ返す
  //   （以前は該当処理が無く「うまく受け取れませんでした」になっていた）。
  if (q.m === "refcode") {
    return [textWithQuick(
      "お持ちの紹介コードを、このトークにそのまま送ってください。\n" +
      "適用されると、料金プランの画面にそのコードの価格が表示されます。",
      MENU_HINT,
    )];
  }
  if (q.m === "posts") return repliesForPosts(user.id, q.one ? "one" : q.all ? "all" : undefined);
  // ★お知らせ・告知の入口（2026-11-19）。「告知」の一言から入る。そのあとに送られた文は、告知の文としてそのまま予約の確認へ進める
  if (q.m === "announce") {
    const base = process.env.APP_BASE_URL || "https://threads-studio.com";
    const canPost = (await db.getThreadsAccountsByUserId(user.id)).length > 0;
    if (canPost) await db.setLineChatState(lineUserId, "announce_text");
    return [textWithQuick(announceGuideText(base, canPost), [
      { label: "担当者に聞く", data: "m=staff" },
      { label: "今日の投稿", data: "m=posts" },
      { label: "やめる", data: "m=menu" },
    ])];
  }
  if (q.m === "stats") return repliesForStats(user.id);
  if (q.m === "profile") return repliesForProfile(user.id);
  if (q.m === "connect") return repliesForConnect(user.id);
  // ★パスワードが分からない方へ：作り直し方（2026-12-04）
  if (q.m === "pwhelp") return [...passwordGuideImages(), textWithQuick(PASSWORD_HELP_TEXT, [CONNECT_MAIL_BUTTON, { label: "アカウント連携", data: "m=connect" }, { label: "担当者に聞く", data: "m=staff" }, ...MENU_HINT])];
  // ★連携のリンクを登録のメールに送る（スマホで見ている方が、パソコンで開けるように・2026-12-04）
  if (q.m === "connectmail") {
    const { sendConnectLinkMail } = await import("./connectMail");
    const r = await sendConnectLinkMail(user.id, process.env.APP_BASE_URL || "https://threads-studio.com");
    const back = [{ label: "アカウント連携", data: "m=connect" }, ...MENU_HINT];
    if (r.ok) return [textWithQuick(`${r.masked} に、Threads連携のリンクをお送りしました。\n\nパソコンでそのメールを開き、「Threads連携の画面を開く」を押してください。数分たっても届かないときは、迷惑メールのフォルダもご確認ください。`, back)];
    if (r.why === "too_soon") return [textWithQuick(`${r.masked} に、少し前にお送りしています。パソコンでメールをご確認ください（迷惑メールのフォルダに入ることもあります）。`, back)];
    if (r.why === "no_email") return [textWithQuick("登録のメールアドレスが見つからず、お送りできませんでした。パソコンで threads-studio.com を開き、ログインして「Threads連携」へお進みください。分からないときは、このトークでお知らせください。", back)];
    return [textWithQuick("メールをお送りできませんでした。お手数ですが、パソコンで threads-studio.com を開き、ログインして「Threads連携」へお進みください。", back)];
  }
  // ★「お店・アカウント」= 店舗情報とThreads連携の入口をまとめる。
  //   2つ目のアカウントをつなぐ導線が見つからない、という声への対応。
  if (q.m === "account") {
    const accounts = (await db.getThreadsAccountsByUserId(user.id)).filter((a: any) => a.isActive);
    const projects = await db.getProjectsByUserId(user.id);
    const list = accounts.length > 0
      ? accounts.map((a: any) => `・@${a.threadsUsername}`).join("\n")
      : "（まだ連携していません）";
    return [textWithQuick(
      "連携中のThreadsアカウント\n" + list +
      `\n\n登録済みのお店の情報：${projects?.length ?? 0}件\n\n` +
      "やりたいことを選んでください。",
      [
        { label: "Threadsアカウントを追加", data: "m=connect" },
        { label: "お店の情報を登録・やり直す", data: "m=setup" },
        { label: "ご案内先URLを登録", data: "c=seturl" },
        { label: "ご案内先を選ぶ", data: "c=pintgt" },
        { label: "プロフィールの提案", data: "c=proadv" },
        { label: "登録内容を見る", data: "m=profile" },
      ],
    )];
  }
  // ── Threadsプロフィールの点検と提案（2026-09-06 三上様指示：作ったばかりのアカウント向け）──
  if (q.c === "proadv") {
    const accts: any[] = await db.getActiveThreadsAccounts(user.id);
    if (accts.length === 0) return [textWithQuick("先にThreadsアカウントを連携してください。", [{ label: "Threadsアカウントを追加", data: "m=connect" }, ...MENU_HINT])];
    if (accts.length >= 2 && !q.a) {
      return [textWithQuick("どのアカウントを点検しますか？", accts.slice(0, 10).map((a: any) => ({ label: `@${a.threadsUsername}`.slice(0, 20), data: `c=proadv&a=${a.id}` })))];
    }
    const acct: any = q.a ? accts.find((a: any) => String(a.id) === String(q.a)) : accts[0];
    if (!acct) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    const { buildProfileAdviceForAccount, buildProfileAdviceMessages } = await import("./profileAdvice");
    const r = await buildProfileAdviceForAccount(user.id, Number(acct.id));
    if (!r) return [textWithQuick("プロフィールを読み取れませんでした。少し時間をおいてお試しください。", MENU_HINT)];
    const msgs = buildProfileAdviceMessages(r) as any[];
    // ★自己紹介の文を送る場面なので、入れ方の手順書（画像）を先頭に付ける（2026-12-04）。返信は5通まで
    if (!r.needsSetup && msgs.length <= 4) msgs.unshift(...profileGuideImages());
    const last = msgs[msgs.length - 1];
    msgs[msgs.length - 1] = textWithQuick(last.text, r.needsSetup
      ? [{ label: "はじめの設定", data: "m=setup" }, ...MENU_HINT]
      : [{ label: "ご案内先URLを登録", data: "c=seturl" }, { label: "別のアカウントを点検", data: "c=proadv" }, ...MENU_HINT]);
    return msgs.slice(0, 5);
  }
  // ── 次にやること：工程の一覧（○／未）と、最初に止まっている工程のボタン（2026-09-06 三上様指示）──
  if (q.m === "next") {
    const { getSetupSteps, detectNextAction } = await import("./nextAction");
    const steps = await getSetupSteps(user.id);
    const action = await detectNextAction(user.id);
    const doneN = steps.filter((s) => s.done).length;
    const list = steps.map((s) => `${s.done ? "○" : "□"} ${s.label}`).join("\n");
    const { plan } = await planOf(user.id);
    const maxPerDay = Number(plan?.features.maxAutoPostsPerDay ?? 0);
    const head = `設定の進み具合（${doneN}／${steps.length}）\n${list}\n\n`;
    if (!action) {
      return [textWithQuick(
        head + "設定はすべて整っています。あとは毎日届く投稿を確認するだけです。\n" +
        (maxPerDay >= 2 ? "毎朝10時には「Meta AI呼びかけ文」も届きます。「Threadsアプリで投稿する」を押して、アプリから投稿してください。\n" : "") +
        "毎朝7時40分に、前日の公開数をお知らせします。",
        MENU_ITEMS,
      )];
    }
    return [textWithQuick(head + action.text.replace(/^次にやることが1つあります。\n\n/, "▶ 次にやること\n"), [...action.buttons, ...MENU_ITEMS])];
  }
  if (q.m === "help") return [textWithQuick("よくあるご質問です。知りたいことの分類をお選びください。", helpQuick())];
  // 分類を選んだとき＝その分類の質問一覧を出す
  if (q.hc) {
    const { HELP_CATEGORIES, helpCategoryQuick } = await import("./lineChat");
    const c = HELP_CATEGORIES.find((x) => x.key === q.hc);
    if (!c) return [textWithQuick("その分類が見つかりませんでした。", helpQuick())];
    return [textWithQuick(`「${c.label}」でよくあるご質問です。`, helpCategoryQuick(c.key))];
  }
  if (q.m === "setup") {
    // ★複数アカウントを運用している場合、どのアカウントの設定かを先に選んでもらう。
    //   選ばないと1つ目のお店の情報を上書きしてしまうため。
    const accounts = (await db.getThreadsAccountsByUserId(user.id)).filter((a: any) => a.isActive);
    if (accounts.length >= 2) {
      return [textWithQuick(
        "どのアカウントの情報を登録しますか？\nアカウントごとに、別々のお店の情報を登録できます。",
        accounts.slice(0, 10).map((a: any) => ({ label: `@${a.threadsUsername}`, data: `c=acct&a=${a.id}` })),
      )];
    }
    return startCounseling(lineUserId, accounts[0]?.id ?? null);
  }
  if (q.c === "acct" && q.a) {
    // 古いボタンを押されたときのために、ご本人のアカウントかを先に確かめる（s=acct と同じ扱い）
    const own: any = await db.getThreadsAccountById(Number(q.a));
    if (!own || own.userId !== user.id) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    // ★すでに登録済みのお店の情報があるなら、「それを使う」を先に出す。
    //   紐づけたいだけなのに20問やり直させるのは、無駄な手間になる。
    const usable = (await db.getUserProjects(user.id) || []).filter((pj: any) =>
      !String(pj.id).startsWith("demo_") &&
      pj.businessType && pj.area && pj.target && pj.mainProblem && pj.strength,
    );
    if (usable.length > 0) {
      const items = usable.slice(0, 8).map((pj: any) => ({
        label: `「${String(pj.storeName || pj.title || "登録済みの情報").slice(0, 12)}」を使う`,
        data: `c=pin&a=${q.a}&p=${pj.id}`,
      }));
      return [textWithQuick(
        "このアカウントで、どの情報を使いますか？\n" +
        "登録済みの情報をそのまま使えます。別の内容にしたい場合は「新しく登録する」を選んでください。",
        [...items, { label: "新しく登録する", data: `c=newpj&a=${q.a}` }],
      )];
    }
    return startCounseling(lineUserId, Number(q.a));
  }
  if (q.c === "newpj" && q.a) {
    const own: any = await db.getThreadsAccountById(Number(q.a));
    if (!own || own.userId !== user.id) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    // 「新しく登録する」は必ず新しく作る（すでに他のアカウントと共有している情報を上書きしない）
    return startCounseling(lineUserId, Number(q.a), { forceNew: true });
  }
  // はじめの設定の最後で「自動投稿を始めますか？」にお答えいただいたとき。
  if (q.c === "setupauto") {
    const on = q.v === "on";
    // 念のため、自動投稿が使えないプランでONにしない（案内と実態の食い違いを防ぐ）
    const { plan } = await planOf(user.id);
    const maxPerDay = Number(plan?.features?.maxAutoPostsPerDay ?? 0);
    if (on && maxPerDay <= 0) {
      const base = process.env.APP_BASE_URL || "https://threads-studio.com";
      return [textWithQuick(planUpgradeExitText(plan?.name, base), [{ label: "プランを見る", data: "s=plan" }, ...MENU_HINT])];
    }
    await db.updateAutoPostSettings(user.id, { autoPostEnabled: on });
    if (!on) {
      // ★以前は「その場でお試しの投稿を作ることもできます」と書きながら、そのボタンが無かった
      //   （2026-09-18 お客様目線の通し確認で発見）。自動投稿OFFのまま作れるのは固定投稿だけなので、
      //   本当にできることを書き、そのボタンを付ける。
      return [textWithQuick(
        "承知しました。自動投稿は始めずにおきます。\n\n" +
        "始めたくなったら「設定」からいつでもONにできます。\n" +
        "プロフィールに置く固定投稿（集客の入口になる1本）は、自動投稿がOFFのままでも「固定投稿を作る」から作れます。",
        [{ label: "やっぱり始める", data: "c=setupauto&v=on" }, { label: "固定投稿を作る", data: "m=makepin" }, ...MENU_HINT.filter((m) => m.data !== "m=makepin")],
      )];
    }
    let s: any = null;
    try { s = await db.getAutoPostSettings(user.id); } catch { s = null; }
    const want = s?.autoPostFrequency === "three_daily" ? 3 : s?.autoPostFrequency === "twice_daily" ? 2 : 1;
    return [textWithQuick(
      `自動投稿を始めました。明日から1日${Math.min(want, maxPerDay)}回、投稿を作ります。\n` +
      "できあがった投稿は、このトークでお知らせします。\n\n" +
      "止めたくなったら「設定」からいつでもOFFにできます。",
      [{ label: "やっぱり止める", data: "c=setupauto&v=off" }, ...MENU_HINT],
    )];
  }
  if (q.c === "pin" && q.a && q.p) {
    const accounts = await db.getThreadsAccountsByUserId(user.id);
    const acc: any = accounts.find((a: any) => String(a.id) === String(q.a));
    if (!acc) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    const projects = await db.getUserProjects(user.id) || [];
    const pj: any = projects.find((x: any) => String(x.id) === String(q.p));
    if (!pj) return [textWithQuick("その情報が見つかりませんでした。", MENU_HINT)];
    const wasMissing = !acc.defaultProjectId;
    await db.updateThreadsAccount(acc.id, { defaultProjectId: pj.id } as any);
    // ★決まっていなかったアカウントは、その場で今日の分を作る（翌朝まで待たせない・2026-10-06 三上様「早急に改善」）
    let startedToday = false;
    if (wasMissing && await db.hasServiceAccess(user.id).catch(() => false)) {
      startedToday = true;
      void import("./autoPostScheduler").then((m) => m.runAutoPostCatchUpForUser(user.id, "お店の情報を結び付けた")).catch(() => undefined);
    }
    return [textWithQuick(
      `@${acc.threadsUsername} には「${pj.storeName || pj.title}」の内容で投稿します。\n\n` +
      (startedToday ? "今日の分の投稿づくりを始めました。できあがると、いつもどおりこのトークにお届けします。\n\n" : "") +
      "内容を直したいときは「お店の情報」から確認・修正できます。",
      MENU_HINT,
    )];
  }
  if (q.c === "save" || q.c === "edit" || q.c === "pick" || q.c === "oneline") {
    const cur = await db.getLineChatState(lineUserId);
    if (cur?.state !== "counseling" || !cur.payload) {
      return [textWithQuick("入力の途中経過が見つかりませんでした。「はじめの設定」からやり直してください。", MENU_HINT)];
    }
    const cs: CounselingState = JSON.parse(cur.payload);
    if (q.c === "save") return saveCounselingFromChat(user.id, lineUserId, cs);
    if (q.c === "edit") {
      const qs = questionsFor(cs.mode, cs.answers, cs.quick);
      return [{
        type: "text",
        text: `直したい項目の番号（1〜${qs.length}）を送ってください。\n例：「3」と送ると3番目の質問をもう一度お聞きします。`,
      }];
    }
    // ★「一言でいうと」だけを書き直す。ここが投稿全体の軸になる。
    if (q.c === "oneline") {
      const b = buildCounselingBrief(cs.answers as any, cs.oneLine);
      cs.editing = null;
      cs.step = questionsFor(cs.mode, cs.answers, cs.quick).length; // 送信後は確認画面へ戻す
      await db.setLineChatState(lineUserId, "counseling", JSON.stringify({ ...cs, awaitingOneLine: true }));
      return [{
        type: "text",
        text: "「一言でいうと」を書き直します。\n\n" +
          (b.oneLine ? `いまの内容：\n${b.oneLine}\n\n` : "") +
          "お店を一言で言うとどうなるか、そのまま送ってください。\n" +
          "（例：「倉敷で、子連れでも気兼ねなく入れるランチのお店」）\n\n" +
          "変えない場合は「戻る」と送ってください。",
      }];
    }
  }
  if (q.c === "resume") {
    const cs = await unfinishedCounseling(lineUserId);
    if (!cs) {
      return [textWithQuick("再開できる途中経過が見つかりませんでした。「はじめの設定」から始めてください。", MENU_HINT)];
    }
    // 期限を延ばしてから続ける（続けた直後にまた切れないように）
    await db.setLineChatState(lineUserId, "counseling", JSON.stringify(cs));
    await db.touchLineChatState(lineUserId);
    await clearCounselingBackup(lineUserId);
    const pending = cs.pending;
    cs.pending = null;
    await db.setLineChatState(lineUserId, "counseling", JSON.stringify(cs));
    const qs = questionsFor(cs.mode, cs.answers, cs.quick);
    if (cs.step >= qs.length) return reviewCounseling(cs);
    // 預かっていた文章があれば、それを回答として使う（書き直させない）
    if (pending) {
      return [
        { type: "text", text: "続きから再開します。" },
        ...(await advanceCounseling(user.id, lineUserId, cs, pending)),
      ];
    }
    return [{ type: "text", text: "続きから再開します。" }, ...askQuestion(cs)];
  }
  if (q.c === "start" && (q.mode === "store" || q.mode === "personal")) {
    // ★やり直すと、それまでの回答はすべて消える。
    //   消す前に必ずお尋ねする（「fresh=1」＝やり直すと選んでいただいた場合だけ消す）。
    if (!q.fresh) {
      const unfinished = await unfinishedCounseling(lineUserId);
      if (unfinished) return offerCounselingResume(lineUserId, unfinished);
    }
    // ★アカウントが2件以上あるのに、どれの設定か分からないまま進めない（R9）。
    //   ここで進めると下の「既存の1件目」に落ちて、別のお店の情報を黙って上書きする。
    //   古いボタンや、accountId を引き継ぎ損ねた道から来た場合の最後の受け皿。
    if (!q.a) {
      const actives = (await db.getThreadsAccountsByUserId(user.id)).filter((a: any) => a.isActive);
      if (actives.length >= 2) {
        return [textWithQuick(
          "どのアカウントの情報を登録しますか？\nアカウントごとに、別々のお店の情報を登録できます。",
          actives.slice(0, 10).map((a: any) => ({ label: `@${a.threadsUsername}`, data: `c=acct&a=${a.id}` })),
        )];
      }
    }
    await clearCounselingBackup(lineUserId);
    // ★どのお店の情報を書き換えるかを決める。
    //   アカウントが指定されていればそのアカウントに紐づく情報、無ければ既存の1件目。
    //   どちらも無ければ新規に作る（他のアカウントの情報を上書きしない）。
    const accountId = q.a ? Number(q.a) : null;
    let projectId: string | undefined;
    if (accountId && !q.new) {
      const acct = await db.getThreadsAccountById(accountId);
      if (acct && acct.userId === user.id) projectId = (acct as any).defaultProjectId ?? undefined;
    }
    // ★このお店の情報を別のアカウントでも使っていたら、書き直す前に必ずお尋ねする（2026-09-30 三上様指示）。
    //   9/17 佐々木様：2つ目のアカウントに既存の情報を「使う」を選んだあと、そのアカウント用に登録し直したら、
    //   1つ目のアカウントのコンサルの内容まで珠由良族（ゲーム）の内容に上書きされ、2つとも同じ投稿になっていた。
    if (accountId && projectId && !q.sh) {
      const others = (await db.getThreadsAccountsByUserId(user.id))
        .filter((x: any) => x.isActive && x.id !== accountId && (x as any).defaultProjectId === projectId);
      if (others.length > 0) {
        const { sharedProjectQuestion } = await import("@shared/sharedProject");
        const me: any = await db.getThreadsAccountById(accountId);
        const base = `c=start&mode=${q.mode}&a=${accountId}${q.fresh ? "&fresh=1" : ""}`;
        return [textWithQuick(
          sharedProjectQuestion(String(me?.threadsUsername ?? ""), others.map((x: any) => String(x.threadsUsername))),
          [
            { label: "このアカウントだけ変える", data: `${base}&new=1` },
            { label: "両方とも変える", data: `${base}&sh=1` },
            { label: "やめる", data: "m=cancel" },
          ],
        )];
      }
    }
    if (!projectId) {
      const projects = await db.getProjectsByUserId(user.id);
      projectId = accountId
        ? undefined                       // アカウント指定時は新規作成（上書き防止）
        : ((projects?.[0] as any)?.id ?? undefined);
    }
    if (!projectId) projectId = `line_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    // 複数アカウント運用なら、どのアカウントの設定かを毎回の質問に出す
    let accountName: string | null = null;
    if (accountId) {
      const lbl = await accountLabel(user.id, accountId);
      accountName = lbl ? lbl.replace(/ の$/, "") : null;
    }
    // ★連携ずみのアカウントがあれば、アカウント名・プロフィール文から答えを先に読み取っておく。
    //   質問のときに「こう読み取りました」と出し、合っていれば「これでOK」で進める
    //   （2026-09-06 三上様指示：直したいところだけ直して進めるのが理想）。
    // ★すでに登録ずみのお店の情報があれば、前回の答えを先に入れる（もう一度すべて入力させない）。
    let prefill: Record<string, string> = {};
    let prefillSource = "";
    let prefillKind: "saved" | "profile" = "profile";
    try {
      const { buildPrefillFromSavedProject, buildPrefillFromThreadsAccount } = await import("./counselingPrefill");
      // 新規のときは projectId がまだ無いので undefined → プロフィールからの読み取りへ
      const existing = await db.getProjectById(projectId).catch(() => undefined);
      const saved = existing && existing.userId === user.id ? buildPrefillFromSavedProject(existing as any) : {};
      if (Object.keys(saved).length >= 3) {
        prefill = saved;
        prefillSource = "いまの登録内容";
        prefillKind = "saved";
      } else {
        const pf = await buildPrefillFromThreadsAccount(user.id, accountId);
        prefill = pf.answers as Record<string, string>;
        prefillSource = pf.source;
      }
    } catch (e) {
      console.error("[LineChat] 先埋めに失敗（ふつうに質問します）:", e);
    }
    const prefillCount = Object.keys(prefill).length;
    // ★はじめての登録は「まず5問」で終える（2026-09-08 三上様指示）。
    //   前回の登録内容があるやり直し（prefillKind=saved）や、full=1 の指定があれば従来の全20問。
    const quick = q.quick === "1" || (q.full !== "1" && prefillKind !== "saved");

    // ★先にURLだけ貼ってくださった方の分（setup_url にお預かりしている）。
    //   もう一度「URLを貼ってください」とは聞かない（2026-09-21 三上様指示）。
    //   読み取りそのものは receiveWebsiteUrl に任せる＝通常の道と同じ処理になり、
    //   読めなかったときの「正直にお伝えして質問へ戻す」挙動もそのまま使える。
    let heldUrl: string | null = null;
    if (quick) {
      try {
        const held = await db.getLineChatState(lineUserId);
        if (held?.state === "setup_url" && held.payload) {
          const u = JSON.parse(held.payload) as { url?: string };
          if (u?.url) heldUrl = String(u.url);
        }
      } catch { heldUrl = null; }
    }
    const st: CounselingState = {
      mode: q.mode, step: 0, answers: {}, projectId, accountId, accountName, quick,
      ...(prefillCount > 0 ? { prefill, prefillSource, prefillKind } : {}),
      // ★はじめての登録は、まずホームページのURLをお願いする（2026-09-10 三上様指示）。
      //   ページを読めば業種・地域・店名・強み・メニュー・営業時間はほぼ埋まり、残りは「これでOK」で進める。
      ...(quick ? { awaitingUrl: true } : {}),
    };
    await db.setLineChatState(lineUserId, "counseling", JSON.stringify(st));
    const { prefillIntroText } = await import("./counselingPrefill");
    if (quick && heldUrl) {
      // すでにURLをいただいている＝【1／5】は済んでいる。そのまま読み取って2問目へ。
      return [
        { type: "text", text: (accountName ? `${accountName} の設定として、` : "") + (q.mode === "personal" ? "「個人にファンをつける」で進めます。" : "「お店の集客」で進めます。") },
        { type: "text", text: "いただいたURLを読み取ります。残りは4問・2分ほどです。\n終わると、その場で最初の投稿を作ってお届けします。\n\n途中でやめたいときは「やめる」と送ってください。" },
        ...(await receiveWebsiteUrl(lineUserId, st, heldUrl)),
      ];
    }
    if (quick) {
      return [
        { type: "text", text: (accountName ? `${accountName} の設定として、` : "") + (q.mode === "personal" ? "「個人にファンをつける」で進めます。" : "「お店の集客」で進めます。") },
        { type: "text", text: "最初は5つだけです（URL1つと質問4つ・2分ほど）。終わると、その場で最初の投稿を作ってお届けします。\n残りの質問は、投稿が動き始めてから1日1問ずつお聞きします。\n\n途中でやめたいときは「やめる」と送ってください。" },
        textWithQuick(
          "【1／5】\nお店のホームページのURLを貼ってください。\n（ホットペッパー・Instagram・Googleマップのページでも大丈夫です）\n\nページを読んで、業種・場所・店名・強み・メニューなどを先に入れておきます。合っているものは「これでOK」を押すだけで進めます。\n\nホームページが無い場合は下の「URLは無い」を押してください。",
          [{ label: "URLは無い", data: "c=nourl" }],
        ),
      ];
    }
    return [
      { type: "text", text: (accountName ? `${accountName} の設定として、` : "") + (q.mode === "personal" ? "「個人にファンをつける」で進めます。" : "「お店の集客」で進めます。") },
      ...(quick ? [{ type: "text", text: "まず5問だけお聞きします（2分ほど）。答え終わると、その場で最初の投稿を作ってお届けします。\n残りの質問は、投稿が動き始めてから1日1問ずつお聞きします（答えるほど、投稿がお店らしくなります）。" }] : []),
      ...(prefillCount > 0 ? [{ type: "text", text: prefillIntroText(prefillSource, prefillCount, prefillKind) }] : []),
      ...askQuestion(st),
    ];
  }
  // 「URLは無い」→ そのまま質問へ
  if (q.c === "nourl") {
    const cur = await db.getLineChatState(lineUserId);
    if (cur?.state !== "counseling" || !cur.payload) return [textWithQuick("設定が始まっていません。「はじめの設定」から始めてください。", [{ label: "はじめの設定", data: "m=setup" }, ...MENU_HINT])];
    const cs: CounselingState = JSON.parse(cur.payload);
    cs.awaitingUrl = false;
    await db.setLineChatState(lineUserId, "counseling", JSON.stringify(cs));
    return [{ type: "text", text: "分かりました。質問でお聞きします。" }, ...askQuestion(cs)];
  }
  if (q.m === "menu") return [textWithQuick("どれをご覧になりますか？", MENU_HINT)];
  if (q.m === "cancel") {
    await db.clearLineChatState(lineUserId);
    // ★控えも消す。残したままだと、次に文章を送るたびに
    //   「設定が途中です」とお尋ねし続けてしまう。
    await clearCounselingBackup(lineUserId);
    return [textWithQuick("中断しました。", MENU_HINT)];
  }
  if (q.m === "link" || q.m === "signup") {
    // ★連携より前から友だち追加していた方は、未連携むけメニューのまま残ってしまう。
    //   ここを押した＝そのメニューが出ている証拠なので、通常メニューに直す。
    try {
      const { switchToMainRichMenu } = await import("./lineNotify");
      await switchToMainRichMenu(lineUserId);
    } catch { /* 切替に失敗しても案内は返す */ }
    return [textWithQuick(
      "このLINEはすでに連携できています。\n下のメニューを、いつものメニュー（投稿の確認・設定など）に切り替えました。\n\n" +
      "※ 切り替わって見えないときは、トークをいったん閉じて開き直してください。",
      MENU_HINT,
    )];
  }
  // ── 案を確認しやすい時間（2026-09-24 三上様指示・shared/reviewTime.ts）──
  if (q.m === "reviewtime") {
    const { REVIEW_HOUR_OPTIONS, REVIEW_HOUR_QUESTION } = await import("@shared/reviewTime");
    return [textWithQuick(REVIEW_HOUR_QUESTION, [
      ...REVIEW_HOUR_OPTIONS.map((o) => ({ label: o.label, data: `rt=${o.hour}` })),
      { label: "決まっていない", data: "rt=none" },
    ])];
  }
  if (q.rt) {
    const { normalizeReviewHour, reviewHourReply } = await import("@shared/reviewTime");
    const h = q.rt === "none" ? null : normalizeReviewHour(q.rt);
    if (q.rt !== "none" && h === null) return [textWithQuick("うまく受け取れませんでした。もう一度お選びください。", MENU_HINT)];
    await db.setUserReviewHour(Number(user.id), h);
    return [textWithQuick(reviewHourReply(h), MENU_HINT)];
  }

  if (q.m === "settings" || q.s === "common") {
    const s = { ...((await db.getAutoPostSettings(user.id)) || {}), reviewHour: (user as any).reviewHour ?? null };
    const { plan } = await planOf(user.id);
    const maxPerDay = plan?.features.maxAutoPostsPerDay ?? 0;
    const notify = await db.isNextActionNotifyEnabled(user.id);
    // ★複数アカウント運用：まずアカウントごとの状態を一覧し、変える対象を選んでもらう。
    //   （共通設定だけ変えると、片方だけ止めたい・片方だけ確認ありにしたい、ができない）
    const accts = (await db.getThreadsAccountsByUserId(user.id)).filter((a: any) => a.isActive !== false);
    if (q.m === "settings" && accts.length >= 2 && maxPerDay > 0) {
      const { effectiveAccountSettings, FREQ_LABEL, LENGTH_LABEL } = await import("../shared/accountSettings");
      const lines = accts.map((a: any) => {
        const e = effectiveAccountSettings(s as any, a);
        const mark = Object.values(e.overridden).some(Boolean) ? "（個別設定あり）" : "（共通設定）";
        return `・@${a.threadsUsername}${mark}\n　自動投稿：${e.autoPostEnabled ? `ON・${FREQ_LABEL[e.autoPostFrequency]}` : "OFF"}／公開前の確認：${e.autoPostRequireApproval ? "する" : "しない"}／長さ：${LENGTH_LABEL[e.postLength]}`;
      });
      return [textWithQuick(
        (plan?.name ? `ご契約：${plan.name}\n\n` : "") +
        "いまの設定です（アカウントごと）。\n" + lines.join("\n") + "\n\n" +
        "変えたいアカウントを選んでください。全部まとめて変えるときは「共通の設定」を押してください。",
        [
          ...accts.slice(0, 6).map((a: any) => ({ label: `@${String(a.threadsUsername).slice(0, 14)} の設定`, data: `s=acct&a=${a.id}` })),
          { label: "共通の設定", data: "s=common" },
          ...(((s as any).autoPostRequireApproval || accts.some((a: any) => a.autoPostRequireApproval)) ? [{ label: "案を見る時間を選ぶ", data: "m=reviewtime" }] : []),
          { label: "NGワードを見る・足す", data: "s=ng" },
        ],
      )];
    }
    const metaAiPaused = accts.some((a: any) => !!a.metaAiCallPausedAt);
    return [textWithQuick(
      settingsSummary(s as any, { maxPerDay, planName: plan?.name, nextActionNotify: notify, metaAiPaused }),
      settingsQuick(s as any, maxPerDay, notify, metaAiPaused),
    )];
  }
  // ── アカウント別の設定画面 ──
  if (q.s === "acct" && q.a) {
    const acct: any = await db.getThreadsAccountById(Number(q.a));
    if (!acct || acct.userId !== user.id) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    const s = (await db.getAutoPostSettings(user.id)) || {};
    const { effectiveAccountSettings, FREQ_LABEL, LENGTH_LABEL } = await import("../shared/accountSettings");
    const e = effectiveAccountSettings(s as any, acct);
    const src = (k: keyof typeof e.overridden) => (e.overridden[k] ? "個別" : "共通");
    const a = `&a=${acct.id}`;
    return [textWithQuick(
      `@${acct.threadsUsername} の設定です。\n` +
      `・自動投稿：${e.autoPostEnabled ? "ON" : "OFF"}（${src("autoPostEnabled")}）\n` +
      `・公開前の確認：${e.autoPostRequireApproval ? "する" : "しない"}（${src("autoPostRequireApproval")}）\n` +
      `・投稿の長さ：${LENGTH_LABEL[e.postLength]}（${src("postLength")}）\n` +
      `・1日の回数：${FREQ_LABEL[e.autoPostFrequency]}（${src("autoPostFrequency")}）\n\n` +
      "変えたいものを選んでください。このアカウントだけに効きます。",
      [
        { label: e.autoPostEnabled ? "自動投稿を止める" : "自動投稿を始める", data: `s=auto&v=${e.autoPostEnabled ? "off" : "on"}${a}` },
        // ★1日の回数（2026-11-11 ご質問 #73：ここに回数のボタンが無く、担当者へのご依頼になっていた）
        { label: "1日の回数を変える", data: `s=freq${a}` },
        { label: e.autoPostRequireApproval ? "確認なしにする" : "公開前に確認する", data: `s=appr&v=${e.autoPostRequireApproval ? "off" : "on"}${a}` },
        { label: "短め にする", data: `s=len&v=short${a}` },
        { label: "長め にする", data: `s=len&v=long${a}` },
        { label: "共通設定に戻す", data: `s=inherit${a}` },
        { label: "設定に戻る", data: "m=settings" },
      ],
    )];
  }
  if (q.s === "inherit" && q.a) {
    const acct: any = await db.getThreadsAccountById(Number(q.a));
    if (!acct || acct.userId !== user.id) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    await db.updateThreadsAccount(acct.id, { autoPostEnabled: null, autoPostRequireApproval: null, autoPostFrequency: null, postLength: null } as any);
    return [textWithQuick(`@${acct.threadsUsername} の個別設定を外し、共通設定に戻しました。`, [{ label: "設定に戻る", data: "m=settings" }, ...MENU_HINT])];
  }
  if (q.s === "plan") {
    const base = process.env.APP_BASE_URL || "https://threads-studio.com";
    // ★ここは以前、料金ページのURLを返すだけだった。
    //   ヘルプの「次回の請求日と金額を知りたい」は『いまのご契約内容をお送りします』と
    //   案内しているのに、実際には誰にでも同じリンクが届くだけで、
    //   ご自分の金額も次回の請求日も分からなかった。
    //   （2026-09-06「来月の私の請求額を教えてください」にお答えできず担当者へ回っていた）
    return [textWithQuick(`${contractSummary(await contractOf(user.id))}\n\nプランのご変更はこちらから行えます。\n${base}/pricing?openExternalBrowser=1`, MENU_HINT)];
  }
  // ── 毎日5分の「交流」の案内（2026-10-20・server/engagementCoachJob.ts） ──
  if (q.ec) {
    const { handleCoachPostback } = await import("./engagementCoachJob");
    return [textWithQuick(await handleCoachPostback(user.id, String(q.ec)), MENU_HINT)];
  }
  // ── 「次にやること」の案内のON/OFF ──
  if (q.n === "off") {
    await db.setNextActionNotifyEnabled(user.id, false);
    return [textWithQuick(
      "承知しました。次にやることのご案内は、今後お送りしません。\n" +
      "また受け取りたくなったら、「設定」からいつでも戻せます。",
      MENU_HINT,
    )];
  }
  if (q.n === "pinned") {
    // ★複数アカウント運用では「どのアカウントでピン留めしたか」を記録する。
    //   片方だけ済ませてもう片方が抜ける、を検知するため。
    const accts = (await db.getThreadsAccountsByUserId(user.id)).filter((a: any) => a.isActive !== false);
    if (!q.a && accts.length >= 2) {
      return [textWithQuick(
        "どのアカウントでピン留めしましたか？",
        accts.slice(0, 10).map((a: any) => ({ label: `@${a.threadsUsername}`, data: `n=pinned&a=${a.id}` })),
      )];
    }
    const target: any = q.a ? accts.find((a: any) => String(a.id) === String(q.a)) : accts[0];
    if (target) await db.confirmPinnedPostForAccount(Number(target.id));
    if (accts.length <= 1 || !q.a) await db.confirmPinnedPost(user.id);
    const who = target && accts.length >= 2 ? `@${target.threadsUsername} の` : "";
    return [textWithQuick(
      `ありがとうございます。${who}ピン留めを記録しました。\n` +
      "プロフィールを見に来た方が、最初にこの投稿を読む形になります。",
      MENU_HINT,
    )];
  }
  if (q.n === "pinhow") {
    const { pinGuideText } = await import("@shared/pinGuide");
    const a = q.a ? `&a=${q.a}` : "";
    return [...pinGuideImages(), textWithQuick(
      "上の画像が、ピン留めの手順です（約1分）。\n\n" +
      pinGuideText() + "\n\n終わったら、下の「ピン留めしました」を押してください。",
      [{ label: "ピン留めしました", data: `n=pinned${a}` }, ...MENU_HINT],
    )];
  }
  if (q.n === "on") {
    await db.setNextActionNotifyEnabled(user.id, true);
    return [textWithQuick(
      "次にやることのご案内を、またお送りします。",
      MENU_HINT,
    )];
  }

  if (q.m === "unlink") {
    await db.unlinkLineByLineUserId(lineUserId);
    const { resetToDefaultRichMenu, LINE_TEXTS } = await import("./lineNotify");
    await resetToDefaultRichMenu(lineUserId);
    return [{ type: "text", text: LINE_TEXTS.unlinked }];
  }
  // ── 写真の行き先：どのアカウントの投稿に使うか（2026-12-25・server/mediaItems.ts）──
  if (q.m === "mediaacc") {
    const { assignUnassignedMedia } = await import("./mediaItems");
    return [{ type: "text", text: await assignUnassignedMedia(user.id, Number(q.a)) }];
  }
  // ── 固定投稿：作る → 内容を見る → 公開する まで、トークの中で終わらせる ──
  if (q.m === "makepin") {
    // ★複数アカウント運用では、先にどのアカウント用かを選んでもらう。
    //   固定投稿はアカウント（＝お店）ごとに必要で、黙って1つ目に作ると
    //   別のお店のプロフィールに違う店の入口が固定される事故になる。
    //   （「はじめの設定」の c=acct と同じ考え方）
    if (!q.a) {
      const accounts = (await db.getThreadsAccountsByUserId(user.id)).filter((a: any) => a.isActive !== false);
      if (accounts.length >= 2) {
        return [textWithQuick(
          "どのアカウントの固定投稿を作りますか？\nアカウントごとに、紐づいたお店の情報で作ります。",
          accounts.slice(0, 10).map((a: any) => ({ label: `@${a.threadsUsername}`, data: `m=makepin&a=${a.id}` })),
        )];
      }
    }
    // ★このアカウントの固定投稿がもう公開されていたら、作る前にそう伝える（2026-09-26 川邊様 acc34：
    //   朝に公開した固定投稿のピン留めが済まないうちに、昼にもう一度作って公開し、同じ趣旨の固定投稿が2件出た）。
    //   作り直したい方のために「もう一度作る」は残す。承認ずみで公開待ちのものがあるときは、それでも作らない。
    {
      try {
        const accts = (await db.getThreadsAccountsByUserId(user.id)).filter((a: any) => a.isActive !== false);
        const target: any = q.a ? accts.find((a: any) => String(a.id) === String(q.a)) : accts[0];
        const queuedAt = target ? await db.getQueuedPinnedPostAt(user.id, Number(target.id)).catch(() => null) : null;
        if (target && queuedAt) {
          const hhmm = new Date(queuedAt.getTime() + 9 * 3600 * 1000).toISOString().slice(11, 16);
          const who = accts.length >= 2 ? `@${target.threadsUsername} の` : "";
          return [textWithQuick(
            `${who}固定投稿は、承認済みで ${hhmm} ごろに公開される予定です。\n` +
            "新しく作る必要はありません。いま作ると、固定投稿が2件公開されます。\n" +
            "公開されたら、プロフィールへのピン留めをお願いします。",
            [
              { label: "ピン留めの方法", data: `n=pinhow&a=${target.id}` },
              { label: "やめる", data: "m=menu" },
            ],
          )];
        }
        if (!q.again && target && (await db.getAccountPinnedProgress(user.id, Number(target.id))).posted) {
          const confirmed = await db.isPinnedPostConfirmedForAccount(Number(target.id)).catch(() => false);
          const who = accts.length >= 2 ? `@${target.threadsUsername} の` : "";
          return [textWithQuick(
            `${who}固定投稿は、もうThreadsに公開されています。\n` +
            (confirmed
              ? "ピン留めも記録済みです。新しく作り直すと、Threadsに固定投稿がもう1件公開されます。"
              : "あとはプロフィールへのピン留めだけです。新しく作る必要はありません。\n" +
                "作り直すと、Threadsに固定投稿がもう1件公開されます。"),
            [
              ...(confirmed ? [] : [{ label: "ピン留めの方法", data: `n=pinhow&a=${target.id}` }]),
              { label: "もう一度作る", data: `m=makepin&a=${target.id}&again=1` },
              { label: "やめる", data: "m=menu" },
            ],
          )];
        }
      } catch (e) { console.warn(`[LINE] 固定投稿の公開済み確認に失敗 user=${user.id}: ${(e as Error)?.message}`); }
    }
    // ★ご案内先のURLが未登録なら、先に登録を勧める（コメント欄のリンクが集客の入口のため）。
    //   URLなしでも作れるが、コメント欄のリンクが付かず効果が大きく落ちる。
    if (!q.nourl) {
      const pjsForUrl = ((await db.getUserProjects(user.id)) || []).filter((pj: any) => !String(pj.id).startsWith("demo_"));
      const { parseProjectLinks } = await import("../shared/projectLinks");
      // ★公式LINEに限らず、案内先のURLが1つでもあればよい（予約ページ・HPなど）
      const hasLine = pjsForUrl.some((pj: any) => parseProjectLinks(pj.links || null).some((l) => !!l.url));
      if (!hasLine && pjsForUrl.length > 0) {
        return [textWithQuick(
          "固定投稿を作る前に、お客様のご案内先URLの登録をおすすめします。\n" +
          "公式LINE・Web予約・ホームページなど、いちばん来てほしい場所を1つで大丈夫です。\n" +
          "固定投稿のコメント欄にこのURLが付き、集客の入口になります。",
          [
            { label: "URLを登録する", data: "c=seturl" },
            { label: "URLなしで作る", data: `m=makepin&nourl=1${q.a ? `&a=${q.a}` : ""}` },
            { label: "やめる", data: "m=menu" },
          ],
        )];
      }
    }
    const { createPinnedDraft } = await import("./pinnedPostFlow");
    const res = await createPinnedDraft(user.id, q.a ? Number(q.a) : null);
    if ("error" in res) {
      // ★足りないのが「お客さん像」「強み」だけなら、その2問へ直接ご案内する
      //   （「はじめの設定をやり直す」ではない。2026-09-14 夜間整備）
      const more = (res as any).needMoreField && (res as any).projectId
        ? [{ label: `あと${(res as any).needMoreCount === 1 ? 1 : 2}問だけ答える`, data: `c=more&p=${(res as any).projectId}&f=${(res as any).needMoreField}` }]
        : [];
      return [textWithQuick(res.error, [...more, ...MENU_HINT])];
    }
    return [
      { type: "text", text: `固定投稿の案ができました（@${res.accountUsername} 用）。内容をご確認ください。` },
      { type: "text", text: res.content },
      textWithQuick(
        "この内容でよろしければ「これで投稿する」を押してください。\n" +
        "押すとThreadsに公開されます。公開のあと、プロフィールへのピン留めが必要です。\n" +
        "ご自身で直したいときは「一部修正」を押してください。",
        [
          { label: "これで投稿する", data: `a=ok&i=${res.postId}` },
          { label: "一部修正", data: `a=selfedit&i=${res.postId}` },
          { label: "作り直す", data: `m=makepin&a=${res.accountId}` },
          { label: "やめる", data: "m=menu" },
        ],
      ),
    ];
  }
  if (q.m === "addstaff") return issueStaffLinkCode(user.id);
  if (q.m === "sendq" && q.q) {
    await db.clearLineChatState(lineUserId);
    const rec = await db.getSupportQuestionById(Number(q.q));
    const asked = String(rec?.question || "").trim();
    if (!asked) return [textWithQuick("ご質問を読み取れませんでした。お手数ですが、そのままメッセージでお送りください。", MENU_HINT)];
    return forwardToStaff(user.id, lineUserId, asked, Number(q.q));
  }
  if (q.m === "staff") {
    return startStaffHandoff(lineUserId, q.q ? Number(q.q) : undefined);
  }
  // ── 投稿が1件消えていたときのお伺い（2026-09-19 三上様ご判断）──
  //   ご本人が消したのか Meta が消したのかは、こちらからは分からない。
  //   「自分で消した」なら何もしない。「消していない」ならその場で7日間の冷却に入る。
  if ((q.sd === "mine" || q.sd === "notmine") && q.a) {
    const acct: any = await db.getThreadsAccountById(Number(q.a));
    if (!acct || acct.userId !== user.id) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    const { COOLDOWN_DAYS, jstDateString } = await import("../shared/accountRamp");
    const { singleDeleteByOwnerNotice, singleDeleteConfirmedNotice } = await import("../shared/dailyCap");
    if (q.sd === "mine") {
      // ★お伺いのときに入れた仮の冷却だけ外す（2026-10-16）。ほかの理由の冷却（期限が違う）はそのまま残す
      const { dateColToJst } = await import("../shared/accountRamp");
      const askedAt = acct.singleDeleteAskedAt ? new Date(acct.singleDeleteAskedAt).getTime() : 0;
      const setByAsk = askedAt > 0 && dateColToJst(acct.cooldownUntil) === jstDateString(COOLDOWN_DAYS, askedAt);
      await db.updateThreadsAccount(Number(q.a), { singleDeleteAskedAt: null, singleDeletePostId: null, ...(setByAsk ? { cooldownUntil: null } : {}) } as any);
      return [textWithQuick(singleDeleteByOwnerNotice(String(acct.threadsUsername)), MENU_HINT)];
    }
    // ★「消していません」でも本数は変えない（2026-11-20 三上様「投稿数を勝手に減らす仕組みをやめて」）。
    //   以前のお伺いで入っていた仮の冷却は、こちらのお答えでも外す。運営にだけ知らせ、抑えるかどうかは人が決める。
    {
      const { dateColToJst } = await import("../shared/accountRamp");
      const askedAt = acct.singleDeleteAskedAt ? new Date(acct.singleDeleteAskedAt).getTime() : 0;
      const setByAsk = askedAt > 0 && dateColToJst(acct.cooldownUntil) === jstDateString(COOLDOWN_DAYS, askedAt);
      await db.updateThreadsAccount(Number(q.a), { singleDeleteAskedAt: null, singleDeletePostId: null, ...(setByAsk ? { cooldownUntil: null } : {}) } as any);
      const { notifyOwner } = await import("./_core/notification");
      await notifyOwner({ title: "「自分では消していない」とのお答え（本数は変えていません）", content: `@${acct.threadsUsername}（user ${acct.userId}）Threads 側で消された可能性があります。本数は変えていません。続くようなら、抑えるかどうかを手で判断してください。` });
      return [textWithQuick(singleDeleteConfirmedNotice(String(acct.threadsUsername)), MENU_HINT)];
    }
  }
  // ── コメント返信の1タップ（2026-09-07）──
  // ★「返信しない」。これが無かったため、返さないと決めた方が文章で状況を書いて送るしかなく、
  //   自動応答も答えられず担当者送りになっていた（2026-09-17 ご質問 #37 梅原様）。
  if (q.cr === "ignore") {
    return [textWithQuick(
      "承知しました。このコメントには返信しません。\n" +
      "勧誘や出会い系のコメントは、返信せずそのままにしていただくのがいちばん安全です" +
      "（返信すると相手への反応になり、アカウントが止められやすくなります）。\n" +
      "Threadsアプリの投稿からコメントを削除したり、相手を報告・ブロックすることもできます。\n" +
      "返信しなかったことで、投稿の届き方が悪くなることはありません。",
      MENU_HINT,
    )];
  }
  if (q.cr === "send" && q.a && q.c) {
    const acct: any = await db.getThreadsAccountById(Number(q.a));
    if (!acct || acct.userId !== user.id) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    if (acct.hasReplyScope === false || acct.hasReplyScope === 0) return [textWithQuick("このアカウントは返信の送信権限がまだありません。「Threadsアプリで返信する」からお願いします。", MENU_HINT)];
    const { draftCommentReply, sendReplyViaApi } = await import("./commentReply");
    const { looksLikeSpamComment } = await import("../shared/commentSpam");
    const cm: any = await (await fetch(`https://graph.threads.net/v1.0/${encodeURIComponent(String(q.c))}?fields=id,text,username,shortcode&access_token=${acct.accessToken}`)).json();
    if (!cm?.id) return [textWithQuick("そのコメントが見つかりませんでした（削除された可能性があります）。", MENU_HINT)];
    // ★勧誘・出会い系には、こちらから返信を送らない（カードが古くても押せてしまうため、ここでも見る）
    if (looksLikeSpamComment(String(cm.text || ""), cm.username ?? null)) {
      return [textWithQuick(
        "このコメントは勧誘・出会い系のようでしたので、返信は送っていません。\n" +
        "返信すると相手への反応になり、アカウントが止められやすくなります。そのままにしておくのがいちばん安全です。",
        MENU_HINT,
      )];
    }
    // ★カードに出した文案だけを送る。ここで作り直すと、押した文とは別の文が飛ぶ
    //   （2026-09-19 三上様ご指摘。以前はここで draftCommentReply を呼び直していた）。
    const draft = await db.getCommentReplyDraft(Number(acct.id), String(cm.id));
    if (!draft) {
      // 保存が見つからない（ずいぶん前のカード等）。黙って別の文を送らず、作り直してお見せする。
      const { buildCommentReplyCards } = await import("./commentReply");
      const { parentTextOfComment } = await import("./commentReply");
      const fresh = await draftCommentReply({ commentText: String(cm.text || ""), commenter: cm.username ?? null, parentText: await parentTextOfComment(String(cm.id), acct.accessToken), storeName: (user as any).storeName ?? null });
      const cards = await buildCommentReplyCards([{ accountId: Number(acct.id), accountUsername: String(acct.threadsUsername), hasReplyScope: true, commentId: String(cm.id), shortcode: cm.shortcode ?? null, commenter: cm.username ?? null, commentText: String(cm.text || ""), draft: fresh, spam: false }]);
      return [textWithQuick("このカードの文案が残っていなかったため、まだ返信していません。下の文をご確認のうえ、もう一度「この文で送る」を押してください。", MENU_HINT), ...(cards as any[])];
    }
    const r = await sendReplyViaApi(acct.accessToken, String(cm.id), draft);
    if (r.error) return [textWithQuick(`返信を送れませんでした（${r.error.slice(0, 80)}）。「Threadsアプリで返信する」からお願いします。`, MENU_HINT)];
    return [textWithQuick(`返信しました。\n\n${draft}`, MENU_HINT)];
  }
  if (q.cr === "self" && q.a && q.c) {
    const acct: any = await db.getThreadsAccountById(Number(q.a));
    if (!acct || acct.userId !== user.id) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    const draft = await db.getCommentReplyDraft(Number(acct.id), String(q.c));
    if (!draft) return [textWithQuick("このカードの文案が残っていませんでした。「文案を作り直す」を押してから、もう一度お試しください。", MENU_HINT)];
    await db.setLineChatState(lineUserId, "comment_self_edit", JSON.stringify({ a: Number(acct.id), c: String(q.c) }));
    return [
      { type: "text", text: "下の文案を長押し→「コピー」して、直したい箇所を変えて、そのまま送り返してください。直した文でカードをお送りしますので、「この文で送る」を押すまで返信はされません。" },
      { type: "text", text: draft },
      textWithQuick("やめる場合は「やめる」と送ってください。", [{ label: "やめる", data: "m=cancel" }]),
    ];
  }
  if (q.cr === "redo" && q.a && q.c) {
    const acct: any = await db.getThreadsAccountById(Number(q.a));
    if (!acct || acct.userId !== user.id) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    const { draftCommentReply, buildCommentReplyCards } = await import("./commentReply");
    const { looksLikeSpamComment } = await import("../shared/commentSpam");
    const cm: any = await (await fetch(`https://graph.threads.net/v1.0/${encodeURIComponent(String(q.c))}?fields=id,text,username,shortcode&access_token=${acct.accessToken}`)).json();
    if (!cm?.id) return [textWithQuick("そのコメントが見つかりませんでした。", MENU_HINT)];
    const spam = looksLikeSpamComment(String(cm.text || ""), cm.username ?? null);
    const { parentTextOfComment } = await import("./commentReply");
    const draft = spam ? "" : await draftCommentReply({ commentText: String(cm.text || ""), commenter: cm.username ?? null, parentText: await parentTextOfComment(String(cm.id), acct.accessToken), storeName: (user as any).storeName ?? null });
    return (await buildCommentReplyCards([{ accountId: Number(acct.id), accountUsername: String(acct.threadsUsername), hasReplyScope: !(acct.hasReplyScope === false || acct.hasReplyScope === 0), commentId: String(cm.id), shortcode: cm.shortcode ?? null, commenter: cm.username ?? null, commentText: String(cm.text || ""), draft, spam }])) as any[];
  }
  if (q.m === "comments") {
    return [textWithQuick(
      "新しいコメントが届いたときは、このトークに「返信の文案つきカード」をお送りします。\n" +
      "「Threadsアプリで返信する」を押すと文章が入った返信画面が開くので、「投稿」を押すだけです（返信の送信権限があるアカウントは「この文で送る」で即返信）。\n" +
      "返信が早いほど、投稿は多くの人に表示されます。フォローやいいねの連打は逆効果なので行いません。\n" +
      "勧誘・出会い系のコメントには文案をお作りしません。カードの「返信しない」を押していただければ、それで終わりです（返さないことで不利になることはありません）。\n\n" +
      "「この文で送る」で直接返信するには、返信の送信権限が要ります（Meta社の審査は承認済みです）。カードに「この文で送る」が出ていない場合は、アプリの「Threads連携」で「接続をやり直す」を押し、許可の画面で「許可」を押してください。接続をやり直しても、これまでの投稿や設定はそのまま残ります（パソコンからが確実です）。",
      MENU_HINT,
    )];
  }

  // ── 投稿の操作 ──
  if (q.a === "ok" && q.i) {
    const post = await ownedPost(user.id, Number(q.i));
    if (!post) return [{ type: "text", text: "その投稿が見つかりませんでした。" }];
    if (post.status !== "awaiting_approval") return [textWithQuick("この投稿はすでに確認が終わっています。", MENU_HINT)];
    const now = new Date();
    // ★時刻を過ぎてからの承認：7〜21時はすぐ、夜は翌朝10時台に（深夜に公開しない。2026-09-11）
    const { lateApprovalTime } = await import("../shared/publishTiming");
    const late = post.scheduledAt && new Date(post.scheduledAt) > now ? null : lateApprovalTime(now.getTime());
    // ★承認の記録（2026-09-13 R7）：いつ・どの経路で公開に進んだかを残す
    await db.updateScheduledPost(Number(q.i), { status: "pending", approvedAt: now, approvedVia: "line_one", ...(late ? { scheduledAt: late.at } : {}) } as any);
    // ★3案からお選びいただいた場合、残りの案を即その場で取り下げる（2026-09-22）。
    //   これをしないと、選ばれなかった案も予定時刻に公開され、1日3件になる。
    let choiceCanceled = 0;
    const choiceGroupId = (post as any).choiceGroupId as string | null | undefined;
    if (choiceGroupId) {
      try {
        choiceCanceled = await db.cancelChoiceSiblings(choiceGroupId, Number(q.i));
        console.log(`[LineChat] 3案：#${q.i} を選択 → 残り${choiceCanceled}件を見送り（group=${choiceGroupId}）`);
      } catch (e) { console.error("[LineChat] 3案の残りを取り下げられませんでした:", e); }
    }
    const when = late ? late.label : `${fmtJst(post.scheduledAt)} に`;
    // ★2026-09-10 三上様指示で「承認したらそのまま公開」に変えてある（scheduledPostExecutor）。
    //   adminReviewRequired は管理画面で運営が参考に読むための印で、公開は止めない。
    //   ここで「確認が終わり次第、公開します」と伝えると、実際はもう公開予定なのに
    //   お客様は止まっていると受け取ってしまうため、案内を実際の動きに合わせる。
    const done = choiceGroupId
      ? `この案にしました。${when}公開されます。`
        + (choiceCanceled > 0 ? `\n選ばれなかった${choiceCanceled}件は公開しません。` : "")
      : `承認しました。${when}公開されます。`;
    // ★押し間違いに備えて取り消しを用意する（まだ公開前なら戻せる）。
    //   あわせて「先生らしいか」を1タップで聞く（◯✕は翌日以降の切り口と文の好みに効く。
    //   アプリにはあったがLINEに無く、押されていなかった。2026-09-08）
    const undo = [
      { label: "◯ 自分らしい", data: `a=rate&i=${q.i}&v=good` },
      { label: "✕ 違う", data: `a=rate&i=${q.i}&v=bad` },
      { label: "取り消す", data: `a=undo&i=${q.i}` },
      ...MENU_HINT,
    ];
    if (q.o) {
      const next = await replyOneWaiting(user.id, done + "\n（間違えた場合は「取り消す」を押してください）");
      return next;
    }
    // ★固定投稿を公開したときは、そのままピン留めまで案内する。
    //   公開しただけではプロフィールの入口にならないため、ここで切らさない。
    //   （まだ一度もピン留めの確認をしていない方にだけお伝えする）
    // ★固定投稿のときだけ案内する（通常投稿の承認で毎回ピン留めの話をしない）。
    //   複数アカウント運用では、その投稿のアカウントで未確認なら案内し、ボタンにアカウントを添える。
    let needPinGuide = false;
    const pinAcct = (post as any).threadsAccountId ? Number((post as any).threadsAccountId) : null;
    if ((post as any).angle === "pinned") {
      try {
        needPinGuide = pinAcct
          ? !(await db.isPinnedPostConfirmedForAccount(pinAcct))
          : !(await db.isPinnedPostConfirmed(user.id));
      } catch { needPinGuide = false; }
    }
    if (needPinGuide) {
      const { pinGuideText } = await import("@shared/pinGuide");
      const acctLabel = pinAcct ? await accountLabel(user.id, pinAcct) : "";
      return [
        textWithQuick(done + "\n\n間違えて押した場合は「取り消す」で元に戻せます。", undo),
        // ★ピン留めをお願いする最初の場面なので、手順書の画像を文の前に付ける（2026-12-04）
        ...pinGuideImages(),
        textWithQuick(
          // ★acctLabel は「@name の」という形なので、必ず後ろに名詞を置く。
          //   「@name の公開されたら」という壊れた日本語になっていた。
          `${acctLabel}固定投稿が公開されたら、最後にひとつだけお願いします。\n\n` +
          // ここは公開の手続きが済んだ直後なので、公開の手順は出さない
          pinGuideText({ withPublishSteps: false }) +
          "\n\n終わったら、下の「ピン留めしました」を押してください。",
          [{ label: "ピン留めしました", data: `n=pinned${pinAcct ? `&a=${pinAcct}` : ""}` }],
        ),
      ];
    }
    return [textWithQuick(done + "\n\n間違えて押した場合は「取り消す」で元に戻せます。", undo)];
  }
  // ★すべて承認（確認待ちを一度に公開予約へ）。1件ずつ押す手間をなくす。
  if (q.a === "okall") {
    const all = await db.getScheduledPostsByUserId(user.id);
    const waiting = all
      .filter((p: any) => p.status === "awaiting_approval")
      // ★3案（同じ枠の選択肢）は「すべて承認」の対象にしない（2026-09-22）。
      //   まとめて承認すると3件とも公開される。カードから1案だけ選んでいただく。
      //   3案ではそもそもこのボタンを出していないが、古いトークからも押せるためここでも守る。
      .filter((p: any) => !p.choiceGroupId)
      .sort((a: any, b: any) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
    if (waiting.length === 0) {
      const hasChoices = all.some((p: any) => p.status === "awaiting_approval" && p.choiceGroupId);
      if (hasChoices) {
        return [textWithQuick(
          "いまお待ちしているのは、3案からお選びいただく投稿です。\n" +
          "まとめての承認はできませんので、カードの「この案にする」でお選びください。",
          [{ label: "投稿を見る", data: "m=posts" }, ...MENU_HINT],
        )];
      }
      return [textWithQuick("確認をお待ちしている投稿はありません。", MENU_HINT)];
    }
    const now = new Date();
    const approvedIds: number[] = [];
    let hasPinned = false;
    const pinnedAccts = new Set<number>();
    for (const p of waiting as any[]) {
      const past = !p.scheduledAt || new Date(p.scheduledAt) <= now;
      await db.updateScheduledPost(Number(p.id), { status: "pending", approvedAt: now, approvedVia: "line_all", ...(past ? { scheduledAt: now } : {}) } as any);
      approvedIds.push(Number(p.id));
      if (p.angle === "pinned") { hasPinned = true; if (p.threadsAccountId) pinnedAccts.add(Number(p.threadsAccountId)); }
    }
    const times = (waiting as any[])
      .map((p) => (!p.scheduledAt || new Date(p.scheduledAt) <= now ? "まもなく" : fmtJst(p.scheduledAt)))
      .join(" / ");
    const done = `${approvedIds.length}件すべて承認しました。\n公開予定: ${times}`;
    // 取り消しは、まとめて元に戻せるようにIDを持たせる（LINEのpostbackは300字まで。5件なら十分）
    const undo = [{ label: "すべて取り消す", data: `a=undoall&ids=${approvedIds.slice(0, 20).join(",")}` }, ...MENU_HINT];
    const out: unknown[] = [textWithQuick(done + "\n\n間違えて押した場合は「すべて取り消す」で元に戻せます。", undo)];
    if (hasPinned) {
      const { pinGuideText } = await import("@shared/pinGuide");
      const targets: (number | null)[] = pinnedAccts.size > 0 ? Array.from(pinnedAccts) : [null];
      for (const acct of targets) {
        let needPinGuide = false;
        try {
          needPinGuide = acct ? !(await db.isPinnedPostConfirmedForAccount(acct)) : !(await db.isPinnedPostConfirmed(user.id));
        } catch { needPinGuide = false; }
        if (!needPinGuide) continue;
        const acctLabel = acct ? await accountLabel(user.id, acct) : "";
        // 返信は5通までなので、入りきるときだけ手順書の画像を前に付ける（文が切れないように）
        if (out.length <= 2) out.push(...pinGuideImages());
        out.push(textWithQuick(
          `${acctLabel}固定投稿も含まれています。公開されたら、最後にひとつだけお願いします。\n\n` +
          pinGuideText({ withPublishSteps: false }) +
          "\n\n終わったら、下の「ピン留めしました」を押してください。",
          [{ label: "ピン留めしました", data: `n=pinned${acct ? `&a=${acct}` : ""}` }],
        ));
      }
    }
    return out;
  }
  if (q.a === "undoall" && q.ids) {
    const ids = String(q.ids).split(",").map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0);
    let reverted = 0;
    let alreadyPosted = 0;
    for (const id of ids) {
      const post = await ownedPost(user.id, id);
      if (!post) continue;
      if (post.status === "posted") { alreadyPosted++; continue; }
      if (post.status !== "pending") continue;
      await db.updateScheduledPost(id, { status: "awaiting_approval" });
      reverted++;
    }
    const note = alreadyPosted > 0 ? `\n${alreadyPosted}件はすでに公開されていたため戻せません（Threadsアプリから削除できます）。` : "";
    const held = reverted > 0 ? "\nこのままなら公開されません。出したい投稿があれば「今日の投稿」から承認してください。" : "";
    return [textWithQuick(`${reverted}件を確認待ちに戻しました。${held}${note}`, [{ label: "今日の投稿", data: "m=posts" }, ...MENU_HINT])];
  }
  // ★「◯ 自分らしい／✕ 違う」（承認の直後に聞く）。翌日以降の切り口と文の好みに効く
  if (q.a === "rate" && q.i) {
    const post = await ownedPost(user.id, Number(q.i));
    if (!post) return [{ type: "text", text: "その投稿が見つかりませんでした。" }];
    const good = q.v === "good";
    await db.updateScheduledPost(Number(q.i), { clientRating: good ? "good" : "bad", ratedAt: new Date() } as any);
    // ★評価の直後は「きょうの1問」を足す好機（答えるほど投稿がお店らしくなる）
    let moreBtn: Array<{ label: string; data: string }> = [];
    try {
      const pj: any = (post as any).projectId ? await db.getProjectById(String((post as any).projectId)) : null;
      if (pj && unansweredQuestions(pj).length > 0) moreBtn = [{ label: "設定を1問足す", data: `c=more&p=${pj.id}` }];
    } catch { moreBtn = []; }
    return [textWithQuick(
      good
        ? "ありがとうございます。この書き方を増やしていきます。"
        : "ありがとうございます。この書き方は減らします。どこが違うか一言いただければ、なお寄せられます（「文章をコピーして自分で直す」で直していただいた文も、次から手本にします）。",
      [...moreBtn, ...MENU_HINT].slice(0, 13),
    )];
  }
  // ── 案の◯✕アンケート（2026-09-24 三上様指示。公開も見送りもしない。server/draftSurvey.ts）──
  if (q.sv && q.id && (q.v === "good" || q.v === "bad")) {
    const { rateSurveyItem } = await import("./draftSurvey");
    const msg = await rateSurveyItem(Number(user.id), Number(q.id), q.v);
    return [textWithQuick(msg, MENU_HINT)];
  }

  // ── 動いていないお客様へのフォローの案（三上様だけが押せる・2026-09-25・server/clientFollowup.ts）──
  if (q.adm === "cf" && q.id && q.v) {
    if ((user as any).role !== "admin") return [textWithQuick("この操作はできません。", MENU_HINT)];
    const v = q.v === "send" || q.v === "skip" ? q.v : null;
    if (!v) return [textWithQuick("うまく受け取れませんでした。", MENU_HINT)];
    const { decideFollowup } = await import("./clientFollowup");
    return [textWithQuick(await decideFollowup(Number(q.id), v, Number(user.id)), MENU_HINT)];
  }

  // ── 有料会員向けの読み物の下見（三上様だけが押せる・2026-09-29・server/newsletter.ts）──
  if (q.adm === "nl" && q.n && q.v) {
    if ((user as any).role !== "admin") return [textWithQuick("この操作はできません。", MENU_HINT)];
    const v = q.v === "send" || q.v === "skip" ? q.v : null;
    if (!v) return [textWithQuick("うまく受け取れませんでした。", MENU_HINT)];
    const { decideNewsletter } = await import("./newsletter");
    return [textWithQuick(await decideNewsletter(Number(q.n), v, Number(user.id)), MENU_HINT)];
  }

  // ── 「できるようになったこと」の下見（三上様だけが押せる・2026-11-02・server/featureUpdates.ts）──
  if (q.adm === "fu" && q.k && q.v) {
    if ((user as any).role !== "admin") return [textWithQuick("この操作はできません。", MENU_HINT)];
    const v = q.v === "send" || q.v === "skip" || q.v === "drop" ? q.v : null;
    if (!v) return [textWithQuick("うまく受け取れませんでした。", MENU_HINT)];
    const { decideFeatureUpdates } = await import("./featureUpdates");
    return [textWithQuick(await decideFeatureUpdates(String(q.k), v, Number(user.id)), MENU_HINT)];
  }

  // ── 週1回の◯✕アンケートの下見（三上様だけが押せる・2026-09-29・server/draftSurveyWeekly.ts）──
  if (q.adm === "sv" && q.k && q.v) {
    if ((user as any).role !== "admin") return [textWithQuick("この操作はできません。", MENU_HINT)];
    const v = q.v === "send" || q.v === "skip" ? q.v : null;
    if (!v) return [textWithQuick("うまく受け取れませんでした。", MENU_HINT)];
    const { decideWeeklySurvey } = await import("./draftSurveyWeekly");
    return [textWithQuick(await decideWeeklySurvey(String(q.k), v, Number(user.id)), MENU_HINT)];
  }

  // ── 見送りが続くお客様への「足す材料」の案（三上様だけが押せる・2026-09-24）──
  if (q.adm === "mp" && q.id && q.v) {
    // ★管理者以外は何もしない（お客様のトークにこのボタンは出ないが、念のため）
    if ((user as any).role !== "admin") return [textWithQuick("この操作はできません。", MENU_HINT)];
    const v = q.v === "apply" || q.v === "skip" || q.v === "undo" ? q.v : null;
    if (!v) return [textWithQuick("うまく受け取れませんでした。", MENU_HINT)];
    const { decideProposal } = await import("./declineFollowup");
    const msg = await decideProposal(Number(q.id), v, Number(user.id));
    const quick = v === "apply" && msg.startsWith("お店の情報に")
      ? [{ label: "元に戻す", data: `adm=mp&id=${q.id}&v=undo` }, ...MENU_HINT]
      : MENU_HINT;
    return [textWithQuick(msg, quick)];
  }

  // ── 3案を見送った理由（2026-09-24 三上様指示）──
  if (q.a === "skipwhy" && q.r) {
    const { isSkipReasonCode, skipReasonThanks } = await import("@shared/declinedPatterns");
    if (!isSkipReasonCode(q.r)) return [textWithQuick("うまく受け取れませんでした。", MENU_HINT)];
    const post = q.i ? await ownedPost(user.id, Number(q.i)) : null;
    const accountId = Number((post as any)?.threadsAccountId ?? 0);
    const groupId = q.g ? String(q.g) : ((post as any)?.choiceGroupId ?? null);
    if (!accountId) return [textWithQuick("その投稿が見つかりませんでした。", MENU_HINT)];
    // 文章で伝えていただく場合は、次に届く文章を理由として受け取る
    if (q.r === "text") {
      await db.setLineChatState(lineUserId, "skip_reason", JSON.stringify({ a: accountId, g: groupId, i: Number(q.i) || null }));
      return [textWithQuick(
        "どこが違ったか、そのまま文章で送ってください。\n" +
        "（例：「11年」を毎回書かないでほしい／マッサージを否定する言い方はしたくない／もっと症状の解説がいい）\n" +
        "やめる場合は「やめる」と送ってください。",
        [{ label: "やめる", data: "m=cancel" }],
      )];
    }
    try {
      await db.createSkipFeedback({ userId: user.id, threadsAccountId: accountId, choiceGroupId: groupId, postId: Number(q.i) || null, reason: q.r });
    } catch (e) { console.error("[LineChat] 見送りの理由を記録できませんでした:", e); }
    await notifySkipReason(user, accountId, q.r, null);
    // ★1件の見送りでは、理由を押すと「代わりを作る」のボタンが消えていた（2026-09-25）。
    //   理由を反映した代わりをその場で作れるように、もう一度出す（3案の見送りは本日ぶんを見送るので出さない）。
    //   ★ただし、そのアカウントでいちばん新しく見送った投稿で、見送ったあとに新しい案がまだ無いときだけ。
    //   9/25 のプレステージ様は、朝8:52に見送った投稿（#1968）の古い理由ボタンを10:31に押していた
    //   （その直前に別の投稿 #1964 を見送り、代わりも作成中）。古いボタンからも出すと代わりが余分にできる。
    let canAlt = !groupId && (post as any)?.status === "canceled" && q.r !== "today";
    if (canAlt) {
      try {
        const mine = (await db.getScheduledPostsByUserId(user.id, accountId)) as any[];
        const canceledAt = new Date((post as any).updatedAt ?? 0).getTime();
        const newerCancel = mine.some((p) => p.status === "canceled" && Number(p.id) !== Number(q.i) &&
          new Date(p.updatedAt ?? 0).getTime() > canceledAt);
        const newerDraft = mine.some((p) => (p.status === "awaiting_approval" || p.status === "pending") &&
          new Date(p.createdAt ?? 0).getTime() > canceledAt);
        canAlt = !newerCancel && !newerDraft;
      } catch { canAlt = false; }
    }
    return [textWithQuick(
      skipReasonThanks(q.r) + (canAlt ? "\n\n別の投稿がほしい場合は「代わりを作る」を押してください（1分ほどで届きます）。" : ""),
      canAlt ? [{ label: "代わりを作る", data: `a=alt&i=${q.i}` }, ...MENU_HINT] : MENU_HINT,
    )];
  }
  if (q.a === "skip" && q.i) {
    const post = await ownedPost(user.id, Number(q.i));
    if (!post) return [{ type: "text", text: "その投稿が見つかりませんでした。" }];

    // ★3案の「見送る」は、その1案ではなく**本日ぶんを見送る**（2026-09-22 三上様のご指示の文
    //   「その中から好きなものをお選びいただくか、見送るを押してください」がこの意味）。
    //   1案だけ消すと、残り2案が宙に浮くうえ「代わりを作る」で4件目ができてしまう。
    const skipGroupId = (post as any).choiceGroupId as string | null | undefined;
    if (skipGroupId) {
      const n = await db.cancelChoiceGroupAll(skipGroupId).catch(() => 0);
      if (!(post as any).clientRating) {
        await db.updateScheduledPost(Number(q.i), { clientRating: "bad", ratedAt: new Date() } as any).catch(() => undefined);
      }
      console.log(`[LineChat] 3案：本日ぶんを見送り（${n}件・group=${skipGroupId}）`);
      const { CHOICE_ALL_SKIPPED_TEXT } = await import("@shared/threeChoice");
      // ★見送った理由を、その場で1つだけお聞きする（2026-09-24 三上様指示）。
      //   「何がその見送る原因になったのかを、質問もしくはどのような形でもいいので見つける」。
      //   押されなくても、翌朝の生成が見送った投稿の共通点を自動で読み取って避ける
      //   （shared/declinedPatterns.ts）。押していただければ、それを最優先で反映する。
      const { SKIP_REASONS, SKIP_REASON_QUESTION } = await import("@shared/declinedPatterns");
      const reasonButtons = (Object.keys(SKIP_REASONS) as Array<keyof typeof SKIP_REASONS>).map((code) => ({
        label: SKIP_REASONS[code].label,
        data: `a=skipwhy&g=${encodeURIComponent(skipGroupId)}&i=${q.i}&r=${code}`,
      }));
      return [textWithQuick(
        CHOICE_ALL_SKIPPED_TEXT + "\n\n" + SKIP_REASON_QUESTION + "\n\n間違えて押した場合は「取り消す」で元に戻せます。",
        [...reasonButtons, { label: "取り消す", data: `a=undo&i=${q.i}` }],
      )];
    }

    // ★見送りは「違う」という明確な信号なので、評価が無ければ ✕ として学習に使う（2026-09-08）
    await db.updateScheduledPost(Number(q.i), {
      status: "canceled",
      ...(!(post as any).clientRating ? { clientRating: "bad", ratedAt: new Date() } : {}),
    } as any);
    const done = "この投稿は見送りにしました。明日の投稿はまた新しく作ります。\n（見送った投稿の書き方は、これから避けるようにします）";
    // ★「代わりを作る」（2026-09-10 三上様指示）：見送り＝その日の1件が減るので、別の下書きを同じ枠に作れるようにする
    const alt = { label: "代わりを作る", data: `a=alt&i=${q.i}${q.o ? "&o=1" : ""}` };
    // ★見送りが続いている方には、ふつうの投稿でも理由をお聞きする（2026-09-24 三上様指示
    //   「何度も却下しているところは徹底的にフォロー」）。直近7日で3回目から。押さなくてもよい。
    let reasonButtons: Array<{ label: string; data: string }> = [];
    let reasonAsk = "";
    try {
      const accId = Number((post as any).threadsAccountId ?? 0);
      const { countRecentDeclines } = await import("./declineFollowup");
      const { FOLLOWUP_MIN_DECLINES } = await import("@shared/declineFollowup");
      if (accId && (await countRecentDeclines(accId)) >= FOLLOWUP_MIN_DECLINES) {
        const { SKIP_REASONS, SKIP_REASON_QUESTION } = await import("@shared/declinedPatterns");
        reasonButtons = (Object.keys(SKIP_REASONS) as Array<keyof typeof SKIP_REASONS>).map((code) => ({
          label: SKIP_REASONS[code].label, data: `a=skipwhy&i=${q.i}&r=${code}`,
        }));
        reasonAsk = "\n\n" + SKIP_REASON_QUESTION;
      }
    } catch { /* 数えられなくても見送り自体は済ませる */ }
    const undo = [...reasonButtons, alt, { label: "取り消す", data: `a=undo&i=${q.i}` }, ...MENU_HINT];
    if (q.o) return replyOneWaiting(user.id, done + reasonAsk + "\n（代わりの投稿がほしい場合は「代わりを作る」、間違えた場合は「取り消す」を押してください）", [...reasonButtons, alt]);
    return [textWithQuick(done + reasonAsk + "\n\n別の投稿がほしい場合は「代わりを作る」を押してください（1分ほどで届きます）。\n間違えて押した場合は「取り消す」で元に戻せます。", undo)];
  }
  // ★見送った投稿の代わりを作る（同じアカウント・同じ枠。見送った切り口は避ける）
  if (q.a === "alt" && q.i) {
    const post = await ownedPost(user.id, Number(q.i));
    if (!post) return [{ type: "text", text: "その投稿が見つかりませんでした。" }];
    if (post.status !== "canceled") return [textWithQuick("この投稿は見送りになっていないため、代わりは作れません。", MENU_HINT)];
    const { generateReplacementPost } = await import("./autoPostScheduler");
    const ok = await generateReplacementPost(user.id, Number(q.i)).catch(() => false);
    if (!ok) return [textWithQuick("すみません、代わりの投稿をうまく作れませんでした。明日の朝の投稿でお届けします。", MENU_HINT)];
    const all = await db.getScheduledPostsByUserId(user.id);
    const fresh = all
      .filter((p: any) => p.status === "awaiting_approval" && Number(p.threadsAccountId) === Number((post as any).threadsAccountId) && Date.now() - new Date(p.createdAt).getTime() < 5 * 60 * 1000)
      .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    if (fresh.length === 0) return [textWithQuick("代わりの投稿を作りました。「今日の投稿」からご確認ください。", MENU_HINT)];
    const [withName] = await withAccountNames(user.id, [fresh[0]]);
    return [
      { type: "text", text: "代わりの投稿を作りました。こちらでよろしければ「これで投稿する」を押してください。" },
      buildPostCards([withName], { one: !!q.o }),
    ];
  }
  // ★承認・見送りの取り消し（未公開のものだけ確認待ちへ戻す）
  if (q.a === "undo" && q.i) {
    const post = await ownedPost(user.id, Number(q.i));
    if (!post) return [{ type: "text", text: "その投稿が見つかりませんでした。" }];
    if (post.status === "posted") {
      return [textWithQuick("この投稿はすでに公開されています。取り消す場合は、Threadsアプリから削除してください。", MENU_HINT)];
    }
    if (post.status !== "pending" && post.status !== "canceled") {
      return [textWithQuick("この投稿は取り消せる状態ではありません。", MENU_HINT)];
    }
    // ★3案の取り消しは、その枠の3案をまとめて元に戻す（1案だけ戻すと選べる形にならない）
    const undoGroupId = (post as any).choiceGroupId as string | null | undefined;
    if (undoGroupId) {
      const back = await db.restoreChoiceGroup(undoGroupId).catch(() => 0);
      if (back > 0) {
        console.log(`[LineChat] 3案：見送りを取り消し（${back}件・group=${undoGroupId}）`);
        return repliesForPosts(user.id);
      }
      // まとめて見送ったのではなく、別の案が選ばれて見送りになった場合は戻さない
      return [textWithQuick(
        "この案は、ほかの案をお選びいただいたため見送りになっています。\n" +
        "選び直したい場合は、公開前に「今日の投稿」から取り消してください。",
        [{ label: "今日の投稿", data: "m=posts" }, ...MENU_HINT],
      )];
    }
    await db.updateScheduledPost(Number(q.i), { status: "awaiting_approval" });
    const [withName] = await withAccountNames(user.id, [(await db.getScheduledPostById(Number(q.i))) as any]);
    return [
      { type: "text", text: "取り消しました。もう一度ご確認ください。" },
      buildPostCards([withName]),
    ];
  }
  // ── 公式LINEのURL登録：LINEトークの中だけで誘導先を持てるようにする ──
  //   カウンセリング全20問にURLの質問が無く、LINE完結のお客様は誘導先を
  //   一度も登録できなかった（固定投稿のコメントにも入れられない）。
  // ── ご案内先を選ぶ（固定投稿のコメント欄・毎日の投稿の誘導に使うURL）──
  //   自動判定（予約 > LINE > その他 > HP）はあくまで初期値。
  //   どこに集めたいかはお客様ごとに違うため、ご自身で選べるようにする。
  if (q.c === "pintgt") {
    const usable = ((await db.getUserProjects(user.id)) || []).filter((pj: any) =>
      !String(pj.id).startsWith("demo_") && pj.businessType,
    );
    if (usable.length >= 2 && !q.p) {
      return [textWithQuick(
        "どのお店のご案内先を変えますか？",
        usable.slice(0, 10).map((pj: any) => ({ label: String(pj.storeName || pj.title || "お店").slice(0, 16), data: `c=pintgt&p=${pj.id}` })),
      )];
    }
    const pj: any = q.p ? usable.find((x: any) => String(x.id) === String(q.p)) : usable[0];
    if (!pj) return [textWithQuick("そのお店の情報が見つかりませんでした。", MENU_HINT)];
    const { parseProjectLinks, LINK_TYPES, getPrimaryLink, setPrimaryLink, pickPinnedDestination } =
      await import("../shared/projectLinks");
    const links = parseProjectLinks(pj.links || null);
    const filled = links.filter((l) => !!l.url);
    const nm = (l: any) => (LINK_TYPES as any)[l.type]?.name ?? l.label;
    if (filled.length === 0) {
      return [textWithQuick(
        "まだご案内先のURLが登録されていません。先に登録してください。",
        [{ label: "ご案内先URLを登録", data: `c=seturl&p=${pj.id}` }, ...MENU_HINT],
      )];
    }
    if (filled.length === 1) {
      return [textWithQuick(
        `ご案内先は「${nm(filled[0])}」の1つだけです。\n${filled[0].url}\n\n` +
        "2つ以上ご登録いただくと、どこへご案内するかをお選びいただけます。",
        [{ label: "ご案内先URLを登録", data: `c=seturl&p=${pj.id}` }, ...MENU_HINT],
      )];
    }
    // 選択を保存する
    if (q.l) {
      const target = filled.find((l) => String(l.id) === String(q.l));
      if (!target) return [textWithQuick("そのご案内先が見つかりませんでした。", [{ label: "選び直す", data: `c=pintgt&p=${pj.id}` }, ...MENU_HINT])];
      await db.updateProject(String(pj.id), { links: JSON.stringify(setPrimaryLink(links, target.id)) } as any);
      return [textWithQuick(
        `ご案内先を「${nm(target)}」にしました。\n${target.url}\n\n` +
        "これから作る固定投稿のコメント欄と、毎日の投稿の誘導に使われます。\n" +
        "※ すでに投稿ずみの固定投稿の文章は変わりません。作り直すと新しいご案内先になります。",
        [{ label: "固定投稿を作り直す", data: "m=makepin" }, { label: "選び直す", data: `c=pintgt&p=${pj.id}` }, ...MENU_HINT],
      )];
    }
    // 一覧を出して選んでもらう
    const chosen = getPrimaryLink(filled);
    const dest = pickPinnedDestination(links);
    const listed = filled.map((l) => `${l.id === (chosen?.id ?? dest?.link.id) ? "▶" : "・"}${nm(l)}：${l.url}`).join("\n");
    return [textWithQuick(
      `${String(pj.storeName || pj.title || "お店")}のご案内先です。\n${listed}\n\n` +
      (chosen
        ? "▶が、いまお選びいただいているご案内先です。"
        : "▶は自動で選ばれているご案内先です。ご自身でお選びいただけます。") +
      "\n固定投稿のコメント欄と、毎日の投稿の誘導に使われます。",
      [
        ...filled.slice(0, 5).map((l: any) => ({
          label: `${nm(l)}へ`.slice(0, 20),
          data: `c=pintgt&p=${pj.id}&l=${encodeURIComponent(l.id)}`,
        })),
        { label: "URLを追加する", data: `c=seturl&p=${pj.id}` },
        { label: "やめる", data: "m=cancel" },
      ],
    )];
  }

  // ── 「〇〇をお勧めしたい」を、ネタ帳の「書いてほしい話題」に足す（2026-10-13 ご質問 #56） ──
  if (q.c === "addtopic") {
    const st0 = await db.getLineChatState(lineUserId);
    let topic = "";
    if (st0?.state === "pending_topic" && st0.payload) {
      try { topic = String(JSON.parse(String(st0.payload)).text || "").trim(); } catch { topic = ""; }
    }
    if (!topic) {
      return [textWithQuick("お預かりしていた文章が見つかりませんでした。お手数ですが、もう一度お送りください。", MENU_HINT)];
    }
    const usable = ((await db.getUserProjects(user.id)) || []).filter((pj: any) =>
      !String(pj.id).startsWith("demo_") && pj.businessType,
    );
    if (usable.length === 0) {
      await db.clearLineChatState(lineUserId);
      return [textWithQuick("先に「はじめの設定」でお店の情報のご登録をお願いします。", [{ label: "はじめの設定", data: "m=setup" }, ...MENU_HINT])];
    }
    if (usable.length >= 2 && !q.p) {
      return [textWithQuick(
        "どのお店の話題として登録しますか？",
        usable.slice(0, 10).map((pj: any) => ({ label: String(pj.storeName || pj.title || "お店").slice(0, 16), data: `c=addtopic&p=${pj.id}` })),
      )];
    }
    const pj: any = q.p ? usable.find((x: any) => String(x.id) === String(q.p)) : usable[0];
    if (!pj) return [textWithQuick("そのお店の情報が見つかりませんでした。", MENU_HINT)];
    const { listActiveItems, addItems } = await import("./materialLedger");
    const { normalizeMaterial, MATERIAL_MAX_LEN } = await import("../shared/materialLedger");
    const items = await listActiveItems(String(pj.id));
    const key = normalizeMaterial(topic);
    if (items.some((i) => normalizeMaterial(i.content) === key)) {
      await db.clearLineChatState(lineUserId);
      return [textWithQuick("その話題は、すでに登録されています。", MENU_HINT)];
    }
    await addItems(user.id, String(pj.id), [{ kind: "topic", content: topic.slice(0, MATERIAL_MAX_LEN) }], "line");
    await db.clearLineChatState(lineUserId);
    return [textWithQuick(
      `話題として登録しました。\n（${String(pj.storeName || pj.title || "お店")}）\n「${topic}」\n\n` +
        "これから作る投稿で、この話題を主役にした回を作ります。\n" +
        "※ 健康に関わる言い切りは、安全運用ルールに沿って言い換わることがあります。",
      [{ label: "今日の投稿", data: "m=posts" }, ...MENU_HINT],
    )];
  }

  // ── 送っていただいた文章を、お店の情報の「実績」に足す ──
  //   ★これが無いと、実績を1つ足すのに「はじめの設定」20問のやり直しが必要で、
  //     同じ内容を何度も送っていただくことになっていた（2026-09-06 香取様・氷見様）。
  // ── 送っていただいた文章を、そのまま予約する（2026-11-01・shared/linePostRequest.ts）──
  if (q.c === "postme" || q.c === "postno" || q.c === "postcancel") return handlePostRequestButton(lineUserId, user.id, q);

  if (q.c === "addproof") {
    const st0 = await db.getLineChatState(lineUserId);
    let material = "";
    if ((st0?.state === "pending_material" || st0?.state === "pending_post") && st0.payload) {
      try { material = String(JSON.parse(String(st0.payload)).text || ""); } catch { material = ""; }
    }
    if (!material) {
      return [textWithQuick(
        "お預かりしていた文章が見つかりませんでした。お手数ですが、もう一度お送りください。",
        MENU_HINT,
      )];
    }
    const usable = ((await db.getUserProjects(user.id)) || []).filter((pj: any) =>
      !String(pj.id).startsWith("demo_") && pj.businessType,
    );
    if (usable.length === 0) {
      await db.clearLineChatState(lineUserId);
      return [textWithQuick("先に「はじめの設定」でお店の情報のご登録をお願いします。", [{ label: "はじめの設定", data: "m=setup" }, ...MENU_HINT])];
    }
    // お店が複数あるときは、どのお店の実績かを選んでいただく（取り違え防止）
    if (usable.length >= 2 && !q.p) {
      return [textWithQuick(
        "どのお店の実績として登録しますか？",
        usable.slice(0, 10).map((pj: any) => ({ label: String(pj.storeName || pj.title || "お店").slice(0, 16), data: `c=addproof&p=${pj.id}` })),
      )];
    }
    const pj: any = q.p ? usable.find((x: any) => String(x.id) === String(q.p)) : usable[0];
    if (!pj) return [textWithQuick("そのお店の情報が見つかりませんでした。", MENU_HINT)];
    const cur = String(pj.proof || "").trim();
    if (cur.includes(material.trim())) {
      await db.clearLineChatState(lineUserId);
      return [textWithQuick("その内容は、すでに実績として登録されています。", [{ label: "登録内容を見る", data: "m=profile" }, ...MENU_HINT])];
    }
    // ★際限なく増えると投稿づくりの材料が薄まるので、上限を決めて古い方から落とす。
    const MAX = 2000;
    let next = cur ? `${cur}\n${material.trim()}` : material.trim();
    if (next.length > MAX) next = next.slice(next.length - MAX).replace(/^[^\n]*\n/, "");
    await db.updateProject(String(pj.id), { proof: next } as any);
    // 実績は「はじめの設定」の答え（realProofsRaw）でもあるので、そちらにも足す
    await (await import("./counselingSync")).syncCounselingFromColumns(String(pj.id), { proof: next });
    await db.clearLineChatState(lineUserId);
    return [textWithQuick(
      `実績として登録しました。\n（${String(pj.storeName || pj.title || "お店")}）\n\n` +
      "これから作る投稿で、この内容を使えるようになります。\n" +
      "※ 健康に関わる言い切りは、安全運用ルールに沿って言い換わることがあります。",
      [{ label: "登録内容を見る", data: "m=profile" }, { label: "今日の投稿", data: "m=posts" }, ...MENU_HINT],
    )];
  }

  // ── URLだけ送ってこられた分を、選んでいただいた種類で保存する ──
  //   （打ち直していただかなくて済むよう、URLは pending_url に預けてある）
  if (q.c === "urlk") {
    const st0 = await db.getLineChatState(lineUserId);
    let url = ""; let projectId = "";
    if (st0?.state === "pending_url" && st0.payload) {
      try {
        const parsed = JSON.parse(String(st0.payload));
        url = String(parsed.url || ""); projectId = String(parsed.p || "");
      } catch { /* 壊れていたら下で案内する */ }
    }
    if (!url || !projectId) {
      return [textWithQuick(
        "お預かりしていたURLが見つかりませんでした。お手数ですが、もう一度URLをお送りください。",
        [{ label: "ご案内先URLを登録", data: "c=seturl" }, ...MENU_HINT],
      )];
    }
    await db.clearLineChatState(lineUserId);
    const kind = ["line", "reservation", "website", "other"].includes(String(q.k)) ? String(q.k) : "line";
    return await saveProjectLink(user.id, projectId, kind, url);
  }
  if (q.c === "seturl") {
    const usable = ((await db.getUserProjects(user.id)) || []).filter((pj: any) =>
      !String(pj.id).startsWith("demo_") && pj.businessType,
    );
    if (usable.length === 0) {
      return [textWithQuick("先に「はじめの設定」でお店の情報をご登録ください。", [{ label: "はじめの設定", data: "m=setup" }, ...MENU_HINT])];
    }
    // 複数店舗なら、どのお店のURLかを選んでもらう
    if (usable.length >= 2 && !q.p) {
      return [textWithQuick(
        "どのお店のご案内先URLを登録しますか？",
        usable.slice(0, 10).map((pj: any) => ({ label: String(pj.storeName || pj.title || "お店").slice(0, 16), data: `c=seturl&p=${pj.id}` })),
      )];
    }
    const pj: any = q.p ? usable.find((x: any) => String(x.id) === String(q.p)) : usable[0];
    if (!pj) return [textWithQuick("そのお店の情報が見つかりませんでした。", MENU_HINT)];
    const { parseProjectLinks, LINK_TYPES } = await import("../shared/projectLinks");
    const cur = parseProjectLinks(pj.links || null);

    // ★どこへ案内するかを先に選んでもらう。
    //   公式LINEしか登録できないと、公式LINEを持たないお客様や予約ページへ流したい
    //   お客様の固定投稿が、必ず「公式LINEから」で終わってしまう（2026-09-04 三上様指摘）。
    if (!q.k) {
      const has = (t: string) => cur.some((l) => l.type === t && !!l.url);
      const listed = cur.filter((l) => !!l.url)
        .map((l) => `・${(LINK_TYPES as any)[l.type]?.name ?? l.label}：${l.url}`).join("\n");
      return [textWithQuick(
        (listed ? `いま登録されているご案内先です。\n${listed}\n\n` : "") +
        "どこへご案内しますか？　いちばん来てほしい場所を選んでください。\n" +
        "固定投稿のコメント欄と、毎日の投稿の誘導に使われます。",
        [
          { label: has("line") ? "公式LINE（登録済み）" : "公式LINE", data: `c=seturl&p=${pj.id}&k=line` },
          { label: has("reservation") ? "Web予約（登録済み）" : "Web予約", data: `c=seturl&p=${pj.id}&k=reservation` },
          { label: has("website") ? "ホームページ（登録済み）" : "ホームページ", data: `c=seturl&p=${pj.id}&k=website` },
          { label: "その他（フォーム等）", data: `c=seturl&p=${pj.id}&k=other` },
          { label: "やめる", data: "m=cancel" },
        ],
      )];
    }

    const kind = ["line", "reservation", "website", "other"].includes(String(q.k)) ? String(q.k) : "line";
    await db.setLineChatState(lineUserId, "set_line_url", JSON.stringify({ p: String(pj.id), k: kind }));
    const already = cur.find((l) => l.type === kind && !!l.url);
    const guide: Record<string, string> = {
      line: "公式LINEの友だち追加URLを、そのまま送ってください。\n（例：https://lin.ee/xxxxx）\n\n" +
            "LINE公式アカウントの管理画面 →「友だち追加ガイド」→「URLを作成」でコピーできます。",
      reservation: "Web予約ページのURLを、そのまま送ってください。\n" +
            "ご自身の予約ページでも、外部の予約サイトのページでも構いません。",
      website: "ホームページのURLを、そのまま送ってください。\n" +
            "お店のことがいちばん分かるページをおすすめします。",
      other: "ご案内したいページのURLを、そのまま送ってください。\n" +
            "お問い合わせフォーム・地図・ネットショップなどでも構いません。",
    };
    return [
      { type: "text", text:
        (already ? `いま登録されているのは\n${already.url}\nです。新しいURLに置き換えます。\n\n` : "") +
        guide[kind] + "\n\nやめる場合は「やめる」と送ってください。" },
    ];
  }
  // ── Meta AI呼びかけ文の得意分野（アカウント別）。「ダイエットに強い整体院」のように入る ──
  //   （2026-09-06 三上様指示：同じお店でメニュー別にアカウントを分けている場合に変えたい）
  if (q.c === "focus") {
    const accts: any[] = await db.getActiveThreadsAccounts(user.id);
    if (accts.length === 0) return [textWithQuick("先にThreadsアカウントを連携してください。", MENU_HINT)];
    if (accts.length >= 2 && !q.a) {
      return [textWithQuick(
        "どのアカウントの得意分野を登録しますか？",
        accts.slice(0, 10).map((a: any) => ({ label: `@${a.threadsUsername}${a.callFocus ? `（${a.callFocus}）` : ""}`.slice(0, 20), data: `c=focus&a=${a.id}` })),
      )];
    }
    const acct: any = q.a ? accts.find((a: any) => String(a.id) === String(q.a)) : accts[0];
    if (!acct) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    await db.setLineChatState(lineUserId, "set_call_focus", JSON.stringify({ a: Number(acct.id) }));
    return [{ type: "text", text:
      `@${acct.threadsUsername} の得意分野を、短い言葉で1つ送ってください。\n` +
      "（例：ダイエット、産後骨盤矯正、美容鍼、着物のお手入れ）\n\n" +
      "毎朝10時の呼びかけ文のうち、お店を紹介する日の文が「〇〇で…に、ダイエットに強い整体院に通うメリットを伝えて」のようになります。\n" +
      (acct.callFocus ? `いまは「${acct.callFocus}」です。消す場合は「なし」と送ってください。\n` : "") +
      "やめる場合は「やめる」と送ってください。" }];
  }
  // ── 一部修正：AIを通さず、ご自身で直した全文にそのまま置き換える ──
  //   「作り直す」(AI再生成)・「書き直す」(AIに指示)との違いは、
  //   ご本人の言葉がそのまま最終文になること。微調整したいだけの方向け。
  // ★理想の投稿（文体のお手本）を貼ってもらう。連携時に本人の過去投稿を自動で取り込むが、
  //   投稿の無い新しいアカウントは空のままで、寄せる先が無かった（2026-09-08 比嘉先生）。
  // ★「1日1問」：まだ答えていない質問を1つだけ聞いて、答えたら保存して終わる（2026-09-08）。
  //   「まず5問」で始めた方の残り15問を、投稿が動き始めてから少しずつ埋める。
  if (q.c === "more") {
    const pjs: any[] = ((await db.getUserProjects(user.id)) || []).filter((p: any) => !String(p.id).startsWith("demo_"));
    const pj = (q.p && pjs.find((p: any) => String(p.id) === String(q.p))) || (pjs.length === 1 ? pjs[0] : null);
    if (!pj) {
      if (pjs.length === 0) return [textWithQuick("先に「はじめの設定」でお店の情報を登録してください。", [{ label: "はじめの設定", data: "m=setup" }, ...MENU_HINT])];
      return [textWithQuick("どのお店の設定を足しますか？", pjs.slice(0, 6).map((p: any) => ({ label: String(p.storeName || p.businessType || p.id).slice(0, 20), data: `c=more&p=${p.id}` })))];
    }
    const missing = unansweredQuestions(pj);
    if (missing.length === 0) return [textWithQuick("お店の情報は全部そろっています。直したい場合は「はじめの設定」からどうぞ。", MENU_HINT)];
    // ★どの項目を聞くか指定されていれば、そこから聞く（2026-09-11）。
    //   「次にやること」が「強みだけ空いています」と案内したのに、
    //   別の質問から始まると、聞かれていることと案内が食い違う。
    //   ★2026-09-16：指定された項目が「未回答の質問」に入っていないことがある
    //   （列は空なのに、はじめの設定の答えだけ残っている場合）。そのときも
    //   **指定された項目をそのまま聞く**（「あと2問です（お客さん像・強み）」と案内して
    //   口調を聞く、のような食い違いを作らない）。
    let raw: Record<string, string> = {};
    try { raw = JSON.parse(pj.counselingResult || "{}")?.rawAnswers ?? {}; } catch { raw = {}; }
    // 列の値も答えとして持たせる（アプリ側で直した分を消さないため）
    for (const [k, v] of Object.entries({ businessTypeRaw: pj.businessType, areaRaw: pj.area, storeNameRaw: pj.storeName, targetRaw: pj.target, mainProblemRaw: pj.mainProblem, strengthRaw: pj.strength, uspRaw: pj.usp })) {
      if (!raw[k] && v) raw[k] = String(v);
    }
    if (q.f) {
      const i = missing.findIndex((m) => m.id === String(q.f));
      if (i > 0) missing.unshift(...missing.splice(i, 1));
      if (i < 0) {
        const all = questionsFor(pj.mode === "personal" ? "personal" : "store", raw);
        const at = all.findIndex((x: any) => String(x.id) === String(q.f));
        if (at >= 0) missing.unshift({ index: at, id: String(q.f) });
      }
    }
    // ★自動投稿に足りない必須項目（お客さん像・強み）を埋めにきた方は、
    //   1問で終わらせず残りの必須も続けて聞く（2026-09-16）。
    const { missingRequired } = await import("./nextAction");
    const required = missingRequired(pj);
    const gating = required.length > 0 && required.some((r) => r.questionId === String(q.f || ""));
    const st: CounselingState = {
      mode: pj.mode === "personal" ? "personal" : "store",
      step: missing[0].index, answers: raw, projectId: String(pj.id), accountId: null, accountName: null,
      moreOne: true, ...(gating ? { gating: true } : {}),
    };
    await db.setLineChatState(lineUserId, "counseling", JSON.stringify(st));
    return [
      {
        type: "text",
        text: gating
          ? `あと${required.length}問です（${required.map((r) => r.label).join("・")}）。答えるとそのまま保存されます。`
          : `きょうの1問です（残り ${missing.length} 問）。答えるとそのまま保存されます。`,
      },
      ...askQuestion(st),
    ];
  }
  // ★プロプラン以上の方の「運営にお願いする」（固定投稿・ご案内先URL・プロフィール整え。2026-09-08 三上様指示）。
  //   担当者へのお問い合わせと同じ経路で記録・通知する（お客様には受付の返事だけ）。
  if (q.m === "support") {
    const what: Record<string, string> = {
      pinned: "固定投稿の作成と公開・ピン留め",
      link: "ご案内先URL（公式LINE・Web予約・ホームページ）の登録",
      profile: "Threadsプロフィール（名前・自己紹介・アイコン）の整え",
    };
    const item = what[String(q.k || "")] || "初期設定";
    const { plan } = await planOf(user.id);
    const planName = String((plan as any)?.name || (plan as any)?.id || "");
    const staffReply = await forwardToStaff(user.id, lineUserId, `【サポート依頼】${item} をお願いします。（プラン：${planName || "不明"}）`);
    // ★お問い合わせは公式LINEで受ける。お電話では受けない（2026-09-09 三上様指示）。
    //   まずスクリーンショットを送っていただき、文字で解決しなければZoom（期間限定・初回30分のみ／2026-09-08 三上様指示）
    return [
      { type: "text", text:
        `承りました（${item}）。\n` +
        "まず、お困りの画面のスクリーンショットをこのトークに送ってください。こちらで確認して、どこをどうすればよいかお返しします。\n" +
        "文字のやりとりでは進めにくいときは、Zoomで画面を一緒に見ながら進めます（プロプランの方・期間限定・初回30分）。「Zoom希望」とお送りいただければ、担当者から日程のご連絡をします。\n" +
        "その後のご不明点も、この公式LINEにそのままお送りください（自動でお答えし、答えられないものは担当者にお伝えします）。" },
      ...(Array.isArray(staffReply) ? staffReply.slice(-1) : []),
    ];
  }
  if (q.c === "ideal") {
    const pjs: any[] = ((await db.getUserProjects(user.id)) || []).filter((p: any) => !String(p.id).startsWith("demo_"));
    if (pjs.length === 0) return [textWithQuick("先に「はじめの設定」でお店の情報を登録してください。", [{ label: "はじめの設定", data: "m=setup" }, ...MENU_HINT])];
    const pj = (q.p && pjs.find((p: any) => String(p.id) === String(q.p))) || (pjs.length === 1 ? pjs[0] : null);
    if (!pj) {
      return [textWithQuick("どのお店のお手本ですか？", pjs.slice(0, 6).map((p: any) => ({ label: String(p.storeName || p.businessType || p.id).slice(0, 20), data: `c=ideal&p=${p.id}` })))];
    }
    await db.setLineChatState(lineUserId, "ideal_posts", String(pj.id));
    const have = String(pj.styleSamples || "").split(/\n---\n/).filter((s: string) => s.trim()).length;
    return [textWithQuick(
      "「こういう投稿を出したい」という例を、1〜3本そのまま貼って送ってください。\n" +
      "ご自身の過去の投稿でも、いいなと思った他の方の投稿でも構いません（内容ではなく書き方を手本にします）。\n" +
      "複数ある場合は、空行で区切ってください。\n" +
      (have > 0 ? `（いま ${have} 本登録されています。新しいものを優先して最大8本まで残します）\n` : "") +
      "やめる場合は「やめる」と送ってください。",
      [{ label: "やめる", data: "m=cancel" }],
    )];
  }
  // ── 送り返された文で差し替えた投稿を、直す前の文に戻す（applyPastedEdit）──
  if (q.a === "revertedit" && q.i) {
    const post: any = await ownedPost(user.id, Number(q.i));
    if (!post) return [{ type: "text", text: "その投稿が見つかりませんでした。" }];
    if (post.status === "posted") return [textWithQuick("この投稿はすでに公開されているため、戻せません。", MENU_HINT)];
    if (!post.originalContent) return [textWithQuick("直す前の文が残っていないため、戻せませんでした。", MENU_HINT)];
    await db.updateScheduledPost(post.id, { postContent: post.originalContent, editedByUserAt: null } as any);
    return [{ type: "text", text: "直す前の文に戻しました。" }, { type: "text", text: String(post.originalContent) }, textWithQuick("このままでよろしければ、何もしなくて大丈夫です。", MENU_HINT)];
  }
  if (q.a === "selfedit" && q.i) {
    const post = await ownedPost(user.id, Number(q.i));
    if (!post) return [{ type: "text", text: "その投稿が見つかりませんでした。" }];
    if (post.status !== "awaiting_approval") {
      return [textWithQuick("この投稿はすでに確認が終わっています。", MENU_HINT)];
    }
    await holdForEditing(post);
    await db.setLineChatState(lineUserId, "self_edit", JSON.stringify({ i: Number(q.i), o: q.o ? 1 : 0 }));
    return [
      { type: "text", text: "下の全文を長押し→「コピー」して、直したい箇所を変えて、そのまま送り返してください。届いた文にまるごと置き換えます（全文を打ち直す必要はありません）。" },
      { type: "text", text: post.postContent || "" },
      textWithQuick("やめる場合は「やめる」と送ってください。", [{ label: "やめる", data: "m=cancel" }]),
    ];
  }
  if (q.a === "rw" && q.i) {
    // ★先に投稿を確かめる。確かめずに指示待ちにすると、お客様が書き直しの希望を
    //   打ち込んだあとで「見つかりません」と返すことになる（「一部修正」は確認済み）。
    const post = await ownedPost(user.id, Number(q.i));
    if (!post) return [{ type: "text", text: "その投稿が見つかりませんでした。" }];
    if (post.status !== "awaiting_approval") {
      return [textWithQuick("この投稿はすでに確認が終わっています。", MENU_HINT)];
    }
    // ★Meta AI呼びかけ投稿はAIで書き直さない（普通の宣伝文に変わり、@meta.ai が消える）。
    //   古いカードから押された場合の受け皿。直したい人は「文章をコピーして自分で直す」へ。
    if ((post as any).angle === "meta_ai_call") {
      return [textWithQuick(
        "この投稿はMeta AIへの呼びかけ投稿です。「@meta.ai」を残したまま、このまま公開するのがおすすめです。\n" +
        "文言を少し変えたいときは「文章をコピーして自分で直す」を押して、@meta.ai を残して送り返してください。",
        [
          { label: "これで投稿する", data: `a=ok&i=${q.i}${q.o ? "&o=1" : ""}` },
          { label: "文章をコピーして自分で直す", data: `a=selfedit&i=${q.i}${q.o ? "&o=1" : ""}` },
          { label: "見送る", data: `a=skip&i=${q.i}${q.o ? "&o=1" : ""}` },
        ],
      )];
    }
    await holdForEditing(post);
    const items = Object.entries(REWRITE_KINDS).map(([k, v]) => ({ label: v.label, data: `a=rw2&i=${q.i}&k=${k}${q.o ? "&o=1" : ""}` }));
    await db.setLineChatState(lineUserId, "rewrite_free", JSON.stringify({ i: q.i, o: q.o ? 1 : 0 }));
    return [textWithQuick(
      "どんなふうに直しますか？\n下から選ぶか、ご希望をそのまま文章で送ってください（例：「クーポンの話を入れて」）。",
      [...items, { label: "やめる", data: "m=cancel" }],
    )];
  }
  if (q.a === "rw2" && q.i && q.k) {
    await db.clearLineChatState(lineUserId);
    const kind = REWRITE_KINDS[q.k];
    if (!kind) return [{ type: "text", text: "選択を読み取れませんでした。" }];
    return rewritePost(user.id, Number(q.i), kind.instruction, !!q.o);
  }

  // ── 設定 ──
  if (q.s === "auto") {
    // ★自動投稿が使えないプランでONにさせない（ONにしても投稿されず、誤解を招くため）
    if (q.v === "on") {
      const { plan } = await planOf(user.id);
      if ((plan?.features.maxAutoPostsPerDay ?? 0) <= 0) {
        const base = process.env.APP_BASE_URL || "https://threads-studio.com";
        return [textWithQuick(planUpgradeExitText(plan?.name, base), [{ label: "プランを見る", data: "s=plan" }, ...MENU_HINT])];
      }
    }
    // ★a= があればそのアカウントだけ（複数アカウント運用のアカウント別設定）
    const target = await ownedAccountOrNull(user.id, q.a);
    if (q.a && !target) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    if (target) await db.updateThreadsAccount(target.id, { autoPostEnabled: q.v === "on" } as any);
    else await db.updateAutoPostSettings(user.id, { autoPostEnabled: q.v === "on" });
    const who = target ? `@${target.threadsUsername} の` : "";
    const a = target ? `&a=${target.id}` : "";
    return [textWithQuick(
      (q.v === "on" ? `${who}自動投稿を始めました。明日から毎日投稿します。` : `${who}自動投稿を止めました。再開したいときは「設定」からどうぞ。`) +
      "\n\n間違えた場合は「元に戻す」を押してください。",
      [{ label: "元に戻す", data: `s=auto&v=${q.v === "on" ? "off" : "on"}${a}` }, ...MENU_HINT],
    )];
  }
  // ── Meta AI 呼びかけ投稿の ON/OFF（shared/metaAiAsk.ts）──
  if (q.s === "metaai") {
    const on = q.v === "on";
    // ★プロ・ビジネスで利用可。ライトにはプラン変更の案内（三上様指示 2026-09-06）
    {
      const { plan } = await planOf(user.id);
      if ((plan?.features.maxAutoPostsPerDay ?? 0) < 2) {
        const base = process.env.APP_BASE_URL || "https://threads-studio.com";
        return [textWithQuick(
          "Meta AI呼びかけ投稿は、プロプラン・ビジネスプランでご利用いただけます。\n" +
          "毎朝10時に「@meta.ai 〇〇の名産品と言えば？」のような呼びかけ文（毎日内容が変わります）をLINEでお届けし、ボタン1つでThreadsアプリから投稿できます。Meta AIがコメントで答えるので、投稿の下に会話ができ、地元の方の目に留まりやすくなります。\n\n" +
          `プランを変更すると、その日からお使いいただけます。\n${base}/pricing?openExternalBrowser=1`,
          [{ label: "プランを見る", data: "s=plan" }, ...MENU_HINT],
        )];
      }
    }
    await db.updateAutoPostSettings(user.id, { metaAiAskEnabled: on });
    // ★「使われていないため停止」も、ONにしたら解く（再開の入口をひとつにする）
    if (on) {
      for (const a of (await db.getThreadsAccountsByUserId(user.id)) as any[]) {
        if (a.metaAiCallPausedAt || a.metaAiCallLightAt) await db.updateThreadsAccount(a.id, { metaAiCallPausedAt: null, metaAiCallLightAt: null, metaAiCallResumedAt: new Date() } as any).catch(() => {});
      }
    }
    return [textWithQuick(
      (on
        ? "Meta AI呼びかけ投稿をONにしました。\n\n" +
          "毎朝10時に「@meta.ai 〇〇の名産品と言えば？」のような呼びかけ文（毎日内容が変わります）を、このLINEにお届けします。" +
          "「Threadsアプリで投稿する」を押すと文章が入った投稿画面が開くので、「投稿」を押すだけです。" +
          "Meta AIがコメントで答えるので、投稿の下に会話ができ、地元の方の目に留まりやすくなります。\n" +
          "※ 自動投稿（API）からだと@meta.aiがメンションにならないため、この1件だけはアプリから投稿していただきます。\n" +
          "※ @meta.ai はThreadsの仕様で段階的に提供されており、まだ使えないアカウントではMeta AIの返事が付きません。"
        : "Meta AI呼びかけ投稿を止めました。") +
      "\n\n間違えた場合は「元に戻す」を押してください。",
      [{ label: "元に戻す", data: `s=metaai&v=${on ? "off" : "on"}` }, ...MENU_HINT],
    )];
  }
  // ── 「自動（確認なし）にしませんか」のお声がけへの返事（server/autoModeNudgeJob.ts）──
  if (q.c === "automode") {
    const { AUTO_MODE_ON_TEXT, AUTO_MODE_KEEP_TEXT } = await import("../shared/autoModeNudge");
    if (q.v === "on") {
      await db.updateAutoPostSettings(user.id, { autoPostRequireApproval: false });
      // アカウント別の上書きが残っていると共通設定が効かないので、そろえる
      for (const a of (await db.getThreadsAccountsByUserId(user.id)) as any[]) {
        if (a.autoPostRequireApproval !== null && a.autoPostRequireApproval !== undefined) {
          await db.updateThreadsAccount(a.id, { autoPostRequireApproval: null } as any).catch(() => {});
        }
      }
      await db.recordAutoModeNudge(user.id, true).catch(() => {});
      return [textWithQuick(AUTO_MODE_ON_TEXT, [{ label: "元に戻す（確認する）", data: "s=appr&v=on" }, ...MENU_HINT])];
    }
    await db.recordAutoModeNudge(user.id, true).catch(() => {});
    return [textWithQuick(AUTO_MODE_KEEP_TEXT, MENU_HINT)];
  }
  // ── 「見送りを押さなければ予定時刻に公開する」（承認ONのまま。忙しくて押せない方向け・2026-09-12）──
  if (q.s === "softappr") {
    const on = q.v === "on";
    await db.updateAutoPostSettings(user.id, { autoPublishIfNoResponse: on, ...(on ? { autoPostRequireApproval: true } : {}) });
    if (on) {
      // 直近の承認待ちで予定時刻を過ぎているものは、いま公開待ちにする（この後の実行で公開）
      try { await db.promoteSoftApprovedDuePosts(); } catch { /* 次の実行で拾う */ }
    }
    return [textWithQuick(
      on
        ? "「見送りしなければ公開」にしました。\n投稿カードは今までどおり届きます。「見送る」を押さない限り、予定時刻にそのまま公開されます。出したくない投稿だけ「見送る」を押してください。\n\n今日の承認待ちの分も、予定時刻を過ぎたものから順に公開されます。"
        : "「見送りしなければ公開」をやめました。これからは「OK」を押した投稿だけ公開されます。",
      [{ label: on ? "元に戻す（OKした分だけ公開）" : "元に戻す（見送りしなければ公開）", data: `s=softappr&v=${on ? "off" : "on"}` }, ...MENU_HINT],
    )];
  }
  if (q.s === "appr") {
    const target = await ownedAccountOrNull(user.id, q.a);
    if (q.a && !target) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    if (target) await db.updateThreadsAccount(target.id, { autoPostRequireApproval: q.v === "on" } as any);
    else await db.updateAutoPostSettings(user.id, { autoPostRequireApproval: q.v === "on" });
    const who = target ? `@${target.threadsUsername} は、` : "";
    const a = target ? `&a=${target.id}` : "";
    return [textWithQuick(
      who + (q.v === "on" ? "公開前に、このトークで確認できるようにしました。" : "確認なしで公開するようにしました。おまかせで毎日投稿されます。") +
      "\n\n間違えた場合は「元に戻す」を押してください。",
      [{ label: "元に戻す", data: `s=appr&v=${q.v === "on" ? "off" : "on"}${a}` }, ...MENU_HINT],
    )];
  }
  if (q.s === "len") {
    const target = await ownedAccountOrNull(user.id, q.a);
    if (q.a && !target) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    const common = (await db.getAutoPostSettings(user.id)) || {};
    const { effectiveAccountSettings } = await import("../shared/accountSettings");
    const prev = target ? effectiveAccountSettings(common as any, target).postLength : ((common as any).postLength || "short");
    const v = q.v === "long" ? "long" : q.v === "alt" ? "alternate" : "short";
    if (target) await db.updateThreadsAccount(target.id, { postLength: v } as any);
    else await db.updateAutoPostSettings(user.id, { postLength: v });
    const jp = (x: string) => (x === "long" ? "長め" : x === "alternate" ? "交互" : "短め");
    const who = target ? `@${target.threadsUsername} の` : "";
    const a = target ? `&a=${target.id}` : "";
    return [textWithQuick(
      `${who}投稿の長さを「${jp(v)}」に変えました。\n\n間違えた場合は「元に戻す」を押してください。`,
      [{ label: `元に戻す（${jp(prev)}）`, data: `s=len&v=${prev === "alternate" ? "alt" : prev}${a}` }, ...MENU_HINT],
    )];
  }
  // ── 投稿の中身についてのご希望を書き方の決まりに入れる確認のボタン（2026-11-03・server/contentRequestFlow.ts） ──
  if (q.s === "crok" || q.s === "crfix" || q.s === "crno") {
    const { handleContentRulePostback } = await import("./contentRequestFlow");
    return handleContentRulePostback(user.id, lineUserId, q);
  }
  // ── 設定で解決できるお問い合わせの確認のボタン（2026-11-04・server/settingRequestFlow.ts） ──
  //   通知（ntok/ntno/ntset/notif）・ホームページの話題（tpok/tpno）・投稿の時刻（fhok/fhno/fhset/mvok/mvno/mvset/stno）
  if (q.s === "ntok" || q.s === "ntno" || q.s === "ntset" || q.s === "notif") {
    const { handleNoticePostback } = await import("./settingRequestFlow");
    return handleNoticePostback(user.id, lineUserId, q);
  }
  if (q.s === "tpok" || q.s === "tpno") {
    const { handleTopicsPostback } = await import("./settingRequestFlow");
    return handleTopicsPostback(user.id, lineUserId, q);
  }
  // 1日の回数（freq＝回数を選ぶ画面／fqset＝ご本人の操作・元に戻す／fqok・fqno＝ご依頼への確認のボタン・2026-11-11 ご質問 #73）
  if (["freq", "fqset", "fqok", "fqno"].includes(String(q.s ?? ""))) {
    const { handleFrequencyPostback } = await import("./settingRequestFlow");
    return handleFrequencyPostback(user.id, lineUserId, q);
  }
  if (["fhok", "fhno", "fhset", "mvok", "mvno", "mvset", "stno"].includes(String(q.s ?? ""))) {
    const { handlePostTimePostback } = await import("./settingRequestFlow");
    return handlePostTimePostback(user.id, lineUserId, q);
  }
  // 「〇〇の話題はいらない」のボタンから、その言葉をそのまま登録する（2026-10-15 ご質問 #57）
  if (q.s === "ngadd") {
    const w = String(q.w || "").trim();
    if (!w || Array.from(w).length > 30) return [textWithQuick("言葉を読み取れませんでした。", [{ label: "NGワードを見る・足す", data: "s=ng" }, ...MENU_HINT])];
    return addNgWords(user.id, q.p ? String(q.p) : null, [w]);
  }
  // ── 書き方の決まり（2026-10-18・shared/ownerRules.ts） ──
  if (q.s === "rule" || q.s === "ruleadd" || q.s === "ruledel") {
    const accts = (await db.getThreadsAccountsByUserId(user.id)).filter((a: any) => a.isActive !== false);
    if (accts.length === 0) return [textWithQuick("先にThreadsアカウントの連携が必要です。", MENU_HINT)];
    const acct: any = q.a ? accts.find((a: any) => String(a.id) === String(q.a)) : accts.length === 1 ? accts[0] : null;
    if (!acct) {
      return [textWithQuick(
        "どのアカウントの書き方の決まりですか？",
        [...accts.slice(0, 10).map((a: any) => ({ label: `@${String(a.threadsUsername || "").slice(0, 18)}`, data: `s=${q.s}&a=${a.id}` })), { label: "やめる", data: "m=cancel" }],
      )];
    }
    if (q.s === "ruleadd") {
      const pending = await db.getLineChatState(lineUserId);
      await db.clearLineChatState(lineUserId);
      if (pending?.state !== "ownerrule_text" || !pending.payload) return [textWithQuick("決まりの文が見つかりませんでした。もう一度「決まり：〜」の形で送ってください。", MENU_HINT)];
      return addOwnerRulesForAccount(user.id, Number(acct.id), String(pending.payload).split(/\r?\n/));
    }
    if (q.s === "ruledel") {
      const i = Number(q.i);
      const rules = parseOwnerRules(acct.ownerRules);
      if (!Number.isInteger(i) || !rules[i]) return [textWithQuick("その決まりは見つかりませんでした（すでに消えている可能性があります）。", [{ label: "書き方の決まり", data: `s=rule&a=${acct.id}` }, ...MENU_HINT])];
      const next = removeOwnerRule(acct.ownerRules, i);
      await db.updateThreadsAccount(Number(acct.id), { ownerRules: next.length ? next.join("\n") : null } as any);
      return [textWithQuick(`「${rules[i]}」を消しました。${next.length ? `残り${next.length}件です。` : "決まりはなくなりました。"}`, [{ label: "書き方の決まり", data: `s=rule&a=${acct.id}` }, ...MENU_HINT])];
    }
    const rules = parseOwnerRules(acct.ownerRules);
    await db.setLineChatState(lineUserId, "ownerrule", String(acct.id));
    const who = accts.length >= 2 ? `@${acct.threadsUsername} の` : "";
    const list = rules.length ? `いまの決まり（${rules.length}件）：\n${rules.map((r, i) => `${i + 1}. ${r}`).join("\n")}\n\n` : "まだ決まりはありません。\n\n";
    return [textWithQuick(
      `${who}書き方の決まりです。\n${list}` +
      `足したい決まりを短い文で送ってください（例：最後は必ず「ご相談はLINEから」で締める／「患者さん」ではなく「お客さま」と書く）。\n` +
      `1つ${OWNER_RULES.maxLen}字まで・${OWNER_RULES.maxRules}件まで。次に作る投稿から毎回守ります。`,
      [...rules.slice(0, 8).map((r, i) => ({ label: `${i + 1}を消す`, data: `s=ruledel&a=${acct.id}&i=${i}` })), { label: "やめる", data: "m=cancel" }],
    )];
  }
  // ── NGワードを消す（2026-10-23）。どのお店の何番目かは押したボタンに入っている ──
  if (q.s === "ngdel") {
    const pj: any = ((await db.getProjectsByUserId(user.id)) || []).find((x: any) => String(x.id) === String(q.p));
    if (!pj) return [textWithQuick("そのお店の情報が見つかりませんでした。", MENU_HINT)];
    const cur = splitNgWords(pj.ngWords);
    const i = Number(q.i);
    if (!Number.isInteger(i) || !cur[i]) {
      return [textWithQuick("その言葉は見つかりませんでした（すでに消えている可能性があります）。", [{ label: "NGワードを見る", data: `s=ng&p=${pj.id}` }, ...MENU_HINT])];
    }
    const removed = cur[i];
    const next = cur.filter((_, k) => k !== i);
    const joined = next.join("、");
    await db.updateProject(pj.id, { ngWords: joined || null } as any);
    // 「絶対に書きたくないこと」の答えにも同じ内容を入れる（修正画面と食い違わせない）
    await (await import("./counselingSync")).syncCounselingFromColumns(pj.id, { ngWords: joined });
    await db.clearLineChatState(lineUserId).catch(() => undefined);
    return [textWithQuick(
      `「${removed}」を、使わない言葉から外しました。次に作る投稿から、この言葉も使うことがあります。${next.length ? `\n残りは${next.length}件です。` : "\n使わない言葉は、いまは登録されていません。"}`,
      [{ label: "NGワードを見る", data: `s=ng&p=${pj.id}` }, ...MENU_HINT],
    )];
  }
  if (q.s === "ng") {
    // ★NGワードはお店の情報ごとに保持している。複数店舗なら、どのお店に登録するかを先に選ぶ
    //   （以前は必ず1件目に登録され、別の店舗の投稿では避けられていなかった。2026-09-04）
    {
      const usable = ((await db.getUserProjects(user.id)) || []).filter(
        (pj: any) => !String(pj.id).startsWith("demo_") && pj.businessType,
      );
      if (usable.length === 0) {
        return [textWithQuick("先に「はじめの設定」でお店の情報をご登録ください。", [{ label: "はじめの設定", data: "m=setup" }, ...MENU_HINT])];
      }
      if (usable.length >= 2 && !q.p) {
        return [textWithQuick(
          "どのお店の投稿で使わない言葉ですか？",
          usable.slice(0, 10).map((pj: any) => ({
            label: String(pj.storeName || pj.title || "お店").slice(0, 16),
            data: `s=ng&p=${pj.id}`,
          })),
        )];
      }
      const pj: any = q.p ? usable.find((x: any) => String(x.id) === String(q.p)) : usable[0];
      if (!pj) return [textWithQuick("そのお店の情報が見つかりませんでした。", MENU_HINT)];
      await db.setLineChatState(lineUserId, "ngword", String(pj.id));
      const who = usable.length >= 2 ? `「${String(pj.storeName || pj.title || "お店")}」で` : "";
      // ★いま登録しているNGワードを見せて、消せるようにする（2026-10-23 三上様「消すボタンも作って」）
      const cur = splitNgWords(pj.ngWords);
      const list = cur.length
        ? `いま登録している使わない言葉（${cur.length}件）：\n${cur.map((w, i) => `${i + 1}. ${w}`).join("\n")}\n消したい言葉は、下の「◯を消す」を押してください。\n\n`
        : "";
      // ★「やめる」を必ず出す。これが無いと、気が変わって別のことを打った言葉が
      //   そのままNGワードとして登録されてしまう。
      return [textWithQuick(
        `${list}${who}投稿で使ってほしくない言葉を足すときは、その言葉を送ってください（いくつかある場合は、読点や改行で区切ってください）。`,
        [...cur.slice(0, 11).map((w, i) => ({ label: `${i + 1}を消す`, data: `s=ngdel&p=${pj.id}&i=${i}` })), { label: "やめる", data: "m=cancel" }],
      )];
    }
  }

  // ── ヘルプ ──
  if (q.h) {
    const t = HELP_TOPICS.find((x) => x.key === q.h);
    // ★選んだ時点でやることが決まっているものは、説明を挟まずそのまま実行する
    if (t?.directPostback) return handlePostback(lineUserId, t.directPostback);
    // 実行できるものは、その場で押せるボタンを先頭に置く（説明だけで終わらせない）
    if (t) return [textWithQuick(t.a, t.action ? [t.action, ...helpQuick()] : helpQuick())];
  }
  return [textWithQuick("うまく受け取れませんでした。下から選んでください。", MENU_HINT)];
}

/**
 * 自由文を処理する。入力待ちの状態があればそれとして扱い、無ければメニューを返す。
 * 連携コード・「解除」は webhook 側で先に処理される。
 */
/**
 * 文章で「取り消して」と届いたときの受け口（2027-01-02）。
 * 対象は、公開前で「24時間以内に承認した」か「今日・これから24時間に出る」投稿だけ。先の日付の予約は巻き込まない。
 * 「全て」とはっきり書かれ件数も合うときはその場で確認待ちへ戻す（いつでも承認し直せる）。
 * 件数が合わない・どれか分からないときは、選べるボタンを出す。対象が無ければ、その旨と公開ずみの消し方を返す。
 */
async function cancelApprovedByText(lineUserId: string, userId: number, wish: { all: boolean; count: number | null }): Promise<unknown[]> {
  const now = Date.now(), day = 24 * 60 * 60 * 1000;
  const mine = (await db.getScheduledPostsByUserId(userId)) as any[];
  const targets = mine
    .filter((p: any) => p.status === "pending")
    .filter((p: any) => (p.approvedAt && now - new Date(p.approvedAt).getTime() < day)
      || (p.scheduledAt && new Date(p.scheduledAt).getTime() < now + day))
    .sort((a: any, b: any) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime())
    .slice(0, 10) as any[];
  if (targets.length === 0) {
    // ★AIに任せると答えが毎回変わるため、予約の実物から決まった返事をする
    const waiting = mine.filter((p: any) => p.status === "awaiting_approval").length;
    return [textWithQuick(
      (waiting > 0
        ? `これから公開される予定の投稿はありません。確認待ちの投稿が${waiting}件ありますが、承認しなければ公開されません。`
        : "これから公開される予定の投稿はありません。") +
      "\n\nすでに公開された投稿を消したい場合は、Threadsアプリでその投稿を開き、右上の「…」から削除してください。" +
      "\n別のご用件でしたら「担当者に聞く」を押してください。",
      [{ label: "担当者に聞く", data: "m=staff" }, ...MENU_HINT].slice(0, 13),
    )];
  }
  const allData = `a=undoall&ids=${targets.map((p) => p.id).join(",")}`;
  const countOk = wish.count === null || wish.count === targets.length;
  if (countOk && (wish.all || wish.count !== null)) return handlePostback(lineUserId, allData);
  const head = (p: any) => Array.from(String(p.postContent || "").replace(/\s+/g, " ")).slice(0, 24).join("");
  return [textWithQuick(
    `これから公開される投稿は${targets.length}件です。取り消すものを選んでください。\n\n` +
    targets.map((p, i) => `${i + 1}. ${fmtJst(p.scheduledAt)}「${head(p)}…」`).join("\n"),
    [
      ...(targets.length > 1 ? [{ label: `${targets.length}件とも取り消す`, data: allData }] : []),
      ...targets.map((p, i) => ({ label: `${i + 1}を取り消す`, data: `a=undoall&ids=${p.id}` })),
      ...MENU_HINT,
    ].slice(0, 13),
  )];
}

export async function handleFreeText(lineUserId: string, text: string): Promise<unknown[] | null> {
  // ★請求書・領収書の受け取り登録（「書類 合言葉」）。会員でない方も送るので、会員の確認より先に受ける（2026-10-18）
  const docs = await tryDocsBind(lineUserId, text);
  if (docs) return docs;

  const user = await db.getUserByLineUserId(lineUserId);

  // ★未連携でも、メールアドレスの入力待ちなら受け付ける（LINE内で連携を完結させる）
  if (!user) {
    const pending = await db.getLineChatState(lineUserId);
    if (pending?.state === "link_email") return sendLinkCodeByEmail(lineUserId, text);
    if (pending?.state === "signup_code") {
      await db.clearLineChatState(lineUserId);
      return referralLink(lineUserId, text);
    }
    if (/^(連携|れんけい|連携する)$/.test(text.trim())) return startLinking(lineUserId);
    // ★紹介コードをそのまま送られることが多いので、メニューを押さなくても受け付ける。
    //   （英数字・ハイフン・アンダースコアだけの短い文字列＝コードの見た目）
    if (looksLikeReferralCode(text)) return referralLink(lineUserId, text);
    return notLinked();
  }

  // ★ご契約が終わった方の打ち言葉は、ご質問としてだけ受ける（書き直し・設定・URL登録などの有料の機能は動かさない・2026-10-03）
  if (await isEndedCustomerSafe(user.id)) {
    // ★「担当者に聞く」のあとに打たれた文は、待ち状態を消す前に担当者へ届ける（消すと自動応答に流れて届かなかった・2026-10-04 点検）
    const endedSt = await db.getLineChatState(lineUserId).catch(() => null);
    await db.clearLineChatState(lineUserId).catch(() => undefined);
    if (endedSt?.state === "staff_message" && !/^(やめる|中止|キャンセル)$/.test(text.trim())) {
      return await forwardToStaff(user.id, lineUserId, text.slice(0, 2000), endedSt.payload ? Number(endedSt.payload) : undefined);
    }
    // ★紹介コード・クーポンは受ける（再開の入口を塞がない・2026-10-04 点検）
    if (looksLikeReferralCode(text)) return referralLink(lineUserId, text.trim(), user.id);
    return (await autoAnswer(user.id, lineUserId, text, { allowRules: false })) ?? [endedReply()];
  }

  const st = await db.getLineChatState(lineUserId);

  // ★「はじめの設定」の最初、何のための発信かを打って答えられた場合（2026-09-11）。
  //   ボタンだけの受け付けだったため、打たれた文章はご質問として自動応答に流れ、
  //   設定はいつまでも始まっていなかった。打ち言葉でも受け取り、選べない文なら
  //   ご質問に流さずもう一度ボタンをお出しする。
  if (st?.state === "counseling_mode") {
    const t = text.trim();
    if (/^(やめる|中止|キャンセル|戻る|もどる)$/.test(t)) {
      await db.clearLineChatState(lineUserId);
      return [textWithQuick("はじめの設定をやめました。またいつでもお声がけください。", MENU_HINT)];
    }
    // ★ここでご質問をされた方を閉じ込めない。待ち状態をやめて、いつもどおりお答えする。
    const looksLikeQuestion = /[?？]$/.test(t)
      || /(ですか|でしょうか|教えて|わかりません|分かりません|できますか)/.test(t);
    if (looksLikeQuestion) {
      await db.clearLineChatState(lineUserId);
    } else {
      let accountId: number | null = null;
      try { accountId = JSON.parse(st.payload || "{}").accountId ?? null; } catch { accountId = null; }
      const a = accountId ? `&a=${accountId}` : "";
      // ★数字は「1」「2」だけを選択として扱う（文章の中の数字は選択ではない。
      //   「開院10年・のべ8000人」が「1」に当たって勝手に進んでいた）。
      const mode = /^(1|１|一)$/.test(t) ? "store"
        : /^(2|２|二)$/.test(t) ? "personal"
        : /(個人|ファン|自分の名前)/.test(t) ? "personal"
        : /(店|集客|来店|お客|客)/.test(t) ? "store"
        : null;
      if (mode) return handlePostback(lineUserId, `c=start&mode=${mode}${a}`);
      return [textWithQuick(
        "どちらの発信か、下の2つから選んでください。\n" +
        "・お店の集客：お客様に来てもらうための発信\n" +
        "・個人にファンをつける：ご自身の名前での発信\n\n" +
        "「お店」「個人」と打っていただいても進みます。",
        [
          { label: "お店の集客", data: `c=start&mode=store${a}` },
          { label: "個人にファンをつける", data: `c=start&mode=personal${a}` },
        ],
      )];
    }
  }

  // ★「はじめの設定」を開いたまま、投稿のご依頼を送られた場合（2026-11-02 お客様：設定を開いた6分後から
  //   「○日の18時頃 この投稿をお願いします」を6通送ったが、すべて設定の答えとして受け取られて予約にならなかった）。
  //   「投稿してください」の行がはっきりあるものだけ予約へ回す（設定の途中経過は setLineChatState が控えに残す）。
  if (st?.state === "counseling" && st.payload) {
    const req = parsePostRequest(text);
    if (req?.asked) {
      const offered = await offerPostFromText(lineUserId, user.id, req.body, req.want);
      if (offered) return offered;
    }
  }

  if (st?.state === "counseling" && st.payload) {
    try {
      const cs: CounselingState = JSON.parse(st.payload);
      // ★「続きから」を押さずに、そのまま次の文章を送られた場合。
      //   お預かりしていた文章は、いま届いた文章に置き換わる（同じ質問への答えなので）。
      //   消しておかないと、あとで「続きから」を押されたときに二重に反映される。
      if (cs.pending) {
        cs.pending = null;
        await db.setLineChatState(lineUserId, "counseling", JSON.stringify(cs));
      }
      const qs = questionsFor(cs.mode, cs.answers, cs.quick);
      // ★最初の「ホームページのURL」を待っている状態
      if (cs.awaitingUrl) return await receiveWebsiteUrl(lineUserId, cs, text);
      // ★「一言でいうと」の書き直しを待っている状態
      if (cs.awaitingOneLine) {
        const t = text.trim();
        cs.awaitingOneLine = false;
        if (!/^(戻る|もどる|やめる|中止|キャンセル)$/.test(t)) cs.oneLine = t.slice(0, 120);
        cs.step = qs.length;
        cs.editing = null;
        await db.setLineChatState(lineUserId, "counseling", JSON.stringify(cs));
        return reviewCounseling(cs);
      }
      // 全問終わって確認画面を出している状態で数字が来たら「その項目を直す」
      const atReview = cs.step >= qs.length && (cs.editing === null || cs.editing === undefined);
      const num = Number(text.trim());
      if (atReview && Number.isInteger(num) && num >= 1 && num <= qs.length) {
        cs.editing = num - 1;
        cs.step = num - 1;
        await db.setLineChatState(lineUserId, "counseling", JSON.stringify(cs));
        return askQuestion(cs);
      }
      // ★確認画面でも「やめる」で抜けられるようにする。
      //   はじめの設定を始めるときに「途中でやめたいときは『やめる』と送ってください」と
      //   ご案内しているのに、最後の確認画面だけ効かず、ボタンを押すまで抜け出せなかった。
      if (atReview && /^(やめる|中止|キャンセル)$/.test(text.trim())) {
        await db.clearLineChatState(lineUserId);
        await clearCounselingBackup(lineUserId);
        return [textWithQuick("はじめの設定を中断しました。「はじめの設定」からいつでも再開できます。", MENU_HINT)];
      }
      // ★「はい」で登録できるようにする。
      //   「この内容でよろしければ」とお尋ねしているので、ボタンを押さずに
      //   「はい」「大丈夫です」とお答えになる方が多い。以前は登録されず、
      //   確認画面がそのまま出し直されるだけで、伝わっていないことにも気づけなかった。
      if (atReview && /^(登録|登録する|登録して|これで登録|この内容で登録|確定|保存|はい|はいお願いします|OK|OKです|これでOK|大丈夫|大丈夫です|いいです|これでいい|これでいいです|これでお願いします|お願いします|この内容で)$/i.test(text.trim())) {
        return saveCounselingFromChat(user.id, lineUserId, cs);
      }
      if (atReview) {
        // ★聞き取れなかったときに確認画面を丸ごと出し直すと、長い文章が3通も
        //   届くだけで「伝わらなかった」ことが分からない。短くやることをお伝えする。
        return [textWithQuick(
          "すみません、そのお返事は読み取れませんでした。\n\n" +
          "・この内容で進めてよければ「登録する」\n" +
          "・直したい項目があれば、その番号（1〜" + qs.length + "）を送ってください\n" +
          "・やめる場合は「やめる」と送ってください",
          [
            { label: "この内容で登録する", data: "c=save" },
            { label: "一言を書き直す", data: "c=oneline" },
            { label: "直す", data: "c=edit" },
          ],
        )];
      }
      return await advanceCounseling(user.id, lineUserId, cs, text);
    } catch {
      await db.clearLineChatState(lineUserId);
      return [textWithQuick("設定の途中で問題が起きました。「はじめの設定」からやり直してください。", MENU_HINT)];
    }
  }
  // ★「お知らせ・告知を出す」のあとに送られた文は、告知の文として預かり、出す日を選んでいただく（2026-11-19）
  if (st?.state === "announce_text") {
    await db.clearLineChatState(lineUserId);
    const t = text.trim();
    if (/^(やめる|中止|キャンセル|戻る|もどる)$/.test(t)) return [textWithQuick("承知しました。やめました。", MENU_HINT)];
    // ご質問を打たれた方は閉じ込めない（下のいつもの受け口へ流す）
    const looksLikeQuestion = /[?？]$/.test(t) || /(ですか|でしょうか|教えて|わかりません|分かりません|できますか)$/.test(t);
    if (!looksLikeQuestion && Array.from(t).length >= 10) {
      const offered = await offerPostFromText(lineUserId, user.id, t.slice(0, 1000));
      if (offered) return offered;
    }
  }
  if (st?.state === "staff_message") {
    await db.clearLineChatState(lineUserId);
    if (/^(やめる|中止|キャンセル)$/.test(text.trim())) {
      return [textWithQuick("承知しました。中止しました。", MENU_HINT)];
    }
    const forwarded = await forwardToStaff(user.id, lineUserId, text.slice(0, 2000), st.payload ? Number(st.payload) : undefined);
    // ★「担当者に聞く」を押したあとに、投稿の材料そのものを送ってこられることがある。
    //   2026-09-19 プレステージ様（ご質問 #40）は、こちらがお願いした採用の材料
    //   （入社された方のお声・入社後の場面・代表のお考え・店舗ごとの雰囲気・数字）を
    //   すべて書いてくださったのに、担当者への連絡としてだけ残り、
    //   「実績として登録」が一度も出ないため**投稿には使われないまま**だった。
    //   担当者へお届けするのは変えず、その場で登録もできるようにする。
    if (looksLikeMaterialOnly(text) && await stashMaterial(lineUserId, user.id, text)) {
      forwarded.push(textWithQuick(
        "いただいた内容は、そのまま「お店の情報」に足せます。\n" +
        "下の「実績として登録」を押していただくと、明日からの投稿で使えるようになります" +
        "（登録されていない話をAIが作ることはありません）。\n\n" +
        "担当者からのお返事は、このままこのトークにお送りします。",
        [{ label: "実績として登録", data: "c=addproof" }, { label: "お店の情報", data: "m=profile" }, ...MENU_HINT],
      ));
    }
    return forwarded;
  }

  // ★入力待ちの途中で「やめる」と打たれたら、その言葉を内容として使わずに抜ける。
  //   （NGワード待ち・書き直し待ちでこれが無く、「やめる」がそのまま
  //     NGワードや書き直し指示として使われてしまっていた）
  if ((st?.state === "ngword" || st?.state === "ownerrule" || st?.state === "rewrite_free" || st?.state === "self_edit" || st?.state === "comment_self_edit" || st?.state === "set_line_url" || st?.state === "set_call_focus" || st?.state === "ideal_posts" || st?.state === "skip_reason") &&
      /^(やめる|中止|キャンセル|戻る|終わり|終了)$/.test(text.trim())) {
    await db.clearLineChatState(lineUserId);
    return [textWithQuick("わかりました。中止しました。", MENU_HINT)];
  }
  // ── 公式LINEのURL登録：送られてきたURLを保存する ──
  if (st?.state === "set_line_url" && st.payload) {
    // payload は {p: projectId, k: 種類}。古い形式（projectIdの文字列だけ）も受ける。
    let projectId = String(st.payload);
    let kind = "line";
    try {
      const parsed = JSON.parse(String(st.payload));
      if (parsed && typeof parsed === "object" && parsed.p) { projectId = String(parsed.p); kind = String(parsed.k || "line"); }
    } catch { /* 旧形式はそのまま */ }
    const raw = text.trim();
    let parsedUrl: URL | null = null;
    try { parsedUrl = new URL(raw); } catch { parsedUrl = null; }
    if (!parsedUrl || !/^https?:$/.test(parsedUrl.protocol)) {
      return [{ type: "text", text: "URLの形になっていないようです。https:// から始まるURLをそのまま送ってください。\nやめる場合は「やめる」と送ってください。" }];
    }
    await db.clearLineChatState(lineUserId);
    return await saveProjectLink(user.id, projectId, kind, raw);
  }
  // ── 得意分野の登録：送られてきた言葉をアカウントに保存する ──
  if (st?.state === "set_call_focus" && st.payload) {
    let accountId = 0;
    try { accountId = Number(JSON.parse(String(st.payload)).a); } catch { accountId = 0; }
    const accts: any[] = await db.getActiveThreadsAccounts(user.id);
    const acct: any = accts.find((a: any) => Number(a.id) === accountId);
    if (!acct) { await db.clearLineChatState(lineUserId); return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)]; }
    const raw = text.trim().replace(/[。．]$/, "");
    const clear = /^(なし|無し|消す|削除)$/.test(raw);
    if (!clear && (raw.length === 0 || raw.length > 12 || /https?:|\n/.test(raw))) {
      return [{ type: "text", text: "12文字以内の短い言葉で送ってください（例：ダイエット）。\nやめる場合は「やめる」と送ってください。" }];
    }
    await db.clearLineChatState(lineUserId);
    await db.updateThreadsAccount(accountId, { callFocus: clear ? null : raw } as any);
    let sample = "";
    try {
      const { buildMetaAiCallPostOfKind } = await import("../shared/metaAiAsk");
      const pjs: any[] = ((await db.getUserProjects(user.id)) || []).filter((pj: any) => !String(pj.id).startsWith("demo_") && pj.businessType && pj.area);
      const pj: any = (acct.defaultProjectId && pjs.find((x: any) => String(x.id) === String(acct.defaultProjectId))) || pjs[0];
      if (pj) { const src = { storeName: pj.storeName, businessType: pj.businessType, area: pj.area, localTerms: pj.localTerms, target: pj.target, mainProblem: pj.mainProblem, focus: clear ? null : raw }; sample = buildMetaAiCallPostOfKind(src, "merit") || buildMetaAiCallPostOfKind(src, "strength") || ""; }
    } catch { sample = ""; }
    return [textWithQuick(
      (clear ? `@${acct.threadsUsername} の得意分野を消しました。` : `@${acct.threadsUsername} の得意分野を「${raw}」にしました。`) +
      "\n明日の朝10時の呼びかけ文から反映されます。" + (sample ? `\n\n例：${sample}` : ""),
      [{ label: "別のアカウントも登録", data: "c=focus" }, ...MENU_HINT],
    )];
  }
  // ── 一部修正：送られてきた全文で、そのまま置き換える ──
  // ── 理想の投稿（文体のお手本）の受け取り ──
  if (st?.state === "ideal_posts" && st.payload) {
    const projectId = String(st.payload);
    const pieces = text.split(/\n\s*\n|\n-{3,}\n/).map((s) => s.trim()).filter((s) => Array.from(s).length >= 20);
    if (pieces.length === 0) {
      return [{ type: "text", text: "短すぎるようです。投稿の文章をそのまま貼って送ってください（20文字以上）。\nやめる場合は「やめる」と送ってください。" }];
    }
    await db.clearLineChatState(lineUserId);
    const pj: any = await db.getProjectById(projectId);
    if (!pj || pj.userId !== user.id) return [textWithQuick("お店の情報が見つかりませんでした。", MENU_HINT)];
    const total = await db.appendStyleSamples(projectId, pieces.slice(0, 5));
    return [textWithQuick(
      `${pieces.slice(0, 5).length}本をお手本として登録しました（合計 ${total} 本）。\n` +
      "明日の投稿から、この書き方（言葉づかい・長さ・改行の癖）に寄せて作ります。内容は登録いただいたお店の情報だけで書きます。",
      [{ label: "もう1本足す", data: `c=ideal&p=${projectId}` }, ...MENU_HINT],
    )];
  }
  // ── コメント返信の文案を自分で直した文が届いた（2026-11-08）──
  //   その場では送らない。直した文でカードを出し直し、「この文で送る」を押していただく
  if (st?.state === "comment_self_edit" && st.payload) {
    let a = 0, c = "";
    try { const p = JSON.parse(st.payload); a = Number(p.a); c = String(p.c || ""); } catch { /* 下で弾く */ }
    const next = text.trim();
    if (Array.from(next).length > 500) {
      return [{ type: "text", text: `文字数が${Array.from(next).length}字あります。Threadsは1件500字までのため、${Array.from(next).length - 500}字ほど削って、もう一度お送りください。` }];
    }
    if (Array.from(next).length < 2) {
      return [{ type: "text", text: "内容が短すぎるようです。文案をコピーして直したものをお送りください。やめる場合は「やめる」と送ってください。" }];
    }
    await db.clearLineChatState(lineUserId);
    const acct: any = a ? await db.getThreadsAccountById(a) : null;
    if (!acct || acct.userId !== user.id || !c) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
    const cm: any = await (await fetch(`https://graph.threads.net/v1.0/${encodeURIComponent(c)}?fields=id,text,username,shortcode&access_token=${acct.accessToken}`)).json().catch(() => null);
    if (!cm?.id) return [textWithQuick("そのコメントが見つかりませんでした（削除された可能性があります）。", MENU_HINT)];
    const { buildCommentReplyCards } = await import("./commentReply");
    const cards = (await buildCommentReplyCards([{ accountId: Number(acct.id), accountUsername: String(acct.threadsUsername), hasReplyScope: !(acct.hasReplyScope === false || acct.hasReplyScope === 0), commentId: String(cm.id), shortcode: cm.shortcode ?? null, commenter: cm.username ?? null, commentText: String(cm.text || ""), draft: next, spam: false }])) as any[];
    const scope = !(acct.hasReplyScope === false || acct.hasReplyScope === 0);
    return [
      { type: "text", text: scope ? "直した文でカードを作りました。よろしければ「この文で送る」を押してください。" : "直した文でカードを作りました。「Threadsアプリで返信する」を押すと、この文が入った返信画面が開きます。" },
      cards[0],
    ];
  }
  if (st?.state === "self_edit" && st.payload) {
    let postId = 0, one = false;
    try { const p = JSON.parse(st.payload); postId = Number(p.i); one = !!p.o; } catch { postId = Number(st.payload); }
    const next = text.trim();
    // Threadsの1投稿上限（500字）。超えたら状態を保ったまま、削ってもらう
    if (Array.from(next).length > 500) {
      return [{ type: "text", text: `文字数が${Array.from(next).length}字あります。Threadsは1投稿500字までのため、${Array.from(next).length - 500}字ほど削って、もう一度お送りください。` }];
    }
    if (next.length < 10) {
      return [{ type: "text", text: "内容が短すぎるようです。全文をコピーして直したものをお送りください。やめる場合は「やめる」と送ってください。" }];
    }
    await db.clearLineChatState(lineUserId);
    const post = await ownedPost(user.id, postId);
    if (!post) return [{ type: "text", text: "その投稿が見つかりませんでした。" }];
    if (post.status !== "awaiting_approval") {
      return [textWithQuick("この投稿はすでに確認が終わっています。", MENU_HINT)];
    }
    // ★「直す前」を残す。何をどう直されたかを、翌日以降の投稿に活かすため（shared/postPreference.ts）。
    //   すでに直したことのある投稿は、いちばん最初のAIの文を残す（直した文で上書きしない）。
    await db.updateScheduledPost(postId, {
      postContent: next,
      ...((post as any).originalContent ? {} : { originalContent: post.postContent || null }),
      editedByUserAt: new Date(),
    } as any);
    return [
      { type: "text", text: `直しました。この内容でよろしければ「これで投稿する」を押してください。\n${(await import("@shared/postPreference")).EDIT_LEARN_NOTE}` },
      { type: "text", text: next },
      textWithQuick("さらに直す場合は「一部修正」を押してください。", [
        { label: "これで投稿する", data: `a=ok&i=${postId}${one ? "&o=1" : ""}` },
        { label: "一部修正", data: `a=selfedit&i=${postId}${one ? "&o=1" : ""}` },
        { label: "やめる", data: "m=cancel" },
      ]),
    ];
  }
  if (st?.state === "rewrite_free" && st.payload) {
    await db.clearLineChatState(lineUserId);
    let postId = 0, one = false;
    try {
      const p = JSON.parse(st.payload);
      postId = Number(p.i); one = !!p.o;
    } catch { postId = Number(st.payload); }
    return rewritePost(user.id, postId, text.slice(0, 200), one);
  }
  // ── 3案を見送った理由を、文章で受け取る（2026-09-24）──
  if (st?.state === "skip_reason" && st.payload) {
    let p: { a?: number; g?: string | null; i?: number | null } = {};
    try { p = JSON.parse(String(st.payload)); } catch { p = {}; }
    await db.clearLineChatState(lineUserId);
    const reasonText = text.trim().slice(0, 1000);
    if (p.a && reasonText) {
      try {
        await db.createSkipFeedback({ userId: user.id, threadsAccountId: Number(p.a), choiceGroupId: p.g ?? null, postId: p.i ?? null, reason: "text", reasonText });
      } catch (e) { console.error("[LineChat] 見送りの理由（文章）を記録できませんでした:", e); }
      await notifySkipReason(user, Number(p.a), "text", reasonText);
    }
    const { skipReasonThanks } = await import("@shared/declinedPatterns");
    return [textWithQuick(skipReasonThanks("text", reasonText), MENU_HINT)];
  }
  if (st?.state === "ngword") {
    // ★入力待ちのあいだに、言葉ではなく文章（投稿文・別のご用件）が届くことがある。
    //   そのまま登録すると、文章まるごとが「使わない言葉」になり、
    //   以後の投稿がその一文を避けようとしておかしくなる。
    //   登録せずに聞き直す（状態は消さない。「やめる」で抜けられる）。
    if (isPastedContent(text)
        || text.split(/\r?\n/).filter((l) => l.trim()).length >= 3
        || Array.from(text).length > 60) {
      return [textWithQuick(
        "いまは「使ってほしくない言葉」をお待ちしています。\n" +
        "文章ではなく、避けたい言葉だけをお送りください（例：化繊、岡山市北区京橋町）。\n" +
        "別のご用件でしたら、下の「やめる」を押してください。",
        [{ label: "やめる", data: "m=cancel" }],
      )];
    }
    await db.clearLineChatState(lineUserId);
    const words = text.split(/[、,\n]/).map((w) => w.trim())
      // 1語が長すぎるものは言葉ではなく文章。登録しても避けようがないので落とす。
      .filter((w) => w && Array.from(w).length <= 30).slice(0, 20);
    if (words.length === 0) return [textWithQuick("言葉を読み取れませんでした。", MENU_HINT)];
    // どのお店かは、入力をお願いしたときに payload へ入れてある（複数店舗対応）。
    return addNgWords(user.id, st.payload ? String(st.payload) : null, words);
  }

  // ── 投稿の中身のご希望を「直して登録する」のあとの、決まりの文の入力待ち（2026-11-03） ──
  if (st?.state === "content_rule_fix") {
    const { handleContentRuleFixText } = await import("./contentRequestFlow");
    return handleContentRuleFixText(user.id, lineUserId, st.payload, text);
  }

  // ── 書き方の決まりの入力待ち（「書き方の決まり」ボタンのあと） ──
  if (st?.state === "ownerrule" && st.payload) {
    if (isPastedContent(text) || text.split(/\r?\n/).filter((l) => l.trim()).length >= 4) {
      return [textWithQuick(
        "いまは「書き方の決まり」をお待ちしています。\n" +
        `投稿文ではなく、決まりを短い文でお送りください（1つ${OWNER_RULES.maxLen}字まで。いくつかある場合は改行で区切ってください）。\n` +
        "別のご用件でしたら、下の「やめる」を押してください。",
        [{ label: "やめる", data: "m=cancel" }],
      )];
    }
    await db.clearLineChatState(lineUserId);
    return addOwnerRulesForAccount(user.id, Number(st.payload), text.split(/\r?\n/));
  }

  // 「メニュー」「使い方」などのキーワードにも反応する
  const t = text.trim();
  // ── 「決まり：〜」で、書き方の決まりをその場で足す（2026-10-18） ──
  {
    const rule = parseOwnerRuleMessage(t);
    if (rule) {
      const accts = (await db.getThreadsAccountsByUserId(user.id)).filter((a: any) => a.isActive !== false);
      if (accts.length === 0) return [textWithQuick("先にThreadsアカウントの連携が必要です。", MENU_HINT)];
      if (accts.length === 1) return addOwnerRulesForAccount(user.id, Number(accts[0].id), rule.split(/\r?\n/));
      await db.setLineChatState(lineUserId, "ownerrule_text", rule);
      return [textWithQuick(
        "どのアカウントの決まりにしますか？",
        [...accts.slice(0, 10).map((a: any) => ({ label: `@${String(a.threadsUsername || "").slice(0, 18)}`, data: `s=ruleadd&a=${a.id}` })), { label: "やめる", data: "m=cancel" }],
      )];
    }
  }
  if (/^(メニュー|めにゅー|menu)$/i.test(t)) return [textWithQuick("どれをご覧になりますか？", MENU_HINT)];
  // ★「告知」の一言で、告知の出し方の案内を返す（2026-11-19・みなさんのメニューにはボタンを足さない）
  if (wantsAnnounce(t)) return handlePostback(lineUserId, "m=announce");
  // ★「先ほどの3件全て取り消す」は、予約の実物を見て答える（2027-01-02 ご質問 #86）
  {
    const wish = wantsCancelApproved(t);
    if (wish) return cancelApprovedByText(lineUserId, user.id, wish);
  }
  if (wantsTodayPosts(t)) return handlePostback(lineUserId, "m=posts");
  if (/^(設定|せってい)$/.test(t)) return handlePostback(lineUserId, "m=settings");
  if (/^(追加|ついか)$/.test(t)) return issueStaffLinkCode(user.id);
  // ★「Zoom希望」とお送りくださいとご案内しているのに、受け取り口が無く
  //   「ご用件を下から選んでください」で終わっていた（2026-09-10 夜間整備で検出）。
  //   担当者へお伝えする経路に乗せ、朝の報告で日程調整として拾えるようにする。
  // ★Zoomの日程が決まった後の「URLを教えて」などは、長さに関わらず担当者へ（2026-10-01 川邊様 #51）。
  //   送ったURLが記録にあれば、その場でお返しする。
  if (/(zoom|ズーム|ずーむ)/i.test(t)) {
    const { isZoomThread, latestZoomUrl, zoomFollowUpAckText } = await import("../shared/zoomScheduling");
    const recent = await db.getRecentSupportQuestionsByUser(user.id, 240, 10).catch(() => []);
    if ((recent || []).some((r: any) => isZoomThread(r))) {
      await forwardToStaff(user.id, lineUserId, `【Zoom日程】Zoomについてのご連絡です。（お客様の文面：${t}）`);
      return [textWithQuick(zoomFollowUpAckText(latestZoomUrl(recent || []), t), MENU_HINT)];
    }
  }
  if (/(zoom|ズーム|ずーむ)/i.test(t) && Array.from(t).length <= 120) {
    await forwardToStaff(user.id, lineUserId, `【Zoom希望】画面を一緒に見ながらの説明をご希望です。（お客様の文面：${t}）`);
    return [textWithQuick(
      "承りました。Zoomで画面を一緒に見ながら進めます（プロプラン以上・期間限定・初回30分）。\n" +
      "担当者から、このトークに日程のご相談をお送りします。ご都合のよい曜日・時間帯があれば、続けてお送りください。\n\n" +
      "お急ぎの場合は、お困りの画面のスクリーンショットをこのトークに送っていただければ、先に文字でお答えします。",
      MENU_HINT,
    )];
  }
  // ★Zoomの日程のお返事（「平日12:30ごろが希望です」）は、自動応答に回さず担当者へ（2026-09-28 川邊様 #47：
  //   投稿の時間のご質問と取り違え「投稿時刻は指定できません」と返していた）。直近96時間にZoomのやりとりがある方だけ。
  {
    const { looksLikeScheduleReply, isZoomThread, ZOOM_SCHEDULE_ACK_TEXT } = await import("../shared/zoomScheduling");
    if (looksLikeScheduleReply(t)) {
      const recent = await db.getRecentSupportQuestionsByUser(user.id).catch(() => []);
      if ((recent || []).some((r: any) => isZoomThread(r))) {
        await forwardToStaff(user.id, lineUserId, `【Zoom日程】日程のお返事です。（お客様の文面：${t}）`);
        return [textWithQuick(ZOOM_SCHEDULE_ACK_TEXT, MENU_HINT)];
      }
    }
  }
  // ★担当者が「〜を一言お知らせください」とお願いした後のお返事は、自動応答に回さず担当者へ（2026-09-29 川邊様 #50：
  //   「もう一つが『骨盤底筋などのインナーマッスル』でお願いします」に「はじめの設定から登録を」と自動で返していた）。
  {
    const { isAwaitingStaffAnswer, STAFF_ANSWER_ACK_TEXT } = await import("../shared/awaitingStaffAnswer");
    let recent: any[] = [];
    try { recent = (await db.getRecentSupportQuestionsByUser(user.id, 48)) ?? []; } catch { recent = []; }
    if (isAwaitingStaffAnswer(recent)) {
      await forwardToStaff(user.id, lineUserId, `【担当者へのお返事】担当者のお願いへのお返事です。（お客様の文面：${t}）`);
      return [textWithQuick(STAFF_ANSWER_ACK_TEXT, MENU_HINT)];
    }
  }
  // ★紹介コードをそのまま送られた場合は、その場で適用して料金ページへご案内する。
  if (looksLikeReferralCode(t)) return referralLink(lineUserId, t, user.id);

  // ★「はじめの設定」の途中で時間が空いた場合、この文章は回答の続きであることが多い。
  //   ご質問として扱ってしまうと、お客様が書いた回答がそのまま失われる。
  //   （実際に、5問答えた方の続きの回答が「お答えできないご質問」になっていた）
  {
    const unfinished = await unfinishedCounseling(lineUserId);
    if (unfinished) return offerCounselingResume(lineUserId, unfinished, t);
  }

  // ★文章でのご質問は、まず自動でお答えする。
  //   （以前は「料金」などの言葉に反応して料金ページのリンクを返すだけで、
  //     「プロプランは何アカウントまで？」のような具体的なご質問に答えられていなかった）
  //   自動で答えられなかったときだけ、下のキーワード案内にまわす。
  // ★送っていただいた文章が、その方ご自身の投稿そのものであることがある
  //   （投稿カードの本文をコピーして、ボタンを押さずに送り返される）。
  //   「投稿の材料をお預かりします」ではなく、その投稿に対してできることをお出しする。
  {
    // ★直して送り返された文は、ボタンを押していなくても、その投稿の修正として反映する（2026-10-08 プレステージ様：
    //   1行目を直して送られた文が「投稿の材料」として預かられ、投稿は直す前の文のまま公開された）
    const near = await db.findOwnPostBySimilarity(user.id, t).catch(() => null);
    if (near && !near.identical && (near.post.status === "awaiting_approval" || near.post.status === "pending")) {
      return await applyPastedEdit(user.id, near.post, t);
    }
    const own = (near?.post as any) ?? await db.findOwnRecentPostByContent(user.id, t);
    if (own) return replyToOwnPost(own, near ? !near.identical : false);
  }

  // ★設定で解決できるお問い合わせ（2026-11-04 三上様「このような問い合わせが来たら、自動的に対応するように」・
  //   shared/settingRequest.ts・server/settingRequestFlow.ts）。確認のボタンを押していただいてから変える。
  //   ・通知を止めたい／戻したい（「投稿結果を送らないで」）…下の「〇〇はいらない」（投稿の中身のご希望）より先に見る
  //   ・ホームページのURL＋「これを元に投稿を」…ページの見出しから話題を拾い、ネタ帳に入れる
  //   ・1日の回数（「1日1回に変更して下さい」・2026-11-11）
  //   ・自動投稿の時刻（「自動は12時に」「15時の予約を12時に」「5日の12時にお願いします」）…本文つきは下の parsePostRequest へ
  //   11/3 は「5日(木)12:00にお願いします」を自動の答えが Zoom のご希望と取り違えていた。
  {
    const { trySettingRequest } = await import("./settingRequestFlow");
    const sr = await trySettingRequest({ userId: user.id, lineUserId, text: t });
    if (sr) return sr;
  }

  // ★投稿の中身についてのご希望（「〇〇の話題はいらない」「〇〇を勧めたい」「絵文字を減らして」）は、
  //   書き方の決まりの文に整えて「登録する」ボタンをお出しする（2026-11-03 三上様「自動的にきちんと反映できるように」）。
  //   10/12・10/14 は自動の返事（「担当者が登録します」「NGワードをご自身で」）で終わり、だれも設定に入れなかった。
  //   判定は shared/contentRequest.ts（規則だけ・短い文だけ）。アカウントが無い方は下の今までの受け口へ。
  {
    const { detectContentRequest } = await import("../shared/contentRequest");
    const cr = detectContentRequest(t);
    if (cr) {
      const { offerContentRules } = await import("./contentRequestFlow");
      const offered = await offerContentRules({ userId: user.id, lineUserId, question: t, request: cr });
      if (offered) return offered;
    }
  }

  // ★「〇〇という言い方はやめてほしい」は、NGワードのご登録で解決する。
  //   以前は自動応答が「設定メニューから登録できます」と説明するだけで、
  //   お客様がもう一度メニューをたどる必要があった（2026-09-06 ご質問 #10。
  //   ご登録は今も行われていない）。その場で言葉の入力までお通しする。
  // ★「〇〇の話題はいらない」は、言葉を取り出して登録ボタンを出す（2026-10-15 ご質問 #57。
  //   自動応答が「設定からNGワードを登録してください」と説明するだけで、ご登録されずに終わっていた）
  {
    const unwanted = unwantedTopicWord(t);
    if (unwanted) return offerNgWordFromTopic(user.id, unwanted);
  }
  if (wantsNgWord(t)) return handlePostback(lineUserId, "s=ng");

  // ★送っていただいた投稿の文章は、そのまま予約できるようにする（2026-11-01 三上様指示・shared/linePostRequest.ts）。
  //   以前は「そのまま投稿されることはありません」と返すだけで、告知はグループLINEなど別の経路で担当者が予約していた。
  {
    const req = parsePostRequest(t);
    if (req) {
      const offered = await offerPostFromText(lineUserId, user.id, req.body, req.want);
      if (offered) return offered;
    }
  }

  // ★投稿文の貼り付けは、ご質問として自動応答に回さない（的外れな返事・担当者への誤通知を防ぐ）
  if (isPastedContent(t)) return replyToRequest("pasted", null, await stashMaterial(lineUserId, user.id, t));

  // ★Meta AI（@meta.ai）のご質問は、決まった案内をそのまま出す（2026-09-05）。
  //   「Meta AIの返信」と送るだけで非表示の手順が出る、と配信で案内している。
  if (/meta\s*ai|メタ\s*ai|メタエーアイ|@meta\.ai/i.test(t) && Array.from(t).length <= 60) {
    const wantsToUse = /(使|活用|目立|投稿に|聞く返信|ON|オン)/i.test(t) && !/(返信が|付いた|ついた|消|非表示|ブロック|ミュート)/.test(t);
    return handlePostback(lineUserId, wantsToUse ? "h=metaai_ask" : "h=metaai_reply");
  }

  // ★URLだけを送ってこられたとき。
  //   「ご案内先URLを登録してください」とお伝えしたあと、メニューを通さずに
  //   URLをそのまま貼られることがある。以前は「お答えできないご質問でした」と
  //   返していて、せっかく送っていただいたURLが失われていた
  //   （2026-09-06 比嘉様が公式LINEのURLを送ってこられた）。
  {
    const only = t.trim();
    let u: URL | null = null;
    try { u = new URL(only); } catch { u = null; }
    if (u && /^https?:$/.test(u.protocol) && !/\s/.test(only)) {
      const usable = ((await db.getUserProjects(user.id)) || []).filter((pj: any) =>
        !String(pj.id).startsWith("demo_") && pj.businessType,
      );
      if (usable.length === 0) {
        // ★お店の情報がまだ無い方がURLを貼られたのは、たいてい「これで設定して」という意味。
        //   以前はここで「先に『はじめの設定』を」と突き返していて、
        //   いちばん手間の少ない入口（URLを読んで先に埋める）に届く前に、
        //   せっかく貼っていただいたURLを捨てていた（2026-09-21 三上様指示で変更）。
        //   何のための発信かだけは推測せずに伺い、URLはお預かりして設定に持ち越す。
        await db.setLineChatState(lineUserId, "setup_url", JSON.stringify({ url: only }));
        return [textWithQuick(
          "URLをお送りいただき、ありがとうございます。\n" +
          `${only}\n\n` +
          "このページを読んで、業種・地域・店名・強み・メニューを先に入れておきます。\n" +
          "何のための発信かだけ、選んでください。\n\n" +
          "・お店の集客：お客様に来てもらうための発信\n" +
          "・個人にファンをつける：ご自身の名前での発信",
          [
            { label: "お店の集客", data: "c=start&mode=store" },
            { label: "個人にファンをつける", data: "c=start&mode=personal" },
          ],
        )];
      }
      // 送っていただいたURLは、種類を選んでいただいたら保存できるよう預かっておく
      const pj: any = usable[0];
      await db.setLineChatState(lineUserId, "pending_url", JSON.stringify({ p: String(pj.id), url: only }));
      const host = u.hostname.replace(/^www\./, "");
      const guess = /lin\.ee|line\.me/.test(host) ? "line" : null;
      return [textWithQuick(
        `URLをお送りいただき、ありがとうございます。\n${only}\n\n` +
        "これを「ご案内先」として登録できます。どの種類か選んでください。\n" +
        "（毎日の投稿の誘導と、固定投稿のコメント欄のリンクに使われます）" +
        (guess ? "\n\n公式LINEのURLのようです。" : ""),
        [
          { label: guess === "line" ? "公式LINE（これ）" : "公式LINE", data: "c=urlk&k=line" },
          { label: "Web予約", data: "c=urlk&k=reservation" },
          { label: "ホームページ", data: "c=urlk&k=website" },
          { label: "その他", data: "c=urlk&k=other" },
          { label: "登録しない", data: "m=cancel" },
        ],
      )];
    }
  }

  // ★ご自身の請求についてのお尋ねは、AIより先にご契約データからお答えする。
  //   AIに任せると「ホーム画面でご確認いただけます」のような案内で終わり、
  //   肝心の金額と請求日が出ない（2026-09-06「来月の私の請求額を教えてください」）。
  //   「支払い方法は？」のような一般のご質問まで奪わないよう、言葉は絞っている。
  if (/(請求|引き落と)/.test(t) || /(次回|来月|今月|毎月).{0,6}(支払|お支払)/.test(t)) {
    return handlePostback(lineUserId, "s=plan");
  }

  // ★ご自身のお店を紹介する文章は、ご質問として自動応答に回さない。
  //   「？」で締めてあると looksLikeQuestion に当たってしまい、
  //   「こちらはどのようなご質問でしょうか？」としか返せなかった
  //   （2026-09-15 ご質問 #34 氷見様。ご登録の地域「滑川市」がそのまま入っていた）。
  {
    const pjs = ((await db.getUserProjects(user.id)) || []).filter((pj: any) => !String(pj.id).startsWith("demo_"));
    if (pjs.some((pj: any) => looksLikeOwnPostMaterial(t, pj))) {
      await recordMaterial(user.id, lineUserId, t);
      return replyToRequest("material", null, await stashMaterial(lineUserId, user.id, t));
    }
  }

  // ★投稿の材料でしかない文章を、自動応答より先に受け止める。
  //   自動応答は12字以上をすべてご質問として扱うため、材料をお送りいただいても
  //   「はじめの設定からご自身でご登録ください」と案内して終わり、
  //   aiConfident=1 のため担当者にも届かず、材料はどこにも残らなかった
  //   （2026-09-18 夜間整備でローカルQAにて実測）。
  // ★「〇〇をお勧めしたい」は、投稿で取り上げてほしい話題。ご質問として自動応答に回すと、
  //   AIが「担当者が登録します」と答えたまま誰にも届かず、どこにも残らなかった
  //   （2026-10-13 ご質問 #56）。ネタ帳の「書いてほしい話題」へその場で足せるようにする。
  // ★写真を続けて送った途中の「この辺を使って欲しい」は、写真のこと。自動応答に回すと
  //   「お店の情報にご登録ください」と的外れに答えていた（2026-11-02 ご質問 #65）。
  try {
    const { recentPhotoUseReply } = await import("./mediaItems");
    const photoReply = await recentPhotoUseReply(Number(user.id), t);
    if (photoReply) return [{ type: "text", text: photoReply }];
  } catch { /* 写真の確認に失敗しても、ふだんの受け答えを続ける */ }

  if (wantsTopicPost(t)) {
    await recordMaterial(user.id, lineUserId, t);
    return replyToTopic(await stashTopic(lineUserId, user.id, t));
  }

  if (looksLikeMaterialOnly(t) || looksLikeInvitationPhrase(t)) {
    await recordMaterial(user.id, lineUserId, t);
    return replyToRequest("material", null, await stashMaterial(lineUserId, user.id, t));
  }

  // ★こちらから「この追加情報を送ってください」とお願いした直後は、短いお返事でも材料として受ける
  //   （2026-09-21 三上様指示）。looksLikeMaterialOnly は「番号つき3行以上」「引用2つ以上」など
  //   並び方で見分けるので、お願いへの素直なお返事（「夜21時まで開けているので部活帰りの学生が多いです」）は
  //   通らず、自動応答に横取りされて材料がどこにも残らない。
  //   ご質問の形をしているものは今までどおり自動応答へ回す（お願いへの返事とは限らないため）。
  if (!looksLikeQuestion(t) && Array.from(t.trim()).length >= 10 && await askedForMaterialRecently(user.id)) {
    await recordMaterial(user.id, lineUserId, t);
    return replyToRequest("material", null, await stashMaterial(lineUserId, user.id, t));
  }

  if (looksLikeQuestion(t)) {
    const answered = await autoAnswer(user.id, lineUserId, t);
    if (answered) return answered;
  }

  // ★固定投稿は名指しでご依頼いただくことが多いので、そのまま作る画面へお通しする。
  if (/(固定投稿|ピン留め|ピン止め|プロフィールの一番上)/.test(t)) return handlePostback(lineUserId, "m=makepin");

  // ★「投稿して」「ネタ作って」のような短いご依頼は、ご質問の形をしていないため
  //   自動応答（looksLikeQuestion）を通らず、受け皿の一般的なご案内に落ちていた。
  //   ご依頼だと分かるものは、自動応答が動いたときと同じ内容をお返しする。
  {
    const req = requestKind(t);
    if (req) return replyToRequest(req, null, req !== "post" && await stashMaterial(lineUserId, user.id, t));
  }

  // 短い言葉での操作指示・自動応答で答えられなかったときの受け皿。
  if (/(料金|価格|値段|いくら|プラン|課金|支払|請求)/.test(t)) return handlePostback(lineUserId, "s=plan");
  // ★「投稿を止めてください」を解約の案内に落とさない（下の行の「停止」より先に見る）。
  //   お休みしたいだけの方に解約手続きの説明が届くのを防ぐ。
  if (wantsPausePosting(t)) return handlePostback(lineUserId, "m=settings");
  if (/(解約|退会|やめたい|停止|キャンセルしたい)/.test(t)) {
    const base = process.env.APP_BASE_URL || "https://threads-studio.com";
    return [textWithQuick(
      "ご解約は、アプリのホーム画面にある契約状況の「解約」からお手続きいただけます。\n" +
      "無料トライアル中に解約された場合、料金は一切発生しません。\n" +
      `${base}/dashboard?openExternalBrowser=1\n\n` +
      "お手続きが分からない場合や、その前にご相談されたい場合は、下の「担当者に聞く」を押してください。",
      [{ label: "担当者に聞く", data: "m=staff" }, ...MENU_HINT],
    )];
  }
  if (/(連携|つなぐ|つながらない|アカウントを追加|Threads)/i.test(t)) return handlePostback(lineUserId, "m=connect");
  // ★ひらがなで「つかいかた」と送られると、どれにも当たらず受け皿に落ちていた（2026-09-14 夜間整備の通し確認）
  if (/(使い方|使いかた|つかいかた|わからない|分からない|ヘルプ|help|教えて)/i.test(t)) return handlePostback(lineUserId, "m=help");
  if (/(投稿.{0,6}(来ない|されない|止ま)|動いてい?ない)/.test(t)) return handlePostback(lineUserId, "m=settings");
  if (/(はじめ|初期|最初).{0,4}(設定|登録)|お店の情報/.test(t)) return handlePostback(lineUserId, "m=setup");

  // ★「明日は臨時休診です」のようなお知らせを、何も受け取っていない返事で終わらせない。
  //   2026-09-11 に香取様へ「出してほしい話題はそのまま送ってください」とお伝えしているのに、
  //   短い言い切りの文はご質問にもご依頼にも当たらず、下の一般的な受け皿に落ちていた
  //   （2026-09-13 夜間整備で実測）。いまできること・できないことをはっきりお返しする。
  if (looksLikeAnnouncement(t)) {
    const base = process.env.APP_BASE_URL || "https://threads-studio.com";
    // ★この文のまま出したい方は、そのまま予約できる（2026-11-01）
    const canPost = (await db.getThreadsAccountsByUserId(user.id)).length > 0;
    if (canPost) await db.setLineChatState(lineUserId, "pending_post", JSON.stringify({ text: t.slice(0, 1000) }));
    return [textWithQuick(
      "お知らせをありがとうございます。\n" +
      (canPost ? "この文のまま投稿してよければ、下の「この文で投稿する」を押してください。空いている日と時間に予約します。\n\n" : "") +
      "内容をふくらませて投稿にしたいときは、次のどちらかでお願いします。\n\n" +
      "・今日の分に入れる：「今日の投稿」→「書き直す」で、この内容をそのままお伝えください\n" +
      `・日にちの決まったお知らせ（休診・キャンペーンなど）：アプリの「イベント」に登録していただくと、その日までに何回かお知らせの投稿を作ります（14日前・7日前・3日前・前日・当日のうち、残っている分）\n${base}/events?openExternalBrowser=1\n\n` +
      "こちらで承ったほうがよろしければ、「担当者に聞く」を押してください。",
      [
        ...(canPost ? [{ label: "この文で投稿する", data: "c=postme&w=first" }] : []),
        { label: "今日の投稿", data: "m=posts" },
        { label: "担当者に聞く", data: "m=staff" },
        ...MENU_HINT,
      ],
    )];
  }

  // ★お礼・あいさつだけの一言に「ご用件を下から選んでください」と返すのは、そっけない。
  //   AIは呼ばない（お待たせしない）まま、短くお返しする（2026-09-14 夜間整備の通し確認で気づいた）。
  if (isThanksOrGreeting(t)) {
    return [textWithQuick(
      `${greetingOpener(t)}\nご用のときは、下のメニューからいつでもどうぞ。`,
      MENU_HINT,
    )];
  }

  // ★「担当者に聞きたい」と打たれた方を、受け皿に落とさない（2026-09-18 夜間整備の通し確認で実測）。
  //   ボタンには「担当者に聞く」があるのに、同じことを文章で打つと何も起きなかった。
  if (wantsHuman(t)) return handlePostback(lineUserId, "m=staff");

  // ★「〇〇したい」で終わる短いご要望を、受け皿に落とさない（2026-09-18 夜間整備の通し確認で実測）。
  //   「投稿の時間を変えたい」「スタッフにも触らせたい」は知識に答えが載っているのに、
  //   疑問の形でも12字以上でもないため looksLikeQuestion を通らず、
  //   「ご用件を下から選んでください」で終わっていた。
  //   ★ここまで来た時点で、ご依頼（requestKind）・料金・解約・連携・使い方などの
  //     はっきりした行き先はすべて外れているので、自動応答に回して差し支えない。
  if (isShortWish(t)) {
    const answered = await autoAnswer(user.id, lineUserId, t);
    if (answered) return answered;
  }

  return [textWithQuick(
    "ご用件を下から選んでください。ご質問は文章のままお送りいただければ、こちらでお答えします。",
    [{ label: "担当者に聞く", data: "m=staff" }, ...MENU_HINT],
  )];
}


/**
 * 紹介コードらしい文字列か。
 * 英数字とハイフン・アンダースコアだけで、4〜32文字、かつ数字だけではないもの。
 * （「482913」のような数字だけは連携コードなので、ここでは拾わない）
 */
function looksLikeReferralCode(text: string): boolean {
  const t = toHalfWidthLocal(text).trim();
  if (!/^[A-Za-z0-9_-]{4,32}$/.test(t)) return false;
  if (/^[0-9]+$/.test(t)) return false;
  // ★英字だけの単語（Threads / instagram など）はコードではない。
  //   実際のコードは英字と数字が混ざる（SEMINAR2026・CPMONITOR2026 など）。
  //   ここを緩くすると、ふつうの単語に「コードが見つかりません」と返してしまう。
  if (!/[0-9]/.test(t)) return false;
  return /[A-Za-z]/.test(t);
}

/** 全角→半角（判定用の軽い変換） */
function toHalfWidthLocal(s: string): string {
  return String(s ?? "")
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/　/g, " ");
}

/**
 * 「ご質問」らしいかの判定。
 * 短いあいさつや相づちにまでAIを呼ぶとお待たせしてしまうので、ある程度の長さか
 * 疑問の形をしているものだけを対象にする。
 */
function looksLikeQuestion(t: string): boolean {
  if (t.length < 5) return false;
  if (/^(はい|いいえ|ありがとう|了解|おはよう|こんにちは|こんばんは|よろしく)/.test(t)) return false;
  // ★「ログインできません」は12字未満で、どの言葉にも当たらず自動応答に回っていなかった。
  //   知識には答えが載っているのに、受け皿の「ご用件を下から選んでください」で
  //   終わっていた（2026-09-09 夜間整備で確認）。困りごとの言い方を足す。
  return /[?？]$/.test(t)
    || /(ですか|でしょうか|ますか|できます|できません|できない|わからない|分からない|わかりません|分かりません|届かない|届きません|来ません|来ない|出ない|止まっ|動かない|表示されない|反映されない|教えて|とは|どう|なぜ|いつ|どこ|いくら|何|方法|やり方)/.test(t)
    || t.length >= 12;
}

/**
 * 「ご質問」ではなく「ご依頼」だったときの返し方。
 *
 * ★自動応答が動いたときも、動かなかったとき（短い一言のご依頼）も、
 *   同じ内容をお返しするために切り出している。
 */
/**
 * 送っていただいた文章を「実績として登録」ボタン用に預かる。
 * お店の情報がまだ無い方には出しても意味がないので、その場合は false を返す。
 */
/**
 * 送っていただいた投稿の材料を、記録として残す。
 *
 * ★「実績として登録」を押していただけないと、stashMaterial の預かりは
 *   次の文章で上書きされて消える。せっかく書いてくださった材料が
 *   どこにも残らないのを防ぐため、お問い合わせの記録に残す
 *   （2026-09-18 にプレステージ様へ材料のご依頼をお送りしており、
 *    お返事が消える恐れがあった）。
 *
 * 担当者への通知（push）は出さない。材料は「困りごと」ではないので、
 * 通知を飛ばすと本当に困っている方のご連絡が埋もれる（shared/requestKind.ts 冒頭）。
 * 管理画面の一覧と夜間整備からは見えるので、こちらでお店の情報へ登録できる。
 */
async function recordMaterial(userId: number, lineUserId: string, text: string): Promise<void> {
  try {
    await db.createSupportQuestion({
      userId,
      lineUserId,
      source: "line",
      question: text.slice(0, 2000),
      aiConfident: 0,
      needsHuman: 0,
      category: "投稿の材料",
    });
  } catch (e) {
    console.error("[LineChat] 投稿の材料の記録に失敗:", e);
  }
}

/**
 * こちらから「この追加情報を送ってください」とお願いしたばかりか（2026-09-21 三上様指示）。
 *
 * 2日続けて投稿が1本も届かなかった方へ、お詫びと一緒に名指しでお願いを送っている
 * （server/zeroPostApology.ts）。そのお返事は短い一文のことが多く、
 * looksLikeMaterialOnly（番号つき3行以上／引用2つ以上）では拾えない。
 * お願いしてから MATERIAL_ASK_INTERVAL_DAYS の間だけ、材料として受ける窓を開ける。
 */
async function askedForMaterialRecently(userId: number): Promise<boolean> {
  try {
    const { MATERIAL_ASK_INTERVAL_DAYS } = await import("./zeroPostApology");
    const accounts = (await db.getThreadsAccountsByUserId(userId)) || [];
    const limit = Date.now() - MATERIAL_ASK_INTERVAL_DAYS * 86400000;
    return accounts.some((a: any) => a?.materialAskedAt && new Date(a.materialAskedAt).getTime() >= limit);
  } catch {
    return false;
  }
}

/** 「書いてほしい話題」をネタ帳ボタン用に預かる（お店の情報が無い方は false） */
async function stashTopic(lineUserId: string, userId: number, text: string): Promise<boolean> {
  try {
    const usable = ((await db.getUserProjects(userId)) || []).filter((pj: any) =>
      !String(pj.id).startsWith("demo_") && pj.businessType,
    );
    if (usable.length === 0) return false;
    await db.setLineChatState(lineUserId, "pending_topic", JSON.stringify({ text: text.slice(0, 300) }));
    return true;
  } catch {
    return false;
  }
}

/** 書き方の決まりをアカウントに足す（1行1つ・上限あり）。足せなかった行は理由を返す */
async function addOwnerRulesForAccount(userId: number, accountId: number, lines: string[]): Promise<unknown[]> {
  const acct: any = await db.getThreadsAccountById(accountId);
  if (!acct || Number(acct.userId) !== Number(userId)) return [textWithQuick("そのアカウントが見つかりませんでした。", MENU_HINT)];
  let cur: string | null = acct.ownerRules ?? null;
  const added: string[] = [];
  const failed: string[] = [];
  // ★1行ずつ「決まり：〜」と書いて何行か送られたとき、2行目からの「決まり：」を外す（2026-10-21 お知らせの例のとおりに送られる想定）
  for (const raw of lines.map((l) => (parseOwnerRuleMessage(l.trim()) ?? l).replace(/^[\s　]*[-・•*]\s*/, "").trim()).filter(Boolean)) {
    const r = addOwnerRule(cur, raw);
    if (r.added) { added.push(raw); cur = r.rules.join("\n"); }
    else failed.push(`「${raw.slice(0, 30)}」：${r.reason}`);
  }
  if (added.length) await db.updateThreadsAccount(accountId, { ownerRules: cur } as any);
  const total = parseOwnerRules(cur).length;
  const head = added.length
    ? `「${added.join("」「")}」を書き方の決まりに足しました。次に作る投稿から毎回守ります（いま${total}件）。`
    : "足せた決まりはありませんでした。";
  const tail = failed.length ? `\n\n足せなかったもの：\n${failed.join("\n")}` : "";
  return [textWithQuick(head + tail, [{ label: "書き方の決まり", data: `s=rule&a=${accountId}` }, ...MENU_HINT])];
}

/** 保存しているNGワード（読点・カンマ・改行区切り）→ 言葉の配列 */
function splitNgWords(v: unknown): string[] {
  return String(v || "").split(/[、,，\n]/).map((w) => w.trim()).filter(Boolean);
}

/** NGワード（使わない言葉）をお店の情報に足す。projectId が無ければ1件目のお店 */
async function addNgWords(userId: number, projectId: string | null, words: string[]): Promise<unknown[]> {
  try {
    // NGワードはプロジェクト（お店の情報）側に保持している。
    const projects = ((await db.getProjectsByUserId(userId)) || []).filter((pj: any) => !String(pj.id).startsWith("demo_"));
    const project: any = projectId
      ? projects.find((pj: any) => String(pj.id) === String(projectId))
      : projects[0];
    if (!project) return [textWithQuick("先にお店の情報の登録が必要です。", MENU_HINT)];
    const cur = String(project.ngWords || "").split(/[、,\n]/).map((w: string) => w.trim()).filter(Boolean);
    const merged = Array.from(new Set([...cur, ...words]));
    await db.updateProject(project.id, { ngWords: merged.join("、") } as any);
    // 「絶対に書きたくないこと」の答えにも足す（修正画面と食い違わせない）
    await (await import("./counselingSync")).syncCounselingFromColumns(project.id, { ngWords: merged.join("、") });
    const who = projects.length >= 2 ? `「${String(project.storeName || project.title || "お店")}」の投稿では、` : "";
    return [textWithQuick(`「${words.join("」「")}」を、使わない言葉として登録しました。${who}以後の投稿では避けます。`, MENU_HINT)];
  } catch {
    return [textWithQuick("登録に失敗しました。時間をおいてお試しください。", MENU_HINT)];
  }
}

/** 「〇〇の話題はいらない」へのお返事。言葉はもう書いてくださっているので、聞き直さずに登録ボタンを出す */
async function offerNgWordFromTopic(userId: number, word: string): Promise<unknown[]> {
  const usable = ((await db.getUserProjects(userId)) || []).filter((pj: any) =>
    !String(pj.id).startsWith("demo_") && pj.businessType,
  );
  if (usable.length === 0) {
    return [textWithQuick("先に「はじめの設定」でお店の情報をご登録ください。", [{ label: "はじめの設定", data: "m=setup" }, ...MENU_HINT])];
  }
  const w = encodeURIComponent(word);
  const label = `「${word}」を登録`.slice(0, 20);
  const buttons = usable.length >= 2
    ? usable.slice(0, 10).map((pj: any) => ({ label: String(pj.storeName || pj.title || "お店").slice(0, 16), data: `s=ngadd&p=${pj.id}&w=${w}` }))
    : [{ label, data: `s=ngadd&w=${w}` }];
  return [textWithQuick(
    `承知しました。「${word}」の話を投稿に出さないようにできます。\n\n` +
      (usable.length >= 2 ? "どのお店の投稿で出さないか、下から選んでください。" : `下の「${label}」を押すと、使わない言葉として登録します。`) + "\n" +
      "登録すると、その言葉が入ったお店の情報（実績など）は投稿の主題に使わず、文章にも入れません。翌日の投稿から変わります。\n" +
      "言葉を変えたい場合は「別の言葉にする」を押してください。",
    [...buttons, { label: "別の言葉にする", data: "s=ng" }, { label: "やめる", data: "m=cancel" }],
  )];
}

function replyToTopic(canSave: boolean): unknown[] {
  return [textWithQuick(
    "ありがとうございます。投稿で取り上げてほしい話題ですね。\n\n" +
      (canSave
        ? "下の「話題として登録」を押していただくと、ネタ帳の「書いてほしい話題」に足します。これからの投稿で、この話題を主役にした回を作ります（同じ話題は3週間ほどあけて使います）。\n" +
          "メニューや商品の名前は、お送りいただいた言葉のまま使います。\n\n"
        : "投稿で使えるようにするには、先に「はじめの設定」でお店の情報をご登録ください。\n\n") +
      "担当者に伝えたい場合は「担当者に聞く」を押してください。",
    [
      ...(canSave ? [{ label: "話題として登録", data: "c=addtopic" }] : [{ label: "はじめの設定", data: "m=setup" }]),
      { label: "担当者に聞く", data: "m=staff" },
      ...MENU_HINT,
    ],
  )];
}

/** 送っていただいた投稿の文章をお預かりして、「いつ出すか」を伺う。連携が無ければ null（今までどおりの案内へ） */
async function offerPostFromText(lineUserId: string, userId: number, body: string, want?: PostRequest["want"]): Promise<unknown[] | null> {
  const accounts = await db.getThreadsAccountsByUserId(userId);
  if (accounts.length === 0) return null;
  const n = Array.from(body).length;
  if (n > 500) {
    return [textWithQuick(
      `お送りいただいた文章は${n}字あります。Threadsは1つの投稿が500字までのため、${n - 500}字ほど短くして、もう一度お送りください。`,
      MENU_HINT,
    )];
  }
  await db.setLineChatState(lineUserId, "pending_post", JSON.stringify({ text: body, want: want ?? null }));
  // ★日と時刻の指定があれば、そのまま予約する（2026-11-02 お客様「明日3日の18時頃 この投稿をお願いします」）
  if (want?.day && want.hour !== undefined && accounts.length === 1) {
    return handlePostRequestButton(lineUserId, userId, { c: "postme", w: "want" });
  }
  const head = body.replace(/\s+/g, " ").trim().slice(0, 30);
  return [textWithQuick(
    "お送りいただいた文章を、このまま投稿にできます。文章は変えずに出します。\n\n" +
    `「${head}${n > 30 ? "…" : ""}」\n\n` +
    "いつ出すか、下から選んでください。",
    [
      ...(want?.day && want.hour !== undefined ? [{ label: `${dayButtonLabel(want.day)} ${want.hour}:${String(want.minute ?? 0).padStart(2, "0")}に出す`.slice(0, 20), data: "c=postme&w=want" }]
        : want?.day ? [{ label: `${dayButtonLabel(want.day)}に出す`, data: `c=postme&d=${want.day}` }] : []),
      { label: "いちばん早い日に出す", data: "c=postme&w=first" },
      { label: "日にちを選ぶ", data: "c=postme&w=pick" },
      { label: "投稿しない", data: "c=postno" },
      { label: "実績として登録", data: "c=addproof" },
    ],
  )];
}

async function handlePostRequestButton(lineUserId: string, userId: number, q: Record<string, string>): Promise<unknown[]> {
  if (q.c === "postcancel") {
    const post: any = q.i ? await ownedPost(userId, Number(q.i)) : null;
    if (!post || post.status !== "pending" || post.approvedVia !== "line_post") {
      return [textWithQuick("この投稿は、もう取り消せる状態ではありません。", MENU_HINT)];
    }
    await db.updateScheduledPost(Number(post.id), { status: "canceled", errorMessage: "ご本人がLINEで取り消し" } as any);
    return [textWithQuick("取り消しました。この投稿は出ません。", MENU_HINT)];
  }
  if (q.c === "postno") {
    await db.clearLineChatState(lineUserId);
    return [textWithQuick("承知しました。この文章は投稿しません。", MENU_HINT)];
  }
  const st = await db.getLineChatState(lineUserId);
  let text = "";
  let want: PostRequest["want"] | null = null;
  if (st?.state === "pending_post" && st.payload) {
    try { const pl = JSON.parse(String(st.payload)); text = String(pl.text || ""); want = pl.want ?? null; } catch { text = ""; }
  }
  if (!text) return [textWithQuick("お預かりしていた文章が見つかりませんでした。お手数ですが、もう一度お送りください。", MENU_HINT)];
  const accounts = await db.getThreadsAccountsByUserId(userId);
  if (accounts.length === 0) return [textWithQuick("Threadsの連携がまだのため、投稿できません。", MENU_HINT)];
  const acct: any = q.a ? accounts.find((a: any) => String(a.id) === String(q.a)) : accounts.length === 1 ? accounts[0] : null;
  if (!acct) {
    const rest = `${q.w ? `&w=${q.w}` : ""}${q.d ? `&d=${q.d}` : ""}`;
    return [textWithQuick(
      "どのアカウントで投稿しますか？",
      accounts.slice(0, 12).map((a: any) => ({ label: `@${String(a.threadsUsername || a.id)}`.slice(0, 20), data: `c=postme&a=${a.id}${rest}` })),
    )];
  }
  const { openDays, openSlotOnDay, projectIdForAccount, notTodayReason, wantedSlot } = await import("./linePostRequest");
  if (q.w === "pick" && !q.d) {
    const days = await openDays(acct, userId, 7);
    if (days.length === 0) return [textWithQuick("この先2週間、空いている日が見つかりませんでした。お手数ですが「担当者に聞く」からご相談ください。", [{ label: "担当者に聞く", data: "m=staff" }, ...MENU_HINT])];
    return [textWithQuick(
      "何日に出しますか？（投稿の数がいっぱいの日は、自動の投稿が翌日に回ってしまうため出していません）",
      [...days.map((d) => ({ label: dayButtonLabel(d.day), data: `c=postme&a=${acct.id}&d=${d.day}` })), { label: "投稿しない", data: "c=postno" }],
    )];
  }
  let at: Date | null = null;
  if (q.w === "want" && want?.day && want.hour !== undefined) {
    const r = await wantedSlot(acct, userId, want.day, want.hour, want.minute ?? 0);
    if (!r.ok) {
      return [textWithQuick(r.reason, [
        { label: "日にちを選ぶ", data: `c=postme&a=${acct.id}&w=pick` },
        { label: "いちばん早い日に出す", data: `c=postme&a=${acct.id}&w=first` },
        { label: "投稿しない", data: "c=postno" },
      ])];
    }
    at = r.at;
  } else if (q.d) {
    at = await openSlotOnDay(acct, userId, String(q.d));
    if (!at) return [textWithQuick("その日は、空いている時間がなくなっていました。ほかの日を選んでください。", [{ label: "日にちを選ぶ", data: `c=postme&a=${acct.id}&w=pick` }, { label: "投稿しない", data: "c=postno" }])];
  } else {
    at = (await openDays(acct, userId, 1))[0]?.at ?? null;
    if (!at) return [textWithQuick("この先2週間、空いている日が見つかりませんでした。お手数ですが「担当者に聞く」からご相談ください。", [{ label: "担当者に聞く", data: "m=staff" }, ...MENU_HINT])];
  }
  const projectId = await projectIdForAccount(Number(acct.id), userId);
  if (!projectId) return [textWithQuick("お店の情報が見つからないため、予約できませんでした。「担当者に聞く」からご相談ください。", [{ label: "担当者に聞く", data: "m=staff" }, ...MENU_HINT])];
  const { jstDateString } = await import("../shared/accountRamp");
  const id = await db.createScheduledPostReturningId({
    userId,
    projectId,
    threadsAccountId: Number(acct.id),
    scheduledAt: at,
    postContent: text,
    status: "pending",
    source: "manual",
    approvedAt: new Date(),
    approvedVia: "line_post",
    forDate: jstDateString(0, at.getTime()),
  } as any);
  await db.clearLineChatState(lineUserId);
  console.log(`[LineChat] 送られた文章を予約 user=${userId} account=${acct.id} post=${id} at=${at.toISOString()}`);
  // 「いちばん早い日」で今日に入らなかったときは、理由を先に書く（上限か、時間が残っていないか）
  const why = q.d || q.w === "want" ? "" : await notTodayReason(acct, userId, at).catch(() => "");
  return [textWithQuick(`${why ? `${why}\n\n` : ""}${postRequestBookedText(at)}`, [
    ...(id ? [{ label: "取り消す", data: `c=postcancel&i=${id}` }] : []),
    ...MENU_HINT,
  ])];
}

async function stashMaterial(lineUserId: string, userId: number, text: string): Promise<boolean> {
  try {
    const usable = ((await db.getUserProjects(userId)) || []).filter((pj: any) =>
      !String(pj.id).startsWith("demo_") && pj.businessType,
    );
    if (usable.length === 0) return false;
    await db.setLineChatState(lineUserId, "pending_material", JSON.stringify({ text: text.slice(0, 1000) }));
    return true;
  } catch {
    return false;
  }
}

/**
 * 送っていただいた文章が、その方ご自身の投稿だったときのお返事。
 *
 * ★状態によってできることが違うので、そのままできるボタンだけを出す。
 *   ・確認待ち：そのまま公開／一部修正／書き直す／見送る
 *   ・公開ずみ：こちらからは直せないことをお伝えし、◯✕のご評価だけお願いする
 */
/**
 * 送り返された文で、その投稿を差し替える（self_edit と同じ記録の仕方。「直す前」を残して学習に使う）。
 * 「元に戻す」で直す前の文に戻せる。
 */
async function applyPastedEdit(userId: number, post: any, text: string): Promise<unknown[]> {
  const next = text.trim();
  if (Array.from(next).length > 500) {
    return [{ type: "text", text: `直した文が${Array.from(next).length}字あります。Threadsは1投稿500字までのため、${Array.from(next).length - 500}字ほど削って、もう一度お送りください。` }];
  }
  const id = Number(post.id);
  await db.updateScheduledPost(id, {
    postContent: next,
    ...(post.originalContent ? {} : { originalContent: post.postContent || null }),
    editedByUserAt: new Date(),
  } as any);
  console.log(`[LineChat] 送り返された文で投稿を差し替え user=${userId} post=${id}`);
  const { EDIT_LEARN_NOTE } = await import("@shared/postPreference");
  const when = post.scheduledAt ? (() => {
    const d = new Date(new Date(post.scheduledAt).getTime() + 9 * 3600_000);
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  })() : "";
  // ★「押さなくても公開」は「見送りしなければ公開」の方だけ。OKした分だけ公開の方には事実と違う（2026-11-01）
  const owner: any = await db.getUserById(userId).catch(() => null);
  return [
    { type: "text", text: `お送りいただいた文で、${when ? `${when}公開予定の` : ""}投稿を直しました。
${EDIT_LEARN_NOTE}` },
    { type: "text", text: next },
    textWithQuick(
      post.status === "awaiting_approval"
        ? (owner?.autoPublishIfNoResponse
          ? "この内容でよろしければ「これで投稿する」を押してください（押さなくても、見送らなければ予定の時間にこの内容で公開されます）。"
          : "この内容でよろしければ「これで投稿する」を押してください。押すと、予定の時間にこの内容で公開されます。")
        : "予定の時間に、この内容で公開されます。",
      [
        ...(post.status === "awaiting_approval" ? [{ label: "これで投稿する", data: `a=ok&i=${id}` }] : []),
        { label: "直す前に戻す", data: `a=revertedit&i=${id}` },
        { label: "見送る", data: `a=skip&i=${id}` },
        ...MENU_HINT,
      ],
    ),
  ];
}

function replyToOwnPost(post: any, edited = false): unknown[] {
  const id = Number(post.id);
  if (post.status === "posted" && edited) {
    return [textWithQuick(
      "お送りいただいた文は、すでにThreadsに公開された投稿を直したもののようです。\n" +
      "公開後の投稿は、こちらからは差し替えられません。直した文で出し直す場合は、Threadsアプリでその投稿の右上の「…」から削除し、直した文をアプリから投稿してください。\n" +
      "これから公開される投稿は、文を直して送っていただければ、そのまま差し替えます。",
      [{ label: "担当者に聞く", data: "m=staff" }, ...MENU_HINT],
    )];
  }
  const rate = [
    { label: "◯ 自分らしい", data: `a=rate&i=${id}&v=good` },
    { label: "✕ 違う", data: `a=rate&i=${id}&v=bad` },
  ];
  if (post.status === "awaiting_approval") {
    return [textWithQuick(
      "この文章は、いま確認待ちの投稿と同じ内容です。\n" +
      // ★10/8 から、直した文はボタンなしで送っても差し替える（applyPastedEdit）。「差し替わりません」と案内しない
      "直したい所があれば、その部分を直した文をそのままお送りください。この投稿を差し替えます。",
      [
        { label: "これで投稿する", data: `a=ok&i=${id}` },
        { label: "一部修正", data: `a=selfedit&i=${id}` },
        { label: "書き直す", data: `a=rw&i=${id}` },
        { label: "見送る", data: `a=skip&i=${id}` },
        ...MENU_HINT,
      ],
    )];
  }
  if (post.status === "posted") {
    return [textWithQuick(
      "この文章は、すでにThreadsに公開ずみの投稿と同じ内容です。\n" +
      "公開後の文章は、こちらからは直せません（Threadsアプリで投稿右上の「…」→削除でご対応いただけます）。\n" +
      "この書き方が良かったか／違ったかを教えていただけると、明日からの投稿に反映します。",
      [...rate, { label: "担当者に聞く", data: "m=staff" }, ...MENU_HINT],
    )];
  }
  return [textWithQuick(
    "この文章は、お預かりしている投稿と同じ内容です。\n" +
    "この書き方が良かったか／違ったかを教えていただけると、明日からの投稿に反映します。",
    [...rate, { label: "今日の投稿", data: "m=posts" }, ...MENU_HINT],
  )];
}

function replyToRequest(req: "post" | "material" | "pasted", questionId?: number | string | null, canSave = false): unknown[] {
  const staff = { label: "担当者に聞く", data: `m=staff${questionId ? `&q=${questionId}` : ""}` };
  // ★送っていただいた文章を、その場で「お店の情報（実績）」に足せるようにする。
  //   これが無いと、実績を1つ足すのに「はじめの設定」20問のやり直しが要り、
  //   同じ内容を何度も送っていただくことになっていた（14件中5件がこの形）。
  const save = canSave ? [{ label: "実績として登録", data: "c=addproof" }] : [];
  if (req === "pasted") {
    return [textWithQuick(
      "文章をお送りいただき、ありがとうございます。\n" +
      "このトークは、毎日の投稿の確認・承認と設定の操作にお使いいただけます（お送りいただいた文章がそのまま投稿されることはありません）。\n\n" +
      (canSave
        ? "実績やお客様の声として今後の投稿に使う場合は、下の「実績として登録」を押してください。この文章をお店の情報に足します。\n\n"
        : "") +
      "・この文章をThreadsに投稿したい場合：アプリの「AI投稿を作る」で本文をこの文章に書き換えて投稿できます\n" +
      "・担当者に伝えたい場合：「担当者に聞く」を押してください",
      [...save, { label: "お店の情報", data: "m=profile" }, staff, ...MENU_HINT],
    )];
  }
  if (req === "material") {
    return [textWithQuick(
      "ありがとうございます。実績やお客様のエピソードは、「お店の情報」に登録されたものだけをAIが投稿に使います" +
      "（登録されていない話を作ることはありません）。\n\n" +
      (canSave
        ? "下の「実績として登録」を押していただければ、いまの文章をそのままお店の情報に足します。\n" +
          "「はじめの設定」をやり直す必要はありません。\n\n"
        : "いただいた内容を投稿で使えるようにするには、「お店の情報」に登録してください。\n\n") +
      "担当者に伝えたい場合は「担当者に聞く」を押してください。",
      [...save, { label: "お店の情報", data: "m=profile" }, staff, ...MENU_HINT],
    )];
  }
  return [textWithQuick(
    "投稿の内容についてのご依頼ですね。\n" +
    "毎日の投稿はAIが自動で作ります。今日の分の言い回しを変えたい場合は「今日の投稿」から「書き直す」で、ご希望をそのまま文章でお伝えいただけます。\n" +
    "プロフィールの一番上に置く固定投稿は、「固定投稿を作る」からこのトークで作れます。\n\n" +
    "この場でご相談されたい場合は「担当者に聞く」を押してください。",
    [
      { label: "今日の投稿", data: "m=posts" },
      { label: "固定投稿を作る", data: "m=makepin" },
      staff,
      ...MENU_HINT,
    ],
  )];
}

/**
 * ご案内先URLを、お店の情報に保存してお返事を作る。
 *
 * ★トークに送っていただいたURLを保存する経路（set_line_url）と、
 *   URLだけを送ってこられたときにボタンで種類を選んで保存する経路（c=urlk）の
 *   両方から使う。同じ処理を2か所に書かないため切り出している。
 */
async function saveProjectLink(userId: number, projectId: string, kind: string, raw: string): Promise<unknown[]> {
  const pj: any = await db.getProjectById(projectId);
  if (!pj || pj.userId !== userId) return [textWithQuick("お店の情報が見つかりませんでした。", MENU_HINT)];
  const { parseProjectLinks, LINK_TYPES, pickPinnedDestination, normalizeLinkType } = await import("../shared/projectLinks");
  const links = parseProjectLinks(pj.links || null);
  // ★選ばれた種類とURLの実体が違えば、URLに合わせて直してから保存する（2026-09-12）。
  //   例：「Instagram」を選んで広告のLPを貼る → 公式HPとして登録し、その旨をお伝えする
  const chosenName = (LINK_TYPES as any)[kind]?.name ?? "ご案内先";
  const fixed = normalizeLinkType({ id: "tmp", type: kind as any, label: chosenName, url: raw });
  const kindFixed = fixed.type;
  const typeName = (LINK_TYPES as any)[kindFixed]?.name ?? "ご案内先";
  const corrected = kindFixed !== kind;
  const existing = links.find((l) => l.type === kindFixed);
  const next: any[] = existing
    ? links.map((l) => (l.type === kindFixed ? { ...l, url: raw } : l))
    : [...links, { id: `${kindFixed}_${Date.now().toString(36)}`, type: kindFixed as any, label: typeName, url: raw, isDefault: true }];
  await db.updateProject(projectId, { links: JSON.stringify(next) } as any);
  const correctedNote = corrected
    ? `\n※ 「${chosenName}」を選ばれましたが、このURLは${chosenName}のものではないため「${typeName}」として登録しました。案内の文も「${typeName}」向けになります。\n`
    : "";
  // ★2本以上あるときは、どこへご案内するかをお選びいただく。
  //   自動判定だけだと「LINEに集めたいのに予約が選ばれる」ことがある。
  const filled = (next as any[]).filter((l) => !!l.url);
  if (filled.length >= 2) {
    const dest = pickPinnedDestination(next as any);
    const nm = (l: any) => (LINK_TYPES as any)[l.type]?.name ?? l.label;
    return [textWithQuick(
      `${typeName}のURLを登録しました。\n${raw}\n${correctedNote}\n` +
      `ご案内先が${filled.length}つになりました。どこへご案内しますか？\n` +
      "固定投稿のコメント欄と、毎日の投稿の誘導に使われます。" +
      (dest ? `\n（いまは自動で「${nm(dest.link)}」が選ばれています）` : ""),
      [
        ...filled.slice(0, 5).map((l: any) => ({
          label: `${nm(l)}へ`.slice(0, 20),
          data: `c=pintgt&p=${projectId}&l=${encodeURIComponent(l.id)}`,
        })),
        { label: "別の種類も登録する", data: `c=seturl&p=${projectId}` },
        { label: "あとで決める", data: "m=cancel" },
      ],
    )];
  }
  return [textWithQuick(
    `${typeName}のURLを登録しました。\n${raw}\n${correctedNote}\n` +
    "毎日の投稿の誘導と、固定投稿のコメント欄のリンクに使われます。",
    [{ label: "別の種類も登録する", data: `c=seturl&p=${projectId}` }, { label: "固定投稿を作る", data: "m=makepin" }, ...MENU_HINT],
  )];
}

/**
 * AIがお答えできなかったご質問を、お客様の操作を待たずに担当者へお知らせする。
 * 「返信待ち」にも載せたいので needsHuman も立てる。
 * 通知に失敗しても、お客様への応答は止めない（false を返して従来の案内に戻す）。
 */
async function escalateUnanswered(
  userId: number,
  lineUserId: string,
  question: string,
  questionId?: number | null,
): Promise<boolean> {
  try {
    if (questionId) {
      try { await db.markSupportQuestionNeedsHuman(questionId); }
      catch { /* 記録に失敗しても通知は試みる */ }
      // ★ご要望なら「要望」として記録（夜間整備が拾う）
      try {
        const { isFeatureRequest } = await import("../shared/requestDetect");
        if (isFeatureRequest(question)) await db.updateSupportQuestion(questionId, { category: "要望" } as any);
      } catch { /* 分類失敗は無視 */ }
    }
    let user: any = null;
    try { user = await db.getUserById(userId); } catch { user = null; }
    const { notifyStaffOfQuestion } = await import("./supportNotify");
    return await notifyStaffOfQuestion({
      questionId: questionId ?? undefined,
      userName: user?.name ?? null,
      userEmail: user?.email ?? null,
      lineUserId,
      message: question,
    });
  } catch (e) {
    console.error("[LineChat] お答えできなかったご質問の通知に失敗:", e);
    return false;
  }
}

/**
 * ご質問に自動でお答えする。
 * 答えられた場合も「担当者に聞く」を必ず添えて、行き止まりにしない。
 */
async function autoAnswer(userId: number, lineUserId: string, question: string, opts?: { allowRules?: boolean }): Promise<unknown[] | null> {
  const { answerQuestion } = await import("./supportBot");
  const res = await answerQuestion({ question, userId, lineUserId, source: "line" });

  // ★投稿の中身についてのご希望は、答えて終わりにしない（2026-11-03・server/contentRequestFlow.ts）。
  //   規則（shared/contentRequest.ts）で拾えなかった言い方でも、自動の答えが決まりの文の案を出したら、確認のボタンをお出しする。
  //   ご希望らしいのに案にできなかったときは、答えだけで終わらせず担当者へ回す（needsHuman=1・通知）。
  if (opts?.allowRules !== false && res.available) {
    const { contentRequestFromAi, aiMayProposeRules, looksLikeContentWish } = await import("../shared/contentRequest");
    const flow = await import("./contentRequestFlow");
    const cr = aiMayProposeRules(question) ? contentRequestFromAi(res.contentRules) : null;
    if (cr) {
      const offered = await flow.offerContentRules({ userId, lineUserId, question, request: cr, questionId: res.questionId });
      if (offered) return offered;
    }
    // ★設定で解決できるご希望（通知・ホームページの話題・投稿の時刻）なのに、規則で読み取れなかった言い方は、
    //   答えだけで終わらせず担当者へ回す（2026-11-04・server/settingRequestFlow.ts）
    if (res.settingRequest && res.settingRequest !== "none") {
      const { escalateSettingWish } = await import("./settingRequestFlow");
      const kind = res.settingRequest === "notice" ? "notice" : res.settingRequest === "topics_from_url" ? "topics" : "postTime";
      return escalateSettingWish({ userId, lineUserId, question, kind, questionId: res.questionId, reason: `自動の答えが「${res.settingRequest}」のご希望と読みました（規則では読み取れなかった言い方）` });
    }
    if (looksLikeContentWish(question)) {
      const notified = await flow.escalateContentWish(userId, lineUserId, question, res.questionId);
      return [textWithQuick(
        flow.escalatedText(res.confident && res.answer ? res.answer : null, notified),
        [{ label: "担当者に聞く", data: `m=staff${res.questionId ? `&q=${res.questionId}` : ""}` }, ...MENU_HINT],
      )];
    }
  }

  if (res.confident && res.answer) {
    // ★ご不満の声は、自動で答えられても担当者にも知らせる（shared/dissatisfactionDetect.ts・2026-10-01 香取様 #52）
    const { isDissatisfaction } = await import("../shared/dissatisfactionDetect");
    if (isDissatisfaction(question) && await escalateUnanswered(userId, lineUserId, question, res.questionId)) {
      return [textWithQuick(
        res.answer + "\n\n" +
        "いただいたお声は担当者にもお伝えしました。確認のうえ、このトークでご連絡します。",
        MENU_HINT,
      )];
    }
    // ★知識（productKnowledge の「送っていただいた材料」）に沿って、AIが「『実績として登録』を押してください」と
    //   案内することがある。ここでボタンを付けないと、押す物が無いまま終わる
    //   （2026-10-11 ご質問 #55 juria様「初めての方も、安心してどうぞ」）。案内したときは預かってボタンを出す。
    //   ★「『お店の情報』に登録できます」とだけ答えることもある（2026-10-12 ご質問 #56「運動療法、リハサクをお勧めしたい」）。
    const save = (/実績として登録/.test(res.answer) || (/お店の情報」?に(登録|足|追加)/.test(res.answer) && isPlainStatement(question))) && await stashMaterial(lineUserId, userId, question)
      ? [{ label: "実績として登録", data: "c=addproof" }]
      : [];
    return [textWithQuick(
      res.answer + "\n\n解決しない場合は「担当者に聞く」を押してください。",
      [
        ...save,
        { label: "担当者に聞く", data: `m=staff${res.questionId ? `&q=${res.questionId}` : ""}` },
        ...MENU_HINT,
      ],
    )];
  }

  // ★AIが「答えられない」と判断したご質問に、言葉の一致だけで別の案内を返すと
  //   的外れな返事になる（例：「資本金はいくらですか」に料金ページを出す）。
  //   判断できているときは、下手な当てずっぽうをせず担当者におつなぎする。
  if (res.available) {
    // ただし「ご質問」ではなく「こう投稿してほしい」というご依頼のことがある。
    // それに「お答えできないご質問でした」と返すのは的外れで、書いてくださった
    // 内容もそのまま失われる。何がどこに反映されるのかをお伝えする。
    const req = requestKind(question);
    if (req) return replyToRequest(req, res.questionId, req !== "post" && await stashMaterial(lineUserId, userId, question));

    // ★ご自身のご契約についてのお尋ねは、AIには答えようがない（知識にはご契約の中身が無い）。
    //   担当者にまわす前に、ご契約データからお答えする。
    //   （このAI応答が先に動くため、下のキーワード案内までは届いていなかった。
    //    2026-09-06「来月の私の請求額を教えてください」が担当者送りのままだった原因）
    if (/(請求|支払|お支払|引き落と|課金|契約|いくら|料金|プラン)/.test(question)) {
      return handlePostback(lineUserId, "s=plan");
    }

    // ★以前は「下の『担当者に聞く』を押してください」とお願いするだけで、
    //   押していただけなかったご質問は誰にも届いていなかった
    //   （2026-09-06 時点で7件。「連携したようですが、LINEに戻りません」が4日間そのまま）。
    //   お答えできなかった時点で、お客様の操作を待たずに担当者へお知らせする。
    //   投稿の材料・ご依頼（上の requestKind）は対象外なので、通知が埋もれることはない。
    const notified = await escalateUnanswered(userId, lineUserId, question, res.questionId);
    // ★ご要望（機能の追加・変更）は「答えられない質問」ではなく「承った要望」として返す。
    //   夜の更新で反映し翌日から使える、と分かるように（2026-09-07 三上様指示）。
    {
      const { isFeatureRequest, REQUEST_ACK_TEXT } = await import("../shared/requestDetect");
      if (notified && isFeatureRequest(question)) return [textWithQuick(REQUEST_ACK_TEXT, MENU_HINT)];
    }
    return [textWithQuick(
      notified
        ? "申し訳ありません、こちらではお答えできないご質問でした。\n" +
          "担当者にお伝えしましたので、確認のうえ、このトークにお返事します。\n" +
          "（営業時間の都合で、お返事までお時間をいただく場合があります）"
        : "申し訳ありません、こちらではお答えできないご質問でした。\n" +
          "担当者にお伝えしますので、下の「担当者に聞く」を押してください。",
      [
        { label: "担当者に聞く", data: `m=staff${res.questionId ? `&q=${res.questionId}` : ""}` },
        ...MENU_HINT,
      ],
    )];
  }

  // AI自体が使えなかったときだけ、従来のキーワード案内にまわす。
  return null;
}

/**
 * スタッフ追加用の6桁コードを、このトークの中で発行してお伝えする。
 *
 * ★以前は「アプリの設定画面でコードを発行してください」と案内していたが、
 *   それでは「追加」と送らせる意味がなく、案内のためだけの往復になっていた。
 *   コードはここで発行して、そのままお伝えする。
 */
async function issueStaffLinkCode(userId: number): Promise<unknown[]> {
  const cap = await db.getLineLinkCapacity(userId);
  if (!cap.canAdd) {
    const limitText = cap.limit < 0 ? "無制限" : `${cap.limit}人`;
    return [textWithQuick(
      `いま ${cap.used} 人の方が操作できる状態です。\n` +
      `ご契約のプランで操作できるのは ${limitText} までのため、これ以上は追加できません。\n` +
      "人数を増やすには、プランのご変更をお願いします。",
      [{ label: "プランを見る", data: "s=plan" }, ...MENU_HINT],
    )];
  }

  // 6桁のコードを発行（10分で失効）。既存コードは上書きされる。
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  try {
    await db.setLineLinkCode(userId, code, expiresAt);
  } catch (e) {
    console.error("[LineChat] スタッフ追加コードの発行に失敗:", e);
    return [textWithQuick("コードを発行できませんでした。時間をおいてもう一度お試しください。", MENU_HINT)];
  }

  const limitLabel = cap.limit < 0 ? "人数の制限なし" : `最大 ${cap.limit} 人`;
  const rest = cap.limit < 0 ? "無制限" : `あと ${cap.limit - cap.used} 人`;
  return [textWithQuick(
    `追加用のコードは【${code}】です（10分間有効）。\n\n` +
    "追加したい方に、次の2つをお伝えください。\n" +
    "1. Threads Studio の公式LINEを友だち追加する\n" +
    `2. そのトークに「${code}」とそのまま送る\n\n` +
    `これで、その方も投稿の確認や設定ができるようになります。\n` +
    `（ご契約のプランは${limitLabel}まで操作できます。いま${cap.used}人・${rest}追加できます）`,
    MENU_HINT,
  )];
}

/**
 * 担当者へのお問い合わせを受け付ける（次に届く文章を担当者へお届けする）。
 */
async function startStaffHandoff(lineUserId: string, questionId?: number): Promise<unknown[]> {
  // ★直前のご質問が分かっている場合は、書き直していただかずにそのままお送りできるようにする。
  //   （以前は必ず「もう一度お送りください」と書かせていて、無駄な往復になっていた）
  if (questionId) {
    const q = await db.getSupportQuestionById(questionId);
    const asked = String(q?.question || "").trim();
    if (asked) {
      await db.setLineChatState(lineUserId, "staff_message", String(questionId));
      return [textWithQuick(
        "担当者にお伝えします。\n\n" +
        `さきほどのご質問「${asked.slice(0, 60)}${asked.length > 60 ? "…" : ""}」を\n` +
        "そのままお送りする場合は、下の「このまま送る」を押してください。\n" +
        "補足があれば、そのままメッセージでお送りいただいても構いません。",
        [
          { label: "このまま送る", data: `m=sendq&q=${questionId}` },
          { label: "やめる", data: "m=cancel" },
        ],
      )];
    }
  }
  await db.setLineChatState(lineUserId, "staff_message");
  return [textWithQuick(
    "担当者にお伝えします。\nご質問・ご要望を、このままメッセージでお送りください。\n（お返事はこのトークにお送りします）",
    [{ label: "やめる", data: "m=cancel" }],
  )];
}

/**
 * 担当者へお問い合わせ内容をお届けする。
 */
async function forwardToStaff(userId: number, lineUserId: string, message: string, questionId?: number): Promise<unknown[]> {
  let user: any = null;
  try { user = await db.getUserById(userId); } catch { user = null; }
  // ★ご要望（機能の追加・変更）は「要望」として記録し、翌日反映の見込みを自動で伝える
  //   （2026-09-07 三上様指示）。夜間整備がこの分類を拾って実装し、反映後にこのトークへ知らせる。
  const { isFeatureRequest, REQUEST_ACK_TEXT } = await import("../shared/requestDetect");
  const isRequest = isFeatureRequest(message);
  let qid = questionId;
  if (!qid) {
    try {
      qid = await db.createSupportQuestion({
        userId, lineUserId, source: "line", question: message, needsHuman: 1, category: isRequest ? "要望" : "その他",
      });
    } catch { qid = undefined; }
  } else {
    try {
      await db.updateSupportQuestion(qid, { needsHuman: 1, question: message, ...(isRequest ? { category: "要望" } : {}) } as any);
    } catch { /* 記録に失敗しても、担当者への連絡は続ける */ }
  }

  const { notifyStaffOfQuestion } = await import("./supportNotify");
  const delivered = await notifyStaffOfQuestion({
    questionId: qid,
    userName: user?.name ?? null,
    userEmail: user?.email ?? null,
    lineUserId,
    message,
  });

  if (isRequest) return [textWithQuick(REQUEST_ACK_TEXT, MENU_HINT)];
  return [textWithQuick(
    delivered
      ? "担当者にお送りしました。確認のうえ、このトークにお返事します。\n（営業時間の都合で、お返事までお時間をいただく場合があります）"
      : "承りました。担当者が確認のうえ、このトークにお返事します。",
    MENU_HINT,
  )];
}



/**
 * 3案を見送った理由を運営に知らせる（2026-09-24）。
 * 三上様が「なぜ見送られたか」を朝を待たずに分かるように。失敗しても返事は止めない。
 */
async function notifySkipReason(user: any, accountId: number, reason: string, reasonText: string | null): Promise<void> {
  try {
    const { SKIP_REASONS, isSkipReasonCode } = await import("@shared/declinedPatterns");
    const label = isSkipReasonCode(reason) ? SKIP_REASONS[reason].label : reason;
    const acct: any = await db.getThreadsAccountById(accountId).catch(() => null);
    // ★同じ理由が続いているかを添える（2026-09-25：プレステージ様は「同じような内容ばかり」を2日で4回。
    //   通知が毎回同じ文面だと、続いていることも、何が変わるのかも分からなかった）
    let sameCount = 0;
    try {
      const recent = await db.getRecentSkipFeedback(accountId, 14);
      sameCount = recent.filter((r) => r.reason === reason).length;
    } catch { sameCount = 0; }
    const { saidSameContent } = await import("@shared/freshTopic");
    const action = saidSameContent([{ reason, reasonText }])
      ? "次に作る案（「代わりを作る」と翌朝の生成）から、直近の投稿に多い話題を外し、まだ使っていない材料を主題にします（shared/freshTopic.ts）。"
      : "次に作る案から反映します（shared/declinedPatterns.ts）。";
    const { notifyOwner } = await import("./_core/notification");
    await notifyOwner({
      title: `3案の見送り理由：${user?.name ?? ""}様`,
      content: `@${acct?.threadsUsername ?? accountId}（user ${user?.id}）\n理由：${label}${reasonText ? `\n「${reasonText.slice(0, 300)}」` : ""}` +
        (sameCount >= 2 ? `\n※この理由は直近14日で${sameCount}回目です。` : "") +
        `\n${action}`,
    });
  } catch (e) { console.warn("[LineChat] 見送り理由の通知に失敗:", (e as Error)?.message); }
}

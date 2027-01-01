/**
 * 写真・動画を使った自動投稿（2026-10-26 三上様）。
 *  - 写真：Threads Studio のプロ以上（プロ・ビジネス。特別価格・モニター価格も含む）の方だけ
 *  - 動画：Threads Studio のプロ以上で、マカセルを契約している方（マカセル側の判定はマカセルが行ってから送る）
 *  - まずは試し（mode=trial：運営の会員だけ）。数字を見てからお客様に広げる
 *  - 2026-10-28 三上様：新しい契約はプロ以上だけになるため mode=on にした。プロ以上の方は全員が対象。
 *    写真・動画を預けていない方は、これまでと何も変わらない（付ける物が無ければ普段どおりの投稿）。
 *    trialUserIds はプランに関係なく使える運営の会員として残す。
 *
 * 1日のうち1本だけ、預かった写真・動画を付けて出す。同じものは MEDIA_POSTS.reuseDays 日あける。
 * 写真・動画の中身に合った短い文を書く（説明しすぎない・効果の話をしない・写っている人のことを書かない）。
 * 実測の根拠：Threads 運用者114アカウントの分析で、動画は1.6倍見られ反応7倍・使っている投稿は0.8%だけ。
 */
export const MEDIA_POSTS = {
  /** trial＝trialUserIds だけ／on＝プロ以上の全員＋trialUserIds（2026-10-28〜 on） */
  mode: "on" as "trial" | "on",
  trialUserIds: [78] as readonly number[],
  /** 1日に写真・動画を付ける本数 */
  perDay: 1,
  /** 同じ写真・動画を使ったあと、あける日数 */
  reuseDays: 14,
  /** 1人が預けられる数（古いものから使わなくなる） */
  maxItemsPerUser: 200,
  /** 写真の大きさの上限（バイト・LINEの写真は多くが1MB以下） */
  maxImageBytes: 8 * 1024 * 1024,
} as const;

/** プロ以上のプラン（写真・動画の自動投稿が使える） */
export function isProOrAbove(planId: string | null | undefined): boolean {
  const p = String(planId ?? "");
  return /^(pro|business)(_|$)/.test(p);
}

export function mediaPostsEnabledFor(userId: number, planId: string | null | undefined): boolean {
  if (MEDIA_POSTS.trialUserIds.includes(userId)) return true;
  if (MEDIA_POSTS.mode !== "on") return false;
  return isProOrAbove(planId);
}

export interface MediaCandidate { id: number; kind: string; usedCount: number; lastUsedAt: Date | null; createdAt: Date; enabled: number }

/** 次に使う写真・動画（使える・あけた日数を過ぎた・使った回数が少ない・古い順） */
export function pickMedia<T extends MediaCandidate>(items: readonly T[], now: number = Date.now()): T | null {
  const gap = MEDIA_POSTS.reuseDays * 86_400_000;
  const ok = items.filter((m) => m.enabled === 1 && (!m.lastUsedAt || now - new Date(m.lastUsedAt).getTime() >= gap));
  if (ok.length === 0) return null;
  // 動画を先に（伸びやすい）・次に使った回数が少ないもの・同じなら古いもの
  return [...ok].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "video" ? -1 : 1) || a.usedCount - b.usedCount || new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())[0]!;
}

/**
 * アカウントごとに「付けない写真」（写真の説明で判定・2026-11-30 夜間整備）。
 * ★Moveact 玉島（account 10）は、施術（美容鍼・整体）の写真を付けない。
 *   写真は会員ごと（user 78）に預かっていて、玉島・金光の2アカウントで共有している。預かっている24枚はすべて金光の施術の写真
 *   （顔の鍼・背中や首に手を当てる）で、1日1本の写真の回を玉島が先に取ると、玉島で美容鍼の投稿になっていた
 *   （45日で7本。#7599・#7945 は朝の点検で取り消し）。三上様の方針は「玉島の発信はピラティスのみ・整体と美容鍼に触れない」（2026-08-04）。
 *   玉島が付けない日は、その日の写真の回は金光に回る（1日1本の上限は会員ごとで変わらない）。
 *   説明の無い写真は中身が分からないので、玉島には付けない。
 */
export const ACCOUNT_MEDIA_EXCLUDE: Readonly<Record<number, RegExp>> = {
  10: /鍼|針|はり|刺さ|刺し|棒状|施術|マッサージ|手を当て|触れ|を支え|揉/,
  // ★同じ会員の3つ目のアカウント（会社の公式・店舗ではない）にも、金光の施術の写真が付いていた
  //   （12/17・12/19・12/24 の3本。2026-12-24 三上様「しっとるのアカウントで鍼のことが投稿されてる」）。
  36: /鍼|針|はり|刺さ|刺し|棒状|施術|マッサージ|手を当て|触れ|を支え|揉|横たわ|寝て|タオル/,
};

/**
 * この写真・動画を、このアカウントの投稿に付けてよいか（預かるときに決めた行き先で判定・2026-12-25 三上様）。
 * ★それまで写真は会員ごとに預かり、同じ会員のアカウント全部で使い回していた。店舗の施術の写真が、
 *   別の店舗・会社の公式アカウントに付いて出た（玉島 11/30・公式 12/24）。説明文での歯止め（ACCOUNT_MEDIA_EXCLUDE）は
 *   起きてから1件ずつ足す形だったので、預かる時点で「どのアカウント用か」を決める形に改めた。
 *  - 行き先が決まっている：そのアカウントだけ。
 *    ただし行き先のアカウントがもう無く、今のアカウントが1つだけなら使う（つなぎ直した方の写真を止めない）。
 *  - 行き先が決まっていない：アカウントが1つの方はそのまま使う。2つ以上の方は、選ぶまでどこにも使わない。
 */
export function mediaUsableOnAccount(itemAccountId: number | null | undefined, accountId: number | null | undefined, activeAccountIds: readonly number[]): boolean {
  const single = activeAccountIds.length <= 1;
  if (itemAccountId == null) return single;
  if (accountId != null && Number(itemAccountId) === Number(accountId)) return true;
  return single && !activeAccountIds.includes(Number(itemAccountId));
}

/** 行き先を選ぶボタン（公式LINE）。押すと、行き先の決まっていない写真をまとめてそのアカウント用にする */
export const MEDIA_ACCOUNT_POSTBACK = "mediaacc";

/** このアカウントに付けてよい写真か */
export function mediaAllowedForAccount(accountId: number | null | undefined, description: string | null | undefined): boolean {
  const ex = accountId == null ? undefined : ACCOUNT_MEDIA_EXCLUDE[Number(accountId)];
  if (!ex) return true;
  const d = String(description ?? "").trim();
  if (!d) return false;
  return !ex.test(d);
}

/**
 * スマホ・パソコンの画面を写した画像か（写真の説明で判定・2026-12-23 夜間整備）。
 * ★自動応答は「進めないときは、止まった画面の写真を公式LINEに送ってください」とご案内しているのに、
 *   届いた画像は全部「投稿に付ける写真」として預かっていた。acc25 はプロフィール画面のスクショが付いたまま 12/9 に公開され（#8502）、
 *   12/23 は「プロフィールの画面を載せてみました」にご本人が✕（#9449）。acc42 はメッセージのやり取りの画面が付いた案が届いていた（#6167）。
 *   画面の画像には名前・連絡先・やり取りが写ることがあるので、投稿には付けない。
 * 看板やモニターのある店内の写真（「壁に画面が掛かっている」など）は外さないよう、画面そのものを写したと分かる言い方だけを拾う。
 */
export function looksLikeScreenshot(description: string | null | undefined): boolean {
  const d = String(description ?? "").normalize("NFKC").replace(/\s+/g, "");
  if (!d) return false;
  return /スクリーンショット|スクショ|画面キャプチャ/.test(d)
    || /(スマートフォン|スマホ|携帯電話|パソコン|PC|アプリ|SNS|LINE|Threads|Instagram|ウェブサイト|Webサイト|ホームページ|ブラウザ|プロフィール|設定|ログイン|エラー|メッセージ)の?(操作|設定|編集|表示|入力|管理)?画面(です|に(は)?[^。]{0,30}(表示|が見え|が写)|が(写|表示)|を(写|撮))/i.test(d);
}

/**
 * 写真の説明（社内のメモ）をそのまま写したような文を見つける（2027-01-01 夜間整備）。
 * acc12 #10116「ストライプのシャツを着て横になっています。顔の横に緑色のものが並んでいます。」が公開されていた。
 * 説明と同じ名詞が2つ以上あり、「〜ています・見えます・あります」で様子を述べるだけの文を拾う。問いかけ・感想は止めない。
 */
export function findPhotoCaptionCopy(text: string, description: string | null | undefined): string | null {
  const desc = String(description ?? "").normalize("NFKC");
  if (!desc.trim()) return null;
  const words = Array.from(new Set(desc.match(/[ァ-ヶー]{3,}|[一-龠々]+/g) ?? [])).filter((w) => !/^(人|写|見|別|様子|上|中)$/.test(w));
  for (const raw of String(text || "").normalize("NFKC").split(/(?<=[。！？!?\n])/)) {
    const s = raw.trim();
    if (!/(てい(ます|る)|でい(ます|る)|見え(ます|る)|(?<!ことが)あります)[。!]?$/.test(s)) continue;
    if (words.filter((w) => s.includes(w)).length >= 2) return s.slice(0, 40);
  }
  return null;
}

/** 生成プロンプトの末尾に足す文 */
export function mediaPostNote(kind: string, description: string | null | undefined): string {
  const what = kind === "video" ? "動画" : "写真";
  const desc = String(description ?? "").trim();
  return [
    "",
    "",
    `【★今回は${what}を1つ付けて出す回（ここまでの長さ・切り口の指示より優先）】`,
    desc ? `- 付ける${what}の中身：${desc.slice(0, 300)}` : `- 付ける${what}は、お店の${what}です（中身の説明はありません）。`,
    `- ${what}を見た人が一言返したくなる、短い文（20〜80字・1〜3行）にする。${what}の説明を全部書かない（見れば分かることは書かない）。`,
    `- ${what}に写っていることだけを手がかりにする。写っていない物・人・数字・効果は書かない。写っている人の名前・様子・服・姿勢・体のことは書かない。`,
    `- 上の「中身」は、あなたに写真の内容を伝えるためのメモ。言い回しを写さない（「〜を着て横になっています」「〜が並んでいます」のような説明文にしない）。`,
    "- 宣伝の言葉・予約の案内・URL・ハッシュタグは書かない。最後は小さな問いかけか、ひとことの感想で終える。",
  ].join("\n");
}

/**
 * 写真を送った直後の「この辺を使って欲しい」「これ載せて」のような一言か。
 * ★2026-11-02 ご質問 #65：写真を10枚続けて送った途中のこの一言が自動応答に回り、
 *   「お店の情報にご登録ください」と的外れに答えていた。写真は受け取った時点で預かってあるので、そのことをお返しする。
 *   直近に写真を預かったときだけ使う（判定は呼び出し側・server/mediaItems.ts recentPhotoUseReply）。
 */
export function looksLikePhotoUseRequest(text: string): boolean {
  const t = String(text ?? "").replace(/\s+/g, "");
  if (!t || Array.from(t).length > 40) return false;
  if (/[?？]|(どう|なぜ|いつ|何枚|何回|できますか|ますか|ですか)/.test(t)) return false;
  return /(使っ|載せ|のせ|付け|つけ|投稿し|出し|だし)て(欲しい|ほしい|下さい|ください|お願い|おねがい|もらえ|ね|$)/.test(t)
    || /^(この|これ|こっち|それ)(辺|へん|あたり|ら|ら全部|全部|写真|画像)?(で|を)?(お願い|おねがい|よろしく)/.test(t);
}

/** 写真の中身をAIに一言で説明させるときの指示（投稿文ではなく、選ぶ・書くための材料） */
export const DESCRIBE_PROMPT =
  "この写真に写っているものを、日本語で1〜2文・60字以内で説明してください。お店の中・外・道具・料理・季節の物など、見えるものだけを書く。人が写っていれば「人が写っている」とだけ書き、顔・年齢・体のことは書かない。推測で場所や店名を書かない。スマホやパソコンの画面を写した画像（スクリーンショット）なら、最初に「スクリーンショット：」と書く。";

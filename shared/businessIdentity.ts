/**
 * 「何のお店か」が読み手に伝わる投稿にする検査（2026-12-14 三上様「全体的におかしい。特に自社の店（acc10）は何のアカウントか分からない」）。
 *
 * 事実（本番DB・2026-12-14 の読み取り）：
 *  - 自社の店（ピラティス）の2週間63本のうち、業種の言葉が入ったのは5本・店名は4本。
 *    悩みを書くだけで終わる投稿・地元の雑談・意味の通らない冗談・登録に無いメニュー（ペアレッスン等）が並んだ。
 *  - お客様全体でも直近7日の切り口は「地元の会話」が最多（85本）で、お店と関係の無い話題が多かった。
 *    「〜と返信をいただきました」という、実際には無かったやりとりの作り話も出ていた。
 *  - お店が何をしているか（店・具体的な施術やサービス・地域）がはっきり書かれたアカウントは問題がなかった。
 *
 * 根拠（docs/study-sessions/reflection-check.md）：
 *  - 第15回：具体的な悩みと解決策の組の投稿は、表示が少なくても来店につながる。
 *  - 第8回：地域名＋症状の投稿が来店につながる。「表示はあるのに集客できないアカウントは、
 *    何の施術をどうやっているのかが伝わっていない」。来店につながる投稿とフォロワー向けの投稿を分ける。
 *  - 第13回：人柄・地元の投稿も効く（なので0にはしない。1日の一部・週2本まで）。
 *  - 作り話はしない。
 *
 * ここは通信しない純粋な関数だけ（判定は決まった言葉と文字列の一致）。呼び出しは server/autoPostScheduler.ts、
 * 朝の点検の集計は server/routers.ts admin.postIdentityAudit → scripts/ops/daily-check.mjs。
 * お客様のお名前・お店の名前・投稿の文はここに書かない（公開リポジトリ）。
 */

/** 1日のうち「何のお店か」が無くてよい本数の割合（3本なら1本まで＝2本は必ず入る） */
export const IDENTITY_FREE_RATIO = 1 / 3;
/** 地元の会話は、1アカウントあたり直近7日（予約済みを含む）でこの本数まで */
export const LOCAL_TALK_WEEKLY_MAX = 2;
export const LOCAL_TALK_WEEKLY_DAYS = 7;

/**
 * 業種の言葉の辞書（どの業種でも使う一般の言葉だけ。お客様の固有の名前は入れない）。
 * key：業種の欄・店名・強み・ほかとの違いに含まれていれば、その店の「何をしているか」の言葉として使う。
 * accept：投稿の中にあれば「何のお店か伝わる」とみなす言い方（key と同じ仲間の言葉）。
 */
const SERVICE_DICT: ReadonlyArray<{ key: RegExp; accept: readonly string[] }> = [
  { key: /ピラティス/, accept: ["ピラティス"] },
  { key: /ヨガ/, accept: ["ヨガ"] },
  { key: /整体/, accept: ["整体"] },
  { key: /整骨|接骨|柔道整復/, accept: ["整骨", "接骨"] },
  { key: /美容鍼/, accept: ["美容鍼"] },
  { key: /鍼|灸/, accept: ["鍼", "お灸", "灸"] },
  { key: /カイロ/, accept: ["カイロ"] },
  { key: /骨盤矯正/, accept: ["骨盤矯正"] },
  { key: /マッサージ|もみほぐし|リラクゼーション/, accept: ["マッサージ", "もみほぐし", "ほぐし"] },
  { key: /パーソナル/, accept: ["パーソナル", "トレーニング"] },
  { key: /ジム|フィットネス/, accept: ["ジム", "トレーニング", "筋トレ"] },
  { key: /エステ|フェイシャル|痩身|小顔/, accept: ["エステ", "フェイシャル", "痩身", "小顔"] },
  { key: /脱毛/, accept: ["脱毛"] },
  { key: /ネイル/, accept: ["ネイル"] },
  { key: /まつげ|まつ毛|まつエク|アイラッシュ/, accept: ["まつげ", "まつ毛", "まつエク"] },
  { key: /眉|アイブロウ/, accept: ["眉", "アイブロウ"] },
  { key: /美容室|美容院|ヘアサロン|理容|ヘアー/, accept: ["美容室", "美容院", "ヘア", "髪", "カット", "カラー", "パーマ", "縮毛矯正", "ヘッドスパ"] },
  { key: /着物|呉服|着付|振袖|和装/, accept: ["着物", "呉服", "着付", "振袖", "帯", "和装", "浴衣"] },
  { key: /バー|BAR|Bar|酒場|スナック/, accept: ["バー", "BAR", "Bar", "スナック", "お酒", "カクテル", "ウイスキー", "ハイボール", "一杯", "グラス"] },
  { key: /居酒屋/, accept: ["居酒屋", "お酒", "料理", "一杯"] },
  { key: /カフェ|喫茶|珈琲|コーヒー/, accept: ["カフェ", "コーヒー", "珈琲", "喫茶"] },
  { key: /ラーメン/, accept: ["ラーメン", "麺", "スープ"] },
  { key: /パン|ベーカリー/, accept: ["パン", "ベーカリー"] },
  { key: /ケーキ|菓子|スイーツ/, accept: ["ケーキ", "お菓子", "菓子", "スイーツ"] },
  { key: /焼肉/, accept: ["焼肉", "お肉"] },
  { key: /寿司|鮨/, accept: ["寿司", "鮨"] },
  { key: /漢方/, accept: ["漢方"] },
  { key: /車検|自動車|車屋|整備工場|カーショップ/, accept: ["車検", "車", "整備", "点検", "タイヤ", "オイル"] },
  { key: /歯科/, accept: ["歯科", "歯"] },
  { key: /英会話|英語/, accept: ["英会話", "英語"] },
  { key: /ピアノ|音楽教室/, accept: ["ピアノ", "音楽", "レッスン"] },
  { key: /塾|学習|予備校/, accept: ["塾", "勉強", "学習", "受験"] },
  { key: /写真|フォト/, accept: ["写真", "撮影"] },
  { key: /リフォーム|工務店/, accept: ["リフォーム", "工事", "住まい"] },
  { key: /塗装/, accept: ["塗装", "塗り替え"] },
  { key: /クリーニング/, accept: ["クリーニング"] },
  { key: /トリミング|ペット/, accept: ["トリミング", "ペット", "わんちゃん", "犬", "猫"] },
  { key: /花屋|フラワー|生花/, accept: ["花束", "お花", "フラワー"] },
  { key: /税理士|会計/, accept: ["税理士", "税金", "確定申告", "会計"] },
  { key: /不動産/, accept: ["不動産", "物件", "住まい"] },
  { key: /保険/, accept: ["保険"] },
  { key: /広告|集客|マーケティング/, accept: ["広告", "集客"] },
  { key: /Web制作|ホームページ|サイト制作|LP制作/, accept: ["ホームページ", "サイト", "Web", "ウェブ"] },
  { key: /SNS|Threads|インスタ/, accept: ["SNS", "Threads", "インスタ", "投稿"] },
];

/** 業種の欄に辞書の言葉が無いとき、欄そのものから取る（末尾の「店・院・サロン」等は外す） */
const GENERIC_SUFFIX = /(専門店|専門|店舗|店|院|サロン|スタジオ|教室|ショップ|事務所|会社|屋)$/;

export interface IdentityProject {
  businessType?: string | null;
  storeName?: string | null;
  strength?: string | null;
  usp?: string | null;
  catchphrase?: string | null;
  area?: string | null;
  mode?: string | null;
}

const norm = (s: unknown) =>
  String(s ?? "")
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s　]/g, "");

/**
 * 「何をしているお店か」を表す言葉（投稿にどれか1つあれば伝わる）。
 * 業種の欄・店名を主にし、強み・ほかとの違い・キャッチコピーは辞書の言葉だけ足す（ご本人の登録から取る）。
 */
export function coreServiceWords(p: IdentityProject): string[] {
  const out = new Set<string>();
  const main = norm([p.businessType, p.storeName].filter(Boolean).join("\n"));
  const sub = norm([p.strength, p.usp, p.catchphrase].filter(Boolean).join("\n"));
  let mainHit = false;
  for (const d of SERVICE_DICT) {
    if (d.key.test(main)) {
      mainHit = true;
      for (const a of d.accept) out.add(a);
    }
  }
  if (!mainHit) {
    // 辞書に無い業種（例：自由入力の業態名）。欄そのものを2〜10字の言葉に分けて使う
    for (const raw of norm(p.businessType).split(/[、,\/／・（）()「」\n]+/)) {
      const w = raw.replace(GENERIC_SUFFIX, "");
      if (Array.from(w).length >= 2 && Array.from(w).length <= 10) out.add(w);
    }
  }
  // 強み・違いに出てくる施術・サービス名（例：ピラティスの店の「整体」「美容鍼」）も、その店の言葉として認める
  if (out.size > 0) {
    for (const d of SERVICE_DICT) if (d.key.test(sub)) for (const a of d.accept) out.add(a);
  }
  return Array.from(out);
}

/** この検査を掛けるアカウントか：業種の登録があり、個人ブランディングでなく、言葉が取れたとき（保守的に） */
export function identityApplies(p: IdentityProject): boolean {
  if (String(p.mode ?? "") === "personal") return false;
  if (!norm(p.businessType)) return false;
  return coreServiceWords(p).length > 0;
}

/** 投稿に「何のお店か」の言葉が入っているか */
export function hasBusinessIdentity(text: string, words: readonly string[]): boolean {
  const t = norm(text);
  return words.some((w) => w && t.includes(norm(w)));
}

/** 1日に「何のお店か」が無くてよい本数（少なくとも1本は自由な回を残す） */
export function identityFreeAllowance(slotsPerDay: number): number {
  const n = Math.max(1, Math.floor(Number(slotsPerDay) || 3));
  return Math.max(1, Math.floor(n * IDENTITY_FREE_RATIO));
}

/**
 * 今つくる1本に「何のお店か」が必要か。
 * dayTexts：同じ日（JST）にすでに予約・公開されている本文（見送り・失敗は除いたもの）
 */
export function identityRequiredNow(dayTexts: readonly string[], words: readonly string[], slotsPerDay: number): boolean {
  if (words.length === 0) return false;
  const without = dayTexts.filter((t) => !hasBusinessIdentity(t, words)).length;
  return without >= identityFreeAllowance(slotsPerDay);
}

/** 生成の指示に足す文（必要な回だけ） */
export function identityNote(words: readonly string[], area: string | null | undefined): string {
  const w = words.slice(0, 4).join("／");
  const a = String(area ?? "").trim();
  return `

【この投稿で必ず伝えること（運営の方針・厳守）】
- 読んだ人が「何のお店か・何をしてもらえるのか」が分かるように、お店がしていること（${w} のどれか）を本文に1回、自然に入れる
- 悩みだけ・雑談だけで終えない。悩みを書くなら、その悩みにお店の${w.split("／")[0]}がどう関わるか（どう向き合うか・何をするか）まで書く${a ? `\n- 地域（${a}）が自然に入るなら1回まで入れてよい（場面に地名を付け足すのは不自然なのでしない）` : ""}
- 登録に無いメニュー・コース・やりとり（返信やコメントをもらった話）は書かない`;
}

/** 作り直しのときの理由 */
export function identityRetryHint(words: readonly string[]): string {
  const w = words.slice(0, 4).join("／");
  return `- 何のお店の投稿か分からない（今日はすでに、お店のことが書かれていない投稿が出ている）。お店がしていること（${w} のどれか）を本文に1回入れ、悩みや場面にお店がどう関わるかを書く。`;
}

/** 地元の会話が直近7日で上限に達したか */
export function localTalkWeeklyCapped(countInWindow: number): boolean {
  return Number(countInWindow) >= LOCAL_TALK_WEEKLY_MAX;
}

// ── 悩みだけで終わる投稿 ───────────────────────────────

const WORRY = /(続かない|続けられ|悩み|悩んで|つらい|辛い|しんどい|だるい|痛い|痛む|痛み|こる|凝る|こって|凝って|固まる|固まって|疲れ|やる気|気づけば|気が付けば|気がつけば|いつの間にか|どうせ|できない|できなくて|無理|憂うつ|憂鬱|ため息|モヤモヤ|もやもや|イライラ|不安|ストレス|眠れない|太っ|むくみ|冷え|重い|重だる|張って|ハリ)/;
const SOLUTION = /(コツ|方法|ポイント|やり方|ために|すると|すれば|れば|てみ|試して|おすすめ|オススメ|大切|大事|まずは|ことから|しましょう|できます|変わ|楽に|整え|整う|ほぐ|伸ば|鍛え|改善|対策|解消|手順|ステップ|秘訣|一緒に|お手伝い|サポート|ご相談|相談|レッスン|施術|メニュー|予約|ケア|向き合|見直|原因|理由は|実は|だけでも|ように|ないで|ずに|大丈夫|必要はありません|逆効果|近道|てください|提案|ヒアリング|カウンセリング|進めて|合わせ|少しずつ|ひとつずつ|一つずつ|[うくぐすつぬぶむる]と[、,]|ましょう|ラク|らく|調整|指導|温め|教え|小ワザ|当院|当店|当サロン|当スタジオ|当教室)/;
/** 悩みだけの投稿は短い（文が多い投稿は何かを説明している） */
const WORRY_ONLY_MAX_SENTENCES = 4;

/**
 * 悩み・気分を書くだけで、解決の糸口もお店とのつながりも無い投稿か（true＝作り直し）。
 * 例の形：「何をやっても続かない。気づけば家でテレビ。」
 */
export function worryOnly(text: string, words: readonly string[], links: readonly string[] = []): boolean {
  const t = String(text ?? "");
  if (!WORRY.test(t)) return false;
  if (SOLUTION.test(t)) return false;
  if (hasBusinessIdentity(t, words)) return false;
  // 店名など、お店につながる言葉があれば悩みだけではない
  if (hasBusinessIdentity(t, links.filter((l) => Array.from(norm(l)).length >= 2))) return false;
  return sentencesOf(t).length <= WORRY_ONLY_MAX_SENTENCES;
}

export function worryOnlyRetryHint(words: readonly string[]): string {
  const w = words[0] ?? "お店のサービス";
  return `- 悩みや気分を書いただけで終わっていて、何の投稿か分からない。悩みを1つに絞り、その解決の糸口（具体的なコツ・原因・${w}でどう向き合うか）まで書く。`;
}

// ── 登録に無いやりとり・メニュー（作り話） ──────────────────

// 読み手とのやりとりだけを見る（お客様の声・感想は作り話チェック＝shared/fabricationCheck.ts の受け持ち）
const INTERACTION = /(返信|コメント|リプライ|リプ|DM|ダイレクトメッセージ|メッセージ)(を|が|で|も)?[^。！？!?\n]{0,12}?(いただき|頂き|いただい|頂い|もらい|もらっ|貰い|貰っ|くださっ|くれ|届き|届い|来まし|きまし|ありまし|寄せられ|多数)/;
/** 「聞いたら〜と教えてもらいました」：人に聞いて答えをもらった話（2026-12-15 金光で、無い答えを書いていた） */
const HEARSAY = /(質問し|聞い|尋ね|たずね)たら[^。！？!?\n]{0,30}?(教えてもらい|教えてもらっ|教えていただ|教えて頂|と言われ|って言われ|と返ってき)/;
/** 頼む・仮定・未来の言い方（作り話ではない） */
const INTERACTION_ASK = /(ください|下さい|くださいね|お待ち|待って|ぜひ|ませんか|ましょう|[？?]\s*$)/;
/** やりとりの言葉のすぐ後ろが仮定・願い（「コメントをいただけたら」「もらえると嬉しい」） */
const INTERACTION_IF = /^(たら|ても|ると|れば|ら嬉)/;

function sentencesOf(text: string): string[] {
  return String(text ?? "").replace(/\r/g, "").split(/(?<=[。！!？?])|\n/).map((s) => s.trim()).filter(Boolean);
}

/** やりとりの話でよく出る言葉（ネタとの突き合わせでは数えない） */
const INTERACTION_GENERIC = /^(返信|コメント|リプライ|リプ|DM|メッセージ|投稿|地元|皆さん|みなさん|方言|話題|前回|今回|最近|本当|自分|私|ありがとう|嬉|うれ)$/;

/** 本文の中身の言葉（漢字・カタカナ・英数字の2字以上のまとまり） */
function contentTokens(text: string): string[] {
  const out = new Set<string>();
  for (const m of Array.from(norm(text).matchAll(/[一-龠々ァ-ヶーA-Za-z0-9]{2,}/g))) if (!INTERACTION_GENERIC.test(m[0])) out.add(m[0]);
  return Array.from(out);
}

/**
 * 実際には無かった読み手とのやりとり（「〜と返信をいただきました」等）を書いていれば、その文を返す。
 * registered：お店の登録の文（ご本人が書いた事実）。同じ言い方・同じ引用があれば止めない。
 * source：投稿に付いた実際の返信など、ネタ帳の文（shared/materialHarvest.ts ③）。本文の中身の言葉が
 *   2つ以上（4字以上の言葉なら1つ）ネタに出てくれば、実際の返信を紹介した投稿とみなして止めない。
 *   地名・店名は登録に必ずあるので、突き合わせは source だけで行う。
 */
export function fabricatedInteraction(text: string, registered: string, source: string = ""): string | null {
  const reg = norm(registered);
  const src = norm(source);
  for (const s of sentencesOf(text)) {
    const m = s.match(INTERACTION) ?? s.match(HEARSAY);
    if (!m) continue;
    if (INTERACTION_ASK.test(s)) continue;
    if (INTERACTION_IF.test(s.slice((m.index ?? 0) + m[0].length))) continue;
    const quotes = Array.from(s.matchAll(/[「『]([^」』]{1,40})[」』]/g)).map((q) => norm(q[1]));
    if (quotes.some((q) => q && (reg.includes(q) || src.includes(q)))) continue;
    if (reg.includes(norm(m[0]))) continue;
    if (src) {
      const hits = contentTokens(text).filter((t) => src.includes(t));
      if (hits.length >= 2 || hits.some((t) => Array.from(t).length >= 4)) continue;
    }
    return s;
  }
  return null;
}

const MENU = /([ァ-ヶーA-Za-z一-龠々]{2,10})(レッスン|クラス|コース|プラン|メニュー|教室|講座|セミナー|ワークショップ)/g;
/** メニューの名前ではない言い方（「初回レッスン」「毎回のレッスン」など） */
/** お店がメニューとして出している言い方（「用意しています」「受け付けています」など） */
const MENU_OFFER = /(用意|あります|ございます|始め|はじめ|開始|受付|受け付け|案内|提案|おすすめ|オススメ|行って|行います|おこなって|実施|開催|できます|受けられ|選べ|ご利用|やって|お試し|人気)/;
const MENU_GENERIC = /^(初回|体験|毎回|今回|次回|前回|通常|普段|最初|本日|今日|当日|各|全|同じ|別|他|一般|定番|人気|基本|料金|予約|当店|当院|お店|店舗)$/;

/**
 * 登録に無いメニュー・コース名（例：登録に無い「ペアレッスン」）を書いていれば、その名前を返す。
 * 名前の前半（「ペア」）か、長い名前なら前半・後半の半分が登録にあれば止めない（言い換えを許す）。
 */
export function unregisteredMenu(text: string, registered: string): string | null {
  const reg = norm(registered);
  for (const s of sentencesOf(text)) {
    // 問いかけ（「よく行く散歩コース、ありますか？」）と、お店が出している話でない文は見ない
    if (/[？?]\s*$/.test(s) || !MENU_OFFER.test(s)) continue;
    for (const m of Array.from(s.matchAll(MENU))) {
      const prefix = norm(m[1]);
      const full = norm(m[0]);
      if (MENU_GENERIC.test(prefix)) continue;
      if (reg.includes(full) || reg.includes(prefix)) continue;
      const chars = Array.from(prefix);
      if (chars.length >= 4) {
        const half = Math.ceil(chars.length / 2);
        if (reg.includes(chars.slice(0, half).join("")) || reg.includes(chars.slice(-half).join(""))) continue;
      }
      return m[0];
    }
  }
  return null;
}

// ── 地元の会話：意味の通らない冗談・お店の世界と関係のない話 ─────────

/**
 * 地元の言葉の意味を書き手が当て推量して「笑」で締める冗談（例の形：「〇〇で『△△』って言うと…□□のときですかね？笑」）。
 * 地元の人への質問として意味が通らないので作り直す。
 */
export function localTalkJoke(text: string): boolean {
  const t = String(text ?? "");
  const guessMeaning = /(って言うと|っていうと|って言ったら|っていったら|と言えば|といえば|って聞くと)/.test(t);
  const guess = /(ですかね|でしょうかね|かな)[？?]?/.test(t);
  const laugh = /(笑|ｗ|（笑）|\(笑\))/.test(t);
  return guessMeaning && guess && laugh;
}

/** 体のお店の世界の言葉（地元の会話でお店の世界とつながっているか） */
const BODY_WORLD = /(肩|腰|首|背中|姿勢|猫背|寝る|寝方|寝返り|枕|座り|座る|抱っこ|膝|ひざ|足|脚|靴|体|からだ|カラダ|ストレッチ|歩|骨盤|産後|こり|凝り|むくみ|冷え|運動|健康)/;

/**
 * 地元の会話が、地名・地元の名前のある場所にも、お店の世界にも触れていないか（true＝関係がない・作り直し）。
 * 例の形：「目玉焼き、しょうゆとソースのどちら？」「休日はテントを張るスペース確保に一苦労」（どの町・どの店でも言える雑談）。
 * places：登録の地域・地元の言葉。words：coreServiceWords。bodyBusiness：体のお店か（体の言葉もお店の世界とみなす）。
 */
/** 地元の名前のある場所・言葉（「〇〇神宮」「〇〇駅」「〇〇線」「〇〇弁」「国道486号」など）。登録に無い地名でも、地元の話として成り立つ */
const NAMED_LOCAL = /([一-龠々ァ-ヶー]{1,8}(神宮|神社|寺|山|川|駅|線|地区|通り|商店街|公園|城|橋|港|湖|島|町|市|村|区|郡|県|弁|まつり|祭り)|国道\s*[0-9０-９]+)/;

export function localTalkUnrelated(text: string, places: readonly string[], words: readonly string[], bodyBusiness: boolean): boolean {
  const t = String(text ?? "");
  if (places.some((p) => p && t.includes(p))) return false;
  if (NAMED_LOCAL.test(t)) return false;
  if (hasBusinessIdentity(t, words)) return false;
  if (bodyBusiness && BODY_WORLD.test(t)) return false;
  return true;
}

/** 体のお店か（業種の欄で見る） */
export function isBodyBusiness(businessType: string | null | undefined): boolean {
  return /(整体|整骨|接骨|鍼|灸|カイロ|ピラティス|ヨガ|マッサージ|もみほぐし|リラクゼーション|トレーニング|ジム|フィットネス|パーソナル|治療|リハビリ)/.test(String(businessType ?? ""));
}

// ── 朝の点検（公開済みの投稿をあとから数える） ─────────────────

export interface AuditPost {
  id: number;
  content: string;
  angle: string | null;
}

export interface AccountAudit {
  total: number;
  /** 何のお店か分からない投稿 */
  noIdentityIds: number[];
  localTalkIds: number[];
  worryOnlyIds: number[];
  /** 作り話の疑い（登録に無いやりとり・メニュー） */
  fabricationIds: number[];
  /** 点検で印を付けるか */
  flagged: boolean;
  reasons: string[];
}

/** 1日の地元の会話がこの本数以上なら印（週2本までのため、1日に2本は多すぎる） */
export const AUDIT_LOCAL_TALK_DAY_MAX = LOCAL_TALK_WEEKLY_MAX;

/**
 * 1アカウント・1日分の公開済みの投稿を数える（純粋な関数。文は返さない）。
 * registered：お店の登録の文、source：ネタ帳の文（どちらも作り話の判定に使う）。
 */
export function auditAccountPosts(posts: readonly AuditPost[], project: IdentityProject, registered: string, source: string = ""): AccountAudit {
  const applies = identityApplies(project);
  const words = applies ? coreServiceWords(project) : [];
  const res: AccountAudit = { total: posts.length, noIdentityIds: [], localTalkIds: [], worryOnlyIds: [], fabricationIds: [], flagged: false, reasons: [] };
  for (const p of posts) {
    const lt = p.angle === "local_talk";
    if (lt) res.localTalkIds.push(p.id);
    if (applies && !hasBusinessIdentity(p.content, words)) res.noIdentityIds.push(p.id);
    if (applies && !lt && worryOnly(p.content, words, [project.storeName ?? ""])) res.worryOnlyIds.push(p.id);
    if (fabricatedInteraction(p.content, registered, source) || unregisteredMenu(p.content, registered)) res.fabricationIds.push(p.id);
  }
  if (res.total > 0) {
    // 生成の決まり（1日の自由な回＝identityFreeAllowance）を超えたら印
    if (applies && res.noIdentityIds.length > identityFreeAllowance(res.total)) res.reasons.push("何のお店か分からない投稿が多い");
    if (res.localTalkIds.length >= AUDIT_LOCAL_TALK_DAY_MAX) res.reasons.push("地元の会話が多い");
    if (res.worryOnlyIds.length > 0) res.reasons.push("悩みだけの投稿");
    if (res.fabricationIds.length > 0) res.reasons.push("作り話の疑い");
  }
  res.flagged = res.reasons.length > 0;
  return res;
}

// ── 日付（JST） ───────────────────────────────────

const JST_MS = 9 * 3600_000;
/** at を含む JST の1日の始まり・終わり（UTC の Date） */
export function jstDayRange(at: Date): { start: Date; end: Date } {
  const t = at.getTime() + JST_MS;
  const startJst = t - (((t % 86400_000) + 86400_000) % 86400_000);
  const start = new Date(startJst - JST_MS);
  return { start, end: new Date(start.getTime() + 86400_000) };
}

/**
 * 生成の前に数える：その日の本文と、直近7日（その日を含む）の地元の会話の本数。
 * posts は jstDayRange(at).end から LOCAL_TALK_WEEKLY_DAYS 日前までの予約・公開分。
 */
export function dayAndWeekCounts(
  posts: ReadonlyArray<{ content: string; angle: string | null; scheduledAt: Date | null }>,
  at: Date,
): { dayTexts: string[]; localTalkInWeek: number } {
  const { start, end } = jstDayRange(at);
  const weekStart = end.getTime() - LOCAL_TALK_WEEKLY_DAYS * 86400_000;
  const dayTexts: string[] = [];
  let localTalkInWeek = 0;
  for (const p of posts) {
    const t = p.scheduledAt ? p.scheduledAt.getTime() : NaN;
    if (!Number.isFinite(t)) continue;
    if (t >= start.getTime() && t < end.getTime()) dayTexts.push(p.content);
    if (p.angle === "local_talk" && t >= weekStart && t < end.getTime()) localTalkInWeek++;
  }
  return { dayTexts, localTalkInWeek };
}

/**
 * Auto Post Scheduler
 *
 * Automatically generates AI posts and schedules them for Threads publishing.
 * Runs daily via cron. For each eligible user (paid + Threads connected + autoPostEnabled),
 * generates posts and adds them to the scheduled post queue.
 */

import { mediaPostNote, findPhotoCaptionCopy } from '../shared/mediaPosts';
import { dropOffSeasonSamples } from '../shared/jpQualityGuard';
import cron from "node-cron";
import * as db from "./db";
import { getPlan } from "../shared/plans";
import { OCCUPIED_GAP_MINUTES, parseFixedPostHours, planFixedDaySlots, fixedSlotTimes, slotTimeForIndex, nudgeAwayFromOccupied } from "../shared/fixedPostHours";
import { buildCtaText } from "../shared/autoPostCta";
import { charBudgetFor, resolveWithAlternation, POST_LENGTHS, trimToBudget, SHORT_TARGET_NOTE } from "../shared/postLength";
import { applyTicSentenceRepair, checkNaturalized, endsWithQuestion, findAgreementQuestion, findBannedTic, findRepeatedHookNumber, hasTicOrAgreement, introducesTic, findRepeatedPhraseExcept, repeatCoversBody, findTicSentence, polishPunctuation } from "../shared/jpQualityGuard";
import { generateThreadsPrompt } from "../shared/threadsPrompts";
import { SEASONAL_TOPICS } from "../shared/seasonalTopics";
import { pickAngle, getAngle } from "../shared/postAngles";
import { looksLikeRecruiting, RECRUITING_POST_ADDENDUM, hasRecruitingMarker, recruitingLocalFor, recruitingOfferTurn, recruitingLocalNote, recruitingLocalMissing, recruitingLocalTalkAllowed, dropRecruitDenials, RECRUIT_CALL_STRIP_WORDS, appendRecruitEntry, prependRecruitCall, recruitingLocalTalkOnly } from "../shared/recruitingPost";
import { touchesDeclined, filterStyleSamples, normalizeForPatterns, filterCounseling } from "../shared/declinedPatterns";
import { overusedHits, dropOverusedLines, dropFramedSentences, framesOf, hitsSurveyAvoid, lineHitsFrames, stickyHits, coversTopic, dropStickyLines } from "../shared/freshTopic";
import { isPersonalMode, personalModePromptOverride } from "../shared/personalBrand";
import { stripRawUrls } from "../shared/sanitize";
import { earlierRejectedNote } from "../shared/naturalnessRetryHint";
import { pickRotatingTopic, usedInRecentPosts } from "../shared/topicRotation";
import { trialRules, inLearning, isUncappedAccount } from "../shared/learningAccounts";
import { isTreeDesignKey } from "../shared/treeDesign";
import { bannedRuleFor, scrubProjectForAccount, findAccountBannedWord, accountBannedNote } from "../shared/accountBannedWords";
import * as bizId from "../shared/businessIdentity";
import { LOCAL_TALK_ANGLE_ID, mentionsTownList, localTalkNote, localTalkPlaces, localTalkOptedOut, localTalkOptedOutByRules, recentSeasonFoodTalk, recentLocalTalks, usedLocalTalkOpeners, localTalkPlanFor, localTalkDue, localTalkCapped, offTopicLocalTalk } from "../shared/localTalk";

/**
 * 試し生成（scripts/ops/autopost-dryrun.mts・AUTOPOST_DRY_RUN=1）のときだけ、書き方の決まりを差し替えて試す。
 * 本番のお客様の記録を書き換えずに「決まりを入れたらどう書かれるか」を確かめるため（2026-10-21）。本番の生成では常に null。
 */
function dryRunOwnerRules(): string | null {
  if (process.env.AUTOPOST_DRY_RUN !== '1') return null;
  const v = process.env.DRY_OWNER_RULES;
  return v != null && v !== '' ? v.replace(/\\n/g, '\n') : null;
}
import { invokeLLM } from "./_core/llm";
import { nanoid } from "nanoid";
import { approvedLocalTerms } from './localGeo';
import { multiStoreLabels, pickStoreForPost, counselingStoreTexts } from "../shared/storeAreaPick";
import { LEDGER_REJECT_LIMIT, LedgerRejectCounter } from "../shared/ledgerRejects";
import { TopicRejectCounter, TOPIC_REJECT_LIMIT } from '../shared/topicRejects';
import { SAME_DAY_ALLOWED_MARK, SAME_DAY_GUARD, retrySameDayTopic, sameDayRetryHint } from '../shared/sameDayTopic';

// 自動投稿のローテーション。Threads講座の実測知見に合わせ、
// 「共感・会話を生む短文型」を主力にし、売り込み色の強い型は頻度を絞る。
// （実測: 短い共感/質問投稿ほど閲覧・返信が伸び、毎回オファー付きの長文は
//   広告として流し読みされ到達が落ちる。オファーは5〜6投稿に1回で十分）
const POST_TYPES = [
  'aruaru', 'empathy', 'qa', 'local', 'list', 'offer'
] as const;

// CTA（LINE誘導文）を本文に連結する投稿タイプ。
// それ以外の型の誘導はプロフィール・固定投稿に任せる
// （毎回CTAを付けると全投稿が広告になり評価が落ちる）。
// 締め方は型で分ける: リーチ型は言い切り、会話型（aruaru/empathy/qa）のみ
// 答えやすい小さい問いかけ可（実測: 漠然とした問いかけ締めは0.89倍で負け）。
const CTA_POST_TYPES = new Set<string>(['offer', 'local']);
const CONVERSATION_POST_TYPES = new Set<string>(['aruaru', 'empathy', 'qa', 'deep_worry']);

const PURPOSES = ['cv', 'awareness', 'authority', 'fan'] as const;

// 自動投稿の読みやすさ上限（スマホ前提）。
// 実測（114アカウント・3.2万投稿）: 100字を超えた瞬間に閲覧が3〜4割落ちる。
// プロンプトでは50〜100字を指示し、AIが超過した場合は段落単位で機械的に削る。
// （バッファ込みの機械カット上限。指示上限100字＋多少の超過を許容）
const AUTO_POST_CHAR_BUDGET = 140;

// 生成プロンプトの末尾に付ける自動投稿専用の最終指示。
// LLMは末尾の指示に最も従いやすいため、文字数と1行目のルールをここで再強調する。
// ★2026-10-18：末尾のお手本の形（冒頭に数字…）の最後の1行は、以前「マシンが支えてくれるピラティスは、この3つ全部いらないんです！」だった。
//   Moveact の話が全員のプロンプトに入り、玉島（acc10・マシンは使わない方針）の「マシンがサポートするので大丈夫です」の元になっていたため、業種を問わない1行に差し替えた。
const AUTO_POST_STYLE_ADDENDUM = `

【自動投稿モードの最終指示（これまでの全指示より優先・厳守）】
★スマホの画面で読まれる前提。「短い文・文ごとの改行・適度な余白」が正解（下の改行のルール）。
★実測データ（114アカウント・3.2万投稿の分析）: 50字までの投稿は1.19倍見られ、100字を超えると3〜4割落ちる。冒頭に数字を置く型だけが唯一の勝ち型（1.17倍）。Threads Studioの全アカウントの直近30日（2026-10-11）でも、50字以内は約2倍見られ、151字を超えると約0.5〜0.7倍に落ちている。
- mainPost は合計 **50〜100文字**。理想は50字前後で言い切る。これを超えたら情報を削る。長い説明は書かない。伝えきれない話は、1つに絞って次の投稿に回す。
- **1行目に「数字」を置くのを最優先**。「◯◯が治らない人の共通点3つ」「9ヶ月で20.8キロ」のような、個数・期間・実績の数字。
- 数字が使えないときは、読む人の心の声をそのまま一言で置く（「もう痩せられない。」「朝、起きるのがつらい。」のように）か、意外な事実で始める。
- **「〜だと思いませんか？」「皆さんはどうしていますか？」のような漠然とした問いかけで締めない**（実測0.89倍で負け筋）。基本は言い切って終わる。
- **「〜な人へ」という呼びかけで始めない**（実測0.88倍で負け筋）。
- **改行は必ず文末（。！？）の直後だけ。文の途中で改行するのは絶対禁止**（途中で切ると逆に読みにくい）。
- **「。」のたびに改行する（1文＝1行）**。1つの文は途中で改行せず1行で書き切り、文が終わったら必ず次の行へ移る。
- **空行は話が切り替わる所だけ**。1文ごとに毎回空行を入れない（1文ずつ空行で区切った形はAIっぽく見える）。空行なしで続けるのは4行まで。5行目に入るなら、その前に空行を1つ入れる（画面が文字で埋まったら失敗）。
- **かたまりの長さをそろえない**。1行だけのかたまりと、2〜4行のかたまりを混ぜる。
- 1文は30文字以内を目安に短く。
- 1投稿1メッセージ。伝えることを1つに絞る。
- **扱う悩み・話題は1つだけ**。2つ並べない（「目の疲れと首肩のコリ」ではなく、どちらか1つ）。
- **読む人を具体的な言葉で思い浮かべられるように書く**（「肩こりの方」より「夕方になると首が重くなる事務の仕事の方」）。登録された「お客さん像」の範囲で書き、登録に無い職業・年齢は足さない。文の途中で使い、「〜な人へ」で書き出さない。
- 数字は具体的にするほど伝わる。ただし年数・人数・回数・期間は登録情報にそのまま書かれているものだけ使う（体重が何kg減ったなどの変化の数字は、登録にあっても使わない）。
- 本文にリンク（URL）を貼らない。
- 宣伝口調・案内文口調（「ご案内します」「ぜひご利用ください」）は使わない。友達に話す口調で。
- **かぎかっこ「」は会話だけに使う**（お客様に言われた言葉・心の声など、実際の発言のときだけ）。言葉を目立たせるための「」は使わない（使いすぎると読みにくい）。

【AIっぽさの禁止（最重要）】次の「AI文の癖」が1つでもあると読者はスルーする。全て禁止：
- 定型フレーズ：「〜してみませんか」「〜がおすすめです」「〜はいかがですか」「安心してください」「ぜひ」「〜と思われがちですが」「実は〜なんです」の乱用
- 全部説明しようとする（原因→理由→解決→行動まで1投稿に詰める）。人間は言い切って終わる。
- です・ます の機械的な連続。体言止め・「〜って」の引用・「…」の余韻でリズムを作る（「〜ですよね」は下の【問いかけのルール】どおり禁止なので使わない）。
- 主語と述語がねじれた文（「Moveactは、体って変わらないですよね」等）は絶対に書かない。
- 文末は「です・ます」を基本にする。2行目以降で、動詞や形容詞の言い切り（「〜する。」「〜なる。」「〜している。」「〜を行う。」）で文を終えない。お店の説明やコツを言い切りで書くと機械的に読める。名詞で終わる体言止めは使ってよい。問いかけの文は必ず「？」で終える。
- 教科書のようにきれいに整いすぎた文。人間の投稿には少しの脱線・言い直し・つぶやきが混ざる。

【炎上・信用低下の禁止（実際のThreads調査より・厳守）】
反応が大きくても、お店の信用を落とす書き方は使わない。次はすべて禁止：
- **他人・同業・他院・特定の方法や商品を批判する**（「〇〇は間違い」「〇〇な人は来ないでください」「知らないのは日本人だけ」等）。悪者を作らない。
- **同情を引く経営の弱音**（「潰れそう」「赤字です」「応援してください」）。集客の投稿で店の不安を見せない。
- **自虐・体型や容姿を貶す表現**（自分にも他人にも）。
- 恐怖で煽る断定（「放置すると危険」「一生治りません」）。不安を煽らず、安心を渡す。
- 「絶対」「必ず治る」など効果の断定（景表法・薬機法の観点でも危険）。

【伸びているポジティブ型（実測・積極的に使う）】
- 専門家として知っている**小さな方法を1つ、無料で出し惜しみせず渡す**（「1日5分」「10秒」など所要時間つき）。
- 「〜と教わって、試したらこう変わった」のように、**押し付けず体験として語る**。
- お客様の思い込みを「実は逆なんです」と**やさしく解いて安心させる**。

【人のぬくもり（毎回必ず入れる）】AI感を消す最重要ルール：
- **絵文字を1〜3個**、感情が動く場所に自然に入れる（😊💦✨🙌😅など。文末に機械的に並べない・毎回同じ絵文字にしない・3個を超えない）。
- **「！」を1〜2箇所**、本当に気持ちが動くところで使う（全部の文に付けない）。
- **自分の実感をひとこと**入れる：「個人的には」「これは本当に多いです」「毎日聞きます」のような、書き手の体温が伝わる一言。
  ただし「正直」「実は」「ぶっちゃけ」「ちなみに」は使わない（下の【足してはいけない言葉】と同じ。人間の投稿にはほぼ出ない常套句）。
- 冷たく事務的なトーンで終わらせない。最後の一文はやわらかく（絵文字か「！」か話し言葉で）。

【お手本の形（冒頭に数字・短く言い切る・1文ずつ改行・ぬくもりあり）】
運動が続かない人の共通点、3つあります。

頑張りすぎ・完璧主義・ひとりでやる。
これ全部当てはまる方、本当に多いです😅

ひとつずつ減らしていけば大丈夫です！`;

// 会話型（あるある・共感・Q&A）にだけ許可する締めの追加指示。
// リーチ型は言い切りで終わるが、会話型は返信をもらうのが目的なので
// 「具体的で答えやすい小さい問いかけ」1つで締めてよい。
const CONVERSATION_ENDING_ADDENDUM = `

【この投稿は会話型】この投稿だけは、最後を「具体的で答えやすい小さい問いかけ」1行で締めてよい。
- 読者が一言で答えられる、実際に答えを知りたい質問にする（人間の投稿の問いかけは全部これ）。
- 「〜いませんか？」「〜だと思いませんか？」「気になりませんか？」のような**同意を求める確認疑問は禁止**。機械だけが書く形で、読者は答えようがない。
- この指示文の中の言い回しをそのまま投稿に使わない。やわらかい敬語で。`;

// 季節ズレ防止：LLMは「今日がいつか」を知らないため、8月に梅雨ネタを書く事故が
// 実際に起きた（2026-08-14 三上さん指摘）。JSTの今日の日付と今月の季節ネタを
// 明示し、時期外れの季節話題を禁止する。
function seasonContextJST(): string {
  const jst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const y = jst.getUTCFullYear();
  const m = jst.getUTCMonth() + 1;
  const d = jst.getUTCDate();
  const season = (m === 12 || m <= 2) ? '冬' : m <= 5 ? '春' : m <= 8 ? '夏' : '秋';
  const offSeason =
    season === '夏' ? '梅雨・花粉・年末年始・冬の冷え'
    : season === '春' ? '猛暑・お盆・年末年始・雪'
    : season === '秋' ? '梅雨・猛暑・花粉・年始'
    : '梅雨・猛暑・お盆・花粉';
  const topics = (SEASONAL_TOPICS[m] ?? []).map((t) => t.label).join('・');
  return `

【今日の日付と季節（厳守）】
- 今日は${y}年${m}月${d}日（季節：${season}）。投稿は必ず「今の季節」に合わせること。
- 今の時期に合わない季節の話題（例：${offSeason}）は絶対に書かない。
- 季節に触れる場合は、今月の一般的な話題（${topics}）の範囲から選ぶ。具体的なイベント名・日付・数値を推測で足さない。`;
}

// 人間化リライト（2パス目）で除去したいAI定型表現。
// 機械チェック用：リライト後もこれらが残っていたらログに残す（品質モニタリング）。
const AI_PHRASE_PATTERNS = [
  /してみませんか/, /がおすすめです/, /はいかがですか/, /安心してください/,
  /と思われがちですが/, /ぜひ一度/, /してみてください/,
];

// ★地域ガード：都道府県・主要都市の地名リスト。
//   プロジェクト自身の店舗情報（area/localTerms等）に含まれない地名が本文に
//   混入していたら「別地域の投稿」として公開せずスキップする。
//   デモデータ混入・AIの幻覚による「渋谷区」事故の最終防衛線。
const REGION_WORDS = [
  '北海道','青森','岩手','宮城','秋田','山形','福島','茨城','栃木','群馬',
  '埼玉','千葉','東京','神奈川','新潟','富山','石川','福井','山梨','長野',
  '岐阜','静岡','愛知','三重','滋賀','京都','大阪','兵庫','奈良','和歌山',
  '鳥取','島根','広島','山口','徳島','香川','愛媛','高知','福岡','佐賀',
  '長崎','熊本','大分','宮崎','鹿児島','沖縄',
  '渋谷','新宿','池袋','銀座','横浜','川崎','名古屋','札幌','仙台','神戸','梅田','難波',
];

/**
 * 本文に「このプロジェクトの地域ではない地名」が含まれていればその地名を返す。
 * allowedSources（店舗のエリア・地元呼称・店名・強み等）に登場する地名は許可。
 */
function findForeignRegionWords(
  text: string,
  allowedSources: Array<string | null | undefined>,
): string[] {
  const allowed = allowedSources.filter(Boolean).join('\n');
  return REGION_WORDS.filter((w) => text.includes(w) && !allowed.includes(w));
}

/**
 * 人間化リライト（2パス目）。
 * 1パス目の生成結果を「友達に送るメッセージ」の口語に書き直す。
 * モデル・APIは同じものを使い、編集専用の短いプロンプトで役割を絞ることで
 * 「構成が整いすぎたAI文」を崩す。事実の追加は禁止（削るのは可）なので
 * factGuard通過後に実行しても捏造は発生しない。
 * 失敗時は元のテキストをそのまま返す（リライトはベストエフォート）。
 */
/**
 * 品質ガードで落ちた理由を、同じ枠の作り直しに渡すための一時置き場（プロセス内・その場限り）。
 * キー＝ユーザー:アカウント:枠。作り直しループが読んで generateAutoPost の retryHint に渡す。
 */
const lastRejectReason = new Map<string, string>();
/**
 * アカウントごとの1日の契約の本数（朝・夜の生成ループが入れる）。「何のお店か」の1日の割り当て（shared/businessIdentity.ts）に使う。
 * 入っていないとき（3案・試し生成など）は3本として数える。
 */
const slotsPerDayByAccount = new Map<number, number>();
const rejectKey = (userId: number, accountId: number, slot: number) => `${userId}:${accountId}:${slot}`;
/** 試し生成のスクリプトが、本番の作り直しループと同じく前回の理由を次へ渡すための読み出し口（読むだけ） */
export function lastRejectHintFor(userId: number, accountId: number, slot: number): string | null {
  return lastRejectReason.get(rejectKey(userId, accountId, slot)) ?? null;
}
/**
 * ★同じ枠で自然さの点検に落ちた文を、作り直し・保証パスを通して覚えておく（2026-10-09 夜間整備）。
 *   lastRejectReason は直前の1回分しか持たないため、10/9朝 acc33 slot0 は6回とも
 *   「セルフマッサージでセルライトは減らない」を言い回しだけ変えて書き、保証パス3回とも落ちて枠が欠けた。
 */
const rejectedLinesBySlot = new Map<string, string[]>();
function clearReject(rk: string): void {
  lastRejectReason.delete(rk);
  lastRejectGuard.delete(rk);
  rejectedLinesBySlot.delete(rk);
}

/**
 * 試し生成（AUTOPOST_DRY_RUN=1）。本番データを読むだけで、記録・投稿は一切書かない。
 * 反映後の確認や、お客様に見せる前の試作に使う（collect と一緒に使う）。
 */
function isDryRun(): boolean {
  // ★本番（NODE_ENV=production）では効かない。誤って環境変数に入っても投稿が黙って止まらないように（2026-10-04 点検）
  if (process.env.AUTOPOST_DRY_RUN === '1' && process.env.NODE_ENV === 'production') {
    console.error('[AutoPost] AUTOPOST_DRY_RUN は本番では無視します（環境変数から外してください）');
    return false;
  }
  return process.env.AUTOPOST_DRY_RUN === '1';
}

/**
 * 作り直しの理由を、次の作り直しへ渡すと同時にDBへ残す（2026-09-22）。
 *
 * ★ログだけでは数えられない。本番のコンテナは再デプロイのたびに作り直され、
 *   それ以前のログが全部消える（9/19 20時・9/21 01:16 に実際に起きている）。
 *   9/22 未明の夜間整備では、6時の生成のログが 09:52 の再デプロイで消えており、
 *   「同じ理由で3回落ちて投稿ゼロになった人」を1件も数えられなかった。
 *
 * 記録に失敗しても投稿の生成は止めない（待たない・例外を投げない）。
 *
 * @param guard   どの検査か（数えるときの見出しになる）
 * @param hint    次の作り直しへ渡す文（これまでどおり lastRejectReason に入る）
 * @param detail  数えるための短い中身（省略時は hint を丸めて使う）
 * @param gaveUp  この作り直しで枠を捨てたか（＝お届けが1本減った）
 */
/**
 * 新しい検査を「見るだけ」で動かす（2026-12-03 三上様「その順で全部進めて」の7）。
 * 本番の環境変数 GUARD_SHADOW=coherence,placeGreeting のように名前を並べると、その検査は止めずに
 * 「止めていたら落ちた」を postRejectLog に <名前>Shadow で残すだけになる。数字を見てから効かせる・効かせたあと様子がおかしいときに戻す、の両方に使う。
 */
export function guardShadow(name: string): boolean {
  return String(process.env.GUARD_SHADOW || '').split(',').map((x) => x.trim()).includes(name);
}
/** 同じ枠で最後に落ちた検査の名前（意味が通らない文で落ちた枠を、別の話題で作り直すために使う・2026-12-03） */
const lastRejectGuard = new Map<string, string>();
/**
 * いま書いている枠の「今日のネタ」（ネタ帳の番号）と、そのネタがその日に落ちた回数（shared/ledgerRejects.ts・2026-12-05）。
 * 残り1件のネタが毎回落ちると、投稿が保存されずネタが休みに入らないため、その朝の全部の枠が同じネタで落ち続けていた。
 */
const ledgerItemBySlot = new Map<string, number>();
const ledgerRejectCounter = new LedgerRejectCounter();
/** いま書いている枠の「今日の主題」と、その主題がその日に落ちた回数（shared/topicRejects.ts・2026-12-25） */
const topicBySlot = new Map<string, string>();
const topicRejectCounter = new TopicRejectCounter();
function noteReject(
  guard: string,
  userId: number,
  accountId: number,
  slot: number,
  hint: string,
  opts: { detail?: string; gaveUp?: boolean; rejectedLines?: string[] } = {},
): void {
  const rk = rejectKey(userId, accountId, slot);
  const earlier = rejectedLinesBySlot.get(rk) ?? [];
  lastRejectReason.set(rk, [hint, earlierRejectedNote(earlier, opts.rejectedLines ?? [])].filter(Boolean).join('\n'));
  if (opts.rejectedLines?.length) rejectedLinesBySlot.set(rk, [...earlier, ...opts.rejectedLines].slice(-8));
  lastRejectGuard.set(rk, guard);
  if (isDryRun()) return;
  void db
    .recordPostReject({ userId, threadsAccountId: accountId, guard, detail: opts.detail ?? hint, gaveUp: opts.gaveUp })
    .catch(() => undefined);
  noteLedgerReject(rk, guard, userId, accountId);
  noteTopicReject(rk, guard, accountId);
}
/** いまの枠の「今日の主題」が落ちた回数を数え、上限に達したらその日は主題に選ばない */
function noteTopicReject(rk: string, guard: string, accountId: number): void {
  const topic = topicBySlot.get(rk);
  if (!topic || /(Repaired|Shadow)$/.test(guard)) return;
  if (topicRejectCounter.note(accountId, topic) === TOPIC_REJECT_LIMIT) {
    console.warn(`[AutoPost] 主題「${topic.slice(0, 30)}」は今日${TOPIC_REJECT_LIMIT}回落ちたため、今日は主題に選ばない account=${accountId}`);
  }
}
/** いまの枠の「今日のネタ」が落ちた回数を数え、上限に達したらその日は渡さない（shared/ledgerRejects.ts・2026-12-05） */
function noteLedgerReject(rk: string, guard: string, userId: number, accountId: number): void {
  const ledgerId = ledgerItemBySlot.get(rk);
  // 「その1文だけ直して先へ進んだ」記録（〜Repaired）と見るだけの検査（〜Shadow）は、作り直しではないので数えない
  if (ledgerId != null && !/(Repaired|Shadow)$/.test(guard) && ledgerRejectCounter.note(ledgerId) === LEDGER_REJECT_LIMIT) {
    console.warn(`[AutoPost] ネタ帳 #${ledgerId} は今日${LEDGER_REJECT_LIMIT}回落ちたため、今日はこのネタを渡さない（ほかのネタ・お店の情報から書く） account=${accountId}`);
    void db.recordPostReject({ userId, threadsAccountId: accountId, guard: 'ledgerItemSkipped', detail: `#${ledgerId} 今日${LEDGER_REJECT_LIMIT}回落ちた（最後は ${guard}）`, gaveUp: false }).catch(() => undefined);
  }
}

/**
 * 決まり文句・同意確認疑問（「〜ていませんか？」等）を含む1文だけを、地の文の言い切りに差し替える。
 * 他の文・改行・絵文字には触れない（ご本人の書き方を残すため）。直せなければ null。
 * 2026-10-15 週次リサーチ：書き直しを省くアカウント（手直し3本以上・学習の枠）で
 * この形が作り直し・最後の1回の公開まで残るようになったための対処。
 */
export async function repairTicSentence(text: string): Promise<string | null> {
  // ★2026-11-05 週次リサーチ：当たる文が複数ある投稿（箇条書きの各行が「〜ていませんか？」）を
  //   1文ずつ順に直す。最大5文。最後に全体を検査し、1文でも残れば null（従来どおり作り直し）。
  let cur = text;
  for (let i = 0; i < 5; i++) {
    const bad = findTicSentence(cur);
    if (!bad) break;
    const next = await repairOneTicSentence(cur, bad);
    if (!next) return null;
    cur = next;
  }
  return cur !== text && !hasTicOrAgreement(cur) ? cur : null;
}

async function repairOneTicSentence(text: string, bad: string): Promise<string | null> {
  try {
    const prompt = `次の1文は、読む人に同意を求める確認の疑問（「〜ていませんか？」「〜と思いませんか？」など）になっています（この形は禁止）。
同じ意味のまま、疑問形にしない地の文の言い切り1文に直してください。

- 悩みや思い込みは、そのまま描く（例：「朝、腰が固まって起き上がれない。」「体重計の数字だけを見てしまう。」）。
- 誘いの疑問（「〜しませんか」）にもしない。
- 悩んでいる人を書き手に入れ替えない。「〜に悩んでいませんか？」を「〜に悩んでいます。」「〜と諦めています。」にすると、お店自身が悩んでいるように読める（禁止）。「〜に悩んでいる方へ。」か、悩みの中身をそのまま描く一文（「何をしても脂肪が落ちない。」）にする。
- 読む人の気持ちを決めつけない。「そう思っていませんか？」を「そう思っているだろう。」「そう思っているでしょう。」にしない（禁止）。「そう思われがちです。」「そう感じる方もいます。」の形にする。
- 事実・数字・地名・店名を足さない、変えない。前後の文に合わせて、です・ます調か常体かを元の文に合わせる。
- 絵文字は元の文にあるものだけ残す。

【出力】直した1文だけ。前置き・説明・引用符は不要。

元の文：${bad.trim()}`;
    const res = await invokeLLM({ purpose: 'post_tic_repair', messages: [{ role: 'user', content: prompt }] });
    const out = (res.choices[0]?.message?.content ?? '').toString().trim();
    return applyTicSentenceRepair(text, bad.trim(), out, { allowOthers: true });
  } catch (e) {
    console.warn(`[AutoPost] 1文の差し替えに失敗: ${(e as Error)?.message}`);
    return null;
  }
}

export async function naturalizeContent(
  text: string,
  personal: boolean = false,
  brandVoice?: string | null,
  /** 下書きに入っている「この店を指す言葉」（店名・地名・実績の数字）。消させない。 */
  keepWords: string[] = [],
  /** 文体のお手本（projects.styleSamples）。絵文字を消してよいかの判断に使う。 */
  styleSamples?: string | null,
  /** お客様ごとの長さ（shared/sampleLength.ts）。null なら従来の50〜100字 */
  lengthRange?: import('../shared/sampleLength').LengthRange | null,
): Promise<string> {
  try {
    const persona = personal ? 'あなたは自分の名前で発信している個人事業主です' : 'あなたはお店のオーナーです';
    // ★「削るのはOK」の指示に従って店名・地名まで削られ、あとの identityGuard で
    //   枠ごと作り直しになっていた（2026-09-10）。下書きに実在する言葉だけを明示して守る。
    const keepNote = keepWords.length > 0
      ? `\n【消してはいけない言葉（最優先。文字を変えずそのまま残す）】\n- ${keepWords.map((w) => `「${w}」`).join('／')}\n- 短くするために他を削っても、この言葉だけは必ず本文に残す。言い換え・省略・ふりがな化も禁止。\n`
      : '';
    // ★登録された口調を最優先にする（2026-09-08）。
    //   このリライトは一律に「友達に送る口語」へ崩していたため、「敬語で落ち着いた口調」と
    //   登録したお店に「〜など、心当たり？」「〜していますよ😊」が出ていた。
    const voice = String(brandVoice || '').trim();
    // ★絵文字を消すのは「落ち着いた口調だけを登録し、お手本も絵文字を使っていない方」に限る（2026-09-11）。
    //   生成の最終指示は「絵文字を1〜3個、毎回必ず入れる」なのに、ここが敬語登録の全員から一律に消していた。
    //   そのあとのAI採点はお手本（絵文字あり）と比べて「絵文字が無い」と落とすため、
    //   「丁寧な敬語＋少しフレンドリー」で登録した4名は、作り直しても同じ理由で落ち続けていた
    //   （9/10は岩根様の3枠すべてが3回とも 2/5 で落ち、その日の投稿がゼロ）。
    const { emojiAllowed } = await import('../shared/styleTraits');
    const { isFriendlyVoice } = await import('../shared/voiceGuard');
    const keepEmoji = emojiAllowed(voice, styleSamples ?? null);
    const politeOnly = /(敬語|丁寧|落ち着|上品|誠実|真面目)/.test(voice) && !isFriendlyVoice(voice);
    const voiceNote = voice
      ? `\n【登録された口調（最優先・ここに合わせる）】\n- 店主が登録した口調：「${voice}」。この口調に合わない言い方には直さない。\n- 敬語・丁寧・落ち着いた口調の登録なら、です・ます調のまま崩さない。「〜だね」「〜だよ」「〜かな」のような砕けた語尾にしない。\n${politeOnly ? '- 「〜ますよ」「〜ですよ」で崩さない。言い切りで締める。\n' : ''}${keepEmoji ? '- 絵文字は消さない（元の文にある絵文字はそのまま残す。増やすのは禁止）。\n' : '- 絵文字は使わない（元の文にあっても消す）。落ち着いた口調の店主は絵文字で締めない。\n'}${/(敬語|丁寧|落ち着|上品|誠実|真面目)/.test(voice) ? '- 「〜が大切です」「〜楽になります」「〜の一歩です」「お手伝いしています」のような、どの店でも言える締めは削る。最後の文は、この投稿の内容にしか当てはまらない言葉にする。\n' : ''}`
      : '';
    const prompt = `${persona}。次のThreads投稿の下書きを、自分のスマホで打ち直すつもりで自然な投稿に直してください。

【最優先：スマホでの見た目】
- 合計 **50〜100文字** に収める。長い場合は情報を削る（一番大事な1メッセージだけ残す）。
- **改行は必ず文末（。！？）の直後だけ。文の途中で改行するのは絶対禁止**。
- 「。」のたびに改行する（1文＝1行）。空行は話が切り替わる所だけに入れ、1文ごとに毎回空行を入れない。空行なしで続けるのは4行まで。かたまりの長さはそろえない。1文ずつ空行で区切った形はAIっぽく見えるので直す。
- 1文は30文字以内を目安に短く。

【事実のルール】
- 事実・情報を足さない。数字・店名・地名・意味を変えない。削るのはOK（ただし下の「消してはいけない言葉」は除く）。
${keepNote}
【語尾のルール（最重要。実際の投稿分析で人間との差が一番大きかった）】
- 「〜んです」「〜なんです」「〜んですよ」「〜んですよね」は投稿全体で**最大1回**。2回以上は書き直す。普通の「〜です」「〜ます」言い切りに変える。
- 「〜ですよね」「〜ますね」で同意を求めない。自分の感想は「〜と思う」「〜でした」と言い切る。
- 連続する2つの文を同じ語尾にしない。
- 体言止め（名詞で終わる文）や「〜って」の引用、「…」の余韻は使ってよい。文のリズムが人間らしくなる。
- ただし、動詞や形容詞の言い切り（「〜する。」「〜なる。」「〜している。」）は体言止めではない。元の文が「です・ます」なら、2行目以降の文末は「です・ます」のままにする。

${voiceNote}
【問いかけのルール】
- 名詞や一語で切る問いかけは禁止（「〜など、心当たり？」「本当？」）。問いかけるなら、相手が答えられる形の文にする（「朝起きたとき、首は重くないですか？」）。
- 「〜や〜、〜など」と並べてから問いかけない。並べるだけの文は1つに絞る。
- 「〜いませんか？」「〜と思いませんか？」「気になりませんか？」のような**同意を求める確認疑問は禁止**。実際の人間の投稿にはひとつも出てこない、機械だけが書く形。
- 締めの形は元の文に従う。元が言い切りなら言い切りのまま。締めを問いかけに書き換えることは絶対にしない。

【足してはいけない言葉】
- 「実は」「正直」「ぶっちゃけ」「ちなみに」を元の文に無いのに足さない。
- 「してみませんか」「がおすすめです」「いかがですか」「安心してください」「ぜひ」は使わない。
- 接続詞（さらに・また・そのため・だからこそ）で文をつながない。接続詞を消して文を並べるだけのほうが自然。

【絵文字と記号】
- かぎかっこ「」は会話（実際に言われた言葉・心の声）だけに使う。強調のための「」は外す。
- 元の文にある絵文字は消してよいが、**新しく足すのは最大1個まで**。
- ✨と💦は装飾にしか見えないので新たに足さない。感情が動く場面に😊😅など1個で十分。
- 「。」の直後に絵文字を置かない（絵文字で終わる文に句点は不要）。
- 「！」は元の文にある分だけ。機械的に足さない。

【漢字とひらがなのバランス】
- 常用漢字で書ける言葉は漢字で書く（体・原因・続く・整える・大切・気持ち 等）。ひらがなに開きすぎると幼い文になる。
- ただし補助動詞・形式名詞はひらがなのまま（〜してみる・〜すること・〜のとき・ください 等）。
- 元の文の漢字を、意味が同じままひらがなに開かない。

【最後に】
- 書き直した文を声に出して読んで、店のオーナーが自分のスマホで打った文に見えるか確認する。整いすぎた説明文になっていたら崩す。
- どの投稿にも入れられる汎用フレーズで締めない。締めはこの投稿の内容に固有の言葉にする。

【出力】書き直した本文だけを出力。前置き・説明・引用符は不要。

---
${text}
---`;
    const { applyLengthRange } = await import('../shared/sampleLength');
    const res = await invokeLLM({ purpose: 'post_naturalize', messages: [{ role: 'user', content: applyLengthRange(prompt, lengthRange ?? null) }] });
    const out = (res.choices[0]?.message?.content ?? '').toString().trim();
    // 空・異常長（増えた/極端に短い）は失敗扱いで元文を使う
    const inLen = Array.from(text).length;
    const outLen = Array.from(out).length;
    if (!out || outLen > inLen * 1.2 || outLen < 30) return text;
    const remaining = AI_PHRASE_PATTERNS.filter((re) => re.test(out));
    if (remaining.length > 0) {
      console.warn(`[AutoPost] naturalize left AI-phrases: ${remaining.map(String).join(',')}`);
    }
    return out;
  } catch (e) {
    console.warn('[AutoPost] naturalize skipped:', (e as Error).message);
    return text;
  }
}


// Optimal posting times (JST hours)
// 2026-08 実測分析（114アカウント・3.2万投稿）の結果で全面更新:
//   伸び倍率: 15時=1.25 / 21時=1.24 / 22〜23時=1.19
//   朝7〜8時=0.84 / 10時=0.79 / 昼12時=0.87（投稿が集中して埋もれる）
// → 朝・昼を廃止。21時は「人が多いのに伸びる」唯一の時間帯なので1本目に。
// ★2026-10-26 自社の実測（直近30日・自動投稿・各アカウントの普段比の中央値）で見直し（三上様「伸びる時間はすべて反映」）：
//   お客様1,876本：20時1.17・15時1.14・21時1.14・22時1.13 … 8時0.69・11時0.69・9時0.77
//   学習用917本：21時1.59・20時1.49・15時1.28 … 22時0.92・7時0.67
// → 21時・15時・20時。4件目（補填）は22時。
const POSTING_HOURS = [21, 15, 20];

const JSON_SCHEMA = {
  type: 'json_schema' as const,
  json_schema: {
    name: 'threads_post',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '投稿タイトル' },
        mainPost: { type: 'string', description: 'メイン投稿' },
        treePosts: { type: 'array', items: { type: 'string' }, description: 'ツリー投稿配列' },
        cta: { type: 'string', description: 'CTA' },
        hashtags: { type: 'array', items: { type: 'string' }, description: 'ハッシュタグ配列' },
        goal: { type: 'string', description: '投稿の狙い' },
        improvement: { type: 'string', description: '次回改善案' },
        expectedEffect: { type: 'string', description: '投稿の期待効果' },
        timingCandidate: { type: 'string', description: '投稿設置タイミング候補' },
        weeklyImprovementPoint: { type: 'string', description: '週次改善ポイント' },
        hookType: { type: 'string', description: '使用した1行目の型' },
        cvGoal: { type: 'string', description: 'CVゴール' },
      },
      required: ['title', 'mainPost', 'treePosts', 'cta', 'hashtags', 'goal', 'improvement', 'expectedEffect', 'timingCandidate', 'weeklyImprovementPoint', 'hookType', 'cvGoal'],
      additionalProperties: false,
    },
  },
};

// 日本標準時(JST)はUTC+9固定（サマータイムなし）。
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * Get the next posting time for today (JST基準)
 *
 * ★重要: 本番コンテナのタイムゾーンは UTC（TZ未設定）。以前は postTime.setHours(hour)
 *   をサーバーローカル(=UTC)で行っていたため、「JST最適時間」のつもりが実際には
 *   9時間ズレて深夜に投稿されていた（例: 21時指定→翌6時JST、17時指定→翌2時JST）。
 *   サーバーのTZに依存せず、必ず「その日のJSTの hour 時」を表す絶対時刻(UTC instant)を返す。
 */
/**
 * 投稿を書くときの考える量（2026-11-13 原価の見直し）。環境変数 POST_GENERATE_EFFORT で切り替える
 * （low／medium／high。default または未設定はモデルの既定）。見比べの結果は docs/night-todo.md。
 */
export function postGenerateEffort(): "low" | "medium" | "high" | null {
  const v = String(process.env.POST_GENERATE_EFFORT ?? POST_GENERATE_EFFORT_DEFAULT).trim().toLowerCase();
  return v === "low" || v === "medium" || v === "high" ? v : null;
}
// ★既定は low（2026-11-13 見比べ：4つのお店×3本ずつ。書けた本数は既定・low とも 12本中10本、
//   書く1回あたりの出力は約4,800 → 約1,100トークン、かかる時間は約半分）。戻すときは環境変数に default を入れる。
const POST_GENERATE_EFFORT_DEFAULT = "low";

function getNextPostingTime(index: number, customHours?: number[] | null): Date {
  const now = new Date();
  // 本人の実績で「反応が高い時間帯」が分かっていればそれを優先。
  // データ不足（null）のときは従来のデフォルト時刻を使う。
  const hours = customHours && customHours.length > 0 ? customHours : POSTING_HOURS;
  // ★補填で4件目があるときは、既定の3枠と重ねず昼12時台に出す
  const list = index >= hours.length && hours.length < 4 ? [...hours, 22] : hours;
  const hour = list[index % list.length];
  const randMinute = Math.floor(Math.random() * 30); // 自然さのためのランダム分

  // 現在時刻を「JSTの壁時計」に変換し、UTCゲッターで年月日を取り出す
  const nowJst = new Date(now.getTime() + JST_OFFSET_MS);
  const y = nowJst.getUTCFullYear();
  const m = nowJst.getUTCMonth();
  const d = nowJst.getUTCDate();

  // 「その日のJST hour:randMinute」を表す絶対時刻(UTC instant)を作る
  let postTime = new Date(Date.UTC(y, m, d, hour, randMinute, 0) - JST_OFFSET_MS);

  // 既に過ぎていれば翌日に
  if (postTime <= now) {
    postTime = new Date(postTime.getTime() + 24 * 60 * 60 * 1000);
  }

  return postTime;
}

/**
 * 指定した日（dayOffset=1 は明日）の JST hour:分 の投稿時刻（前の晩に翌日分を作るとき・2026-09-24）。
 * 並びは getNextPostingTime と同じ（index 番目の時間）。「過ぎていれば翌日」はしない。
 */
export function postingTimeOnDay(index: number, customHours: number[] | null | undefined, dayOffset: number, now: Date = new Date()): Date {
  const hours = customHours && customHours.length > 0 ? customHours : POSTING_HOURS;
  const list = index >= hours.length && hours.length < 4 ? [...hours, 12] : hours;
  const hour = list[index % list.length];
  const nowJst = new Date(now.getTime() + JST_OFFSET_MS);
  const base = Date.UTC(nowJst.getUTCFullYear(), nowJst.getUTCMonth(), nowJst.getUTCDate() + dayOffset, hour, Math.floor(Math.random() * 30), 0);
  return new Date(base - JST_OFFSET_MS);
}

/**
 * ★当日分の補充（登録したその日に、その日の本数ぶん投稿するための時刻決め）
 *
 * なぜ要るか:
 *   毎日の生成は朝6時にしか走らない。夜21時にお申し込みいただいた方は、
 *   その日は1本も投稿されず、翌朝まで何も起きなかった（1日3投稿のプランなのに）。
 *   お申し込み直後に「今日はあと何本出せるか」を数えて、残り時間に配置する。
 *
 * 時刻の決め方:
 *   1. 実測で伸びる時間帯（15/21/22時＋22〜23時も1.19倍なので23時）のうち、
 *      今日まだ来ていないものを優先して使う。
 *   2. それでも本数が足りなければ、今から23:50までを等間隔に割る。
 *      ただし投稿同士は最低 MIN_GAP_MINUTES あける（短時間の連投は
 *      スパム扱いで到達が落ちる。Moveact IGで連投分だけ消された実例あり）。
 *   3. 間隔を守ると入りきらない場合（深夜のお申し込み）は、入る本数だけにする。
 *      無理に詰め込んで投稿を消されるより、翌朝から満額のほうが良い。
 *   4. ★同じアカウントに今日すでに置かれている投稿（occupied）から OCCUPIED_GAP_MINUTES 以上離す（2026-09-29）。
 *      川邊様 acc34 で、当日補充の #2255（15:29）が既存の #2251（15:20）と9分差で置かれた。
 */
const SAME_DAY_EXTRA_HOURS = [23];
const MIN_GAP_MINUTES = 25;

export function buildSameDaySlots(
  count: number, preferred: number[] | null | undefined, now: Date = new Date(), occupied: Date[] = [],
): Date[] {
  if (count <= 0) return [];
  const jst = new Date(now.getTime() + JST_OFFSET_MS);
  const y = jst.getUTCFullYear(), m = jst.getUTCMonth(), d = jst.getUTCDate();
  const at = (h: number, mi: number) => Date.UTC(y, m, d, h, mi, 0) - JST_OFFSET_MS;
  const earliest = now.getTime() + 10 * 60_000;   // 生成直後すぐは避ける（承認の余地を残す）
  const latest = at(23, 50);
  if (latest <= earliest) return [];
  const gap = MIN_GAP_MINUTES * 60_000;
  const occGap = OCCUPIED_GAP_MINUTES * 60_000;
  const taken = occupied.map((t) => t.getTime());
  const free = (t: number) => taken.every((o) => Math.abs(t - o) >= occGap);

  // 1. 勝ち時間帯のうち今日まだ来ていないもの
  const base = preferred && preferred.length > 0 ? preferred : POSTING_HOURS;
  const pool = Array.from(new Set([...base, ...SAME_DAY_EXTRA_HOURS])).sort((a, b) => a - b);
  const preferredSlots: number[] = [];
  for (const h of pool) {
    const t = at(h, Math.floor(Math.random() * 30));
    if (t >= earliest && t <= latest && free(t)) preferredSlots.push(t);
  }
  preferredSlots.sort((a, b) => a - b);
  const spaced: number[] = [];
  for (const t of preferredSlots) {
    if (spaced.length === 0 || t - spaced[spaced.length - 1] >= gap) spaced.push(t);
    if (spaced.length >= count) break;
  }
  if (spaced.length >= count) return spaced.slice(0, count).map((t) => new Date(t));

  // 2. 足りない分は残り時間を割る（最低間隔を守り、既存の投稿の前後は空ける）
  const step5 = 5 * 60_000;
  const cands: number[] = [];
  for (let t = earliest; t <= latest; t += step5) if (free(t)) cands.push(t);
  if (cands.length === 0) return [];
  const pickSpaced = (g: number) => {
    const out: number[] = [];
    for (const t of cands) {
      if (out.length === 0 || t - out[out.length - 1] >= g) out.push(t);
      if (out.length >= count) break;
    }
    return out;
  };
  // なるべく広く散らす（残り時間を本数で割った間隔）→入りきらなければ最低間隔で詰める
  const wide = count > 1 ? Math.max(gap, Math.floor((cands[cands.length - 1] - cands[0]) / (count - 1))) : gap;
  let chosen = pickSpaced(wide);
  if (chosen.length < count) chosen = pickSpaced(gap);
  return chosen.map((t) => new Date(t));
}

/**
 * Generate a single auto-post for a user
 */
/**
 * アンケートの選択肢を本文から作る（shared/threadsFeatures.ts の決まりで検査）。合わなければ null。
 * 健康系のお店で結果を約束する選択肢（治る・改善 等）は付けない。
 */
export async function generatePollOptions(postText: string, project: any): Promise<string[] | null> {
  const { parsePollOptions, POLL_OPTION_MAX_JA_CHARS } = await import('../shared/threadsFeatures');
  const prompt = [
    'Threadsの投稿に付けるアンケートの選択肢を作ってください。',
    `- 選択肢は3個か4個。1つ必ず${POLL_OPTION_MAX_JA_CHARS}文字以内（ひらがな・カタカナ・漢字・記号を1文字ずつ数える。${POLL_OPTION_MAX_JA_CHARS + 1}文字以上はアンケートごと付かなくなる）。短いほどよい。`,
    '- 投稿の最後の質問に、読む人が自分のこととして答えられるものにする。どれかを正解・おすすめにしない。',
    '- 「その他」「特になし」のような逃げ道を1つ入れてよい。',
    '- 効果・結果を約束する言葉（治る・改善・必ず 等）、URL、店名の宣伝は入れない。',
    `- 業種：${String(project?.businessType ?? '')}`,
    '- JSONの配列だけを返す。例：["A","B","C"]',
    '',
    '【投稿】',
    postText,
  ].join('\n');
  const res = await invokeLLM({ purpose: 'post_poll_options', messages: [{ role: 'user', content: prompt }] });
  const raw = String((res as any)?.choices?.[0]?.message?.content ?? '');
  const opts = parsePollOptions(raw);
  if (!opts) return null;
  if (opts.some((o) => /(治る|治り|完治|改善|必ず|根本)/.test(o))) return null;
  return opts;
}

/**
 * その日の何本目かで、取り上げるお悩みを決める番号（shared/topicRotation.ts の pickRotatingTopic に渡す）。
 * 同じ日の枠どうしは必ず別の番号になり、日が変わると1つずつずれる。枠の番号が無い経路は fallback を使う。
 */
export function topicIndexForSlot(slot: number, scheduledAt: Date | null, fallback: number, now: Date = new Date()): number {
  if (!Number.isFinite(slot) || slot < 0 || slot >= 90) return fallback;
  const base = scheduledAt ?? now;
  const jstDay = Math.floor((base.getTime() + 9 * 3600_000) / 86400_000);
  return jstDay + slot;
}

export async function generateAutoPost(
  userId: number,
  project: any,
  postTypeIndex: number,
  purposeIndex: number,
  threadsAccountId: number,
  postingTimeIndex: number,
  requireApproval: boolean = false,
  bestHours: number[] | null = null,
  postLength: string | null = null,
  // 当日補充のときは時刻を外で決めて渡す（null なら従来どおり翌回の勝ち時間帯）
  fixedScheduledAt: Date | null = null,
  // ★前回の下書きが品質ガードで落ちた理由。作り直しのときに渡して、同じ失敗を繰り返させない
  //   （2026-09-08 比嘉先生：3回とも「〜楽になります😊」型の汎用の締めで落ち、投稿ゼロになった）
  retryHint: string | null = null,
  // ★最後の作り直し。ここで落とすとその枠は投稿ゼロで終わるので、
  //   「使い回し」のような程度の問題では止めず、記録だけ残して公開する。
  lastAttempt: boolean = false,
  // ★保証パス（2026-09-18 三上様指示「プロプランであれば必ず3投稿できるように」）。
  //   3回作り直しても重複で落ちた枠を捨てないための最後の1回。
  //   ここでは「同じ言い回し」では止めない（止めると枠がゼロになり、契約本数を割る）。
  //   ただし似た投稿を黙って公開はしない。必ず承認カードにして、お客様が見送れるようにする。
  guarantee: boolean = false,
  // ★3案からお選びいただく形（2026-09-22 三上様指示・shared/threeChoice.ts）。
  //   choiceGroupId を渡すと「1つの枠に対する選択肢」として作る（必ず承認カード）。
  //   forcedAngleId は3案の切り口を散らすため（同じ材料から3本作ると同じ所へ戻るため）。
  opts: {
    choiceGroupId?: string | null; forcedAngleId?: string | null; hitPatternId?: number | null; feature?: import('../shared/threadsFeatures').FeatureKind | null;
    /** 学習用アカウントの試し（1つの条件だけ変える・shared/learningAccounts.ts） */
    learningTrial?: import('../shared/learningAccounts').LearningTrial | null;
    // ★◯✕アンケートの案づくり（2026-09-29・server/draftSurveyWeekly.ts）。検査はすべて通常どおり通し、
    //   投稿（scheduledPosts）にはせず本文だけを受け取る。
    collect?: (d: { content: string; angleId: string | null }) => void;
    extraRecent?: string[];
    // ★3案の何案目か（0〜2）と、同じ枠ですでに作った案の本文（2026-10-04 三上様「テーマが偏らないように」）。
    //   3案は切り口だけ散らしていて、悩み・強み・お客様の話は3案とも同じものを渡していたため、
    //   香取様の3案がすべて「24時間の電話受付」になった。案ごとに材料をずらし、前の案と同じ話題を主役にしない。
    choiceIndex?: number;
    siblingTexts?: string[];
    /** 写真・動画を付ける回（server/mediaItems.ts・2026-10-26） */
    mediaItem?: { id: number; kind: string; description: string | null } | null;
    /** 今回は選ばない切り口（「代わりを作る」で見送られた切り口・2026-10-30） */
    avoidAngleIds?: string[];
  } = {},
): Promise<boolean> {
  const postType = POST_TYPES[postTypeIndex % POST_TYPES.length];
  const purpose = PURPOSES[purposeIndex % PURPOSES.length];
  // ★アカウントごとの「書かない言葉」（shared/accountBannedWords.ts・2026-10-18）。
  //   Moveact 玉島（acc10）は「マシン」を書かない。登録の業種「マシンピラティススタジオ」などから、
  //   生成に渡す前に外す（メモリの上だけ。DBの登録は変えない）。出来上がりにも残っていたら公開しない（下の最終検査）。
  const bannedRule = bannedRuleFor(threadsAccountId);
  if (bannedRule) project = scrubProjectForAccount(threadsAccountId, project);

  // ★切り口の多様化：◯✕フィードバックで重み付けした切り口をランダムに1つ選ぶ。
  //   ◯が付いた切り口は出やすく、✕が付いた切り口は出にくくなる（完全にゼロにはしない）。
  let angle: ReturnType<typeof pickAngle> | null = null;
  let lowReaction = false;
  // ★何のお店か（shared/businessIdentity.ts・2026-12-14）：お店がしていることの言葉と、この回に必要か
  let serviceWords: string[] = [];
  let identityNeeded = false;
  let preferenceNote = '';
  let likedSamples: string[] = [];
  let dislikedSamples: string[] = [];
  const buildRatingNote = (liked: string[], disliked: string[]): string => {
    if (liked.length === 0 && disliked.length === 0) return '';
    let note = '\n\n【このお店の好み（オーナーの◯✕評価より・厳守）】';
    if (liked.length > 0) {
      note += '\n- オーナーが「いい」と評価した投稿の方向性（雰囲気・切り口を参考にする。丸写しはしない）:\n' +
        liked.map((s) => `  「${String(s).replace(/\s+/g, ' ').slice(0, 120)}」`).join('\n');
    }
    if (disliked.length > 0) {
      note += '\n- オーナーが「違う」と評価した投稿の方向性（この系統の書き方・切り口を避ける）:\n' +
        disliked.map((s) => `  「${String(s).replace(/\s+/g, ' ').slice(0, 120)}」`).join('\n');
    }
    return note;
  };
  let saved = false;
  try {
    // ★店舗（project）単位で学習：複数店舗ユーザーで別店舗の好みを混ぜない
    const stats = await db.getAngleFeedbackStats(userId, project.id);
    // ★同じ切り口に偏らない（2026-09-18）。このアカウントの直近12本で使った切り口を渡し、
    //   まだ出ていない切り口を出やすく・3回以上出た切り口を出にくくする（◯✕の学習はそのまま）。
    const recentAngles = await db.getRecentAngles(threadsAccountId, 12).catch(() => [] as string[]);
    // ★実績学習：実際に見られた回数（インプレッション）でも重みを補正する。
    //   クライアントが◯✕を押さなくても、結果そのものから伸びる型が増えていく。
    const perf: any = await db.getAnglePerformanceStats(userId, project.id);
    // ★他のアカウントで伸びている切り口を、自分の数がたまるまでの目安にする（横展開・2026-10-25 三上様）
    try { perf.pooledViews = await db.getPooledAngleViews(); } catch (e) { console.warn(`[AutoPost] 全体の実測をとばしました: ${(e as Error)?.message}`); }
    // ★1か月動かして反応が取れていないアカウントは、他店で反応が取れている切り口に寄せる（2026-10-02 三上様指示）
    try {
      const { isLowReaction } = await import('../shared/reactionBoost');
      const status = await db.getAccountReactionStatus(threadsAccountId);
      if (isLowReaction(status)) {
        lowReaction = true;
        perf.lowReaction = true;
        perf.pooled = await db.getPooledAngleReactions();
        console.log(`[AutoPost] 反応が取れていないため改善の回 account=${threadsAccountId} 連携${status?.linkedDays}日 30日で${status?.posts}本・反応${status?.reactions}`);
      }
    } catch (e) { console.warn(`[AutoPost] 反応の判定をとばしました account=${threadsAccountId}: ${(e as Error)?.message}`); }
    // ★見送りが続く方は「見られる型」を優先する（2026-10-07 三上様「毎回見送るクライアントに関しては、
    //   違う内容でも閲覧数が取れて結果が残せるのであれば問題ない」）。
    //   直近7日に3回以上見送った方は、ご本人の好みに寄せる学習が狭くなりすぎて同じ所へ戻っていた
    //   （10/7 対象4件。見送った切り口にも、そのアカウントで平均以上に見られていたものがあった）。
    //   反応が取れていないアカウントと同じく、他店で反応が取れている切り口に寄せ、短め・宣伝の言葉なし・地域名入りにする。
    //   見送った投稿の共通点を外す仕組み（shared/declinedPatterns.ts）と、作り話の検査はそのまま。
    if (!lowReaction) {
      try {
        const { countRecentDeclines } = await import('./declineFollowup');
        const { FOLLOWUP_MIN_DECLINES } = await import('../shared/declineFollowup');
        const declines = await countRecentDeclines(threadsAccountId);
        if (declines >= FOLLOWUP_MIN_DECLINES) {
          lowReaction = true;
          perf.lowReaction = true;
          perf.pooled = await db.getPooledAngleReactions();
          console.log(`[AutoPost] 見送りが続くため見られる型を優先 account=${threadsAccountId} 直近7日の見送り${declines}回`);
        }
      } catch (e) { console.warn(`[AutoPost] 見送りの数をとばしました account=${threadsAccountId}: ${(e as Error)?.message}`); }
    }
    // ★健康系のお店には、ビフォーアフター・お客様の声を書かせない。
    //   2026-09-08 @haisaiseikotsuin（整骨院・連携2日目）の公開3件がThreads側で削除された。
    //   消された投稿も承認待ちの投稿も change_story / customer_voice で作られていた。
    //   下流の言い換えで直すより、最初から結果を語らせないほうが安全。
    //   ★2026-09-15 三上様指示：連携からの日数で外していた（10日目まで）のをやめ、
    //     健康系のお店は日数にかかわらず常に外す。Threads側の健康の誤情報の判定は
    //     アカウントが古くなっても消えず、11日目に戻したとたんに結果表現が出ていた。
    let excludeOutcomeAngles = false;
    try {
      const { isHealthBusiness } = await import('../shared/healthClaimGuard');
      excludeOutcomeAngles = isHealthBusiness(project.businessType, project.storeName || project.title);
    } catch { /* 判定できなければ従来どおり */ }
    // ★はじめの設定「どんな投稿を多めに作りましょうか」を切り口の重みに反映（2026-09-08）。
    //   登録してもらっているのに、これまで切り口選びに一切使われていなかった。
    let preferredAngles: string[] = [];
    try {
      const { preferredAngleIds } = await import('../shared/preferredAngles');
      const cr = project.counselingResult ? JSON.parse(project.counselingResult) : null;
      preferredAngles = preferredAngleIds(cr?.preferredTypes ?? cr?.rawAnswers?.preferredTypesRaw ?? null, { excludeOutcomeAngles });
    } catch { preferredAngles = []; }
    // ★3案では切り口をこちらで指定する（散らさないと、同じ材料から同じ所へ戻る）。
    //   見つからなければ今までどおり重み付き選択に落とす。
    const forced = opts.forcedAngleId ? getAngle(opts.forcedAngleId) : undefined;
    // ★三上様のアカウント（Moveact 2店・株式会社しっとる）だけ、勉強会の型を試す（2026-09-24）
    const { isStudyExperimentUser } = await import('../shared/postAngles');
    const studyExperiment = isStudyExperimentUser(userId);
    // ★地元の会話（shared/localTalk.ts・2026-10-18）を使わないお店：地域の登録が無い・
    //   「言い切りで終える」を選んだ方（問いかけで終える回なので）・求人のアカウント。
    //   自然な書き方モードの方は NATURAL_STYLE_SKIP_ANGLES で外す。
    //   お客様が書き方の決まりで「地元の投稿はいらない」と決めたアカウントも外す（2026-10-21）。
    let rulesForLocalTalk: string[] = [];
    let rulesForLocalTalkAccount: any = null;
    try {
      const { parseOwnerRules } = await import('../shared/ownerRules');
      const a: any = threadsAccountId ? await db.getThreadsAccountById(threadsAccountId) : null;
      rulesForLocalTalkAccount = a;
      rulesForLocalTalk = parseOwnerRules(dryRunOwnerRules() ?? a?.ownerRules);
    } catch { rulesForLocalTalk = []; }
    // ★ご本人が地元の会話に✕を付け続け、1本も公開していない方には作らない（shared/localTalk.ts localTalkRejectedByOwner・2026-12-13 acc37）
    let localTalkRejected = false;
    try {
      if (threadsAccountId) {
        const { localTalkRejectedByOwner, LOCAL_TALK_REJECT_DAYS } = await import('../shared/localTalk');
        const v = await db.getLocalTalkVerdict(threadsAccountId, LOCAL_TALK_REJECT_DAYS);
        localTalkRejected = localTalkRejectedByOwner(v);
        if (localTalkRejected) console.log(`[AutoPost] 地元の会話は✕が続き公開0本のため作らない account=${threadsAccountId} ✕${v?.bad}・◯${v?.good}・公開${v?.posted}（直近${LOCAL_TALK_REJECT_DAYS}日）`);
      }
    } catch { localTalkRejected = false; }
    // ★ご本人が見送り続けている切り口は作らない（shared/declinedPatterns.ts declinedAngleIds・2026-12-20）
    let ownerDeclinedAngles: string[] = [];
    if (threadsAccountId) {
      try {
        const dp = await import('../shared/declinedPatterns');
        ownerDeclinedAngles = dp.declinedAngleIds(await db.getAngleDeclineStats(threadsAccountId, dp.ANGLE_DECLINE_DAYS));
        if (ownerDeclinedAngles.length > 0) console.log(`[AutoPost] 見送りが続く切り口は作らない account=${threadsAccountId} → ${ownerDeclinedAngles.join('・')}`);
        if (ownerDeclinedAngles.includes(LOCAL_TALK_ANGLE_ID)) localTalkRejected = true;
      } catch { ownerDeclinedAngles = []; }
    }
    // ★「何のお店か」が伝わる投稿を1日の2/3以上にする・地元の会話は直近7日で2本まで（shared/businessIdentity.ts・2026-12-14
    //   三上様「全体的におかしい。自社の店のアカウントが何のアカウントか分からない」）。その日に予約・公開済みの本文と、週の地元の会話を数える
    serviceWords = bizId.identityApplies(project as any) ? bizId.coreServiceWords(project as any) : [];
    let localTalkWeekCapped = false;
    if (threadsAccountId) {
      try {
        const plannedAt = fixedScheduledAt ?? getNextPostingTime(postingTimeIndex, bestHours);
        const { end } = bizId.jstDayRange(plannedAt);
        const around = await db.getAccountPostsBetween(threadsAccountId, new Date(end.getTime() - bizId.LOCAL_TALK_WEEKLY_DAYS * 86400_000), end);
        const { dayTexts, localTalkInWeek } = bizId.dayAndWeekCounts(around, plannedAt);
        // ★自社の2店（LOCAL_TALK_ACCOUNT_PLAN capped）は週2本の上限を外し、3本に1本の上限だけにする（2026-12-21 三上様・表示10万の目標。1日の2/3は何のお店かの投稿のまま）
        localTalkWeekCapped = bizId.localTalkWeeklyCapped(localTalkInWeek) && !localTalkPlanFor(threadsAccountId)?.capped;
        // 3案（ご本人が選ぶ）と◯✕アンケートの案づくりでは割り当てを数えない（指示だけ入れる）
        identityNeeded = serviceWords.length > 0 && !opts.collect
          && bizId.identityRequiredNow(dayTexts, serviceWords, slotsPerDayByAccount.get(threadsAccountId) ?? 3);
        if (identityNeeded || localTalkWeekCapped) {
          console.log(`[AutoPost] 何のお店か${identityNeeded ? '必須' : '任意'}・地元の会話 週${localTalkInWeek}本${localTalkWeekCapped ? '（上限）' : ''} account=${threadsAccountId} 今日${dayTexts.length}本`);
        }
      } catch (e) { console.warn(`[AutoPost] 何のお店かの割り当てを数えられませんでした account=${threadsAccountId}: ${(e as Error)?.message}`); }
    }
    const excludeLocalTalk = (() => {
      if (localTalkOptedOut(userId)) return true;
      // 地元の会話は週2本まで・「何のお店か」が必要な回は地元の会話にしない（地元の会話は宣伝の言葉を書かない形のため）
      if (localTalkWeekCapped || identityNeeded) return true;
      if (localTalkRejected) return true;
      if (localTalkOptedOutByRules(rulesForLocalTalk)) return true;
      // ★自社の店（shared/localTalk.ts LOCAL_TALK_ACCOUNT_PLAN capped・12/4）：直近 everyN-1 本にあれば選ばない＝1日1本まで
      if (localTalkCapped(localTalkPlanFor(threadsAccountId), recentAngles)) return true;
      if (localTalkPlaces(project.area, approvedLocalTerms(project)).length === 0) return true;
      // 求人のアカウントは外す。ただし「地元の人に届ける求人」のお客様だけは使う（shared/recruitingPost.ts RECRUITING_LOCAL・2026-11-22）
      if (looksLikeRecruiting(project) && !recruitingLocalFor(userId) && !recruitingLocalTalkOnly(userId)) return true;
      // ★地元の会話だけを足す求人のお客様（RECRUITING_LOCAL_TALK_ONLY_USER_IDS・2026-11-29）：直近2本にあれば出さない
      if (looksLikeRecruiting(project) && recruitingLocalTalkOnly(userId) && recentAngles.slice(0, 2).includes(LOCAL_TALK_ANGLE_ID)) return true;
      // ★地元の人に届ける求人のお客様も、連携から14日は出さない・その後も直近2本にあれば出さない（2026-11-25「求人っぽくない」）
      if (looksLikeRecruiting(project) && recruitingLocalFor(userId)) {
        const acc: any = (rulesForLocalTalkAccount as any);
        const days = acc?.createdAt ? Math.floor((Date.now() - new Date(acc.createdAt).getTime()) / 86400000) : 0;
        if (!recruitingLocalTalkAllowed(days, recentAngles)) return true;
      }
      try { if (JSON.parse(project.counselingResult || 'null')?.closingStyle === 'statement') return true; } catch { /* 読めなければ外さない */ }
      return false;
    })();
    // ★閲覧の回復期間中は宣伝になりやすい切り口を使わない（shared/accountRecovery.ts RECOVERY_SKIP_ANGLES・2026-11-26）
    let avoidAngleIdsHere: string[] | undefined = opts.avoidAngleIds;
    if (threadsAccountId) {
      const { recoveryPlanFor, RECOVERY_SKIP_ANGLES } = await import('../shared/accountRecovery');
      // 自動で見つけたお客様の落ち込み（auto）では外さない（数字・実績は伸びる切り口・予約の案内は集客の入口）
      const rp = recoveryPlanFor(threadsAccountId);
      if (rp && !rp.auto) avoidAngleIdsHere = [...(opts.avoidAngleIds ?? []), ...RECOVERY_SKIP_ANGLES];
    }
    if (ownerDeclinedAngles.length > 0) avoidAngleIdsHere = [...(avoidAngleIdsHere ?? []), ...ownerDeclinedAngles];
    angle = forced
      ?? pickAngle(stats, Math.random, perf, Date.now(), (project as any).mode ?? 'store', { excludeOutcomeAngles, preferredAngles, recentAngles, studyExperiment, excludeLocalTalk, excludeAngleIds: avoidAngleIdsHere });
    // ★地元の会話の入れ方を決めてあるアカウント（shared/localTalk.ts LOCAL_TALK_ACCOUNT_PLAN・2026-11-28）：
    //   ✕で割合が下がりきっていても、直近 everyN-1 本に無ければ次の1本を地元の会話にする。
    //   地元の会話を使わない方・「代わりを作る」で外された回・学習の試しの回は今までどおり。
    //   保証パス（登録の材料だけで書く最後の回）では入れない。
    if (!forced && !guarantee && !excludeLocalTalk && !opts.learningTrial && !(avoidAngleIdsHere ?? []).includes(LOCAL_TALK_ANGLE_ID)) {
      const ltPlan = localTalkPlanFor(threadsAccountId);
      if (ltPlan && angle?.id !== LOCAL_TALK_ANGLE_ID && localTalkDue(ltPlan, recentAngles)) {
        const lt = getAngle(LOCAL_TALK_ANGLE_ID);
        if (lt) {
          console.log(`[AutoPost] 地元の会話を入れる回（直近${ltPlan.everyN - 1}本に無い） account=${threadsAccountId} ${angle?.id ?? 'なし'} → ${lt.id}`);
          angle = lt;
        }
      }
    }
    // ★他店の当たり型の枠（2026-09-28 三上様指示・shared/hitPatterns.ts）。型が読めなければ通常の切り口のまま
    if (!forced && opts.hitPatternId) {
      try {
        const { getHitPatternText } = await import('./hitPatterns');
        const { buildHitPatternAngle } = await import('../shared/hitPatterns');
        const pattern = await getHitPatternText(opts.hitPatternId);
        if (pattern) {
          angle = buildHitPatternAngle(pattern) as any;
          console.log(`[AutoPost] 他店の当たり型 account=${threadsAccountId} pattern=${opts.hitPatternId}`);
        }
      } catch (e) { console.warn(`[AutoPost] 当たり型を読めませんでした account=${threadsAccountId}: ${(e as Error)?.message}`); }
    }
    // ★Threads の機能の投稿（アンケート・答えを隠すクイズ／2026-09-28 三上様指示・shared/threadsFeatures.ts）
    if (!forced && opts.feature) {
      const { featureAngle } = await import('../shared/threadsFeatures');
      angle = featureAngle(opts.feature) as any;
      console.log(`[AutoPost] Threadsの機能の投稿 account=${threadsAccountId} → ${opts.feature}`);
    }
    // ★自然な書き方モードの方は「1行目に数字」の切り口を使わない（shared/naturalStyle.ts・2026-10-03）
    //   ★2026-10-15：地域の紹介・予約への誘導も、経歴や営業案内を並べた宣伝になるので外す（acc21 の試し生成で「local」が症例数の羅列に）
    const { NATURAL_STYLE_SKIP_ANGLES } = await import('../shared/naturalStyle');
    const skipNatural = (a: any) => !!a && NATURAL_STYLE_SKIP_ANGLES.includes(a.id);
    if (!forced && !opts.feature && !opts.hitPatternId && skipNatural(angle)) {
      const { isNaturalStyleUser } = await import('../shared/naturalStyle');
      if (isNaturalStyleUser(userId)) {
        for (let k = 0; k < 6 && skipNatural(angle); k++) {
          angle = pickAngle(stats, Math.random, perf, Date.now(), (project as any).mode ?? 'store', { excludeOutcomeAngles, preferredAngles, recentAngles, studyExperiment, excludeLocalTalk, excludeAngleIds: avoidAngleIdsHere });
        }
        if (skipNatural(angle)) angle = null;
        console.log(`[AutoPost] 自然な書き方モード：宣伝調の切り口を外した account=${threadsAccountId} → ${angle?.id ?? 'なし'}`);
      }
    }
    // ★学習の試しでは切り口を選ばない（試す条件を1つに絞る。切り口の検査と食い違って3回とも落ちていた・10/7）
    if (opts.learningTrial && !forced) {
      angle = null;
      console.log(`[AutoPost] 学習の試しのため切り口なし account=${threadsAccountId} → ${opts.learningTrial.key}`);
    }
    if (studyExperiment && angle) console.log(`[AutoPost] 試験中（勉強会の型） userId=${userId} account=${threadsAccountId} → ${angle.id}`);
    if (forced) console.log(`[AutoPost] 3案：切り口を指定 account=${threadsAccountId} → ${forced.id}`);
    if (preferredAngles.length) console.log(`[AutoPost] 希望の型を優先 userId=${userId} ${preferredAngles.join('/')} → ${angle?.id}`);
    if (excludeOutcomeAngles) console.log(`[AutoPost] 健康系のお店のため結果を語る切り口を除外 userId=${userId}`);
    // ◯✕が付いた実例をプロンプトに注入して「このお店の好み」を学習させる
    const [liked, disliked] = await Promise.all([
      db.getRatedPostSamples(userId, 'good', 2, project.id),
      db.getRatedPostSamples(userId, 'bad', 2, project.id),
    ]);
    likedSamples = liked;
    dislikedSamples = disliked;
    preferenceNote = buildRatingNote(liked, disliked);
  } catch (e) {
    console.error('[AutoPost] angle selection failed (fallback to none):', e);
  }
  // ★2026-09-18：切り口の指示を「最優先」にし、位置も好みの指示のあと（末尾側）へ移した。
  //   末尾の共通指示（AUTO_POST_STYLE_ADDENDUM）が「全指示より優先・1行目に数字・伝えることは1つ」と
  //   宣言していたため、切り口の要件（日常の一場面／学びの話／小ワザの手順）が入る余地が無く、
  //   モデルは切り口を捨てて「悩み一言→店名→整えます」の定型に逃げていた。
  //   長さの決まりはそのまま。その枠の中で、切り口の要件を「1行目に数字」より優先させる。
  const angleNote = angle
    ? `\n\n【今回の切り口（最優先・厳守）】\n- 今回は「${angle.label}」の切り口で書くこと：${angle.hint}\n- ★上の「1行目に数字を置く」は「数字・実績」の回だけの決まり。${angle.id === 'number_result' ? '今回はその回なので、1行目は必ず数字から始める。' : '今回はこの切り口の要件を優先し、数字で始めなくてよい。'}\n- ★「悩みを一言→店名→国家資格者が整えます／来てください」の定型は禁止。この切り口の要件が本文に入っていなければ不合格として作り直しになる。\n- 毎回同じ書き出し・同じ構成にならないよう、この切り口らしい入り方にする。\n- ★切り口の説明に出てくる例（業種・症状・文言）はこの店とは無関係の説明用サンプル。**例の文言をそのまま投稿に使うことは禁止**。この店の入力情報だけで書く。`
    : '';

  // 投稿の長さ指示（既定は短め。長めは本人が選んだときだけ）
  // 'alternate' のときは、日と枠の両方で短め/長めを交互にする（A/Bテスト）。
  // ★学習の試しの「長め」は長めの予算（300字）で書く。「ひとこと」は短め（2026-10-07）
  const trialKey = opts.learningTrial?.key ?? null;
  // ★地元の会話の回（切り口 local_talk か、学習の試し local_talk）。短い・問いかけで終える・宣伝なし（shared/localTalk.ts）
  const localTalkTurn = angle?.id === LOCAL_TALK_ANGLE_ID || trialKey === LOCAL_TALK_ANGLE_ID;
  if (localTalkTurn) console.log(`[AutoPost] 地元の会話の回 account=${threadsAccountId}${trialKey === LOCAL_TALK_ANGLE_ID ? '（学習の試し）' : ''}`);
  // ★ツリーの利点を生かした投稿の試し（shared/treeDesign.ts）は150〜220字（2スクロール分）なので、長めの予算で書く
  const treeDesignTurn = isTreeDesignKey(trialKey);
  const rankingTurn = trialKey === 'tree_rank';
  const effectiveLength = trialKey === 'len_long' || treeDesignTurn ? 'long' : (trialKey === 'len_oneliner' || localTalkTurn || /^word_\d+_\d+$/.test(trialKey ?? '')) ? 'short' : resolveWithAlternation(postLength, postingTimeIndex);
  // ★お客様ごとの長さ（2026-10-03 三上様「相手の平均的な文字数に合わせて」）。
  //   文体のお手本が3本以上あれば、その平均字数に合わせる。「長め」を選んだ方・反応改善の試験中の方は従来どおり。
  const { sampleLengthRange, applyLengthRange, budgetForRange } = await import('../shared/sampleLength');
  // ★長さの試し（len_*）では、お手本の平均字数に合わせない（合わせると「長め」が50〜60字に縮められ、10/7 の試しで1本も書けなかった）
  const lengthRange = effectiveLength === 'short' && !lowReaction && !localTalkTurn && !(trialKey ?? '').startsWith('len_') && !treeDesignTurn
    ? sampleLengthRange((project as any).styleSamples || null)
    : null;
  if (lengthRange) console.log(`[AutoPost] 長さをお手本に合わせる account=${threadsAccountId} 平均${lengthRange.avg}字（${lengthRange.n}本）→ ${lengthRange.lo}〜${lengthRange.hi}字`);
  const lengthNote = localTalkTurn
    ? `\n\n【今回の長さ（厳守）】\n- 本文は20〜60字（長くても80字）。1〜3行。地元の会話の回なので、説明を足して長くしない。`
    : lengthRange
    ? `\n\n【今回の長さ（厳守）】\n- 本文は${lengthRange.lo}〜${lengthRange.hi}字（この方の文体のお手本の平均${lengthRange.avg}字に合わせる）。1文は短く、言い切って終わる。字数を埋めるための水増し（同じ内容の言い換え・一般論の付け足し）は禁止。`
    : `\n\n【今回の長さ（厳守）】\n- ${POST_LENGTHS[effectiveLength].guide}${effectiveLength === 'short' && !(trialKey ?? '').startsWith('len_') ? SHORT_TARGET_NOTE : ''}`;
  // ★反応が取れていないアカウントの回（短め・来てもらうための言葉なし・地域名・本人の目線。shared/reactionBoost.ts）
  const lowReactionText = lowReaction && !localTalkTurn
    ? await (async () => {
        const { lowReactionNote, isOneLinerTurn } = await import('../shared/reactionBoost');
        const oneLiner = isOneLinerTurn(angle?.id ?? null, postingTimeIndex, fixedScheduledAt ?? new Date());
        if (oneLiner) console.log(`[AutoPost] 反応の改善：ひとことの回 account=${threadsAccountId} → ${angle?.id}`);
        return lowReactionNote({ angleId: angle?.id ?? null, area: (project as any).area ?? null, shortLength: effectiveLength === 'short', oneLiner });
      })()
    : '';

  try {
    // Auto-posts also reuse the user's registered URL set so LINE/予約 links
    // appear in the right slots automatically.
    const { parseProjectLinks } = await import('../shared/projectLinks');
    const { parseNgWords, containsNgWord } = await import('../shared/ngwords');
    const { enforceNgWords } = await import('./ngwordGuard');
    const projectLinks = parseProjectLinks(project.links || null);
    const ngWords = parseNgWords((project as any).ngWords || null);

    // カウンセリング結果（あれば）と Threadsノウハウ使用フラグを取得。
    // 自動投稿でもユーザーの「事実だけ書く」設定を尊重する（捏造防止）。
    let counselingResult: any = null;
    if (project.counselingResult) {
      try { counselingResult = JSON.parse(project.counselingResult); } catch {}
    }
    const useThreadsKnowhow = project.useThreadsKnowhow !== false;

    // スタイル校正結果（あれば）— サンプル投稿選択でユーザが好きな雰囲気を学習済み。
    // 自動投稿でもユーザの好みの口調・長さに寄せる。
    let stylePreference: any = null;
    if ((project as any).stylePreference) {
      try { stylePreference = JSON.parse((project as any).stylePreference); } catch {}
    }

    // Generate prompt
    //
    // ★treeCount=0（本文のみ）に固定する理由:
    //   以前は treeCount=3 だったが、autoPostScheduler は生成したツリー投稿を
    //   全部 \n\n で連結して **1つの巨大なThreads投稿** として送っていた。
    //   結果、毎日の自動投稿が「全部 固定投稿サイズの長文」になっていた。
    //   Threads は1投稿500文字制限なので、連結時に上限超過で切り詰められる
    //   リスクもあった。
    //   本来「毎日自動」のユースケースは短く読みやすい単発投稿の連投なので、
    //   ここを treeCount=0 に固定する。ツリーで深く語りたいときは
    //   AIGenerate の手動生成で treeCount を選んでもらう。
    // ★お客様がご自分で手直しした投稿から「好み」を作り、翌日以降の投稿を寄せていく。
    //   材料が無ければ空文字になるので、これまでと同じ生成になる（2026-09-08 三上様指示）。
    // ★名前を preferenceNote にすると、上で作った◯✕評価の好み（line 391）を隠してしまい、
    //   評価による学習がプロンプトから消える。別の名前にして両方を渡す。
    // ★ご本人が自分で書いた書き出し・文（手直しした投稿・文体のお手本）。繰り返しの判定から外す（2026-10-05）
    let ownerKeysCache: { openings: Set<string>; sentences: Set<string>; callout?: boolean } | null = null;
    const ownerRepetitionKeys = async () => {
      if (ownerKeysCache) return ownerKeysCache;
      try {
        const { ownerKeys } = await import('../shared/repetitionGuard');
        const { splitStyleSamples } = await import('../shared/styleTraits');
        // ★このアカウントの手直しだけ（別のアカウントの手直しを混ぜない・2026-10-08）
        const { getAccountEditPairs } = await import('./editLessons');
        const { exemplarPairs } = await import('../shared/editLessons');
        // ★直した後に見送った投稿の文は「ご本人の文」として繰り返しの判定から外さない（2026-11-06 acc37）
        const editPairs = exemplarPairs((await getAccountEditPairs(userId, threadsAccountId, 20).catch(() => ({ pairs: [] as Array<{ before: string; after: string; declined?: boolean }>, latest: '' }))).pairs);
        ownerKeysCache = ownerKeys([
          ...editPairs.map((e) => e.after),
          ...splitStyleSamples((project as any).styleSamples || null),
        ]);
      } catch { ownerKeysCache = { openings: new Set(), sentences: new Set() }; }
      return ownerKeysCache;
    };
    // ★直近14日（見張り M3 と同じ幅）の投稿。14日で2本使った文を避ける（2026-10-19 夜間整備）
    let older14Cache: string[] | null = null;
    const older14Posts = async () => {
      if (older14Cache) return older14Cache;
      const { REPETITION_RULES } = await import('../shared/repetitionRules');
      older14Cache = (await db.getOlderPostContents(threadsAccountId, REPETITION_RULES.monitor.days).catch(() => [])).map((o) => o.content);
      return older14Cache;
    };
    // ★同じ場面は7日あける（shared/sceneCooldown.ts・2026-12-21 岩根様 acc25「講演会」6日で6回）。
    //   「同じような内容ばかり」の見送りが30日に2回以上あるアカウントだけ厳しくする（strict）。
    let sceneCache: { strict: boolean; all: import('../shared/sceneCooldown').Scene[]; cooled: import('../shared/sceneCooldown').Scene[] } | null = null;
    const sceneState = async () => {
      if (sceneCache) return sceneCache;
      try {
        const sc = await import('../shared/sceneCooldown');
        const strict = threadsAccountId ? (await db.countSkipReason(threadsAccountId, 'same', sc.SCENE_COOLDOWN.skipDays)) >= sc.SCENE_COOLDOWN.strictSameSkips : false;
        const all = strict ? sc.registeredScenes((project as any).n1Customer) : [];
        const recent7 = strict && all.length ? (await db.getOlderPostContents(threadsAccountId, sc.SCENE_COOLDOWN.days).catch(() => [])).map((o) => o.content) : [];
        sceneCache = { strict, all, cooled: sc.cooledScenes(all, recent7) };
      } catch { sceneCache = { strict: false, all: [], cooled: [] }; }
      return sceneCache;
    };
    let editPreferenceNote = '';
    // ★毎回直しているところ（shared/editLessons.ts・2026-10-08 クレーム「訂正しても毎回同じ所を訂正しとる」）。
    //   プロンプトの最後に置き、手直しが3本以上あるアカウントは、短く崩す書き直し（naturalizeContent）をかけない。
    let editLessonsNote = '';
    let ownerEditCount = 0;
    let ownerAdded: string[] = [];
    // ご本人が毎回そのまま書く行（決まった挨拶・締め）。この行の言葉は「使いすぎの話題」に数えない（2026-10-29 #26）
    let ownerFixed: string[] = [];
    let ownerRemovedFirm: string[] = [];
    // ご本人が毎回直している数字（「10年以上」→「12年以上」・2026-11-23 acc38）
    let ownerNumberFixList: Array<{ from: string; to: string; count: number }> = [];
    let ownerLikesQuestion = false;
    let ownerAfterTexts: string[] = [];
    let ownerEditPairs: Array<{ before: string; after: string }> = [];
    try {
      const { buildPreferenceNote } = await import('../shared/postPreference');
      const { getEditLessons } = await import('./editLessons');
      const { buildEditLessonsNote, EDIT_LESSONS } = await import('../shared/editLessons');
      const lessons = await getEditLessons(userId, threadsAccountId);
      ownerEditCount = lessons.pairs.length;
      // ★決まり（lessons.rules）は見送った投稿の直しも含めて作るが、お手本の文・「ご本人が書いた言葉」の扱いは
      //   見送らなかった投稿だけから作る（直した後に見送った文を写して、また見送られた・2026-11-06 acc37）
      const kept = (await import('../shared/editLessons')).exemplarPairs(lessons.pairs);
      ownerEditPairs = kept;
      ownerAdded = (await import('../shared/editLessons')).ownerAddedRuns(kept);
      ownerFixed = (await import('../shared/editLessons')).ownerFixedLines(lessons.pairs);
      ownerAfterTexts = kept.slice(0, 3).map((p) => p.after);
      // お手本（直した後の文）も、このアカウントの手直しだけから作る（以前はお客様単位で別のアカウントの直しが混ざっていた）
      editPreferenceNote = buildPreferenceNote(kept.slice(0, 5).map((p) => ({ originalContent: p.before, postContent: p.after })));
      if (lessons.pairs.length >= EDIT_LESSONS.minPairs) editLessonsNote = buildEditLessonsNote(lessons.rules, lessons.pairs);
      // ★3回以上消している言葉は「書かない」と言い切る。店を指す言葉の検査（identityGuard）にも求めさせない（2026-10-08）
      const { recurringEdits } = await import('../shared/editLessons');
      ownerRemovedFirm = recurringEdits(lessons.pairs).filter((e) => e.kind === '消す').map((e) => e.text);
      if (ownerRemovedFirm.length > 0) {
        // 消した部分に地名・店名が入っていれば、その語も1語で「使わない」に入れる（2026-11-19 acc33「横浜」）
        const { firmRemovedWords } = await import('../shared/editLessons');
        const { identityTokens: baseIdentityTokens } = await import('../shared/identityGuard');
        ownerRemovedFirm = firmRemovedWords(ownerRemovedFirm, baseIdentityTokens(project));
      }
      if (ownerRemovedFirm.length > 0) {
        project = { ...project, __ownerRemoved: ownerRemovedFirm };
        editLessonsNote += `\n\n【★この方が3回以上消している言葉（使わない・厳守）】\n${ownerRemovedFirm.map((w) => `- 「${w}」`).join('\n')}\n- この言葉（と、この言葉を少し変えただけの言い方）は書かない。お店を指す言葉は、ほかの言葉（店名・地名のうち消されていないもの）で足りる。`;
      }
      // ★ご本人が2回以上同じように直している数字（経歴の年数）。数字1文字の直しは上の「消している言葉」に入らないので別に拾う
      ownerNumberFixList = (await import('../shared/editLessons')).ownerNumberFixes(lessons.pairs);
      if (ownerNumberFixList.length > 0) {
        editLessonsNote += `\n\n【★この方が毎回直している数字（厳守）】\n${ownerNumberFixList.map((f) => `- 「${f.from}」とは書かず「${f.to}」と書く（ご本人が${f.count}回直している）`).join('\n')}`;
      }
      // ★直した文の半分以上を問いかけで締めている方は、問いかけの締めを止めない（10/8 ゲームのアカウント：毎回「一緒にどう？」で締めていた）
      ownerLikesQuestion = lessons.pairs.length >= 3 && lessons.pairs.filter((p) => /[？?]$/.test(p.after.trim().replace(/[\s\uFE0F\u200D]+$/g, '').replace(/(?:[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF])+$/g, '').trim())).length * 2 >= lessons.pairs.length;
      if (editPreferenceNote) console.log(`[AutoPost] 手直しの好みを反映 userId=${userId} account=${threadsAccountId} edits=${lessons.pairs.length} 決まり${lessons.rules.length}件${lessons.rules.length ? `：${lessons.rules.slice(0, 3).join('／').slice(0, 160)}` : ''}`);
    } catch (e) { console.warn(`[AutoPost] 手直しの好みの反映をとばしました: ${(e as Error)?.message}`); }
    // ★お客様が自分で足した「書き方の決まり」（shared/ownerRules.ts・2026-10-18）。手直しの決まりの後ろ＝同じ強さで最優先
    let ownerRulesNote = '';
    let ownerRulesCount = 0;
    try {
      const acctForRules: any = threadsAccountId ? await db.getThreadsAccountById(threadsAccountId) : null;
      const { parseOwnerRules, buildOwnerRulesNote } = await import('../shared/ownerRules');
      const rules = parseOwnerRules(dryRunOwnerRules() ?? acctForRules?.ownerRules);
      ownerRulesCount = rules.length;
      ownerRulesNote = buildOwnerRulesNote(rules);
      if (rules.length) console.log(`[AutoPost] 書き方の決まりを反映 account=${threadsAccountId} ${rules.length}件：${rules.slice(0, 3).join('／').slice(0, 160)}`);
    } catch (e) { console.warn(`[AutoPost] 書き方の決まりの反映をとばしました: ${(e as Error)?.message}`); }

    // ★生成のときにも「この店を指す言葉」を渡す（2026-09-10）。
    //   渡していなかったため、生成側は「毎回・1行目に無理に入れない」と指示され、
    //   生成後の identityGuard は「1つ必須」を求める矛盾になっていた。
    //   9/10朝の自動投稿では、この理由の作り直しが19件で失敗の最大要因だった。
    let identityWords: string[] = [];
    try {
      const { identityTokens } = await import('../shared/identityGuard');
      identityWords = identityTokens(project).slice(0, 8);
    } catch { identityWords = []; }

    // ★直近の自分の投稿を、プロンプトを組み立てる前に取る（2026-09-21）。
    //   信条（belief）・実績（proof）を「今日渡すかどうか」の判断に使うため、
    //   以前より前へ移した（取り方は変えていない）。
    let recentPosts: string[] = [];
    //   ★保証パス（3回とも書けなかった枠）では、公開されずに日をまたいだ案は前日分だけ数える。お客様の画面に出ていない話まで
    //     「同じ話」として止めると、使えるネタが尽きて枠が空く（2027-01-01 acc25）。見送り・✕・公開済みは今までどおり数える
    try { recentPosts = await db.getRecentPostContents(threadsAccountId, 10, guarantee ? 1 : 7); } catch { recentPosts = []; }
    // ★◯✕アンケートの案づくりでは、同じ回にすでに作った案も「直近の投稿」として扱う（同じ題材に寄らないように）
    if (opts.extraRecent?.length) recentPosts = [...opts.extraRecent, ...recentPosts];
    // ★3案の2案目以降は、同じ枠の前の案も「直近の投稿」として扱う（同じ言い回し・同じ題材に寄らないように）
    //   後ろに足す：前に足すと「直近2本が問いかけか」の判定や、AIに見せる直近6本から本物の投稿が押し出される（2026-10-04 点検）
    if (opts.siblingTexts?.length) recentPosts = [...recentPosts, ...opts.siblingTexts];
    // ★ご本人がThreadsアプリから投稿した分も見る（2026-09-11 香取様「同じ内容だったので自分で投稿していた」）。
    //   こちらの下書きだけでなく、ご本人の直近の投稿とも話題・言い回しを重ねない。1日1回だけ取りに行く。
    try {
      const own = await recentOwnThreadsPosts(threadsAccountId);
      for (const t of own) if (!recentPosts.includes(t)) recentPosts.push(t);
    } catch { /* 取れなくてもこちらの下書きだけで続ける */ }
    // ★ご本人が✕を付けた地元の会話（直近30日）も「もう使った話」として渡す（2026-11-24 acc25：同じ「秋の食べ物」の問いかけに2回✕）。
    //   地元の会話の回の決まりにだけ使う（recentPosts には混ぜない＝ほかの検査は変えない）
    let dislikedLocalTalks: string[] = [];
    if (localTalkTurn) {
      try { dislikedLocalTalks = await db.getDislikedLocalTalks(threadsAccountId); } catch { dislikedLocalTalks = []; }
    }
    // ★自社の学習用アカウント（strictAccount）だけ：1行目の重なりの検査（60日）が見るのと同じ期間の「地元の会話」の書き出しを、先に渡す
    //   （2026-11-29 夜間整備・shared/localTalk.ts usedLocalTalkOpeners）。acc10 は作り直しの3回とも前に出した問いかけに戻って枠が欠けていた。
    //   検査は変えない。お客様のアカウントには入れない（最後は承認カードで出るので枠は欠けない・書き方を変えない）
    // ★自社の店（relevantOnly・12/4 三上様「伸びた投稿は反映させて」）：自社で実際に伸びた地元への問いかけを手本に渡す
    let ownLocalWinners: string[] = [];
    if (localTalkTurn && localTalkPlanFor(threadsAccountId)?.relevantOnly) {
      try { ownLocalWinners = await (await import('./ownLocalWinners')).getOwnLocalWinners(); } catch { ownLocalWinners = []; }
    }
    let usedLocalOpeners: { recent: string[]; frequent: string[] } | null = null;
    if (localTalkTurn && threadsAccountId && (await import('../shared/accountStyle')).strictAccount(threadsAccountId)) {
      try { usedLocalOpeners = usedLocalTalkOpeners(await db.getPostContentsSince(threadsAccountId, 60), recentLocalTalks([...dislikedLocalTalks, ...recentPosts])); } catch { usedLocalOpeners = null; }
    }

    // ★信条と実績が、毎回そのまま投稿に出てしまうのを止める（2026-09-21）。
    //
    //   香取様（acc21）の「信条」には「痛い場所をマッサージするだけでは良くなりません。」、
    //   「実績」には「整形外科で11年勤務」が登録されている。悩み・強み・N1は日替わりで
    //   回しているのに、この2つだけは回しもせず、しかも信条には
    //   「投稿に一貫してにじませる」という強い指示が付いていた。
    //   その結果、毎回この2つが本文に出て、重複ガードに弾かれ続け、
    //   9/21は4回とも差し戻されて公開ゼロになった（1日1件のご契約のため）。
    //
    //   ここでは2つのことをする。ガードは一切緩めない。
    //    1. 複数行あるときは日替わりで1つだけにする（悩み・強みと同じ扱い）
    //    2. 直近の投稿がすでにその言い回しを使っているなら、今日は渡さない
    //       （渡さなければ、AIはN1顧客像や強みなど別の材料から書くしかなくなる）
    // ★オーナーが続けて見送った投稿の共通点と、お聞きした見送りの理由（2026-09-24 三上様指示）。
    //
    //   香取様（acc21）は 9/23 に初めて3案をお送りしたが、3案とも見送られた。3案とも
    //   「揉むだけでは根本は変わりません」「11年」で、それまで見送られた投稿と同じ主張だった。
    //   出どころは「信条」「実績」「文体のお手本」。上の9/21の直しは「直近と同じ言い回しなら渡さない」
    //   だったため、AIが「揉むだけ」「揉んでも」と言い換えると素通りしていた。
    //
    //   見送られた投稿どうしに共通する言い回しを取り出し（shared/declinedPatterns.ts）、
    //    1. それに触れる信条・実績の行と、文体のお手本の文は、今日は渡さない
    //    2. プロンプトに「この言い回しは使わない・言い換えも不可」と書く
    //    3. 出来上がった下書きにその言い回しが残っていたら作り直す（最後の作り直しでは止めない）
    //   お聞きした理由（公式LINEのボタン・文章）は、それより優先して指示に入れる。
    //   見送りが1本以下・共通点が無い方には何もしない（ふつうのお客様の生成は変わらない）。
    let declinedPatterns: import('../shared/declinedPatterns').DeclinedPatterns | null = null;
    let declinedNote = '';
    let dropBeliefProof = false;
    let skipReasons: Array<{ reason: string; reasonText?: string | null }> = [];
    try {
      const dp = await import('../shared/declinedPatterns');
      const declinedTexts = await db.getRecentDeclinedContents(threadsAccountId, 21, 10).catch(() => [] as string[]);
      const reasons = (await db.getRecentSkipFeedback(threadsAccountId, 14).catch(() => []))
        .filter((r: any) => r.reason !== 'today'); // 「今日は出したくないだけ」は中身の信号ではない
      skipReasons = reasons;
      const pt = dp.extractDeclinedPatterns(declinedTexts, [
        (project as any).storeName, project.area, (project as any).localTerms,
      ], {
        // ご本人が「話したいこと」として登録した欄の言い回しは避けない（お店の主題まで禁止しない）
        topics: [project.target, project.mainProblem, project.strength, (project as any).usp,
          (project as any).n1Customer, (project as any).catchphrase, (project as any).customerWords],
      });
      if (pt.top.length > 0 || reasons.length > 0) {
        declinedPatterns = pt;
        dropBeliefProof = reasons.some((r: any) => r.reason === 'claim');
        declinedNote = dp.buildDeclinedNote({
          patterns: pt,
          reasons,
          declinedHeads: declinedTexts.slice(0, 3).map((t) => t.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '').filter(Boolean),
        });
        console.log(`[AutoPost] 見送りの共通点 account=${threadsAccountId} 見送り${pt.sampleSize}本 → ${pt.top.join(' / ') || 'なし'}${reasons.length ? `／お聞きした理由 ${reasons.map((r: any) => r.reason).join(',')}` : ''}`);
      }
    } catch (e) { console.warn(`[AutoPost] 見送りの共通点を読めませんでした account=${threadsAccountId}: ${(e as Error)?.message}`); }

    // ★「同じような内容ばかり」と言われた方は、言い回しではなく「話題」で変える（2026-09-25 三上様指示）。
    //
    //   プレステージ様（acc22）は 9/24〜9/25 に「同じような内容ばかり」で4回見送った。
    //   直近の投稿はほぼすべて「未経験で不安→先輩も最初は不安→2年で役職→スタッフが優しい」。
    //   上の見送りの共通点は言い回しの禁止なので、言い換えると素通りしていた（10:31に見送り→
    //   10:33の「代わりを作る」も同じ話→10:48にまた見送り）。出どころは N1顧客像とお客様の声で、
    //   この2欄はプロンプトで「そのまま使う」「★最優先」と指示されていた。
    //
    //   ここでは直近の投稿の多くに出ている話題の言葉を数え（shared/freshTopic.ts）、
    //    1. N1顧客像・お客様の声・信条・実績から、その話題の行を今日は渡さない
    //    2. まだ使っていない材料を1つ「今日の主題」として指定する
    //    3. 出来上がった下書きがその話題の言葉を2つ以上含んでいたら作り直す（最後の作り直しでは止めない）
    //   「同じような内容ばかり」と言われていない方には何もしない。
    // ★◯✕アンケートで✕が付いた題材は書かない（2026-09-26 三上様指示「また同じものばかり」）。
    //   9/25 に「子育てと両立する働き方」に✕が付いたのに、翌日「産休・育休から復帰できるの？」が作られた。
    //   ✕は「避ける書き方の例」として渡していただけで、題材としては外していなかった。
    //   材料から外し、プロンプトで禁止し、下書きに残っていたら作り直す（アンケートに✕がある方だけ）。
    let surveyAvoid: import('../shared/freshTopic').SurveyAvoid | null = null;
    let surveyAvoidNote = '';
    try {
      const items = await db.getSurveyRatedItems(String(project.id));
      const bad = items.filter((i) => i.rating === 'bad');
      if (bad.length > 0) {
        const ft = await import('../shared/freshTopic');
        const av = ft.surveyAvoidWords(bad, items.filter((i) => i.rating === 'good').map((i) => i.content),
          [(project as any).storeName, project.area, (project as any).localTerms, project.businessType, project.target, (project as any).title],
          // ★ご本人が直した後の文に自分で残している言葉は✕の題材にしない（10/8 acc22「未経験」「成長」で枠が欠けた）
          ownerEditPairs);
        if (av.labelWords.length > 0 || av.contentWords.length > 0) {
          surveyAvoid = av;
          surveyAvoidNote = ft.buildSurveyAvoidNote(av);
          console.log(`[AutoPost] ✕の題材を外す account=${threadsAccountId} ${av.labels.join('・')} → ${[...av.labelWords, ...av.contentWords].join('・')}`);
        }
      }
    } catch (e) { console.warn(`[AutoPost] ✕の題材を読めませんでした account=${threadsAccountId}: ${(e as Error)?.message}`); }
    // ★「言っていることが違う」で見送られた話題は、1回の見送りで材料から外し、下書きに残れば作り直す
    //   （shared/freshTopic.ts claimDeclinedWords・2026-11-07 三上様「すぐ入れて」：#25 が海外訪問の下書きを3回見送っていた）
    let claimWords: string[] = [];
    try {
      const claimDeclined = await db.getRecentClaimDeclinedContents(threadsAccountId, 30, 10).catch(() => [] as string[]);
      if (claimDeclined.length > 0) {
        const cr: any = counselingResult || {};
        claimWords = (await import('../shared/freshTopic')).claimDeclinedWords({
          claimDeclined,
          materials: [project.n1Customer, project.strength, project.usp, project.proof, project.mainProblem, (project as any).belief,
            (project as any).customerWords, ...(cr.realEpisodes ?? []), ...(cr.realProofs ?? []), ...(cr.faq ?? []),
            ...(cr.menu ?? []), ...(cr.benefitsDaily ?? [])],
          recentPosts,
          publishedPosts: await db.getPublishedContentsSince(threadsAccountId, 30).catch(() => [] as string[]),
          protect: [(project as any).storeName, project.area, (project as any).localTerms, project.businessType, project.target, (project as any).title],
        });
        if (claimWords.length > 0) console.log(`[AutoPost] 「言っていることが違う」と見送られた話題を外す account=${threadsAccountId} ${claimWords.join('・')}`);
      }
    } catch (e) { console.warn(`[AutoPost] 「言っていることが違う」の話題を読めませんでした account=${threadsAccountId}: ${(e as Error)?.message}`); }
    const claimHit = (t: unknown): boolean => {
      if (claimWords.length === 0) return false;
      const n = String(t ?? '').replace(/[\s　]+/g, '');
      return claimWords.some((w) => n.includes(w));
    };
    const dropAvoided = (text: string | null | undefined, label: string): string | undefined => {
      if (!text) return undefined;
      let v: string | undefined = String(text);
      if (surveyAvoid || claimWords.length > 0) {
        const lines = v.split(/\r?\n/);
        const kept = lines.filter((l) => hitsSurveyAvoid(l, surveyAvoid).length === 0 && !claimHit(l));
        if (kept.length < lines.length) console.log(`[AutoPost] ${label}の${lines.length - kept.length}行は✕の題材のため渡さない account=${threadsAccountId}`);
        v = kept.join('\n').trim() || undefined;
      }
      // ★見送られた主役の言葉（今日は1語も使わない）を含む材料の行は渡さない（2026-11-09 夜間整備 acc37：
      //   強みの1行「丁寧な問診と検査で原因を明確にする」が渡る一方で「原因」を禁じており、1枠で stickyDeclined に8回当たっていた）。
      //   1行しかない欄・外すと空になる欄はそのまま（shared/freshTopic.ts dropStickyLines）
      if (v && stickyWords.length > 0) {
        const before = v.split(/\r?\n/).filter((l) => l.trim()).length;
        const after = dropStickyLines(v, stickyWords);
        const afterN = String(after ?? '').split(/\r?\n/).filter((l) => l.trim()).length;
        if (afterN < before) console.log(`[AutoPost] ${label}の${before - afterN}行は見送られた主役の言葉を含むため今日は渡さない account=${threadsAccountId}`);
        v = after;
      }
      return v;
    };
    const dropAvoidedList = (list: unknown): unknown =>
      (surveyAvoid || claimWords.length > 0) && Array.isArray(list)
        ? list.filter((x) => hitsSurveyAvoid(String(x ?? ''), surveyAvoid).length === 0 && !claimHit(x)) : list;

    let freshPlan: import('../shared/freshTopic').FreshTopicPlan | null = null;
    topicBySlot.delete(rejectKey(userId, threadsAccountId, postingTimeIndex)); // 主題を指定しない回は数えない
    let freshNote = '';
    // ★見送りの予防（2026-09-30 三上様「1〜3を今夜進めて」・shared/freshTopic.ts の末尾）。
    //   直近7日に3回以上見送った方は、「同じ」の理由をお聞きできていなくても話題を回す（理由の返事は7件だけ）。
    //   その方には、見送った投稿の主役の言葉を1語でも使わせない（今までは2語以上で作り直し＝主役の1語が残っていた）。
    let stickyWords: string[] = [];
    // 主題を選ぶときに避ける言葉は、下書きで止める言葉（3語）より広く取る（6語）。
    //   下書きで6語も止めると書ける範囲が狭くなりすぎる（プレステージ様：先輩・不安・技術・現場・チーム・未経験）。
    let stickyAvoid: string[] = [];
    let topicAnchors: string[] = [];
    // ご本人から「同じ」と言われた・見送りが続く方か（作り直しの理由の書き方を変えるだけ・2026-10-05）
    let sameComplained = false;
    // ★ご本人が毎回そのまま書く行（挨拶「ハイサイ♪はいさい整骨院の比嘉です(^^)」など）の言葉も毎回出てよい（2026-10-29 #26：
    //   「比嘉・ハイサイ」が使いすぎに数えられ、決まりどおり挨拶を付けた文が sameTopic で作り直され、最後は挨拶が落ちていた）
    const freshProtect = [(project as any).storeName, project.area, (project as any).localTerms, project.businessType, project.target, (project as any).title, ...ownerFixed];
    try {
      const ft = await import('../shared/freshTopic');
      const declined7 = await db.getRecentDeclinedContents(threadsAccountId, 7, 10).catch(() => [] as string[]);
      const repeatDecliner = declined7.length >= 3;
      if (ft.saidSameContent(skipReasons) || repeatDecliner) {
        stickyWords = ft.stickyDeclinedWords({ declined: declined7, recentPosts, protect: freshProtect });
        stickyAvoid = ft.stickyDeclinedWords({ declined: declined7, recentPosts, protect: freshProtect, max: 6 });
        if (stickyWords.length > 0) console.log(`[AutoPost] 見送られた主役の言葉を今日は使わない account=${threadsAccountId} ${stickyWords.join('・')}`);
      }
      // ★2026-10-05 三上様「同じ投稿ばかりになっていたりするので、きちんと改善して」：
      //   話題を回す仕組みは「同じと言われた方・見送りが続く方」だけに効いていた。自動で公開している方は
      //   見送りをしないので一度も効かず、「我慢」68%・「産後」67% のように話題が偏っていた。予防として全員に効かせる。
      sameComplained = ft.saidSameContent(skipReasons) || repeatDecliner;
      {
        const cr: any = counselingResult || {};
        // ★健康系のお店では、主題の候補も本文の材料と同じく健康の断定を落としてから選ぶ（2026-11-04 夜間整備 acc37）。
        //   本文の材料（threadsPrompts の scrubSettingText）は洗ってあるが、主題の候補は生の「強み」を見ていた。
        //   「AI姿勢分析で…根本改善を実現」が主題に選ばれ、「主題を書け」と healthClaimGuard がぶつかって
        //   「本文が短くなりすぎた」で枠が欠けていた（14日で3回・11/4 は見送りの代わりが作れず0本）。ガードは緩めない。
        const hg = await import('../shared/healthClaimGuard');
        const healthBiz = hg.isHealthBusiness(project.businessType, project.storeName || project.title);
        const plan = ft.planFreshTopic({
          recentPosts,
          // ★自然な書き方モードの方は、強み・実績・メニューを今日の主題にしない（2026-10-15 acc21：強みの欄に「24時間」が3つあり、
          //   12本中4本が「24時間急患」・残りも経歴や機器が主役の宣伝になっていた。ご本人の投稿は患者さんの迷いが主役）
          materials: ((await import('../shared/naturalStyle')).isNaturalStyleUser(userId)
            ? [project.n1Customer, (project as any).belief, (project as any).customerWords, ...(cr.realEpisodes ?? []), ...(cr.faq ?? [])]
            // ★「言っていることが違う」とお聞きして信条・実績を渡さない日は、主題の候補にもしない（2026-11-16 夜間整備 acc38：
            //   本文には渡さない実績「大分市で10年以上の実績, 12周年」が主題に選ばれ、「主題を書いていない」で2回ずつ作り直していた）
            : [project.strength, project.usp, ...(dropBeliefProof ? [] : [project.proof, (project as any).belief]), project.n1Customer,
              (project as any).customerWords, ...(dropBeliefProof ? [] : (cr.realProofs ?? [])), ...(cr.realEpisodes ?? []), ...(cr.faq ?? []), ...(cr.menu ?? [])])
            // 一覧の1行は先に1つずつに分ける（外す対象が1つあるだけで一覧まるごと消さない・shared/freshTopic.ts expandListLines）
            .map((m) => dropAvoided(ft.expandListLines(m as string, { forTopic: true }), '主題の候補'))
            .map((m) => (healthBiz && m ? hg.scrubSettingText(m).text : m)),
          // 毎回出てよい言葉（店名・地名・業種・対象のお客様・ご本人が毎回書く挨拶や締め）は数えない
          protect: freshProtect,
          // ★同じ枠で自然さの点検に落ちた回数ぶん、今日の主題を次の候補へずらす（2026-11-01 夜間整備 acc37：
          //   主題「丁寧なカウンセリングと的確な施術で健康をサポート」が一般論にしかならず、3回とも同じ主題で落ちて枠が欠けた）
          index: postTypeIndex * PURPOSES.length + purposeIndex
            + (rejectedLinesBySlot.get(rejectKey(userId, threadsAccountId, postingTimeIndex))?.length ?? 0),
          // ★ご本人が3回以上消している言葉を含む材料は、今日の主題にしない（10/8 #25：4回消している「文化勲章の授賞式」の材料が
          //   主題に選ばれ、「主題を書け」と「この言葉は書かない」がぶつかっていた）。末尾の助詞は外して材料と照らす
          avoid: [...ngWords, ...stickyAvoid, ...topicRejectCounter.skipTopics(threadsAccountId), ...ownerRemovedFirm.map((w) => w.replace(/[のへでをにはがと]+$/, '')).filter((w) => w.length >= 2)],
          // 落ちた言い回しは公開まで残らないので、型の判定に足す（2026-10-18 acc36「よく聞く悩みです」）
          rejectedPhrases: await db.getRecentDupRejectPhrases(threadsAccountId, 48).catch(() => [] as string[]),
        });
        // ★ツリー設計の試し（shared/treeDesign.ts）は型が決まっているので「今日の主題（1つの材料を主役に）」は指定しない。
        //   使いすぎの言葉を避ける指示はそのまま（11/21 試し書き：BEST3・Q&A・言い切りのどれも、主題を書いていないで落ち続けた）
        if (treeDesignTurn) (plan as any).topic = null;
        if (plan.overused.length > 0 || (plan.frames?.length ?? 0) > 0) {
          // ★地元の会話の回は、お店の材料を「今日の主題」にしない（2026-11-21 夜間整備 acc35 #7395）。
          //   地元の会話は「お店の名前・メニュー・効果の話は書かない」回なのに、同じ回に主題「コアレ導入」が必須で指定され、
          //   「主題を書いていない」で2回作り直したあと、3回目に「岐阜市でコアレって知ってますか？…ウエスト引き締め効果も期待できます」
          //   が地元の会話として公開された。11/21 朝の生成では地元の会話35回のうち13回（5アカウント）で主題がぶつかっていた。
          //   使いすぎの言葉を避ける指示はそのまま残す（主題の指定と「主題を書いたか」の検査だけ外す）。
          if (localTalkTurn && plan.topic) {
            console.log(`[AutoPost] 地元の会話の回のため今日の主題「${plan.topic.slice(0, 30)}」は指定しない account=${threadsAccountId}`);
            plan.topic = null;
          }
          freshPlan = plan;
          if (plan.topic) topicBySlot.set(rejectKey(userId, threadsAccountId, postingTimeIndex), plan.topic);
          freshNote = ft.buildFreshTopicNote(plan, { omitTopic: localTalkTurn });
          topicAnchors = ft.topicAnchorWords(plan.topic, freshProtect);
          console.log(`[AutoPost] 話題を変える account=${threadsAccountId} 使いすぎ=${plan.overused.join('・') || 'なし'} 型=${(plan.frames ?? []).join('・') || 'なし'} 今日の主題=${plan.topic ?? '指定なし'}`);
        }
      }
      // 「言っていることが違う」の話題は、見送りの回数に関係なく「使わない言葉」に足す（下書きに残れば最後でも止める）
      if (claimWords.length > 0) {
        stickyWords = Array.from(new Set([...stickyWords, ...claimWords]));
        stickyAvoid = Array.from(new Set([...stickyAvoid, ...claimWords]));
      }
      freshNote += ft.buildStickyNote(stickyWords);
    } catch (e) { console.warn(`[AutoPost] 話題の偏りを数えられませんでした account=${threadsAccountId}: ${(e as Error)?.message}`); }
    // ★問いかけの締めは3本に1本まで（2026-09-30）。直近2本のどちらかが問いかけで終わっていれば、今日は問いかけで締めない。
    //   アンケート・クイズ（opts.feature）は最後の行の形が決まっているので対象外。
    let noQuestionEnding = false;
    try {
      const { questionEndingBlocked } = await import('../shared/freshTopic');
      noQuestionEnding = !opts.feature && questionEndingBlocked(recentPosts, endsWithQuestion);
      // ★フォームで「言い切りで終える」を選んだ方は、毎回問いかけで締めない（2026-09-30・ネタ帳フォーム）
      if (!opts.feature && counselingResult?.closingStyle === 'statement') noQuestionEnding = true;
      // ★自然な書き方モードの方は、毎回問いかけで締めない（shared/naturalStyle.ts・2026-10-03 試し生成で4本中3本が「？」締め）
      if (!opts.feature && (await import('../shared/naturalStyle')).isNaturalStyleUser(userId)) noQuestionEnding = true;
    } catch { noQuestionEnding = false; }
    // ★学習の試し「最後に読者へ質問」は、問いかけの締めを止めない（2026-10-10）
    if (opts.learningTrial?.key === 'ask_reader') noQuestionEnding = false;
    // ★地元の会話は、地元の人への小さな質問で終えるのが型そのもの（2026-10-18）。問いかけの締めを止めない
    if (localTalkTurn) noQuestionEnding = false;
    if (ownerLikesQuestion && noQuestionEnding) {
      noQuestionEnding = false;
      console.log(`[AutoPost] ご本人が直した文の多くが問いかけで終わっているため、問いかけの締めを止めない account=${threadsAccountId}`);
    }

    // ★ネタ帳（2026-09-30 三上様「解決できる仕組みを考えて作って」・shared/materialLedger.ts）。
    //   お客様が教えてくださった話・よくある質問を1件ずつ持ち、1本の投稿には使える状態のネタを1件だけ渡す。
    //   どのネタから作ったかは投稿に記録し（materialItemId）、使ったネタは休ませる（話30日・質問14日）。
    //   ネタ帳が無い方は今までどおり。◯✕アンケートの案づくり（opts.collect）では使わない（記録が残らないため）。
    let ledgerItem: import('../shared/materialLedger').LedgerItem | null = null;
    let ledgerActive = false;
    let ledgerHasStories = false;
    let ledgerNote = '';
    let ledgerAnchors: string[] = [];
    // ★地元の会話の回ではネタ帳を使わない（2026-11-21 夜間整備）。お店の話を書かない回にネタを渡すと、
    //   「今日のネタを書いていない」の作り直しとぶつかり、通ってもネタが地元の会話で1件使われて休みに入る
    //   （11/21 朝：acc25 で4回重なっていた）。
    ledgerItemBySlot.delete(rejectKey(userId, threadsAccountId, postingTimeIndex));
    if (!opts.collect && !localTalkTurn) {
      try {
        const { pickLedgerItem } = await import('./materialLedger');
        const r = await pickLedgerItem(String(project.id), [...ngWords, ...stickyWords], ledgerRejectCounter.skipIds());
        if (r) {
          ledgerActive = true;
          ledgerHasStories = r.hasStories;
          ledgerItem = r.item;
          if (ledgerItem) {
            const { buildMaterialNote } = await import('../shared/materialLedger');
            const ft = await import('../shared/freshTopic');
            ledgerNote = buildMaterialNote(ledgerItem);
            ledgerItemBySlot.set(rejectKey(userId, threadsAccountId, postingTimeIndex), ledgerItem.id);
            ledgerAnchors = ft.topicAnchorWords(ledgerItem.content, freshProtect);
            // 話題を変える指示の「今日の主題」は、ネタ帳の今日のネタに置き換える（主題が2つにならないように）
            if (freshPlan) {
              freshNote = ft.buildFreshTopicNote(freshPlan, { omitTopic: true }) + ft.buildStickyNote(stickyWords);
              topicAnchors = [];
            }
            console.log(`[AutoPost] ネタ帳 account=${threadsAccountId} 今日のネタ #${ledgerItem.id}（${ledgerItem.kind}）「${ledgerItem.content.replace(/\s+/g, ' ').slice(0, 30)}」`);
          } else {
            console.log(`[AutoPost] ネタ帳 account=${threadsAccountId} 使えるネタなし（すべて休み中・見送り）→ お店の情報から書く`);
          }
        }
      } catch (e) { console.warn(`[AutoPost] ネタ帳を読めませんでした account=${threadsAccountId}: ${(e as Error)?.message}`); }
    }
    // N1顧客像・お客様の声は「そのまま使う」「★最優先」と指示される欄なので、
    // 使いすぎの言葉が1つでもある行と、直近の投稿ですでに使った行は渡さない。
    // ★試しに作った案では「お客様の変化を一緒に喜べる」（お客様の声）が毎回入り、重複ガードで落ちていた（2026-09-25）
    const freshLines = (text: string | null | undefined, label: string): string | undefined => {
      if (!freshPlan) return text || undefined;
      const before = String(text ?? '').split(/\r?\n/).filter((l) => l.trim()).length;
      const kept = dropOverusedLines(text, freshPlan, 1).split(/\r?\n/)
        .filter((l) => l.trim() && !usedInRecentPosts(l, recentPosts));
      if (kept.length < before) console.log(`[AutoPost] ${label}の${before - kept.length}行は直近と同じ話のため今日は渡さない account=${threadsAccountId}`);
      return kept.join('\n') || undefined;
    };
    const n1ForToday = dropAvoided(freshLines(project.n1Customer, 'N1顧客像'), 'N1顧客像');
    const customerWordsForToday = dropAvoided(freshLines((project as any).customerWords, 'お客様の声'), 'お客様の声');
    const strengthForToday = dropAvoided(project.strength, '強み') ?? '';
    const mainProblemForToday = dropAvoided(project.mainProblem, '悩み') ?? '';
    // ★◯の付いた案・投稿も「写される」ので、その日の型に当たる文と✕の題材は外して渡す（2026-09-26）
    if (freshPlan || surveyAvoid || claimWords.length > 0) {
      const liked = likedSamples
        .map((s) => dropFramedSentences(s, freshPlan))
        .filter((s) => s.replace(/\s/g, '').length >= 10 && hitsSurveyAvoid(s, surveyAvoid).length === 0 && !claimHit(s));
      if (liked.length !== likedSamples.length || liked.some((s, i) => s !== likedSamples[i])) {
        console.log(`[AutoPost] ◯の例から、今日の型・✕の題材に当たる文を外した account=${threadsAccountId}（${likedSamples.length}→${liked.length}件）`);
        preferenceNote = buildRatingNote(liked, dislikedSamples);
      }
    }

    const dropIfRecentlyUsed = (text: string | null | undefined, label: string): string | undefined => {
      let v = String(dropAvoided(text, label) ?? '').trim();
      if (!v) return undefined;
      // ★NGワードを含む信条・実績の行は渡さない（2026-10-15 ご質問 #57「〇〇の話題はいらない」）。
      //   NGワードを登録しても実績「〇〇担当歴あり」がそのまま渡り、書いた後の言い換え（enforceNgWords）で
      //   「アスリート」などに置き換わって話題が残るため。悩み・強みは1行に何項目も並ぶ方がいるので対象にしない
      //   （本番の実測：悩み1行に「高血圧」があるだけで悩みが空になる方がいた）
      if (ngWords.length > 0) {
        const lines = v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const kept = lines.filter((l) => !containsNgWord(l, ngWords));
        if (kept.length < lines.length) console.log(`[AutoPost] ${label}の${lines.length - kept.length}行はNGワードを含むため渡さない account=${threadsAccountId}`);
        if (kept.length === 0) return undefined;
        v = kept.join('\n');
      }
      // ★「言っていることが違う」とお聞きしたら、信条・実績は主張として渡さない
      if (dropBeliefProof) {
        console.log(`[AutoPost] ${label}は「言っていることが違う」とお聞きしたため今日は渡さない account=${threadsAccountId}`);
        return undefined;
      }
      // ★見送られた投稿の共通点に触れる行は外してから、日替わりで1つ選ぶ
      if (declinedPatterns) {
        const lines = v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const kept = lines.filter((l) => !touchesDeclined(l, declinedPatterns!));
        if (kept.length < lines.length) {
          console.log(`[AutoPost] ${label}の${lines.length - kept.length}行は見送られた投稿の共通点に触れるため今日は渡さない account=${threadsAccountId}`);
        }
        if (kept.length === 0) return undefined;
        v = kept.join('\n');
      }
      // ★「同じような内容ばかり」と言われた方は、使いすぎの話題を2つ以上含む行を今日は渡さない
      if (freshPlan) {
        const lines = v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const kept = lines.filter((l) => overusedHits(l, freshPlan).length < 2 && !lineHitsFrames(l, freshPlan!.frames ?? []));
        if (kept.length < lines.length) console.log(`[AutoPost] ${label}の${lines.length - kept.length}行は使いすぎの話題のため今日は渡さない account=${threadsAccountId}`);
        if (kept.length === 0) return undefined;
        v = kept.join('\n');
      }
      const picked = pickRotatingTopic(v, postTypeIndex + purposeIndex) || v;
      if (recentPosts.length > 0 && usedInRecentPosts(picked, recentPosts)) {
        console.log(`[AutoPost] ${label}「${picked.replace(/\s+/g, ' ').slice(0, 30)}」は直近の投稿で使われているため今日は渡さない userId=${userId} projectId=${project.id}`);
        return undefined;
      }
      return picked;
    };
    // 3案の何案目か。悩み・強み・お客様の話の日替わりの選び方を、案ごとにずらす（3案とも同じ材料にしない）
    const choiceOffset = Math.max(0, Math.min(2, Number(opts.choiceIndex ?? 0) || 0));
    const styleSamplesForToday: string = (() => {
      const raw = String((project as any).styleSamples || '');
      if (!raw) return raw;
      let f = declinedPatterns ? filterStyleSamples(raw, declinedPatterns) : raw;
      if (f !== raw) console.log(`[AutoPost] 文体のお手本から、見送られた主張に触れる文を外した account=${threadsAccountId}（${raw.length}→${f.length}字）`);
      // ★今日の型に当たる文・✕の題材のお手本も外す（◯の案はお手本の先頭に入るため・2026-09-26）
      const g = dropFramedSentences(f, freshPlan).split(/\n?-{3,}\n?/)
        .filter((b) => b.trim() && hitsSurveyAvoid(b, surveyAvoid).length === 0 && !claimHit(b)).join('\n---\n');
      if (g !== f) console.log(`[AutoPost] 文体のお手本から、今日の型・✕の題材に当たる文を外した account=${threadsAccountId}（${f.length}→${g.length}字）`);
      f = g;
      // ★季節の終わった文（1月に「秋の講演会」・acc25）はお手本から外す。登録は変えない（2027-01-01）
      const inSeason = dropOffSeasonSamples(f, new Date((fixedScheduledAt ?? new Date()).getTime() + 9 * 60 * 60 * 1000).getUTCMonth() + 1);
      if (inSeason !== f) console.log(`[AutoPost] 文体のお手本から、今の季節に合わない文を外した account=${threadsAccountId}（${f.length}→${inSeason.length}字）`);
      return inSeason;
    })();
    const counselingForToday: any = await (async () => {
      const r = filterCounseling(counselingResult, declinedPatterns);
      if (r.dropped > 0) console.log(`[AutoPost] はじめの設定の答えから、見送られた主張に触れる${r.dropped}項目を今日は外した account=${threadsAccountId}`);
      // ★はじめの設定の体験談（realEpisodes）にも、N1顧客像と同じ話が入っている（プレステージ様・2026-09-25）
      let v: any = r.value;
      if (freshPlan && v && Array.isArray(v.realEpisodes)) {
        const eps = v.realEpisodes as unknown[];
        const kept = eps.filter((x) => overusedHits(String(x ?? ''), freshPlan).length < 2 && !lineHitsFrames(String(x ?? ''), freshPlan!.frames ?? []));
        if (kept.length < eps.length) console.log(`[AutoPost] はじめの設定の体験談${eps.length - kept.length}件は使いすぎの話題のため今日は外した account=${threadsAccountId}`);
        v = { ...v, realEpisodes: kept };
      }
      // ★✕の題材は、はじめの設定の答え（体験談・よくある質問・実績・良くなること）からも外す（2026-09-26）
      if ((surveyAvoid || claimWords.length > 0) && v) {
        v = { ...v };
        for (const k of ['realEpisodes', 'faq', 'realProofs', 'benefitsDaily']) if (Array.isArray(v[k])) v[k] = dropAvoidedList(v[k]);
      }
      // ★ネタ帳のある方は、体験談・よくある質問を全部は渡さない。今日のネタ1件だけ（2026-09-30）
      //   ★ネタ帳が「書いてほしい話題」だけの方（LINEの「話題として登録」・2026-10-13）は、
      //     体験談・よくある質問がネタ帳に移っていないので、ネタの日だけ外し、ほかの日は今までどおり渡す
      if (ledgerActive && (ledgerHasStories || ledgerItem)) {
        v = { ...(v || {}) };
        v.realEpisodes = ledgerItem?.kind === 'episode' ? [ledgerItem.content] : [];
        v.faq = ledgerItem?.kind === 'faq' ? [ledgerItem.content] : [];
      }
      // ★業界の誤解（industryMyths）は信条と同じ「主張」。直近の投稿にすでに出た項目はその日は渡さない
      //   （2026-11-01 acc37：信条は外れていたのに industryMyths の同じ一文から「安静は逆効果」が4日で4本）。
      //   「書いてよい事実」の照合（scrubPost）は元の counselingResult を使うので、事実そのものは消えない
      if (v && Array.isArray(v.industryMyths) && v.industryMyths.length > 0 && recentPosts.length > 0) {
        const { dropUsedItems } = await import('../shared/topicRotation');
        const r = dropUsedItems(v.industryMyths, recentPosts);
        if (r.dropped.length > 0) {
          console.log(`[AutoPost] 業界の誤解${r.dropped.length}件は直近の投稿で使われているため今日は渡さない account=${threadsAccountId}「${r.dropped[0].replace(/\s+/g, ' ').slice(0, 30)}」`);
          v = { ...v, industryMyths: r.kept };
        }
      }
      return v;
    })();
    // ★店舗が複数あるお店は、1本ごとに書く店舗を順番に指定する（2026-10-19 プレステージ様 acc33：
    //   毎回「横浜にある」と先頭の店だけになり、ご本人が川崎・横須賀中央へ直していた）
    //   ★地元の呼び方（localTerms）が登録済みのお店は、そちらの回し方に任せて指定しない。
    //     同じ方の求人アカウント acc22 は横浜店だけの募集で、ご本人が「川崎・横須賀」を消して直している（店を回すと逆になる）
    const storeForPost = (() => {
      if (String((project as any).localTerms ?? '').trim()) return null; // 承認前の登録でも外す（acc22 は承認の有無に関わらず対象外にする）
      // ★ご本人が3回以上消している地名の店は、順番の指定から外す（2026-11-19 acc33：ご本人が「横浜」を消すほど
      //   直近の投稿で横浜が一番少なくなり、毎回「横浜」が指定されて、消した書き方が5本続いた）
      const labels = multiStoreLabels(project.area, counselingStoreTexts(counselingResult))
        .filter((label) => !ownerRemovedFirm.some((r) => r.includes(label)));
      const pick = pickStoreForPost(labels, recentPosts);
      if (pick) console.log(`[AutoPost] 店舗を順番に指定 account=${threadsAccountId} ${labels.join('/')} → ${pick}`);
      return pick;
    })();
    const beliefForToday = dropIfRecentlyUsed((project as any).belief, '信条');
    const proofForToday = dropIfRecentlyUsed(project.proof, '実績');

    const prompt = generateThreadsPrompt({
      storeName: (project as any).storeName || undefined,
      identityTokens: identityWords,
      businessType: project.businessType,
      area: project.area,
      localTerms: approvedLocalTerms(project),
      storeForPost: storeForPost || undefined,
      // ★文体のお手本は「口調の見本」。見送られた主張に触れる文は今日は渡さない（写されるため）
      styleSamples: styleSamplesForToday || undefined,
      preferenceNote: editPreferenceNote || undefined,
      target: project.target,
      mainProblem: mainProblemForToday,
      strength: strengthForToday,
      // ★登録された悩み・強みが複数あるときは、今日の1本で取り上げるものを日替わりで指定する。
      //   これが無いと、材料を全部渡していても毎回いちばん上の1つだけが使われる（shared/topicRotation.ts）。
      // ★ネタ帳の今日のネタがある日は、今日の悩み・お客様像の指定を出さない（ネタと別の人物・悩みが混ざるため・2026-09-30 ローカル確認）
      // ★1日の中では、枠ごとに別のお悩みを取り上げる（2026-10-01 三上様指示「1日3投稿のうち1つずつテーマごとに分けて」・川邊様）。
      //   枠の番号＋日付で選ぶので、お悩みが3つで1日3本なら、毎日3つとも1本ずつ出る（どの枠に何が来るかは日替わり）。
      //   当日補充など枠の番号が無い経路（99）は、これまでどおりの回し方。
      focusProblem: ledgerItem ? undefined : (pickRotatingTopic(mainProblemForToday, topicIndexForSlot(postingTimeIndex, fixedScheduledAt, postTypeIndex + purposeIndex) + choiceOffset) || undefined),
      focusStrength: pickRotatingTopic(strengthForToday, postTypeIndex + choiceOffset) || undefined,
      // ★悩み・強みが1行しか無い方でも、N1顧客像に複数行の材料があることがある
      //   （岩根様＝悩み1行・強みは文の折り返しで取り出せず・N1顧客像に7行。2026-09-18）
      //   指数は postTypeIndex * PURPOSES.length + purposeIndex（0〜23）にする。
      //   purposeIndex だけだと 0〜3 しか取らず、7行のうち4行しか回らなかった
      //   （2026-09-18 昼に本番データで実測）。
      // ★「同じような内容ばかり」と言われた方は、使いすぎの話題の行を外したN1顧客像から選ぶ（2026-09-25）
      focusN1: ledgerItem ? undefined : (pickRotatingTopic(n1ForToday, postTypeIndex * PURPOSES.length + purposeIndex + choiceOffset) || undefined),
      // ★健康系のお店では、はじめの設定に書かれた結果表現を渡す前に落とす（2026-09-15 三上様指示）。
      //   落としたことはログに残す（誰の設定を洗ったかが分からないと、材料の足りない方に
      //   気づけない。岩根様のように登録内容そのものが薄い方は朝の報告に載せる）。
      onProfileScrub: (hits) =>
        console.log(`[AutoPost] はじめの設定から健康の断定を除外 userId=${userId} projectId=${project.id} ${Array.from(new Set(hits)).join('・')}`),
      proof: proofForToday,
      link: project.ctaLink || undefined,
      links: projectLinks.map(l => ({ type: l.type, label: l.label, url: l.url })),
      postType,
      treeCount: 0,
      usp: project.usp || undefined,
      n1Customer: n1ForToday,
      belief: beliefForToday,
      catchphrase: (project as any).catchphrase || undefined,
      customerWords: customerWordsForToday,
      purpose,
      // ★「はじめの設定」の答え（counselingResult）にも同じ主張が入っていることがある（2026-09-24）。
      //   香取様は industryMyths に「痛い場所をマッサージするだけでは良くなりません」、
      //   realProofs に「整形外科で11年勤務」が入っており、信条・実績の欄を外しても
      //   こちらの経路から同じ主張がAIに渡っていた。見送りの共通点に触れる項目だけ外す。
      //   （下の「書いてよい事実」の照合＝scrubPost には元のまま使う。事実そのものは消さない）
      counseling: counselingForToday,
      useThreadsKnowhow,
      stylePreference,
      ngWords,
    });
    // 個人ブランディングモード: 発信者設定を最優先で上書き（店舗前提の表現を止める）
    const personal = isPersonalMode((project as any).mode);
    const promptWithMode = prompt;

    // ★直近の自分の投稿を見せて、決め台詞の使い回しを止める（2026-09-10）。
    //   切り口は毎回変わっていたのに書き出しの一節だけが同じ投稿が5本続き、
    //   香取様が5本とも「✕ 違う」を付けて4本を見送られた。
    //   お客様が見送られた下書きも含む（断られた切り口をもう一度出さない・2026-09-11）。
    //   ★2026-09-21：recentPosts の取得は、信条・実績の判断に使うため上へ移した。
    const recentNote = recentPosts.length > 0
      ? `\n\n【直近の投稿（同じ言い回しを繰り返さない）】\n${recentPosts.slice(0, 6).map((p, i) => `${i + 1}. ${String(p).replace(/\s+/g, ' ').slice(0, 90)}`).join('\n')}\n- 上の投稿で使った書き出し・決め台詞・たとえを、そのまま使い回さない。同じことを言うなら、別の入り方・別の言葉にする。\n- 読んだ人が「この前と同じ投稿だ」と感じたら失敗。\n- 実績の数字（「◯年」「のべ◯人」など）から書き出さない。上の投稿と同じ数字で入ると、言い回しを変えても同じ投稿に見える。`
      : '';

    // ★お手本の癖を「数えた事実」として渡す（2026-09-11）。
    //   お手本の文言は上の【文体のお手本】で渡しているが、「読み取って再現して」だけでは
    //   絵文字・ハッシュタグ・自分の体験談が毎回落ちていた。AI採点はお手本と比べて落とすため、
    //   同じ理由で3回とも落ちて投稿ゼロになる枠が出ていた（9/10 岩根様の3枠）。
    let traitsNote = '';
    let allowEmoji = true;
    try {
      const { extractStyleTraits, styleTraitsNote, emojiAllowed } = await import('../shared/styleTraits');
      const samples = (project as any).styleSamples || null;
      traitsNote = styleTraitsNote(extractStyleTraits(samples));
      allowEmoji = emojiAllowed(
        (counselingResult?.brandVoice ?? (stylePreference as any)?.voice ?? null) as string | null,
        samples,
      );
    } catch (e) { console.warn(`[AutoPost] お手本の癖の反映をとばしました: ${(e as Error)?.message}`); }

    // Call LLM
    // ★自動投稿は人の目を通らず公開されるため、短文・会話調の最終指示を
    //   プロンプト末尾に追加する（末尾の指示が最も遵守されやすい）。
    const { isNaturalStyleUser, naturalStyleAddendum, NATURAL_STYLE_MODEL } = await import('../shared/naturalStyle');
    const naturalStyle = isNaturalStyleUser(userId);
    if (naturalStyle) console.log(`[AutoPost] 自然な書き方モード userId=${userId} account=${threadsAccountId} model=${NATURAL_STYLE_MODEL}`);
    const response = await invokeLLM({
      purpose: 'post_generate',
      ...(naturalStyle ? { model: NATURAL_STYLE_MODEL } : {}),
      ...(postGenerateEffort() ? { reasoningEffort: postGenerateEffort()! } : {}),
      messages: [{
        role: 'user',
        content: applyLengthRange(promptWithMode + (naturalStyle ? naturalStyleAddendum({ allowEmoji }) : AUTO_POST_STYLE_ADDENDUM), lengthRange)
          + seasonContextJST()
          + recentNote
          + lengthNote
          + lowReactionText
          + traitsNote
          + (retryHint ? `\n\n【前回の下書きが不合格だった理由（厳守・同じ形にしない）】\n${retryHint}\n- 上の型の締めは書かない。締めは${allowEmoji ? '' : '絵文字なしで、'}この投稿の内容に固有の1文にする。` : '')
          + preferenceNote
          // ★切り口の指示は好みの指示のあと（末尾に近いほど守られる。2026-09-18）
          + angleNote
          // ★オーナーが続けて見送った投稿から分かったこと（2026-09-24）。切り口の指示より後ろ＝より優先
          + declinedNote
          // ★「同じような内容ばかり」と言われた方への、話題の指定（2026-09-25）。見送りの共通点より後ろ＝より優先
          + freshNote
          // ★書き出し・同じ文・1行目の地名の繰り返しを避ける（shared/repetitionGuard.ts・2026-10-05）
          + await (async () => {
            try {
              const { buildRepetitionNote } = await import('../shared/repetitionGuard');
              const { identityTokens } = await import('../shared/identityGuard');
              return buildRepetitionNote(recentPosts, identityTokens(project), await ownerRepetitionKeys(), await older14Posts());
            } catch { return ''; }
          })()
          // ★R6 形が似た投稿が続いているときだけ、何度も使った言い回しを今日は使わないよう足す（shared/sameness.ts・2026-11-19）。
          //   作り直しの条件にはしない（材料が薄い方は作り直しても同じ所に戻り、枠が減るだけだった）。材料の補充は server/materialHarvest.ts
          + await (async () => {
            try {
              const { buildSamenessNote } = await import('../shared/sameness');
              const { identityTokens } = await import('../shared/identityGuard');
              const { splitStyleSamples } = await import('../shared/styleTraits');
              const { getAccountEditPairs } = await import('./editLessons');
              const edits = (await getAccountEditPairs(userId, threadsAccountId, 20).catch(() => ({ pairs: [] as Array<{ after: string }> }))).pairs.map((e) => e.after);
              const note = buildSamenessNote(recentPosts, identityTokens(project), [...edits, ...splitStyleSamples((project as any).styleSamples || null)]);
              if (note) console.log(`[AutoPost] 直近の投稿どうしが似ているため、言い回しを変える指示を足す userId=${userId} account=${threadsAccountId}`);
              return note;
            } catch { return ''; }
          })()
          // ★R7 最近14日に書いた話の一覧（server/samePointReview.ts・2026-12-02）。先に避けさせて、同じ話での作り直しを減らす
          + await (async () => {
            try {
              if (opts.learningTrial?.mustInclude) return ''; // 言葉の試しは同じ悩みを言い方を変えて出すのが目的（shared/wordTrial.ts）
              const { samePointAvoidNote } = await import('./samePointReview');
              return samePointAvoidNote([...recentPosts, ...(await older14Posts())]);
            } catch { return ''; }
          })()
          // ★この7日に書いた場面（shared/sceneCooldown.ts・見送りが続いたアカウントだけ）
          + await (async () => {
            try { const st = await sceneState(); return st.strict ? (await import('../shared/sceneCooldown')).sceneCooldownNote(st.cooled, st.all) : ''; } catch { return ''; }
          })()
          // ★同じ枠の前の案（3案の2案目以降）。末尾に近いほど守られるので、話題の指定のあとに置く（2026-10-04）
          + (opts.siblingTexts?.length ? (await import('../shared/threeChoice')).choiceSiblingNote(opts.siblingTexts) : '')
          // ★ネタ帳の今日のネタ（2026-09-30）。話題を変える指示より後ろ＝より優先
          + ledgerNote
          // ★◯✕アンケートで✕が付いた題材（2026-09-26）
          + surveyAvoidNote
          + ((CONVERSATION_POST_TYPES.has(postType) || localTalkTurn) && !noQuestionEnding ? CONVERSATION_ENDING_ADDENDUM : '')
          + (noQuestionEnding ? (await import('../shared/freshTopic')).QUESTION_ENDING_NOTE : '')
          // ★求人（採用）の投稿を、集客と同じ型で書かせない（shared/recruitingPost.ts・2026-09-23）。
          //   プレステージ様は2晩続けて naturalnessReview で3回落ち、枠を捨てていた。
          //   地元の会話の回は求人の言葉を入れない（地元の人に届ける求人のお客様だけに出る回・2026-11-22）
          + (looksLikeRecruiting(project) && !localTalkTurn ? RECRUITING_POST_ADDENDUM : '')
          + (looksLikeRecruiting(project) && !localTalkTurn && recruitingLocalFor(userId)
            ? recruitingLocalNote(localTalkPlaces(project.area, approvedLocalTerms(project)), recruitingOfferTurn(postingTimeIndex))
            : '')
          // ★閲覧の回復期間（自社の学習用アカウントだけ・shared/accountRecovery.ts・2026-11-23）
          + (await import('../shared/accountRecovery')).recoveryNoteFor(threadsAccountId)
          // ★アカウントごとの書き方の決まり（自社の学習用アカウントだけ・shared/accountStyle.ts・2026-11-24）
          + (await import('../shared/accountStyle')).accountStyleNote(threadsAccountId)
          // ★何のお店か（shared/businessIdentity.ts・2026-12-14）。その日の割り当てで必要な回だけ
          + (identityNeeded && !localTalkTurn ? bizId.identityNote(serviceWords, project.area) : '')
          // ★個人モードの上書きは最末尾（末尾の指示が最も遵守されやすい）
          + (personal ? personalModePromptOverride() : '')
          // ★地元の会話の回（2026-10-18・shared/localTalk.ts）。長さ・絵文字・締めの共通指示より後ろ＝より優先。
          //   ご本人の手直しの決まり（editLessonsNote）はこれより後ろ（ご本人の直しを優先する）
          + (localTalkTurn ? localTalkNote({ places: localTalkPlaces(project.area, approvedLocalTerms(project)), allowEmoji, recentSeasonFood: recentSeasonFoodTalk([...recentPosts, ...dislikedLocalTalks]), recentTalks: recentLocalTalks([...dislikedLocalTalks, ...recentPosts]), focus: localTalkPlanFor(threadsAccountId)?.focus ?? null, usedOpeners: usedLocalOpeners, relevantOnly: !!localTalkPlanFor(threadsAccountId)?.relevantOnly, winners: ownLocalWinners }) : '')
          // ★毎回直しているところ（2026-10-08）。長さ・改行の最終指示より後ろ＝より優先
          + editLessonsNote
          // ★お客様が自分で決めた書き方（2026-10-18）。手直しの決まりの後ろ
          + ownerRulesNote
          // ★アカウントごとの書かない言葉（shared/accountBannedWords.ts）。運営の方針なので末尾近くに置く
          + accountBannedNote(threadsAccountId)
          // ★写真・動画を付ける回（2026-10-26・shared/mediaPosts.ts）
          + (opts.mediaItem ? mediaPostNote(opts.mediaItem.kind, opts.mediaItem.description) : '')
          // ★学習の試し（shared/learningAccounts.ts）は最末尾。途中に置くと、後ろの「切り口（最優先）」「長さ」に上書きされ、
          //   10/7 の試しで「1行目に数字」に数字が無い・「箇条書き」に箇条書きが無い投稿になっていた。
          + (opts.learningTrial ? `\n\n【今回の試し（ここまでのすべての指示より優先・厳守）】\n- ${opts.learningTrial.note}\n- 上の切り口・長さ・書き出しの指示と食い違うところは、この試しに合わせる。試すのはこの1点だけで、それ以外はいつもどおり。\n${trialRules(allowEmoji).map((r) => `- ${r}`).join('\n')}` : ''),
      }],
      response_format: JSON_SCHEMA,
    });

    const content = response.choices[0]?.message?.content;
    if (!content || typeof content !== 'string') {
      console.error(`[AutoPost] Empty LLM response for user ${userId}`);
      return false;
    }

    const result = await enforceNgWords(JSON.parse(content), ngWords);

    // ★事実ガード：裏付けの無い捏造（先着/受賞/メディア掲載/満足度◯%等）を機械的に除去。
    //   自動投稿は人の確認を挟まず公開されるため特に重要。
    try {
      const { scrubPost, buildSupportedFacts } = await import('../shared/factGuard');
      const supportedFacts = buildSupportedFacts(
        project.businessType, project.area, (project as any).localTerms,
        project.strength, project.proof, (project as any).usp,
        (project as any).n1Customer, (project as any).belief, (project as any).customerWords,
        counselingResult?.realProofs, counselingResult?.menu, counselingResult?.realEpisodes,
        counselingResult?.benefitsDaily, counselingResult?.ctaAssets, counselingResult?.faq,
        counselingResult?.hoursInfo,
        counselingResult?.industryMyths, counselingResult?.originStory,
      );
      const g = scrubPost(result, supportedFacts);
      if (g.removed.length > 0) {
        console.warn(`[AutoPost] factGuard removed ${g.removed.length} unsupported claim(s) userId=${userId} projectId=${project.id}: ${g.removed.join(' / ')}`);
      }
      Object.assign(result, g.post);
    } catch (e) {
      console.warn('[AutoPost] factGuard skipped:', (e as Error).message);
    }

    // 本文の組み立て。treeCount=0 固定なので treePosts は使わない。
    // 本文に生URLが混入していたら除去（方針A）。
    //
    // ★CTAは投稿タイプで出し分ける：オファー系・地域CV系の投稿だけに連結し、
    //   共感・会話系の投稿は問いかけで終わらせる。全投稿にCTAを付けると
    //   アカウント全体が「広告の羅列」になり、Threadsの評価も読者の反応も落ちる。
    // ★2026-09-11 三上様指示「通常の投稿にリンク先へ促す文を入れない」。
    //   誘導文（ご相談はLINEから等）は固定投稿だけに置き、通常の自動投稿には付けない。
    //   （CTA_POST_TYPES は固定投稿側の判定に残す）
    let includeCta = false;
    void CTA_POST_TYPES;
    // ★慣らし運転中（連携14日未満）は投稿にリンク（CTA）を付けない。
    //   新規アカウントで毎回リンク付き投稿＝スパム判定の典型（入口はプロフィールのリンクと固定投稿）。
    try {
      const { rampForAccount } = await import('./accountRampCheck');
      const acc: any = await db.getThreadsAccountById(threadsAccountId);
      // ★2026-11-27 三上様「進めて」：10本に1本だけ、プロフィールのリンクへ軽く誘う（shared/profileCta.ts）。
      //   慣らし運転中は付けない（下の capped で外す）
      if (threadsAccountId && !opts.feature && !opts.choiceGroupId && !opts.learningTrial && !localTalkTurn && !looksLikeRecruiting(project)) {
        const { wantsProfileCta } = await import('../shared/profileCta');
        const { recoveryPlanFor } = await import('../shared/accountRecovery');
        const rp = recoveryPlanFor(threadsAccountId);
        if (!(rp && !rp.auto)) {
          const recentForCta = await db.getRecentPostContents(threadsAccountId, 9).catch(() => null);
          if (recentForCta && wantsProfileCta(threadsAccountId, recentForCta)) includeCta = true;
        }
      }
      if (acc && (await rampForAccount(acc, 99)).capped) includeCta = false;
    } catch { includeCta = false; }

    // ★人間化リライト（2パス目）：factGuard通過後の本文を口語に書き直す。
    //   事実の追加は禁止プロンプトで担保（削るのみ可）。CTAは定型で良いので対象外。
    //   リライト後にNGワードガードを再適用する（言い換えで規制語が混入した場合の保険）。
    const beforeNaturalize = stripRawUrls(result.mainPost);
    // ★口調が未登録（「まず5問」で始めた方は「きょうの1問」で聞くまで空）のあいだは、
    //   お店の発信として無難な「丁寧で落ち着いた口調」を既定にする。空のままだと
    //   砕けた締め（〜ますよ😊）の検査が効かず、初日から不自然な投稿が出うる（2026-09-09）。
    const registeredVoice = (counselingResult?.brandVoice ?? (stylePreference as any)?.voice ?? null) as string | null;
    const brandVoice: string | null = String(registeredVoice || '').trim() ? registeredVoice : (personal ? null : '丁寧で落ち着いた口調（未登録のため既定）');
    // ★リライトに「この店を指す言葉」を消させない（2026-09-10）。
    //   このリライトは「50〜100文字に収める／情報は削ってよい」と指示しているため、
    //   下書きに入っていた店名・地名を真っ先に削っていた。その結果あとの identityGuard に
    //   落ちて枠ごと作り直しになり、3回で諦めて投稿ゼロになる枠が出ていた（2026-09-09の実測）。
    //   下書きに実際に入っている言葉だけを「消さないで」と渡す（無い言葉は渡さない）。
    let keepIdentityWords: string[] = [];
    try {
      const { checkIdentity } = await import('../shared/identityGuard');
      keepIdentityWords = checkIdentity(beforeNaturalize, project).found.slice(0, 3);
    } catch { keepIdentityWords = []; }
    // ★自然な書き方モードでは、短く崩すリライト（1文30字・1文1行）をかけない。
    //   試作（2026-10-03）ではリライト無しの文がお手本にいちばん近かった。
    // ★学習の試しでもかけない。このリライトは「50〜100字・1文30字」に寄せるため、長め・箇条書きの試しの形が消えていた（10/7）
    // ★手直しが3本以上あるアカウントでもかけない。この書き直しが、ご本人の改行・【】・💡を毎回消していた（2026-10-08）
    const { EDIT_LESSONS: EL } = await import('../shared/editLessons');
    // ★自分で「書き方の決まり」を入れている方も、書き直しで決まりが消えないようにかけない（2026-10-18）
    const ownerStyleKnown = ownerEditCount >= EL.minPairs || ownerRulesCount > 0;
    // ★地元の会話の回もかけない（「50〜100字」に寄せて説明を足し、短い問いかけが崩れるため・2026-10-18）
    let naturalMain = naturalStyle || opts.learningTrial || ownerStyleKnown || localTalkTurn ? beforeNaturalize : await naturalizeContent(
      beforeNaturalize, personal, brandVoice, keepIdentityWords, (project as any).styleSamples || null, lengthRange,
    );

    // ★日本語品質ガード（shared/jpQualityGuard.ts）。
    //   リライトが口癖（「正直、」）・お手本コピー・ひらがな開きすぎ・
    //   勝手な問いかけ締めを混入させた事故（2026-08-26 三上さん指摘）の再発防止。
    //   不合格なら、機械で直さずリライト前の文に戻す（安全な代替が常にあるため）。
    const verdict = checkNaturalized(naturalMain, beforeNaturalize, {
      allowQuestionEnding: CONVERSATION_POST_TYPES.has(postType) || localTalkTurn,
    });
    if (!verdict.ok) {
      // ★差し戻し先（＝生成そのままの文）も決まり文句を検査する。
      //   checkNaturalized はリライト後しか見ないため、生成本文に
      //   「思っていませんか？」等が入っていると素通りしていた
      //   （2026-09-03の週次リサーチで実際に2本の公開を検出: id 745 / 753）。
      //   決まり文句は絶対条件、差し戻し理由は相対条件なので、
      //   「差し戻し先に決まり文句があり、リライト後には無い」ときだけリライトを残す。
      const ticInOriginal = findBannedTic(beforeNaturalize);
      if (ticInOriginal && !findBannedTic(naturalMain)) {
        console.warn(
          `[AutoPost] naturalize rejected (${verdict.reason}) が、差し戻し先に決まり文句「${ticInOriginal}」— リライト後の文を採用 userId=${userId}`,
        );
      } else {
        console.warn(`[AutoPost] naturalize rejected (${verdict.reason}) — リライト前の文を使用 userId=${userId}`);
        naturalMain = beforeNaturalize;
      }
    }

    // 両方の候補に決まり文句が残った場合は、機械で削ると新しい不自然を作るので
    // 公開はするが必ず記録に残す（週次リサーチがこのログで検出しプロンプトを直す）。
    //   ★2026-09-24 週次リサーチ：記録だけでは止まらなかった（直近7日287本中、決まり文句4本・
    //   い抜き等の別表記を含む同意確認疑問9本が公開）。最後の作り直し以外では、
    //   きれいな方（リライト前）に戻すか、戻せなければ作り直す。最後の1回は枠を捨てない。
    //   ★2026-10-01 週次リサーチ：それでも直近7日387本中5本が公開された（id 1945/2099/2127/2205/2231）。
    //   作り直しの記録と突き合わせると5本とも3回目（最後の作り直し）か保証パス（常に lastAttempt=true）で、
    //   lastAttempt の判定を先に置いていたため「リライト前がきれいなら戻す」が最後の1回では効かなかった。
    //   また公開した事実がログ（再デプロイで消える）にしか残らず、postRejectLog で数えられなかった。
    //   → きれいな方に戻すのを先に判定し、最後の1回で両方汚れて公開するときも DB に残す。
    const ticLeft = findBannedTic(naturalMain) || findAgreementQuestion(naturalMain);
    if (ticLeft) {
      const beforeClean = !findBannedTic(beforeNaturalize) && !findAgreementQuestion(beforeNaturalize);
      // ★2026-10-15 週次リサーチ：書き直しを省くアカウントでは「リライト前に戻す」が使えず、
      //   作り直し・最後の1回の公開が急増した（8日で公開27件）。当たった1文だけを言い切りに差し替える。
      const repaired = beforeClean && naturalMain !== beforeNaturalize ? null : await repairTicSentence(naturalMain);
      if (beforeClean && naturalMain !== beforeNaturalize) {
        console.warn(`[AutoPost] bannedTic「${ticLeft}」→ リライト前の文に戻す userId=${userId}`);
        naturalMain = beforeNaturalize;
      } else if (repaired) {
        console.warn(`[AutoPost] bannedTic「${ticLeft}」→ その1文だけ言い切りに差し替え userId=${userId}`);
        naturalMain = repaired;
        if (!isDryRun()) void db
          .recordPostReject({ userId, threadsAccountId, guard: 'bannedTicRepaired', detail: ticLeft, gaveUp: false })
          .catch(() => undefined);
      } else if (lastAttempt) {
        console.warn(
          `[AutoPost] bannedTic「${ticLeft}」が残存（最後の作り直しのため公開） userId=${userId} projectId=${project.id}`,
        );
        if (!isDryRun()) void db
          .recordPostReject({ userId, threadsAccountId, guard: 'bannedTicPublished', detail: ticLeft, gaveUp: false })
          .catch(() => undefined);
      } else {
        console.warn(`[AutoPost] bannedTic「${ticLeft}」が生成本文に残存 → 作り直し userId=${userId} projectId=${project.id}`);
        noteReject('bannedTic', userId, threadsAccountId, postingTimeIndex,
          `- 「${ticLeft}」のような、読み手に同意を求める確認疑問（〜ていませんか？／〜てませんか？／〜と思いませんか？）は使わない。悩みや思い込みは疑問形にせず、地の文で言い切って描く。`,
          { detail: ticLeft });
        return false;
      }
    }

    try {
      const guarded = await enforceNgWords({ mainPost: naturalMain } as any, ngWords);
      naturalMain = (guarded as any).mainPost || naturalMain;
    } catch { /* ガード失敗時はリライト文をそのまま使う（生成時ガードは通過済み） */ }

    // ★登録された口調との矛盾（shared/voiceGuard.ts）。2026-09-08 三上様「二度と不自然な日本語を出さない」。
    //   リライト後が矛盾していてリライト前が大丈夫なら前に戻す。両方ダメなら作り直す（呼び出し側で最大3回）。
    try {
      const { checkVoice, repairWarmClosers } = await import('../shared/voiceGuard');
      let vAfter = checkVoice(naturalMain, brandVoice);
      // ★締めの「〜ますよ😊」だけが理由なら、その「よ」を外して言い切る（2026-10-24・検査は直した文にもかける）
      if (!vAfter.ok) {
        const repaired = repairWarmClosers(naturalMain);
        if (repaired && checkVoice(repaired, brandVoice).ok) {
          console.warn(`[AutoPost] voiceGuard: ${vAfter.reasons.join('・')} → 締めの「よ」を外して言い切り userId=${userId}`);
          naturalMain = repaired;
          vAfter = { ok: true, reasons: [] };
          if (!isDryRun()) void db
            .recordPostReject({ userId, threadsAccountId, guard: 'voiceGuardRepaired', detail: 'ますよ→ます', gaveUp: false })
            .catch(() => undefined);
        }
      }
      if (!vAfter.ok) {
        const vBefore = checkVoice(beforeNaturalize, brandVoice);
        if (vBefore.ok && !findBannedTic(beforeNaturalize)) {
          console.warn(`[AutoPost] voiceGuard: ${vAfter.reasons.join('・')} → リライト前に戻す userId=${userId}`);
          naturalMain = beforeNaturalize;
        } else {
          console.warn(`[AutoPost] voiceGuard: ${vAfter.reasons.join('・')}（前も ${vBefore.reasons.join('・') || '決まり文句'}）→ 作り直し userId=${userId}`);
          noteReject('voiceGuard', userId, threadsAccountId, postingTimeIndex,
            `- 登録した口調と矛盾：${vAfter.reasons.join('／')}`, { detail: vAfter.reasons.join('／'), gaveUp: lastAttempt });
          return false;
        }
      }
    } catch (e) { console.warn(`[AutoPost] voiceGuard skipped: ${(e as Error)?.message}`); }

    // ★この店らしさ（shared/identityGuard.ts）。地名・店名・実績の数字・出身地など、
    //   「この店を指す言葉」が1つも無い投稿は、安全で自然でも「どこの店でも出せる文」なので作り直す。
    let identityHint = '';
    try {
      const { checkIdentity, identityTokens } = await import('../shared/identityGuard');
      identityHint = identityTokens(project).slice(0, 6).join('／');
      const idv = checkIdentity(naturalMain, project);
      if (!idv.ok) {
        // ★リライトが店名・地名を削っただけで、下書きには入っている場合は、
        //   枠を捨てずにリライト前の文へ戻す（voiceGuard と同じ扱い・2026-09-10）。
        //   ガードは緩めていない：戻した文も同じ検査を通っている。
        const idBefore = checkIdentity(beforeNaturalize, project);
        const { checkVoice } = await import('../shared/voiceGuard');
        if (idBefore.ok && checkVoice(beforeNaturalize, brandVoice).ok && !findBannedTic(beforeNaturalize)) {
          console.warn(`[AutoPost] identityGuard: リライトが「${idBefore.found[0]}」を削ったため、リライト前の文に戻す userId=${userId} projectId=${project.id}`);
          naturalMain = beforeNaturalize;
          try {
            const guarded = await enforceNgWords({ mainPost: naturalMain } as any, ngWords);
            naturalMain = (guarded as any).mainPost || naturalMain;
          } catch { /* 生成時ガードは通過済みなのでそのまま使う */ }
        } else {
          // ★店名・地名が入っていなくても作り直さない・署名も足さない（2026-10-26 三上様「地域名を無理やり入れて不自然」
          //   「『株式会社しっとるより』と書くのは不自然すぎる」）。以前は作り直しで地名を無理に入れさせ、
          //   最後の回は文末に「〇〇の△△より。」を足していた（acc36 の直近40本中19本の末尾が「株式会社しっとるより。」）。
          console.log(`[AutoPost] identityGuard: この店を指す言葉なし（作り直さず・署名も足さずそのまま） userId=${userId} projectId=${project.id}`);
        }
      }
    } catch (e) { console.warn(`[AutoPost] identityGuard skipped: ${(e as Error)?.message}`); }

    // ★オーナーが何度も見送った言い回しが下書きに残っていたら作り直す（2026-09-24）。
    //   最後の作り直しでは止めない（枠をゼロにしない。承認カードでご本人が判断できる）。
    //   ★2026-11-26：3回目でも止める（見送った言い回しが自動で公開されていた）。保証パス（承認カード）だけ通す
    if (declinedPatterns && declinedPatterns.top.length > 0 && !guarantee) {
      const norm = normalizeForPatterns(naturalMain);
      const hit = declinedPatterns.top.find((p) => norm.includes(p));
      if (hit) {
        console.warn(`[AutoPost] declinedPhrase:「${hit}」が残っている → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('declinedPhrase', userId, threadsAccountId, postingTimeIndex,
          `- 「${hit}」は、オーナーが何度も見送った投稿に出ている言い回し。使わない。言い換えて同じ主張をするのも不可。直近で使っていない材料（メニュー・よくある質問・季節・お店ごとの違い）から書く。`,
          { detail: hit, gaveUp: lastAttempt });
        return false;
      }
    }

    // ★「同じような内容ばかり」と言われた方で、使いすぎの話題の言葉が2つ以上残っていたら作り直す（2026-09-25）。
    //   1つだけなら通す（「先輩」1語で落とすと、書ける話が無くなる）。最後の作り直しでは止めない。
    if (freshPlan && !guarantee) { // ★2026-11-26：3回目でも止める（保証パス＝承認カードだけ通す）
      const hits = overusedHits(naturalMain, freshPlan);
      if (hits.length >= 2) {
        console.warn(`[AutoPost] sameTopic:「${hits.join('・')}」の話が続いている → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('sameTopic', userId, threadsAccountId, postingTimeIndex,
          `- 「${hits.join('」「')}」は、直近の投稿の多くと同じ話題。${sameComplained ? 'オーナーから「同じような内容ばかり」と言われている。' : '読む人に同じ投稿に見えてしまう。'}この言葉を使わず、${freshPlan.topic ? `「${freshPlan.topic}」を主題にして` : '直近で使っていない材料から'}書く。`,
          { detail: hits.join('・') });
        return false;
      }
      // ★言葉を変えても同じ流れ（不安から入る・「一緒に目指しませんか」で締める）なら作り直す（2026-09-26）
      const fr = framesOf(naturalMain, freshPlan.frames ?? []);
      if (fr.length > 0) {
        console.warn(`[AutoPost] sameFrame:${fr.join('・')} の流れが続いている → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('sameFrame', userId, threadsAccountId, postingTimeIndex,
          `- 直近の投稿の多くと同じ流れになっている。${sameComplained ? 'オーナーから「同じような内容ばかり」と言われている。' : '読む人に同じ投稿に見えてしまう。'}${fr.includes('worry') ? '「不安・難しそう・できるかな・覚えられるか・未経験」から書き出さない。' : ''}${fr.includes('invite') ? '「一緒に◯◯を目指しませんか／成長しませんか」で締めない。' : ''}`,
          { detail: fr.join('・') });
        return false;
      }
      // ★今日の主題（まだ使っていない材料）を書いていなければ作り直す（2026-09-30）
      if (freshPlan.topic && !coversTopic(naturalMain, topicAnchors)) {
        console.warn(`[AutoPost] freshTopic: 今日の主題「${freshPlan.topic}」を書いていない → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('freshTopic', userId, threadsAccountId, postingTimeIndex,
          `- 今日の主題「${freshPlan.topic}」を書いていない。この材料を主役にして書く（${topicAnchors.slice(0, 3).map((w) => `「${w}」`).join('')}のどれかを必ず入れる）。`,
          { detail: freshPlan.topic.slice(0, 40) });
        return false;
      }
    }
    // ★見送られた投稿の主役の言葉が1語でも残っていたら作り直す（2026-09-30）。
    //   最後の作り直し・保証パスでも止める（9/30 プレステージ様：保証パスの #2299 に「先輩」が残り、承認カードで届いて見送られた。
    //   出しても見送られるだけなので、翌朝の補填に回す方がよい）。
    if (stickyWords.length > 0) {
      const hits = stickyHits(naturalMain, stickyWords);
      if (hits.length > 0) {
        console.warn(`[AutoPost] stickyDeclined:「${hits.join('・')}」は見送られた投稿の主役 → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('stickyDeclined', userId, threadsAccountId, postingTimeIndex,
          `- 「${hits.join('」「')}」は、オーナーが見送った投稿の中心になっていた言葉。1語も使わず、別の材料を主役にして書く。`,
          { detail: hits.join('・'), gaveUp: lastAttempt });
        return false;
      }
    }
    // ★ネタ帳の今日のネタを書いていなければ作り直す（2026-09-30）。最後の作り直しでは止めない。
    if (ledgerItem && !lastAttempt && !coversTopic(naturalMain, ledgerAnchors)) {
      console.warn(`[AutoPost] ledgerMissing: 今日のネタ #${ledgerItem.id} を書いていない → 作り直し userId=${userId} account=${threadsAccountId}`);
      noteReject('ledgerMissing', userId, threadsAccountId, postingTimeIndex,
        `- 今日のネタ「${ledgerItem.content.replace(/\s+/g, ' ').slice(0, 60)}」を書いていない。このネタを主役にして書く。`,
        { detail: `#${ledgerItem.id}` });
      return false;
    }
    // ★問いかけの締めは3本に1本まで（2026-09-30）。最後の作り直し・保証パスでは止めない。
    // ★自然な書き方モードでは、最後の作り直しでも「？」締めを残さない。最後の問いかけの段落を外す（外すと短すぎるなら残す）
    if (noQuestionEnding && lastAttempt && naturalStyle && endsWithQuestion(naturalMain)) {
      const { dropTrailingQuestion } = await import('../shared/naturalStyle');
      const dropped = dropTrailingQuestion(naturalMain);
      // 外した結果、店名・地名などが1つも残らないなら外さない（2026-10-04 点検）
      const { checkIdentity: ci } = await import('../shared/identityGuard');
      if (dropped && ci(dropped, project).ok) {
        console.log(`[AutoPost] 自然な書き方モード：最後の問いかけを外した userId=${userId} account=${threadsAccountId}`);
        naturalMain = dropped;
      }
    }
    if (noQuestionEnding && !lastAttempt && endsWithQuestion(naturalMain)) {
      console.warn(`[AutoPost] questionEnding: 直近も問いかけで終わっている → 作り直し userId=${userId} account=${threadsAccountId}`);
      noteReject('questionEnding', userId, threadsAccountId, postingTimeIndex,
        '- 直近の投稿が問いかけで終わっている。今日は問いかけで締めない。言い切るか、お店からのひとことで終える。',
        { detail: 'question-ending' });
      return false;
    }

    // ★求人のアカウントで、求人だと読めない下書きは作り直す（2026-09-26 三上様指示「今後は求人向けに書いてください」）。
    //   最後の作り直しでは止めない（枠を捨てない）。
    if (looksLikeRecruiting(project) && !localTalkTurn && !lastAttempt && !hasRecruitingMarker(naturalMain)) {
      console.warn(`[AutoPost] recruitingMarker: 求人だと読めない → 作り直し userId=${userId} account=${threadsAccountId}`);
      noteReject('recruitingMarker', userId, threadsAccountId, postingTimeIndex,
        '- この投稿は求人（働く人に向けた投稿）。お客様向けの宣伝に読める。働く・職場・募集・入社・スタッフとして などの言葉で、働く人に向けた投稿だと分かるように書く。',
        { detail: 'no-marker' });
      return false;
    }

    // ★地元の人に届ける求人のお客様：登録の条件を打ち消す行（「〜は受け付けておりません」）は行ごと落とす（2026-11-28・最後の1回でも落とす）
    if (looksLikeRecruiting(project) && recruitingLocalFor(userId) && !localTalkTurn) {
      const d = dropRecruitDenials(naturalMain);
      if (d.dropped.length > 0) {
        console.warn(`[AutoPost] recruitDenial: 登録の条件を打ち消す行を落とした userId=${userId} account=${threadsAccountId}: ${d.dropped.join(' / ').slice(0, 120)}`);
        naturalMain = d.text;
      }
    }
    // ★地元の人に届ける求人のお客様：募集の一文・条件・入口の3つがそろっていなければ作り直す（2026-11-25）。最後の1回は通す
    if (looksLikeRecruiting(project) && recruitingLocalFor(userId) && !localTalkTurn && !lastAttempt) {
      const miss = recruitingLocalMissing(naturalMain);
      if (miss.length > 0) {
        console.warn(`[AutoPost] recruitingLocalMissing: ${miss.length}点足りない → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('recruitingLocalMissing', userId, threadsAccountId, postingTimeIndex,
          `- 求人だとひと目で分からない。次を入れる：\n${miss.map((m) => `  ・${m}`).join('\n')}`,
          { detail: miss.join('／').slice(0, 120) });
        return false;
      }
    }

    // ★最後の作り直しでも入口の一言が無ければ、登録された案内の一言を末尾に足す（2026-11-28・文は作らない）
    if (looksLikeRecruiting(project) && recruitingLocalFor(userId) && !localTalkTurn && lastAttempt) {
      const withCall = prependRecruitCall(naturalMain);
      if (withCall !== naturalMain) { console.log(`[AutoPost] recruitCall: 「募集」の一言を1行目に足した userId=${userId} account=${threadsAccountId}`); naturalMain = withCall; }
      const withEntry = appendRecruitEntry(naturalMain, (counselingResult as any)?.ctaAssets);
      if (withEntry !== naturalMain) { console.log(`[AutoPost] recruitEntry: 登録の案内の一言を足した userId=${userId} account=${threadsAccountId}`); naturalMain = withEntry; }
    }

    // ★◯✕アンケートで✕が付いた題材が残っていたら作り直す（2026-09-26）。最後の作り直しでも公開しない。
    if (surveyAvoid) {
      const hits = hitsSurveyAvoid(naturalMain, surveyAvoid);
      if (hits.length > 0) {
        console.warn(`[AutoPost] surveyAvoid:「${hits.join('・')}」は✕の付いた題材 → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('surveyAvoid', userId, threadsAccountId, postingTimeIndex,
          `- 「${hits.join('」「')}」は、オーナーが方向性のアンケートで「違う」と答えた題材（${surveyAvoid.labels.join('・')}）。この題材は書かない。`,
          { detail: hits.join('・') });
        return false;
      }
    }

    // ★答えを伏せたまま終わる「〜とは？」は、最後の作り直し・保証パスでも出さない（2026-09-29 川邊様 #2252）。
    //   アンケート・クイズ（opts.feature）は最後の行の形が決まっているので対象外。
    if (!opts.feature) {
      const { findDeadEndTeaser } = await import('../shared/jpQualityGuard');
      const teaser = findDeadEndTeaser(naturalMain);
      if (teaser) {
        console.warn(`[AutoPost] deadEndTeaser:「${teaser}」で答えを書かずに終わっている → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('deadEndTeaser', userId, threadsAccountId, postingTimeIndex,
          `- 「${teaser}」のように答えを伏せた問いで終わらせない。言いたい答えを本文にそのまま書く。問いかけで締めるなら、読み手が自分のことを答えられる質問にする。`,
          { detail: teaser, gaveUp: lastAttempt });
        return false;
      }
    }

    // ★健康系の断定・治療結果の体験談・価格連呼のガード（shared/healthClaimGuard.ts）。
    //   2026-09-06 停止されたアカウントの投稿に「杖なしで歩ける」「痛みなく」「初回1980円」が並んでいた。
    //   言い換え表で機械的に和らげ、価格は1文ごと落とす。空になったら公開しない。
    try {
      const { checkHealthClaims, isHealthBusiness, healthClaimRetryHint } = await import('../shared/healthClaimGuard');
      if (isHealthBusiness(project.businessType, project.storeName || project.title)) {
        const v = checkHealthClaims(naturalMain, { allowPrice: false });
        if (!v.ok) {
          console.warn(`[AutoPost] healthClaimGuard: ${v.hits.join('・')} を落とした userId=${userId} projectId=${project.id}`);
          // ★2か所以上引っかかった投稿は、残りを繋いでも中身が薄い（体験談のオチだけ消えた形になる）。
          //   繕って出すより作り直すほうが安全なので、その日は公開しない（翌朝また作られる）。
          //   2026-09-08 @haisaiseikotsuin：公開3件がThreads側で消され、承認待ちの1件も
          //   「症状から解放」「眠りが変わった」「睡眠の質の向上」の3か所が引っかかっていた。
          // ★2026-09-15：止めた理由を次の作り直しへ渡す。渡していなかったので同じ言い回しが
          //   何度も作られ、userId=2907 は24時間で「短時間で楽になる約束」に5回・
          //   「本文が短くなりすぎた」で3枠を落としていた。ガードは緩めない。
          if (v.hits.length >= 2) {
            console.warn(`[AutoPost] healthClaimGuard: 引っかかりが多いため公開しない userId=${userId}`);
            noteReject('healthClaimGuard', userId, threadsAccountId, postingTimeIndex,
              healthClaimRetryHint(v.hits, 'many'), { detail: `引っかかりが多い：${v.hits.join('・')}`, gaveUp: lastAttempt });
            return false;
          }
          if (Array.from(v.text).length < 60) {
            console.warn(`[AutoPost] healthClaimGuard: 本文が短くなりすぎたため公開しない userId=${userId}`);
            noteReject('healthClaimGuard', userId, threadsAccountId, postingTimeIndex,
              healthClaimRetryHint(v.hits, 'short'), { detail: `本文が短くなりすぎた：${v.hits.join('・')}`, gaveUp: lastAttempt });
            return false;
          }
          naturalMain = v.text;
        }
      }
    } catch { /* ガード失敗時はそのまま */ }

    // ★「診断」「治療」の語を置き換える（健康系のみ・文は落とさない。2026-09-19）。
    //   医師法・あはき法の観点で避ける言葉。旧テンプレート経路にはあった置き換えが、この経路には無かった。
    try {
      const { isHealthBusiness, softenMedicalWords } = await import('../shared/healthClaimGuard');
      if (isHealthBusiness(project.businessType, project.storeName || project.title)) {
        const softened = softenMedicalWords(naturalMain);
        if (softened !== naturalMain) { console.log(`[AutoPost] 「診断」「治療」を言い換え userId=${userId}`); naturalMain = softened; }
      }
    } catch { /* 置き換えに失敗してもそのまま */ }

    // ★埋めていない伏せ字（「私はやっぱり〇〇かな」）が残っていたら公開しない（2026-11-20 夜間整備）。
    //   直近30日で5本が伏せ字のまま公開されていた（#7288・#7168・#7107・#6968・#5902。どれも地元の会話）。
    //   何が入るかは分からないので直さず、理由を渡して作り直す。
    try {
      const { findUnfilledPlaceholder, unfilledPlaceholderRetryHint } = await import('../shared/jpQualityGuard');
      const ph = findUnfilledPlaceholder(naturalMain);
      if (ph) {
        console.warn(`[AutoPost] placeholderGuard: 伏せ字「${ph}」が残っているため公開しない userId=${userId} projectId=${project.id}`);
        noteReject('placeholderGuard', userId, threadsAccountId, postingTimeIndex,
          unfilledPlaceholderRetryHint(ph), { detail: `伏せ字：${ph}`, gaveUp: lastAttempt });
        return false;
      }
    } catch { /* ガード失敗時はそのまま */ }

    // ★月に合わない季節の言い方（12月の「秋が深まると」・acc25 #9908）は、作り直しに回す（2026-12-29 夜間整備）。
    try {
      const { findOffSeasonPhrase } = await import('../shared/jpQualityGuard');
      const month = new Date((fixedScheduledAt ?? new Date()).getTime() + 9 * 60 * 60 * 1000).getUTCMonth() + 1;
      const off = findOffSeasonPhrase(naturalMain, month);
      if (off) {
        console.warn(`[AutoPost] offSeason: 「${off}」は${month}月に合わない → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('offSeason', userId, threadsAccountId, postingTimeIndex,
          `- 前の案の「${off}」は、今（${month}月）の季節に合わない。季節の移り変わりには触れずに書く。`, { detail: off, gaveUp: lastAttempt });
        return false;
      }
    } catch { /* ガード失敗時はそのまま */ }

    // ★写真の説明をそのまま写した文（acc12 #10116）は作り直す。3回とも書けなければ、写真なしの通常の作り方に移る（2027-01-01 夜間整備）。
    if (opts.mediaItem) {
      const copied = findPhotoCaptionCopy(naturalMain, opts.mediaItem.description);
      if (copied) {
        console.warn(`[AutoPost] photoCaption: 「${copied}」は写真の説明の写し → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('photoCaption', userId, threadsAccountId, postingTimeIndex,
          `- 前の案の「${copied}」は、写真に写っているものの説明になっている。見れば分かることは書かず、写真を見た人に聞きたいことか、ひとことの感想を書く。`, { detail: copied, gaveUp: lastAttempt });
        return false;
      }
    }

    // ★年末年始に「21時まで営業」と読める文（acc12 #10031）／コツと言いながら中身が無い書き出し（acc12 #10033）は作り直す（2026-12-31 夜間整備）。
    try {
      const { findNewYearOpenPhrase, findEmptyTip } = await import('../shared/jpQualityGuard');
      const jst = new Date((fixedScheduledAt ?? new Date()).getTime() + 9 * 60 * 60 * 1000);
      const open = findNewYearOpenPhrase(naturalMain, jst.getUTCMonth() + 1, jst.getUTCDate());
      if (open) {
        console.warn(`[AutoPost] newYearHours: 「${open}」は年末年始に店が開いていると読める → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('newYearHours', userId, threadsAccountId, postingTimeIndex,
          `- 前の案の「${open}」は、年末年始のお休みの間も店が開いていると読める。営業時間・受付時間・「開いています」には触れずに書く。`, { detail: open, gaveUp: lastAttempt });
        return false;
      }
      //   ⛔枠は消さない：保証パスの最後の1本はここでは止めず、下の coherenceGate の1文直しに任せる。
      const emptyTip = findEmptyTip(naturalMain);
      if (emptyTip && !(guarantee && String(retryHint || '').includes('★最後の1本。'))) {
        console.warn(`[AutoPost] emptyTip: 「${emptyTip}」と書いているのにコツの中身が無い → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('emptyTip', userId, threadsAccountId, postingTimeIndex,
          `- 前の案は「${emptyTip}」と書いているのに、何をするのかがどこにも無い。コツ・ポイントと書くなら、先にその中身（どこを・どう動かすか）を1文で書く。`, { detail: emptyTip, gaveUp: lastAttempt });
        return false;
      }
    } catch { /* ガード失敗時はそのまま */ }

    // ★ツリーの利点を生かした投稿の試し（shared/treeDesign.ts）：型どおりに分けられない・禁じた話が入った下書きは作り直す。
    //   学習用の自社アカウントの試しの枠だけ。3回とも通らなければ、呼び出し側が通常の作り方に戻す。
    if (treeDesignTurn) {
      const tdp = (await import('../shared/treeDesign')).treeDesignProblems(trialKey, naturalMain);
      if (tdp.length > 0) {
        console.warn(`[AutoPost] treeDesign: ${tdp.join(' / ')} → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('treeDesign', userId, threadsAccountId, postingTimeIndex, tdp.map((t) => `- 前回は、${t}。`).join('\n'), { detail: tdp.join('・').slice(0, 200) });
        return false;
      }
    }

    // ★ご本人が毎回直している数字（2026-11-23 acc38：AIの「大分市で10年以上」をご本人が4回「12年以上」へ直していた）。
    //   指示に書いても戻ることがあるので、本文に当てる。当てた結果が登録に無い数字になるなら当てない（数字の検査は緩めない）。
    if (ownerNumberFixList.length > 0) {
      try {
        const { applyNumberFixes } = await import('../shared/editLessons');
        const { findFabricatedNumbers, registeredFactsOf } = await import('../shared/fabricatedNumberGuard');
        const fixed = applyNumberFixes(naturalMain, ownerNumberFixList);
        if (fixed !== naturalMain) {
          const facts = registeredFactsOf(project);
          if (findFabricatedNumbers(fixed, facts).length <= findFabricatedNumbers(naturalMain, facts).length) {
            console.log(`[AutoPost] ownerNumberFix: ご本人が毎回直している数字を当てた ${ownerNumberFixList.map((f) => `${f.from}→${f.to}`).join('・')} userId=${userId} account=${threadsAccountId}`);
            naturalMain = fixed;
          }
        }
      } catch (e) { console.warn(`[AutoPost] ownerNumberFix skipped: ${(e as Error)?.message}`); }
    }

    // ★「小田郡矢掛」のように郡を付けて町を落とした地名を登録どおりに直す（2026-11-24 acc40：ご本人が2回直していた）
    try {
      const { fixDistrictTownName } = await import('../shared/localTalk');
      const fixedName = fixDistrictTownName(naturalMain, project.area);
      if (fixedName !== naturalMain) {
        console.log(`[AutoPost] districtTownName: 郡の中の町名を登録どおりに直した userId=${userId} account=${threadsAccountId}`);
        naturalMain = fixedName;
      }
    } catch (e) { console.warn(`[AutoPost] districtTownName skipped: ${(e as Error)?.message}`); }

    // ★書き出しの「〜に悩んでいます。」（お店が自分の悩みを打ち明けているように読める）を「〜に悩んでいる方へ。」に直す
    //   （2026-11-25・11-26 夜間整備：11/20〜11/26 に7本。原因は下の repairOneTicSentence の差し替え。問いかけには戻さない）。
    //   個人の発信（ご本人の日記）は、ご本人の本当の悩みのことがあるので当てない。地元の会話も当てない
    if (!personal && !localTalkTurn) {
      try {
        const { worryToReaderCallout } = await import('../shared/jpQualityGuard');
        const fixedWorry = worryToReaderCallout(naturalMain);
        if (fixedWorry !== naturalMain) {
          console.log(`[AutoPost] innerVoiceOpener: 書き出しの「〜います。」を「〜いる方へ。」に直した userId=${userId} account=${threadsAccountId}`);
          naturalMain = fixedWorry;
        }
      } catch (e) { console.warn(`[AutoPost] innerVoiceOpener skipped: ${(e as Error)?.message}`); }
    }

    // ★登録情報に無い数字（割合・順位・人数など）が入っていたら公開しない。
    //   2026-09-08 比嘉先生の当日補充で「3人に1人が知らないこと」が出た。実績は
    //   「開業11年・業界歴20年・のべ20万人以上」だけで、根拠の無い数字だった。
    //   「書いていない数字をAIが作らない」はお客様へのお約束なので、機械的に止める。
    try {
      const { findFabricatedNumbers, registeredFactsOf, fabricatedNumberRetryHint } = await import('../shared/fabricatedNumberGuard');
      // ★BEST3 の型（shared/treeDesign.ts）では、順位の表記（行の先頭の「第3位」「第2位」「第1位」と題名の「BEST3」）だけを数字の検査から外す。
      //   それ以外の数字（人数・割合・回数など）は今までどおり止める（11/21 試し書き：「3位・2位・1位」で2回とも落ちた）
      const numberCheckText = rankingTurn ? (await import('../shared/treeDesign')).maskRankLabels(naturalMain) : naturalMain;
      const fab = findFabricatedNumbers(numberCheckText, registeredFactsOf(project));
      if (fab.length > 0) {
        console.warn(`[AutoPost] fabricatedNumberGuard: 登録に無い数字 ${fab.map((x) => x.text).join('・')} のため公開しない userId=${userId} projectId=${project.id}`);
        // ★2026-09-15：健康ガードと同じく、止めた理由を次の作り直しへ渡す。
        noteReject('fabricatedNumberGuard', userId, threadsAccountId, postingTimeIndex,
          fabricatedNumberRetryHint(fab), { detail: fab.map((x) => x.text).join('・'), gaveUp: lastAttempt });
        return false;
      }
    } catch { /* ガード失敗時はそのまま */ }

    // ★切り口が守られたか（shared/angleGuard.ts）。2026-09-18 三上様
    //   「いろいろなパターンを試せるのが売りなのに、最近の投稿は無難なものばかり」。
    //   切り口の選択は分散している（週12〜19種類）のに、出来上がりは同じ型に潰れていた
    //   （三上様のアカウントの直近6本が、切り口が違っても全部「悩み一言→店名→国家資格者が整えます」）。
    //   ラベルだけ付いて中身が伴っていなかったので、その切り口なら必ず入る印が無ければ作り直す。
    //   最後の作り直しでは枠を捨てず公開する（既存方針）。ガードは事実を増やさない・緩めない。
    // ★学習の試しの「地元の会話」は切り口なしで作るので、同じ検査を試しのキーで当てる（2026-10-18）
    const angleForCheck: { id: string; label: string } | null = angle
      ?? (trialKey === LOCAL_TALK_ANGLE_ID ? { id: LOCAL_TALK_ANGLE_ID, label: '地元の会話' } : null);
    // ★地元の会話：名前を伏せた言い方（2026-11-22 夜間整備・shared/localTalk.ts）。
    //   質問のあとに付けた「私はあの川沿いの道が好きです。」は、その一文だけ落とす（作り直さない）。
    //   「あの、雪が降る前にやるアレ、もう済ませましたか？」のように文の中心が伏せてあるものは作り直す。
    //   最後の作り直しではそのまま公開する（枠は減らさない）。
    if (angleForCheck?.id === LOCAL_TALK_ANGLE_ID) {
      try {
        const { stripVagueSelfAnswer, findVagueName, vagueNameRetryHint } = await import('../shared/localTalk');
        const stripped = stripVagueSelfAnswer(naturalMain);
        if (stripped !== naturalMain) {
          console.log(`[AutoPost] localTalk: 名前を伏せた自分の答えの一文を落とした userId=${userId}`);
          naturalMain = stripped;
        }
        // ★土地と関係のない話に付け足した地名を外す（2026-12-03 三上様「玉島店が不自然すぎます」・shared/localTalk.ts stripTackedOnPlace）。
        //   話題を「暮らしの小さな場面」に限っている回（自社の学習用アカウント・usedLocalOpeners.frequent あり）だけ。
        //   外せない形で残っていれば作り直す。最後の作り直しではそのまま進める。
        // ★自社の店（relevantOnly・12/4）：町の話（場所・名物・方言）は地名が主役なので外さない。
        //   体の話に地名が付いたときだけ、12/3 の決まりどおり外す／作り直す（最後の1回でも通さない）
        const ltRelevantOnly = !!localTalkPlanFor(threadsAccountId)?.relevantOnly;
        if (ltRelevantOnly ? (await import('../shared/localTalk')).bodyTalk(naturalMain) : !!usedLocalOpeners?.frequent?.length) {
          const { stripTackedOnPlace, remainingPlace, tackedOnPlaceRetryHint } = await import('../shared/localTalk');
          const ltPlaces = localTalkPlaces(project.area, approvedLocalTerms(project));
          const noPlace = stripTackedOnPlace(naturalMain, ltPlaces);
          if (noPlace !== naturalMain) {
            console.log(`[AutoPost] localTalk: 付け足しの地名を外した userId=${userId}`);
            naturalMain = noPlace;
          }
          const left = remainingPlace(naturalMain, ltPlaces);
          if (left && (!lastAttempt || ltRelevantOnly)) {
            console.warn(`[AutoPost] tackedOnPlace: 土地と関係のない話に地名「${left}」→ 作り直し userId=${userId} projectId=${project.id}`);
            noteReject('tackedOnPlace', userId, threadsAccountId, postingTimeIndex, tackedOnPlaceRetryHint(left), { detail: `付け足しの地名：${left}` });
            return false;
          }
        }
        // ★1文目が「（地名）も冷え込んできましたね」の形なら作り直す（全アカウント・2026-12-03・shared/localTalk.ts findPlaceGreetingOpener）。
        //   最後の作り直しではそのまま進める（枠は減らさない）。
        {
          const { findPlaceGreetingOpener, placeGreetingRetryHint } = await import('../shared/localTalk');
          const greet = findPlaceGreetingOpener(naturalMain, localTalkPlaces(project.area, approvedLocalTerms(project)));
          if (greet && guardShadow('placeGreeting')) {
            if (!isDryRun()) void db.recordPostReject({ userId, threadsAccountId, guard: 'placeGreetingShadow', detail: greet.slice(0, 60) }).catch(() => undefined);
          } else if (greet && !lastAttempt) {
            console.warn(`[AutoPost] placeGreeting: 地名＋季節のあいさつ「${greet}」→ 作り直し userId=${userId} projectId=${project.id}`);
            noteReject('placeGreeting', userId, threadsAccountId, postingTimeIndex, placeGreetingRetryHint(greet), { detail: greet.slice(0, 60) });
            return false;
          }
        }
        // ★問いかけの文に「？」を付け、答えにくい質問は作り直す（2026-12-23 三上様・shared/localTalk.ts）。最後の作り直しではそのまま進める。
        {
          const { addQuestionMarks, findHardQuestion, hardQuestionRetryHint } = await import('../shared/localTalk');
          naturalMain = addQuestionMarks(naturalMain);
          const hard = findHardQuestion(naturalMain);
          if (hard && !lastAttempt) {
            console.warn(`[AutoPost] hardQuestion: 答えにくい問いかけ → 作り直し userId=${userId} projectId=${project.id}`);
            noteReject('hardQuestion', userId, threadsAccountId, postingTimeIndex, hardQuestionRetryHint(hard), { detail: `答えにくい問いかけ：${hard}` });
            return false;
          }
        }
        const vague = findVagueName(naturalMain);
        if (vague && !lastAttempt) {
          console.warn(`[AutoPost] vagueName: 名前を伏せた言い方「${vague}」→ 作り直し userId=${userId} projectId=${project.id}`);
          noteReject('vagueName', userId, threadsAccountId, postingTimeIndex,
            vagueNameRetryHint(vague), { detail: `名前を伏せた言い方：${vague}` });
          return false;
        } else if (vague) {
          console.log(`[AutoPost] vagueName: 「${vague}」だが最後の作り直しのため公開へ userId=${userId}`);
        }
      } catch (e) { console.warn(`[AutoPost] vagueName skipped: ${(e as Error)?.message}`); }
    }
    if (angleForCheck) {
      const angle = angleForCheck;
      try {
        const { checkAngle, angleRetryHint } = await import('../shared/angleGuard');
        const ac = checkAngle(angle.id, naturalMain);
        if (!ac.ok) {
          // ★効果・結果の言い切り（逆効果・意味ない・体は変わる 等）は、最後の作り直しでも公開しない。
          //   型が崩れた程度なら枠を守って公開するが、健康系で誤情報と判定される表現は
          //   枠が空く方がまし（2026-09-24 試験用の切り口の見本で出たため）。
          const riskyClaim = /効果・結果の言い切り/.test(ac.reason ?? '');
          if (lastAttempt && !riskyClaim) {
            console.log(`[AutoPost] angleGuard: ${ac.reason} だが最後の作り直しのため公開へ userId=${userId}`);
          } else if (lastAttempt && riskyClaim) {
            console.warn(`[AutoPost] angleGuard: ${ac.reason} → 最後の作り直しでも公開しない（枠は空ける） userId=${userId}`);
            noteReject('angleGuard', userId, threadsAccountId, postingTimeIndex,
              angleRetryHint(ac, angle.label), { detail: `${angle.label}：${ac.reason}` });
            return false;
          } else {
            console.warn(`[AutoPost] angleGuard: ${ac.reason} → 作り直し userId=${userId} projectId=${project.id}`);
            noteReject('angleGuard', userId, threadsAccountId, postingTimeIndex,
              angleRetryHint(ac, angle.label), { detail: `${angle.label}：${ac.reason}` });
            return false;
          }
        }
      } catch (e) { console.warn(`[AutoPost] angleGuard skipped: ${(e as Error)?.message}`); }
    }

    /**
     * 1文だけの言い換えで、直す前に無かった健康の断定が入っていないか（2026-12-26 夜間整備 acc38 #9665）。
     *   健康の断定の検査（上）を通ったあとに「同じ言い回し」の1文を言い換え、「不調を改善へと導いてきました」に変わったまま公開されていた。
     *   言い換えは検査のあとに掛かるので、言い換えた文もここで見る。だめなら言い換えを使わない（今までどおりの扱いに戻る）。
     */
    const repairKeepsHealthOk = async (before: string, after: string): Promise<boolean> => {
      try {
        const hcg = await import('../shared/healthClaimGuard');
        if (!hcg.isHealthBusiness(project.businessType, project.storeName || project.title)) return true;
        const had = hcg.checkHealthClaims(before, { allowPrice: false }).hits;
        const added = hcg.checkHealthClaims(after, { allowPrice: false }).hits.filter((h) => !had.includes(h));
        if (added.length > 0) console.warn(`[AutoPost] 言い換えた文に${added.join('・')}が入ったため使わない userId=${userId} account=${threadsAccountId}`);
        return added.length === 0;
      } catch { return false; }
    };

    /** 言い切りの文末だけを「です・ます」に直す（直せなければ元のまま・shared/politeEnding.ts） */
    const repairPlainEndings = async (text: string): Promise<string> => {
      try {
        const pe = await import('../shared/politeEnding');
        const plain = pe.findPlainEndings(text, { skipFirstLine: true });
        if (plain.length === 0) return text;
        const res = await invokeLLM({ purpose: 'post_plain_ending_repair', temperature: 0.1, messages: [{ role: 'user', content: pe.plainEndingRepairPrompt(plain) }] } as any);
        const fixed = pe.applyPlainEndingRepair(text, plain, (res.choices[0]?.message?.content ?? '').toString());
        if (!fixed || introducesTic(text, fixed) || !(await repairKeepsHealthOk(text, fixed))) return text;
        console.log(`[AutoPost] 言い切りの文末${plain.length}文 → 文末だけ直した（作り直さない） userId=${userId} account=${threadsAccountId}`);
        if (!isDryRun()) void db.recordPostReject({ userId, threadsAccountId, guard: 'plainEndingRepaired', detail: `言い切りの文末：${plain.length}文` }).catch(() => undefined);
        return fixed;
      } catch (e) { console.warn(`[AutoPost] 文末の直しをとばしました: ${(e as Error)?.message}`); return text; }
    };
    const politeTarget = async (): Promise<boolean> => {
      const { isPoliteVoice } = await import('../shared/voiceGuard');
      const { samplesArePlain } = await import('../shared/politeEnding');
      return isPoliteVoice(brandVoice) && !samplesArePlain((project as any).styleSamples || null);
    };

    // ★文末のととのえ（2026-12-24 三上様「投稿している文章の日本語が不自然すぎる」・shared/politeEnding.ts）。
    //   「？」と句点は機械で補う。です・ます調のお店で、2行目以降に言い切り（〜する。〜を行う。）が混ざるものは作り直す。
    //   お手本や口調が言い切りの方は対象にしない。最後の作り直しでは止めない（枠を捨てない）。
    try {
      const { finishPunctuation, findPlainEndings, samplesArePlain, plainEndingRetryHint } = await import('../shared/politeEnding');
      const { isPoliteVoice } = await import('../shared/voiceGuard');
      naturalMain = finishPunctuation(naturalMain);
      if (isPoliteVoice(brandVoice) && !samplesArePlain((project as any).styleSamples || null)) {
        // ★先に、その文の文末だけを直す（2026-12-25）。作り直しは回数を使い切ると最後の1回で素通りするため、残っていた。
        if (!opts.feature) naturalMain = await repairPlainEndings(naturalMain);
        const plain = findPlainEndings(naturalMain, { skipFirstLine: true });
        if (plain.length > 0 && !lastAttempt) {
          console.warn(`[AutoPost] plainEnding: 言い切りの文末が${plain.length}文 → 作り直し userId=${userId} projectId=${project.id}`);
          noteReject('plainEnding', userId, threadsAccountId, postingTimeIndex, plainEndingRetryHint(plain), { detail: `言い切りの文末：${plain.length}文` });
          return false;
        }
      }
    } catch (e) { console.warn(`[AutoPost] plainEnding skipped: ${(e as Error)?.message}`); }

    // ★直近の投稿の使い回し（shared/jpQualityGuard.ts の findRepeatedPhrase）。
    //   2026-09-09 香取様が5本続けて「✕ 違う」を付けられた5本すべてに
    //   「痛い場所だけ揉んでも」が入っていた。切り口は毎回違うのに決め台詞が同じ。
    //   ただしこれは程度の問題なので、最後の作り直しでは止めない（枠を捨てない）。
    if (recentPosts.length > 0) {
      // ★店名・地名・実績の数字は毎回入ってよい言葉なので、比較の前に外す（2026-09-11）。
      //   みらい整体院様で「金沢市のみらい整体院接骨院」が使い回し扱いになり、5枠すべて落ちた。
      let idWords: string[] = [];
      try { const { identityTokens } = await import('../shared/identityGuard'); idWords = identityTokens(project).filter((w) => Array.from(w).length >= 2); } catch { idWords = []; }
      // ★ご本人が手直しで書き足した言葉も外す（2026-10-08：教えた言い回しが使い回し扱いで作り直しになっていた）
      // ★ご本人が直した後の文に2本以上入っている言い回し（決まった挨拶・署名）も外す（2026-10-14 acc26「ハイサイ♪はいさい整骨院の比嘉です」）
      // ★店名が改行・絵文字入りで登録されていると（「（肩書き）\n（店名）💫@（地域）」）、1つの長い言葉になって外れず、
      //   店名そのものが「同じ言い回し」として落ちていた（12/3 実測 acc42：7日で8回）。行・空白ごとにも分けて外す。
      const storeNameParts = String((project as any).storeName || '').split(/[\n\r\s　、,／/|｜]+/).map((w) => w.trim()).filter((w) => Array.from(w).length >= 3);
      const dupOpts = {
        stripWords: [...idWords, ...storeNameParts, ...ownerAdded, ...(looksLikeRecruiting(project) && recruitingLocalFor(userId) ? RECRUIT_CALL_STRIP_WORDS : [])],
        ownerPairs: ownerEditPairs,
      };
      let dup = findRepeatedPhraseExcept(naturalMain, recentPosts, dupOpts);
      // ★同じ言い回しが1文にあるだけなら、作り直さずにその1文だけ言い換える（shared/dupPhraseRepair.ts・2026-12-03 三上様「残っている課題も全部直して」）。
      //   お客様の直近7日で「同じ言い回し」の作り直しが205回、うち82回が3回目でも落ちて保証パスに回っていた（締めの1文が多い）。
      //   言い換えたあとも重なっていれば今までどおり作り直す（検査は緩めない）。アンケート・クイズは行の形が崩れるので触らない。
      if (dup && !opts.feature) {
        try {
          const { findDupSentence, dupRepairPrompt, applyDupRepair } = await import('../shared/dupPhraseRepair');
          const bad = findDupSentence(naturalMain, dup);
          if (bad) {
            const res = await invokeLLM({ purpose: 'post_dup_repair', messages: [{ role: 'user', content: dupRepairPrompt(bad, dup, naturalMain) }] });
            const fixed = applyDupRepair(naturalMain, bad, (res.choices[0]?.message?.content ?? '').toString());
            if (fixed && !findRepeatedPhraseExcept(fixed, recentPosts, dupOpts) && !findBannedTic(fixed) && !introducesTic(naturalMain, fixed) && (await repairKeepsHealthOk(naturalMain, fixed))) {
              console.log(`[AutoPost] 同じ言い回し「${dup}」→ その1文だけ言い換えた（作り直さない） userId=${userId} account=${threadsAccountId}`);
              if (!isDryRun()) void db.recordPostReject({ userId, threadsAccountId, guard: 'duplicatePhraseRepaired', detail: dup.slice(0, 80) }).catch(() => undefined);
              naturalMain = fixed;
              dup = null;
            }
          }
        } catch (e) { console.warn(`[AutoPost] 同じ言い回しの言い換えをとばしました: ${(e as Error)?.message}`); }
      }
      // ★書き直した回数を残す（2026-09-18）。お客様に追記をお願いするとき、
      //   「なぜ必要か」を数えた事実で示すために使う（shared/materialDepth.ts）。
      if (dup && !isDryRun()) { try { await db.bumpDupReject(threadsAccountId); } catch { /* 記録できなくても続ける */ } }
      // ★保証パスでは「同じ言い回し」で落とさない（落とすと契約本数を割る）。
      //   代わりに materialGuarantee の印を付け、必ず承認カードにしてお客様が見送れるようにする。
      // ★ただし本文のほとんどが直近の1本と同じ文なら、保証パスでも出さずに書き直す（2026-11-14 acc42 #6957・#6958：
      //   短い「地元の会話」が1行目だけ違う同じ文で2本、同じ日の承認カードになった。shared/jpQualityGuard.ts repeatCoversBody）。
      //   3回とも書けなければ翌朝の生成で補填する（「ほぼ一字一句同じ」の扱いと同じ・枠は消さない）。
      const sameBody = dup && guarantee ? repeatCoversBody(naturalMain, recentPosts) : null;
      if (sameBody) {
        console.warn(`[AutoPost] 保証パス：本文のほとんどが直近の投稿と同じ文「${sameBody}」→ 出さずに書き直し userId=${userId} account=${threadsAccountId}`);
        noteReject('duplicatePhrase', userId, threadsAccountId, postingTimeIndex,
          (await import('../shared/dupRetryHint')).dupRetryHint(lastRejectReason.get(rejectKey(userId, threadsAccountId, postingTimeIndex)), sameBody)
            + '\n- 直近の投稿と同じ問いかけ・同じ話題にしない。季節・食べ物・天気の話を続けず、まったく別の話題で書く。',
          { detail: sameBody, gaveUp: false /* 保証パスは次の回で書き直す。枠が消えたかは「保証パスでも書けず」のログで見る */ });
        return false;
      }
      if (dup && guarantee) {
        console.warn(`[AutoPost] 保証パス：同じ言い回し「${dup}」が残るが、契約本数を守るためお届けする（承認カードにする） userId=${userId} projectId=${project.id}`);
      }
      // ★最後の作り直しでは、長い一致（14文字以上＝文ごと同じ）だけ落とし、短い決め台詞の重なりは記録して通す。
      //   落とした枠は翌朝の自動補填で足される。
      if (dup && !guarantee && (!lastAttempt || Array.from(dup).length >= 14)) {
        console.warn(`[AutoPost] 直近の投稿と同じ言い回し「${dup}」→ ${lastAttempt ? '最後の作り直しでも見送り（明日の生成で補填）' : '作り直し'} userId=${userId} projectId=${project.id}`);
        // ★前の回で落ちた言い回しも残して渡す（10/9 acc10：3回目に1回目の言い回しへ戻って枠が欠けた・shared/dupRetryHint.ts）
        noteReject('duplicatePhrase', userId, threadsAccountId, postingTimeIndex,
          (await import('../shared/dupRetryHint')).dupRetryHint(lastRejectReason.get(rejectKey(userId, threadsAccountId, postingTimeIndex)), dup),
          { detail: dup, gaveUp: lastAttempt });
        return false;
      }
      if (dup) console.log(`[AutoPost] 使い回し「${dup}」が残るが短いため、最後の作り直しは公開へ userId=${userId}`);
    }

    // ★少し前の投稿と「ほぼ同じ文」（shared/oldPostCopy.ts・2026-10-16 acc22 #3727 が 10/11 #3109 と似ている度0.88で見送られた）。
    //   上の言い回しの点検は直近10本しか見ないため、手直しのお手本をそのまま写した文が数日後に通っていた。
    //   他店の当たり型・Threadsの機能の投稿は形を借りるものなので対象外。保証パスでは止めない（承認カードになる）。
    if (!opts.hitPatternId && !opts.feature) {
      const { findOldPostCopy, oldPostCopyHint, OLD_POST_COPY } = await import('../shared/oldPostCopy');
      const older = await db.getOlderPostContents(threadsAccountId, OLD_POST_COPY.days).catch(() => []);
      const copy = findOldPostCopy(naturalMain, older);
      // ★保証パスでも、ほぼ一字一句同じ（0.85以上）は出さない（2026-10-20 三上様「一字一句同じものは出さないようにする」）。
      //   acc25 #4095（10/19）が前日の #3979 と本文が同じまま承認カードになり、ご本人が承認して公開された。
      //   落ちた理由を渡して保証パスの次の回で書き直し、3回とも書けなければ翌朝の生成で補填する（枠は消さない）。
      if (copy && guarantee && copy.score >= OLD_POST_COPY.dropOnLastAttempt) {
        console.warn(`[AutoPost] 保証パス：過去の投稿とほぼ一字一句同じ（似ている度${copy.score.toFixed(2)}）→ 出さずに書き直し userId=${userId} account=${threadsAccountId}`);
        noteReject('oldPostCopy', userId, threadsAccountId, postingTimeIndex, oldPostCopyHint(copy),
          { detail: `${copy.score.toFixed(2)} 保証 ${copy.content.replace(/\s+/g, '').slice(0, 36)}` });
        return false;
      } else if (copy && guarantee) {
        console.warn(`[AutoPost] 保証パス：過去の投稿とほぼ同じ（似ている度${copy.score.toFixed(2)}）が、契約本数を守るためお届けする（承認カードにする） userId=${userId}`);
      } else if (copy && (!lastAttempt || copy.score >= OLD_POST_COPY.dropOnLastAttempt)) {
        console.warn(`[AutoPost] 過去の投稿とほぼ同じ（似ている度${copy.score.toFixed(2)}）→ ${lastAttempt ? '最後の作り直しでも見送り（明日の生成で補填）' : '作り直し'} userId=${userId} account=${threadsAccountId}`);
        noteReject('oldPostCopy', userId, threadsAccountId, postingTimeIndex, oldPostCopyHint(copy),
          { detail: `${copy.score.toFixed(2)} ${copy.content.replace(/\s+/g, '').slice(0, 40)}`, gaveUp: lastAttempt });
        return false;
      } else if (copy) {
        console.log(`[AutoPost] 過去の投稿と似ている（似ている度${copy.score.toFixed(2)}）が、最後の作り直しのため公開へ userId=${userId}`);
      }
    }
    if (recentPosts.length > 0) {

      // ★書き出しが毎回同じ実績の数字（「11年」など）で始まると、言い回しが違っても同じ投稿に見える。
      //   2026-09-13 香取様の直近5本は findRepeatedPhrase では1件も拾えないのに、3本が「11年」で始まっていた。
      //   実績の数字は identityTokens で strip されるので、ここでは strip 前の本文を見る。
      //   枠を捨てないため、最後の作り直しでは止めない（作り直しのヒントとしてだけ使う）。
      if (!lastAttempt && !guarantee) {
        const num = findRepeatedHookNumber(naturalMain, recentPosts);
        if (num) {
          console.warn(`[AutoPost] 書き出しが直近の投稿と同じ実績の数字「${num}」→ 作り直し userId=${userId} projectId=${project.id}`);
          noteReject('duplicateHookNumber', userId, threadsAccountId, postingTimeIndex,
            `- 書き出しを直近の投稿と同じ「${num}」で始めている。実績の数字から入らず、別の入り方（お客さんの場面・季節・よくある質問など）にする。`,
            { detail: num });
          return false;
        }
      }
    }

    // ★お客様の口で書いた体験談（なりすましの口コミ）は出さない（2026-10-22 acc37 #4413・shared/customerVoiceGuard.ts）。
    //   作り直しで直らなければ公開しない（文を外して出すと、残りもお客様の口のままになるため）。
    {
      const { checkCustomerVoice, customerVoiceRetryHint } = await import('../shared/customerVoiceGuard');
      const cv = checkCustomerVoice(naturalMain);
      if (!cv.ok) {
        console.warn(`[AutoPost] customerVoiceGuard: お客様の口の体験談（${cv.hits.join('・')}）→ ${lastAttempt ? '公開しない' : '作り直し'} userId=${userId} account=${threadsAccountId}`);
        noteReject('customerVoiceGuard', userId, threadsAccountId, postingTimeIndex,
          customerVoiceRetryHint(cv.hits), { detail: cv.hits.join('・'), ...(lastAttempt ? { gaveUp: true } : {}) });
        return false;
      }
    }

    // ★ここから下はAIを呼ぶ検査。AIを使わない検査を先にすべて済ませてから呼ぶ（2026-11-11・原価）。
    //   以前は自然さの採点が切り口・同じ言い回し・少し前の投稿の写しの検査より前にあり、
    //   どうせ落ちる文にも採点の呼び出しを使っていた（14日で約750回）。くり返しの検査も作り話チェックの後ろにあった（同323回）。
    //   検査の中身は変えていない。順番だけ。
    // ★書き出し・同じ文・1行目の地名の繰り返し（shared/repetitionGuard.ts・2026-10-05 三上様「同じ投稿ばかり」）。
    //   既存の重複検査は店名・地名・実績の数字を外して比べるため、それらを含む文が丸ごと繰り返されても通っていた。
    //   ここでは外さずに比べる。枠を空けないよう、最後の作り直しと保証パスでは止めない。
    // ★同じ日の投稿と最初の1文が同じ（2026-12-30 acc45 #9951・#9953）：途中の回は作り直し、最後の回・保証パスはその1文だけを外して出す（枠は消さない）。
    try {
      const rg = await import('../shared/repetitionGuard');
      const { start, end } = bizId.jstDayRange(fixedScheduledAt ?? getNextPostingTime(postingTimeIndex, bestHours));
      const today = (await db.getAccountPostsBetween(threadsAccountId, start, end)).map((r) => r.content);
      const dupOpen = rg.sameDayOpening(naturalMain, today, await ownerRepetitionKeys());
      if (dupOpen && !lastAttempt && !guarantee) {
        console.warn(`[AutoPost] sameDayOpening: 今日の投稿と同じ1文目「${dupOpen.slice(0, 24)}」→ 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('repetition', userId, threadsAccountId, postingTimeIndex,
          `- 最初の文「${dupOpen.slice(0, 40)}」は、今日のほかの投稿と同じ。この文は使わず、別の入り方にする。`, { detail: `同じ日 ${dupOpen.slice(0, 32)}` });
        return false;
      }
      if (dupOpen) {
        const cut = rg.dropFirstSentence(naturalMain);
        console.warn(`[AutoPost] sameDayOpening: 今日の投稿と同じ1文目「${dupOpen.slice(0, 24)}」→ ${cut ? '外して出す' : '外すと短い・つながらないためそのまま出す'} userId=${userId} account=${threadsAccountId}`);
        if (cut) naturalMain = cut;
      }
    } catch (e) { console.warn(`[AutoPost] sameDayOpening をとばしました: ${(e as Error)?.message}`); }
    if (!lastAttempt && !guarantee && recentPosts.length > 0) {
      const rg = await import('../shared/repetitionGuard');
      const { identityTokens } = await import('../shared/identityGuard');
      const tokens = identityTokens(project);
      const owner = await ownerRepetitionKeys();
      const op = rg.repeatedOpening(naturalMain, recentPosts, { owner });
      const rs = Array.from(new Set([...rg.repeatedSentences(naturalMain, recentPosts, { owner }), ...rg.sentencesUsedTwiceIn14Days(naturalMain, await older14Posts(), owner)]));
      const idFirst = opts.learningTrial?.key !== 'hook_local' && rg.identityOpeningStreak(recentPosts, tokens) && rg.identityInFirstLine(naturalMain, tokens); // ★学習の試し「1行目に地域名」はR4の対象外
      const callout = rg.calloutOpeningStreak(recentPosts, owner) && rg.calloutInFirstLine(naturalMain); // ★R5：呼びかけ「〜へ。」の書き出しが続いている
      if (op || rs.length > 0 || idFirst || callout) {
        const why = [
          callout ? '- 直近の投稿が続けて「〜へ。」の呼びかけで始まっている。1行目を呼びかけにしない（場面・出来事・気づき・問いかけなど別の入り方にする）。' : '',
          op ? `- 書き出し「${op}」が直近の投稿と同じ。別の入り方（場面・問いかけ・季節・よくある質問など）にする。` : '',
          rs.length > 0 ? `- 「${rs.map((x) => x.slice(0, 24)).join('」「')}」は直近で何度も使った文。使わない。` : '',
          idFirst ? '- 直近の投稿が続けて地名・店名から始まっている。1行目に地名・店名を入れない（2行目以降に1回だけ）。' : '',
        ].filter(Boolean).join('\n');
        console.warn(`[AutoPost] repetition: ${[op && '書き出し', rs.length && '同じ文', idFirst && '1行目の地名', callout && '呼びかけの書き出し'].filter(Boolean).join('・')} → 作り直し userId=${userId} account=${threadsAccountId}`);
        noteReject('repetition', userId, threadsAccountId, postingTimeIndex, why, { detail: (op || rs[0] || (idFirst ? '1行目の地名' : '呼びかけの書き出し')).slice(0, 40) });
        return false;
      }
    } else if (recentPosts.length > 0) {
      // ★R3（shared/repetitionRules.ts）：最後の作り直し・保証パスでも、繰り返している文はその文を外して出す。
      //   外すと40字未満になる・店名地名が消えるときは外さずに出す（枠を空けない）。
      try {
        const rg = await import('../shared/repetitionGuard');
        const owner = await ownerRepetitionKeys();
        const rs = Array.from(new Set([...rg.repeatedSentences(naturalMain, recentPosts, { owner }), ...rg.sentencesUsedTwiceIn14Days(naturalMain, await older14Posts(), owner)]));
        if (rs.length > 0) {
          const cut = rg.removeRepeatedSentences(naturalMain, rs);
          const { checkIdentity } = await import('../shared/identityGuard');
          if (cut && checkIdentity(cut, project).ok) {
            console.warn(`[AutoPost] repetition: 最後の作り直しのため、繰り返している文を外して出す（${rs.map((x) => x.slice(0, 16)).join('／')}） userId=${userId} account=${threadsAccountId}`);
            naturalMain = cut;
          } else {
            console.warn(`[AutoPost] repetition: 繰り返している文が残るが、外すと短すぎる／店名地名が消えるため出す userId=${userId} account=${threadsAccountId}`);
          }
        }
      } catch (e) { console.warn(`[AutoPost] repetition の後処理をとばしました: ${(e as Error)?.message}`); }
    }

    // ★R7 同じ話の繰り返し（server/samePointReview.ts・2026-12-02 三上様「同じような内容ばかりとのクレームが何回も上がっているので、そろそろ改善して」）。
    //   言い回しを変えた同じコツ・同じ質問・同じ案内・同じ型の問いかけは、上の文字の検査を通り抜けていた（比べる相手も直近10本だけだった）。
    //   直近14日（最大30本）と比べ、同じ話なら作り直す。最後の作り直しで落ちた枠は保証パスで書き直し、保証パスの最後の1回だけは出す（枠を消さない）。
    //   自然さの採点より前に置く（同じ話で落ちる案に採点の呼び出しを使わない）。判定できないとき（API障害）は止めない。
    // ★言葉の試し（shared/wordTrial.ts）は、同じ悩みを違う言い方で出すこと自体が目的なので、この検査だけ外す（1日1本・学習用の自社3アカウントのみ）。
    //   1文・書き出しの重なりの検査（repetitionGuard）はそのまま効く。
    if (recentPosts.length > 0 && !opts.learningTrial?.mustInclude) {
      try {
        const { reviewSamePoint, samePointRetryHint } = await import('./samePointReview');
        const sp = await reviewSamePoint(naturalMain, [...recentPosts, ...(await older14Posts())], {
          businessType: project.businessType, storeName: (project as any).storeName,
        });
        // ★枠を消さない（⛔自動チェックで枠が消えるのは論外）：保証パスの最後の1回（SAFE_LAST_HINT の「★最後の1本。」）だけは、
        //   同じ話でも承認カードとして出す（ログに残す）。保証パスは常に lastAttempt=true なので、回数は指示の印で見分ける。
        //   12/2 の実測（8アカウント85本）で、判定が「同じ」と言った中に別の話の誤りが1〜2割あったため、最後の1回で枠を落とさない。
        // ★ただし「同じような内容ばかり」の見送りが続いているお客様には、最後の1回でも同じ話は出さない（2026-12-21 岩根様 acc25：
        //   この1回で「講演会」が6日で6回出て、見送りが続いた。枠が空くのは翌朝の補填と素材の追記のお願いで埋める）。
        const finalGuarantee = guarantee && String(retryHint || '').includes('★最後の1本。') && !(await sceneState()).strict;
        // ★ただし「同じ日の投稿」と同じ話なら、1回だけ別の話で書き直す（shared/sameDayTopic.ts・2026-12-25 acc36：
        //   この1回を枠ごとに通り、ほぼ同じ文が同じ日に3本公開された）。書き直しの後は印を見て今までどおり通す＝枠は消えない
        const todayPosts = sp?.same && finalGuarantee && !String(retryHint || '').includes(SAME_DAY_ALLOWED_MARK)
          ? await (async () => {
            const { start, end } = bizId.jstDayRange(fixedScheduledAt ?? getNextPostingTime(postingTimeIndex, bestHours));
            return (await db.getAccountPostsBetween(threadsAccountId, start, end)).map((r) => r.content);
          })() : [];
        // ★上の判定が返す相手は1本だけで、今日の投稿とも同じなのに数日前の投稿を指すことがある（12/25 acc36 の相手は 12/22 の #9409）。
        //   そのため、今日の投稿だけを相手にもう一度見る
        const spToday = todayPosts.length > 0
          ? await reviewSamePoint(naturalMain, todayPosts, { businessType: project.businessType, storeName: (project as any).storeName }, 1) : null;
        if (spToday?.same) {
          console.warn(`[AutoPost] samePoint: 今日の投稿と同じ話「${spToday.point}」→ 別の話で書き直し userId=${userId} account=${threadsAccountId}`);
          noteReject(SAME_DAY_GUARD, userId, threadsAccountId, postingTimeIndex, sameDayRetryHint(spToday.point, todayPosts),
            { detail: `${spToday.point} ← ${String(spToday.matched || '').replace(/\s+/g, '').slice(0, 30)}` });
          return false;
        }
        if (sp?.same && finalGuarantee) {
          console.warn(`[AutoPost] samePoint: 保証パスの最後の回のため、同じ話「${sp.point}」でも出す（承認カード） userId=${userId} account=${threadsAccountId}`);
        } else if (sp?.same) {
          console.warn(`[AutoPost] samePoint: 最近の投稿と同じ話「${sp.point}」→ ${lastAttempt ? '出さない（保証パスで書き直し）' : '作り直し'} userId=${userId} account=${threadsAccountId}`);
          noteReject('samePoint', userId, threadsAccountId, postingTimeIndex, samePointRetryHint(sp),
            { detail: `${sp.point} ← ${String(sp.matched || '').replace(/\s+/g, '').slice(0, 30)}` });
          return false;
        }
      } catch (e) { console.warn(`[AutoPost] samePoint の判定をとばしました: ${(e as Error)?.message}`); }
    }

    // ★日本語として意味が通るか（server/coherenceReview.ts・2026-12-03 三上様「全体的に日本語が不自然すぎる」
    //   「二度と同じミスは、繰り返さないように全て確認して」）。指す先の無い「そう」「あの」・つながらない問いかけ・
    //   「（地名）の施術」・土地と関係のない話への地名の付け足しを1文ずつ見る。
    //   3回目（最後の作り直し）でも通さない＝呼び出し側が別の話題であと2回作り直す。
    //   ⛔枠は消さない：保証パスの最後の1回（「★最後の1本。」）だけは承認カードとして出し、記録に残す（毎朝の点検で読む）。
    //   判定できないとき（API障害）は止めない。
    //   ★保存の直前にももう一度見る：最後の作り直しでは、作り話・繰り返しの文を1文だけ外す処理がこのあとに入り、
    //   外したあとに「帰る前は、いまだにやってしまう。」のような宙に浮いた文が残っていた（12/3 試し生成で確認）。
    let coherenceCheckedText = '';
    let coherenceRepairedText: string | null = null;
    //   ★保存の直前でも直す（2026-12-17 夜間整備 acc27 #9064）：作り話チェックが最後の作り直しで1文を外したあと、
    //   「夜遅くや早朝の時間帯に。」という切れた文が先頭に残って公開された。採点の前の直しは外す前の本文に掛かるので届かない。
    //   保存の直前は repairTarget（CTA・改行まで済んだ保存する本文）を直し、extraOk（長さ・別地域の地名・書かない言葉）を通ったときだけ使う。
    const coherenceGate = async (text: string, where: string, repairTarget?: string, extraOk?: (fixed: string) => boolean): Promise<boolean> => {
      // 句読点・空白・絵文字の整えだけの違いは同じ文として、もう一度は見ない（AIの呼び出しを増やさない）
      const sameText = (x: string) => x.replace(/[\s　、。，．,.!！?？…・「」『』（）()\u2600-\u27BF\uFE0F\u200D]|[\uD83C-\uD83E][\uDC00-\uDFFF]/g, '');
      if (sameText(text) === sameText(coherenceCheckedText)) return true;
      try {
        const { reviewCoherence, coherenceRetryHint } = await import('./coherenceReview');
        const co = await reviewCoherence(text, { businessType: project.businessType });
        coherenceCheckedText = text;
        if (co && !co.ok) {
          if (guardShadow('coherence')) {
            console.log(`[AutoPost] coherence（見るだけ・${where}）: 「${co.line}」（${co.problem}） userId=${userId} account=${threadsAccountId}`);
            if (!isDryRun()) void db.recordPostReject({ userId, threadsAccountId, guard: 'coherenceShadow', detail: `${co.problem}：${co.line}`.slice(0, 200) }).catch(() => undefined);
            return true;
          }
          const finalGuaranteeTry = guarantee && String(retryHint || '').includes('★最後の1本。');
          // ★出す前に、その1文だけを単独で意味が通る形に直してみる（2026-12-16 夜間整備 acc37 #9004）。
          //   直した文が意味の関門・健康の断定の検査を通ったときだけ使う。通らなければ今までどおり出す（枠は消さない）。
          if (finalGuaranteeTry && (where === '採点の前' || repairTarget)) {
            const { repairIncoherentLine } = await import('./coherenceReview');
            const fixed = await repairIncoherentLine(repairTarget ?? text, co, { businessType: project.businessType });
            let healthOk = true;
            if (fixed && extraOk && !extraOk(fixed)) healthOk = false;
            if (fixed && introducesTic(repairTarget ?? text, fixed)) healthOk = false; // 同意を求める問いかけを持ち込まない（2026-12-31 #9776）
            if (fixed) {
              try {
                const hcg = await import('../shared/healthClaimGuard');
                if (hcg.isHealthBusiness(project.businessType, project.storeName || project.title)) healthOk = hcg.checkHealthClaims(fixed, { allowPrice: false }).ok;
              } catch { healthOk = false; }
            }
            if (fixed && healthOk) {
              console.warn(`[AutoPost] coherence（${where}）: 保証パスの最後の回で意味が通りにくい文「${co.line}」（${co.problem}）→ その1文だけ直して出す userId=${userId} account=${threadsAccountId}`);
              if (!isDryRun()) void db.recordPostReject({ userId, threadsAccountId, guard: 'coherenceRepaired', detail: `${co.problem}：${co.line}`.slice(0, 200) }).catch(() => undefined);
              coherenceRepairedText = fixed;
              coherenceCheckedText = repairTarget ? text : fixed;
              return true;
            }
          }
          if (finalGuaranteeTry) {
            console.warn(`[AutoPost] coherence（${where}）: 保証パスの最後の回のため、意味が通りにくい文「${co.line}」（${co.problem}）でも出す（承認カード） userId=${userId} account=${threadsAccountId}`);
            if (!isDryRun()) void db.recordPostReject({ userId, threadsAccountId, guard: 'coherenceShipped', detail: `${co.problem}：${co.line}`.slice(0, 200) }).catch(() => undefined);
            return true;
          }
          console.warn(`[AutoPost] coherence（${where}）: 意味が通らない文「${co.line}」（${co.problem}）→ 作り直し userId=${userId} account=${threadsAccountId}`);
          noteReject('coherence', userId, threadsAccountId, postingTimeIndex, coherenceRetryHint(co),
            { detail: `${co.problem}：${co.line}`.slice(0, 200), rejectedLines: [co.line] });
          return false;
        }
      } catch (e) { console.warn(`[AutoPost] coherence skipped: ${(e as Error)?.message}`); }
      return true;
    };
    if (!(await coherenceGate(naturalMain, '採点の前'))) return false;
    if (coherenceRepairedText) naturalMain = coherenceRepairedText;

    // ★自然さの採点（server/naturalnessReview.ts）。正規表現で取れない不自然さの最終関門。
    //   基準未満は公開せず作り直す。採点できないとき（API障害）は止めない。
    //   ただし保証パスは採点できないまま出さない（2026-09-29：保証パスの文は作り直しで落ちた後の1本なので、無検査で届けない）。
    try {
      const { reviewNaturalness, NATURALNESS_MIN_SCORE } = await import('./naturalnessReview');
      const rv = await reviewNaturalness(naturalMain, {
        brandVoice, businessType: project.businessType, storeName: (project as any).storeName,
        // ★手直しした文も「この方の理想の投稿」として渡す（途中の改行・【】・絵文字を減点しない・2026-10-08）
        styleSamples: [styleSamplesForToday || '', ...ownerAfterTexts].filter(Boolean).join('\n---\n') || null, identityHint: identityHint || null,
        localTalk: localTalkTurn,
      });
      // ★最後の作り直しでは3点を通す（2026-09-11）。9/11朝は35枠中19枠が失敗し、その3回目の理由の
      //   半分以上が「3/5」だった（例：「土浦で11年。／早期回復をサポートしています。」）。
      //   2点以下（明らかに不自然）は最後でも落として翌朝の自動補填に回す。
      const minScore = lastAttempt ? NATURALNESS_MIN_SCORE - 1 : NATURALNESS_MIN_SCORE;
      if (rv && rv.score < NATURALNESS_MIN_SCORE && rv.score >= minScore) {
        console.log(`[AutoPost] naturalnessReview: ${rv.score}/5 だが最後の作り直しのため公開へ（${rv.problems.join(' / ')}） userId=${userId}`);
      }
      if (rv && rv.score < minScore) {
        console.warn(`[AutoPost] naturalnessReview: ${rv.score}/5 ${rv.problems.join(' / ')} → 作り直し userId=${userId} projectId=${project.id}`);
        if (isDryRun()) console.log(`[DRY] 自然さの採点で落ちた文（試し生成のときだけ表示）:\n${naturalMain}`);
        noteReject('naturalnessReview', userId, threadsAccountId, postingTimeIndex,
          (await import('../shared/naturalnessRetryHint')).naturalnessRetryHint(rv.problems, identityHint),
          { detail: `${rv.score}/5 ${rv.problems.join(' / ')}`, gaveUp: lastAttempt, rejectedLines: rv.problems });
        return false;
      }
      if (rv) console.log(`[AutoPost] naturalnessReview: ${rv.score}/5 userId=${userId}`);
      if (!rv && guarantee) {
        console.warn(`[AutoPost] naturalnessReview: 採点できず、保証パスのため出さない（明日の生成で補填） userId=${userId} account=${threadsAccountId}`);
        noteReject('naturalnessReview', userId, threadsAccountId, postingTimeIndex, '',
          { detail: '採点できず（保証パス）', gaveUp: true });
        return false;
      }
    } catch (e) { console.warn(`[AutoPost] naturalnessReview skipped: ${(e as Error)?.message}`); }

    // ★作り話チェック（2026-10-03 三上様「作り話チェックも入れて」・shared/fabricationCheck.ts）。
    //   登録情報に無い出来事・気持ち・日付・数字・料金・経歴を、登録情報と突き合わせて探す。
    //   見つかったら作り直し。最後の作り直しでは該当の文を外し、外せなければ公開しない（作り話は出さない）。
    //   確認そのものが失敗したときは、既存の機械ガード（factGuard・数字ガード）だけで進める。
    {
      const { checkFabrication, factsText } = await import('./fabricationCheck');
      const { fabricationRetryHint, removeFabricatedSentences, fabricationSummary, dropNewStubSentences } = await import('../shared/fabricationCheck');
      const facts = factsText([
        ['本人が書いた文体のお手本', String((project as any).styleSamples || '').slice(0, 2500)],
        ['キャッチコピー', (project as any).catchphrase], ['案内先（リンク）', (project as any).links],
        ['お店の名前', project.storeName], ['業種', project.businessType], ['地域', project.area],
        ['地域の言葉', (project as any).localTerms], ['お客様像', (project as any).target],
        ['お悩み', (project as any).mainProblem], ['強み', project.strength], ['実績', project.proof],
        ['ほかとの違い', (project as any).usp], ['実際のお客様の話', (project as any).n1Customer],
        ['考え方', (project as any).belief], ['お客様の言葉', (project as any).customerWords],
        ['はじめの設定の答え', counselingResult],
        ['ネタ帳の話', ledgerItem?.content ?? null],
      ]);
      const found = await checkFabrication(naturalMain, facts);
      if (found && found.length > 0) {
        const summary = fabricationSummary(found);
        if (!lastAttempt) {
          console.warn(`[AutoPost] 作り話チェック：${summary} → 作り直し userId=${userId} projectId=${project.id}`);
          noteReject('fabricationCheck', userId, threadsAccountId, postingTimeIndex,
            fabricationRetryHint(found), { detail: summary });
          return false;
        }
        // ★アンケート・クイズは、文を外すと質問や答えの行が崩れるので、外さずに見送る（2026-10-04 点検）
        // ★外すだけだと「その方は…」のように前の文を指す言葉が宙に浮くので、まずAIに最小限の直しを頼む
        const cleaned = opts.feature ? null : (await (async () => {
          try {
            const { invokeLLM } = await import('./_core/llm');
            const res = await invokeLLM({
              purpose: 'post_fabrication_remove',
              temperature: 0.2,
              messages: [{ role: 'user', content:
                `次のSNS投稿から、下の「取り除く部分」だけを取り除き、残りの文が自然につながるよう最小限だけ直してください。\n` +
                `- 新しい事実・出来事・数字・気持ちを足さない。言い回しは変えすぎない。改行の入れ方はそのまま。\n- 本文だけを出力する。\n\n` +
                `【取り除く部分】\n${found.map((x) => `・${x.quote}`).join('\n')}\n\n【投稿】\n${naturalMain}` }],
            });
            // 数字だけを取り除いて「試せます。」が1行残ることがあるので、新しくできた中身の無い文は外す（2026-12-28 acc24 #9791）
            const t = dropNewStubSentences(naturalMain, String(res.choices[0]?.message?.content ?? '').trim());
            const len = (s: string) => Array.from(s.replace(/\s+/g, '')).length;
            if (!t || found.some((x) => t.replace(/\s+/g, '').includes(x.quote.replace(/\s+/g, ''))) || len(t) < 40 || len(t) > len(naturalMain) * 1.1) return null;
            return t;
          } catch { return null; }
        })()) ?? removeFabricatedSentences(naturalMain, found);
        // 直したあとも、お店を指す言葉（店名・地名など）が残っているか確かめる
        const idOk = cleaned ? await (async () => {
          try { const { checkIdentity } = await import('../shared/identityGuard'); return checkIdentity(cleaned, project).ok !== false; } catch { return true; }
        })() : false;
        if (!cleaned || !idOk) {
          console.warn(`[AutoPost] 作り話チェック：${summary} → 外すと文が成り立たないため公開しない userId=${userId} projectId=${project.id}`);
          noteReject('fabricationCheck', userId, threadsAccountId, postingTimeIndex,
            fabricationRetryHint(found), { detail: summary, gaveUp: true });
          return false;
        }
        // 外したあとの文をもう一度確かめる（残りに別の作り話が無いか）
        const again = await checkFabrication(cleaned, facts);
        if (again && again.length > 0) {
          console.warn(`[AutoPost] 作り話チェック：外したあとも ${fabricationSummary(again)} → 公開しない userId=${userId} projectId=${project.id}`);
          noteReject('fabricationCheck', userId, threadsAccountId, postingTimeIndex,
            fabricationRetryHint(again), { detail: fabricationSummary(again), gaveUp: true });
          return false;
        }
        console.warn(`[AutoPost] 作り話チェック：最後の作り直しのため該当の文を外して公開へ（${summary}） userId=${userId} projectId=${project.id}`);
        naturalMain = cleaned;
      } else if (found) {
        console.log(`[AutoPost] 作り話チェック：問題なし userId=${userId} account=${threadsAccountId}`);
      } else if (found === null) {
        console.warn(`[AutoPost] 作り話チェックができなかったため、機械ガードだけで進めます userId=${userId} projectId=${project.id}`);
      }
    }


    // 「。」の直後に絵文字が続く形（「〜しますね。✨」）は人間の投稿に無い機械の癖。
    // 誤爆しない決定的な整形なので、どちらの経路（リライト採用/差し戻し）にも適用する。
    let mainText = polishPunctuation(naturalMain);
    // ★自社アカウントは、地元の会話の回以外で絵文字を使わない（shared/accountStyle.ts の決まり。指示だけでは守られなかった・11/27 金光）
    if (threadsAccountId && !localTalkTurn && (await import('../shared/accountStyle')).strictAccount(threadsAccountId)) {
      mainText = mainText.replace(/[\uD83C-\uD83E][\uDC00-\uDFFF]|[\u2600-\u27BF]|\uFE0F|\u200D/g, '').replace(/[ \t]+$/gm, '');
    }
    // ★仕上げの文末（2026-12-25）。上の検査のあとで文が入れ替わったもの（重なりの言い換え・作り話の取り除き）と、
    //   絵文字を外したあとに句点・「？」が無くなる行（自社アカウント）を、出す直前にもう一度ととのえる。
    try {
      if (!opts.feature && (await politeTarget())) mainText = await repairPlainEndings(mainText);
      mainText = (await import('../shared/politeEnding')).finishPunctuation(mainText);
    } catch (e) { console.warn(`[AutoPost] 仕上げの文末をとばしました: ${(e as Error)?.message}`); }
    // CTAはLLM出力を使わず、**登録済みリンクから機械的に**決める（shared/autoPostCta.ts）。
    // 固定文にしていた頃、公式LINEを持たない店舗が「LINEへどうぞ」と
    // 案内してしまう事故が起きた（2026-08-22 検出）。
    // 案内先が1つも登録されていなければ null が返り、CTAを付けない。
    // アンケート・クイズは最後の行（質問／答え）で終える必要があるので、案内の一文は付けない
    if (opts.feature) includeCta = false;
    let ctaText = includeCta ? (buildCtaText(project as any) ?? '') : '';
    // 自社アカウント（体の話に絵文字を付けない決まり）では案内の一文の絵文字も外す
    if (ctaText && (await import('../shared/accountStyle')).strictAccount(threadsAccountId)) ctaText = ctaText.replace(/[\uD83C-\uD83E][\uDC00-\uDFFF]|[\u2600-\u27BF]|\uFE0F/g, '');
    const ctaAdded = Boolean(ctaText);

    // ★読みやすさ予算（300字）を機械的に強制する。
    //   プロンプト指示をAIが超過した場合、文の途中でぶつ切りにせず
    //   段落単位で後ろから削る（CTAを付ける投稿ではCTA段落は保持）。
    // 上限は利用者の「投稿の長さ」設定で決まる（既定=短め140字 / 長め300字）。
    const charBudget = budgetForRange(lengthRange, charBudgetFor(effectiveLength));
    let fullContent = trimToBudget(mainText, ctaText || null, charBudget);
    if (Array.from(fullContent).length < Array.from([mainText, ctaText].filter(Boolean).join('\n\n')).length) {
      console.warn(
        `[AutoPost] Content trimmed to budget (${charBudget} chars) userId=${userId} projectId=${project.id}`,
      );
    }

    // ★長い段落はスマホで読める長さに（文末でだけ切る）。2026-09-06 点検で167字の段落が1件あった
    {
      const { softWrapLongLines, breakCrampedParagraphs } = await import('../shared/postFormat');
      fullContent = breakCrampedParagraphs(softWrapLongLines(fullContent, 90));
    }
    // Threads API の1投稿500文字制限に対する最終安全網（通常は届かない）。
    const SAFETY_LIMIT = 480;
    if (Array.from(fullContent).length > SAFETY_LIMIT) {
      fullContent = Array.from(fullContent).slice(0, SAFETY_LIMIT - 1).join('') + '…';
    }

    // ★アカウントごとの書かない言葉（shared/accountBannedWords.ts・2026-10-18）。最後の作り直し・保証パスでも公開しない。
    //   Moveact 玉島（acc10）の「マシン」。生成の前に登録から外し、プロンプトでも禁じているが、それでも残ったら作り直す。
    {
      const banned = findAccountBannedWord(threadsAccountId, fullContent);
      if (banned) {
        console.warn(`[AutoPost] accountBannedWord:「${banned}」が残っている → ${lastAttempt ? '公開しない（枠は空ける）' : '作り直し'} userId=${userId} account=${threadsAccountId}`);
        noteReject('accountBannedWord', userId, threadsAccountId, postingTimeIndex,
          `- 「${banned}」は、このアカウントでは書かない言葉（${bannedRule?.reason ?? '運営の方針'}）。${bannedRule?.paraphrase ? `${bannedRule.paraphrase}。` : ''}別の話にする。`,
          { detail: banned, gaveUp: lastAttempt });
        return false;
      }
    }

    // ★閲覧の回復期間中は、宣伝の文・使い古した書き出しを作り直す（shared/accountRecovery.ts・2026-11-26）。最後の1回は通す
    // ★登録に無い「見てきたような様子」の言い切りを作り直す（shared/unverifiedObservation.ts・2026-11-27）。
    //   お客様は保証パス（承認カード＝ご本人が読んで決める）だけ通す。自社アカウントは保証パスに回らない
    if (!guarantee) {
      const { unverifiedObservation } = await import('../shared/unverifiedObservation');
      const reg = [project.area, project.strength, project.proof, (project as any).usp, (project as any).catchphrase,
        project.target, (project as any).storeName, (project as any).localTerms, (project as any).counselingResult,
        ledgerItem ? JSON.stringify(ledgerItem) : ''].filter(Boolean).join('\n');
      const ob = unverifiedObservation(naturalMain, reg);
      if (ob) {
        console.warn(`[AutoPost] unverifiedObservation:「${ob.slice(0, 40)}」→ 作り直し account=${threadsAccountId}`);
        noteReject('unverifiedObservation', userId, threadsAccountId, postingTimeIndex,
          `- 「${ob.slice(0, 50)}」は、登録に無い町や世の中の様子の言い切り。本当にそうか分からないので書かない。様子は言い切らず、相手に聞く形にする（例：「最近〜を見かけますか？」）。`,
          { detail: ob.slice(0, 80), gaveUp: lastAttempt });
        return false;
      }
    }

    // ★何のお店か・悩みだけ・地元の会話の中身・登録に無いやりとりとメニュー（shared/businessIdentity.ts・2026-12-14）。
    //   決まった言葉と文字列の一致だけで見る（通信しない）。
    //   様子がおかしいときは、本番の環境変数 GUARD_SHADOW に worryOnly,localTalkUnrelated,businessIdentity を並べると
    //   止めずに記録だけになる（作り話の2つ＝fabricatedInteraction・unregisteredMenu は常に止める）。
    const shadowed = (name: string, detail: string): boolean => {
      if (!guardShadow(name)) return false;
      if (!isDryRun()) void db.recordPostReject({ userId, threadsAccountId, guard: `${name}Shadow`, detail, gaveUp: false }).catch(() => undefined);
      return true;
    };
    {
      const regText = [project.storeName, project.businessType, project.area, (project as any).localTerms, (project as any).target,
        (project as any).mainProblem, project.strength, project.proof, (project as any).usp, (project as any).catchphrase,
        (project as any).belief, (project as any).customerWords, (project as any).n1Customer, (project as any).counselingResult,
        ledgerItem ? ledgerItem.content : ''].filter(Boolean).join('\n');
      // ★お客様の書き方の決まりを機械で確かめる（shared/ownerRules.ts ownerRuleViolation・2026-12-20 岩根様 acc25）。
      //   決まり破りは、最後の1回・保証パスでも出さない（お客様に何度も言われていることのため）
      if (threadsAccountId) {
        const orl = await import('../shared/ownerRules');
        const acctR: any = await db.getThreadsAccountById(threadsAccountId).catch(() => null);
        const checks = orl.ownerRuleChecks(orl.parseOwnerRules(dryRunOwnerRules() ?? acctR?.ownerRules));
        if (checks.banned.length > 0 || checks.limitGroups.length > 0) {
          const prev = (await db.getRecentPostContents(threadsAccountId, 1).catch(() => [] as string[]))[0] ?? '';
          const broke = orl.ownerRuleViolation(fullContent, checks, prev);
          if (broke) {
            console.warn(`[AutoPost] ownerRules: お客様の決まり破り → ${lastAttempt ? '公開しない' : '作り直し'} account=${threadsAccountId} ${broke.slice(0, 60)}`);
            noteReject('ownerRules', userId, threadsAccountId, postingTimeIndex, `- ${broke}`, { detail: broke.slice(0, 80), gaveUp: lastAttempt });
            return false;
          }
        }
      }
      // ★肝心の言葉が無い問いかけ（shared/missingReferent.ts・2026-12-21 プレステージ様 acc33 #9234
      //   「よく聞く言葉なんですけど、これってほかでも言いますか？」に言葉が無く、読んだ3人全員が「その言葉とは？」）。
      //   読み手が返しようのない投稿なので、最後の1回・保証パスでも出さない。
      {
        const { missingReferent, missingReferentHint } = await import('../shared/missingReferent');
        const mr = missingReferent(fullContent);
        if (mr) {
          console.warn(`[AutoPost] missingReferent: 「${mr}」の中身が本文に無い → ${lastAttempt ? '公開しない' : '作り直し'} account=${threadsAccountId}`);
          noteReject('missingReferent', userId, threadsAccountId, postingTimeIndex, missingReferentHint(mr), { detail: mr, gaveUp: lastAttempt });
          return false;
        }
      }
      // ★同じ場面は7日あける（shared/sceneCooldown.ts・2026-12-21 岩根様）。見送りが続いたアカウントだけ・最後の1回／保証パスでも出さない。
      //   枠が空いたら翌朝の補填と、2日続けてゼロのときの「お店の情報の追記のお願い」（server/zeroPostApology.ts）につながる。
      {
        const st = await sceneState();
        if (st.strict && st.cooled.length) {
          const sc = await import('../shared/sceneCooldown');
          const rep = sc.sceneRepeat(fullContent, st.cooled);
          if (rep) {
            console.warn(`[AutoPost] sceneCooldown: この${sc.SCENE_COOLDOWN.days}日に書いた場面「${rep}」→ ${lastAttempt ? '公開しない' : '作り直し'} account=${threadsAccountId}`);
            noteReject('sceneCooldown', userId, threadsAccountId, postingTimeIndex, sc.sceneRetryHint(rep), { detail: rep, gaveUp: lastAttempt });
            return false;
          }
        }
      }
      // 登録に無い読み手とのやりとり（「〜と返信をいただきました」）・メニュー：作り話なので、最後の1回・保証パスでも出さない
      const materialText = await db.getProjectMaterialText(String(project.id)).catch(() => '');
      const fakeTalk = bizId.fabricatedInteraction(fullContent, regText, materialText);
      const fakeMenu = fakeTalk ? null : bizId.unregisteredMenu(fullContent, regText);
      if (fakeTalk || fakeMenu) {
        console.warn(`[AutoPost] businessIdentity: 登録に無い${fakeTalk ? 'やりとり' : 'メニュー'} → ${lastAttempt ? '公開しない' : '作り直し'} account=${threadsAccountId}`);
        noteReject(fakeTalk ? 'fabricatedInteraction' : 'unregisteredMenu', userId, threadsAccountId, postingTimeIndex,
          fakeTalk
            ? `- 「${fakeTalk.slice(0, 40)}」のような、読んだ方から返信・コメントをもらった話は、実際にもらったもの（今日のネタに書かれたもの）だけ書く。無いやりとりを作らない。`
            : `- 「${fakeMenu}」は登録に無いメニュー。登録にあるメニュー・サービスだけを書く。`,
          { detail: (fakeTalk ?? fakeMenu ?? '').slice(0, 80), gaveUp: lastAttempt });
        return false;
      }
      if (localTalkTurn) {
        // 地元の言葉の意味を当て推量して「笑」で締める冗談は、質問として意味が通らない
        if (bizId.localTalkJoke(fullContent)) {
          noteReject('localTalkJoke', userId, threadsAccountId, postingTimeIndex,
            '- 地元の言葉の意味を自分で当て推量して「笑」で締める冗談になっている。意味を決めつけず、地元の人に「どう言いますか？」「どこですか？」と素直に1つ聞く形にする。',
            { detail: fullContent.slice(0, 60), gaveUp: lastAttempt });
          return false;
        }
        // 地名・地元の名前のある場所にもお店の世界にも触れない雑談（どの町・どの店でも言える）は作り直す。最後の1回は通す（枠は空けない）
        const { identityTokens } = await import('../shared/identityGuard');
        const placesHere = [...localTalkPlaces(project.area, approvedLocalTerms(project)), ...identityTokens(project)];
        if (!lastAttempt && serviceWords.length > 0
            && bizId.localTalkUnrelated(fullContent, placesHere, serviceWords, bizId.isBodyBusiness(project.businessType))
            && !shadowed('localTalkUnrelated', fullContent.slice(0, 60))) {
          noteReject('localTalkUnrelated', userId, threadsAccountId, postingTimeIndex,
            '- 町ともお店の世界とも関係のない、どこでも言える雑談になっている。地元の場所・名物・言い方を名前を出して聞くか、お店の世界（お客様の暮らしの中のこと）に関わることを1つ聞く。',
            { detail: fullContent.slice(0, 60) });
          return false;
        }
      }
      const exemptShape = localTalkTurn || !!opts.feature || !!opts.learningTrial;
      // 悩み・気分だけで終わる投稿（第15回：悩みと解決の組が来店につながる）。最後の1回・保証パスは通す（枠は空けない）
      if (!exemptShape && serviceWords.length > 0 && !lastAttempt && !guarantee
          && bizId.worryOnly(fullContent, serviceWords, [project.storeName ?? ''])
          && !shadowed('worryOnly', fullContent.slice(0, 60))) {
        noteReject('worryOnly', userId, threadsAccountId, postingTimeIndex, bizId.worryOnlyRetryHint(serviceWords),
          { detail: fullContent.slice(0, 60) });
        return false;
      }
      // その日の割り当てで「何のお店か」が必要な回（第8回：何の施術をどうやっているか伝わらないと集客できない）
      if (identityNeeded && !localTalkTurn && !bizId.hasBusinessIdentity(fullContent, serviceWords)) {
        if (!lastAttempt && !guarantee) {
          if (!shadowed('businessIdentity', serviceWords.slice(0, 4).join('／'))) {
            noteReject('businessIdentity', userId, threadsAccountId, postingTimeIndex, bizId.identityRetryHint(serviceWords),
              { detail: serviceWords.slice(0, 4).join('／') });
            return false;
          }
        } else if (!isDryRun()) {
          // 最後の1回・保証パスは枠を空けないため通す（記録だけ残し、朝の点検で数える）
          void db.recordPostReject({ userId, threadsAccountId, guard: 'businessIdentityShadow', detail: '最後の1回のため何のお店かの言葉なしで通した', gaveUp: false }).catch(() => undefined);
        }
      }
    }

    // ★自社アカウント（strictAccount）は最後の1回でも通さない（2026-11-26「過去のNGが出てくる」）
    const strictHere = threadsAccountId ? (await import('../shared/accountStyle')).strictAccount(threadsAccountId) : false;
    // ★自社の店の地元の会話は、町とも体とも関係のない話にしない（12/4 三上様「全然関係のなさすぎる投稿ばかり」）。最後の1回でも通さない
    if (localTalkTurn && threadsAccountId && localTalkPlanFor(threadsAccountId)?.relevantOnly
        && !mentionsTownList(threadsAccountId, fullContent)
        && offTopicLocalTalk(fullContent, localTalkPlaces(project.area, approvedLocalTerms(project)))) {
      noteReject('offTopicLocal', userId, threadsAccountId, postingTimeIndex,
        '- 町とも体とも関係のない話になっている。地元の道・場所・名物・方言を名前を出して聞くか、暮らしの場面の体のこと（寝る向き・座り方・抱っこ・家事の姿勢など）を聞く形にする。',
        { detail: fullContent.slice(0, 60), gaveUp: lastAttempt });
      return false;
    }
    // ★自社アカウント：「〜な方へ」で始める形を作り直す（11/27 金光「浅口市で肩が重いと感じる方へ。」）
    if (strictHere && !localTalkTurn) {
      const first = naturalMain.replace(/\r/g, '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
      if (/(方|人|あなた)へ[。！!]?$/.test(first)) {
        noteReject('strictOpener', userId, threadsAccountId, postingTimeIndex,
          `- 1行目「${first.slice(0, 30)}」のように「〜な方へ」で始めない（読まれない形）。場面か、体の使い方のコツから入る。`,
          { detail: first.slice(0, 60), gaveUp: lastAttempt });
        return false;
      }
    }
    if (threadsAccountId) {
      const { bannedTopicHit } = await import('../shared/accountStyle');
      const bt = bannedTopicHit(threadsAccountId, fullContent);
      if (bt) {
        console.warn(`[AutoPost] bannedTopic:「${bt}」→ ${lastAttempt ? '公開しない' : '作り直し'} account=${threadsAccountId}`);
        noteReject('bannedTopic', userId, threadsAccountId, postingTimeIndex,
          `- 「${bt}」の題は何十回も出しているので、このアカウントでは当分使わない。別の題にする。`,
          { detail: bt, gaveUp: lastAttempt });
        return false;
      }
    }
    if ((!guarantee || strictHere) && threadsAccountId) {
      const { recoveryReject } = await import('../shared/accountRecovery');
      const rr = recoveryReject(threadsAccountId, fullContent);
      if (rr) {
        console.warn(`[AutoPost] recoveryReject: ${rr.kind}「${rr.word}」→ 作り直し account=${threadsAccountId}`);
        noteReject('recoveryReject', userId, threadsAccountId, postingTimeIndex,
          rr.kind === 'opener'
            ? `- 書き出しの「${rr.word}」は何度も使っている。季節の書き出しをやめ、別の入り方にする。`
            : `- 「${rr.word}」は店の宣伝の文。このアカウントでいちばん読まれなかった形なので入れない。地元の人への問いかけか、体の使い方のコツ1つにする。`,
          { detail: rr.word, gaveUp: lastAttempt });
        return false;
      }
    }

    // ★1行目が直近の投稿と重なっていたら作り直す（自社の学習用アカウントだけ・shared/accountStyle.ts・2026-11-24）。
    //   最後の1回は通す（枠は空けない）。acc12：11/23「猫背を悪化させる習慣、…」が 9/2・9/4 とほぼ同じ題だった
    //   ★11/26：自社アカウントは最後の1回でも通さない（このチェックは自社アカウントにしか掛からない）
    {
      const { accountStyleFor, repeatedTopic } = await import('../shared/accountStyle');
      // ★2026-11-26：お客様のアカウントにも（60日）。お客様は保証パス（承認カード）だけ通す
      const st = accountStyleFor(threadsAccountId) ?? (!guarantee ? { repeatDays: 60 } : null);
      if (st && threadsAccountId) {
        let past: string[] = [];
        try { past = await db.getPostContentsSince(threadsAccountId, st.repeatDays); } catch { past = []; }
        const hit = repeatedTopic(fullContent, past);
        if (hit) {
          console.warn(`[AutoPost] repeatedTopic: 1行目が直近${st.repeatDays}日の投稿と重なる → 作り直し account=${threadsAccountId}「${fullContent.split('\n')[0]!.slice(0, 40)}」←前「${hit.slice(0, 40)}」`);
          noteReject('repeatedTopic', userId, threadsAccountId, postingTimeIndex,
            `- 1行目が、前に出した投稿「${hit.slice(0, 40)}」とほぼ同じ。題も話題も変える（同じ題を言い換えるのも不可）。`,
            { detail: hit.slice(0, 80), rejectedLines: [hit], gaveUp: lastAttempt });
          return false;
        }
      }
    }

    // ★地域ガード：店舗の地域と無関係な地名が混入していたら公開せずスキップ。
    //   （例：デモデータ由来の「渋谷区」。1枠失うより誤地域の投稿が出る方が害が大きい）
    const foreignRegions = findForeignRegionWords(fullContent, [
      project.area, (project as any).localTerms, (project as any).storeName,
      project.strength, project.proof, (project as any).usp, project.target,
    ]);
    if (foreignRegions.length > 0) {
      console.warn(
        `[AutoPost] ★地域ガード発動: 別地域の地名(${foreignRegions.join(',')})を検出したため投稿をスキップ ` +
        `userId=${userId} projectId=${project.id}`,
      );
      return false;
    }

    // ★言葉の試し（shared/wordTrial.ts）：決めた言い方がそのまま入っているか・1〜2文50字までか。外れたら作り直し
    //   （ここまでの直しで言い方が消えることがあるため、保存の直前で見る）
    const wordMust = opts.learningTrial?.mustInclude;
    if (wordMust) {
      const { checkWordTrialBody } = await import('../shared/wordTrial');
      const bad = checkWordTrialBody(fullContent, wordMust);
      if (bad) {
        console.warn(`[AutoPost] wordTrial: ${bad} account=${threadsAccountId}`);
        noteReject('wordTrial', userId, threadsAccountId, postingTimeIndex, `- ${bad}`, { detail: bad.slice(0, 180), gaveUp: lastAttempt });
        return false;
      }
    }

    // ★意味が通るか：ここまでの直しで文が変わっていれば、保存の直前にもう一度見る（上の coherenceGate）
    coherenceRepairedText = null;
    {
      const { repairedTextFits } = await import('./coherenceReview');
      const saveStageOk = (fixed: string) =>
        repairedTextFits(fullContent, fixed, SAFETY_LIMIT)
        && !findAccountBannedWord(threadsAccountId, fixed)
        && findForeignRegionWords(fixed, [
          project.area, (project as any).localTerms, (project as any).storeName,
          project.strength, project.proof, (project as any).usp, project.target,
        ]).length === 0
        && (!wordMust || fixed.includes(wordMust));
      if (!(await coherenceGate(mainText, '保存の直前', fullContent, saveStageOk))) return false;
    }
    if (coherenceRepairedText) fullContent = coherenceRepairedText;

    if (opts.collect) {
      opts.collect({ content: fullContent, angleId: angle?.id ?? null });
      return true;
    }
    if (isDryRun()) throw new Error('試し生成（AUTOPOST_DRY_RUN=1）では投稿を保存しません。collect を渡してください');

    // Schedule the post
    const scheduledAt = fixedScheduledAt ?? getNextPostingTime(postingTimeIndex, bestHours);

    // （「Meta AIに聞く」セルフ返信は 2026-09-06 に「呼びかけ投稿」方式へ変更。下の scheduleMetaAiCallPost）
    const metaAiAskText: string | null = null;

    // ★新規のお客様の最初の3本には印を付け、運営が管理画面で読めるようにする（参考）。
    //   2026-09-10 三上様指示「ユーザーがOKを出したら、そのまま投稿される形に」＝運営の操作は要らない。
    //   承認カードはふつうに送り、お客様の承認だけで公開される。
    let adminReviewRequired = false;
    try { adminReviewRequired = (await db.countAccountPublishedAutoPosts(threadsAccountId)) < 3; } catch { adminReviewRequired = false; }

    // ★保証パスで作った投稿は、承認モードOFFのお客様でも必ず承認カードにする（2026-09-18）。
    //   契約本数は守るが、前と似た投稿を黙って公開はしない。見送るかどうかはお客様が決める。
    // ★3案は必ず承認カード。押されなければ1件も公開しない（shared/threeChoice.ts）。
    const needsApproval = requireApproval || guarantee || Boolean(opts.choiceGroupId);

    // ★アンケートの選択肢は、出来上がった本文から別に作る（本文の作り直し・整形で消えないように）。
    //   決まり（2〜4個・各25バイト＝日本語8文字）に合わなければ、作り直しに回す。最後の作り直しではアンケートなしで出す。
    let pollOptions: string[] | null = null;
    if (opts.feature === 'poll') {
      pollOptions = await generatePollOptions(fullContent, project).catch(() => null);
      if (!pollOptions) {
        if (!lastAttempt) {
          console.warn(`[AutoPost] アンケートの選択肢を作れず → 作り直し account=${threadsAccountId}`);
          return false;
        }
        console.warn(`[AutoPost] アンケートの選択肢を作れず、最後の作り直しのためアンケートなしで公開へ account=${threadsAccountId}`);
      }
    }
    if (opts.feature === 'spoiler_quiz') {
      const { spoilerRange } = await import('../shared/threadsFeatures');
      if (!spoilerRange(fullContent)) console.warn(`[AutoPost] クイズの「答え：」が見つからず、隠さずに公開 account=${threadsAccountId}`);
    }

    await db.createScheduledPost({
      userId,
      projectId: project.id,
      threadsAccountId,
      scheduledAt,
      postContent: fullContent,
      pollOptions: pollOptions ? JSON.stringify(pollOptions) : null,
      // ★承認モードON時は awaiting_approval で作成し、ユーザーが承認するまで投稿しない
      status: needsApproval ? 'awaiting_approval' : 'pending',
      // 3案の印（同じ枠の選択肢。選ばれた1件以外は公開しない）
      choiceGroupId: opts.choiceGroupId ?? null,
      materialGuarantee: guarantee ? 1 : 0,
      adminReviewRequired: adminReviewRequired ? 1 : 0,
      source: 'auto',
      // 使った切り口を記録（◯✕評価と組み合わせて好み学習に使う）
      angle: angle?.id ?? null,
      hitPatternId: angle?.id === 'hit_pattern' && opts.hitPatternId ? opts.hitPatternId : null,
      // 学習の試しの条件（集計 scripts/ops/learning-report.mts）
      experimentKey: opts.learningTrial?.key ?? (ctaAdded ? 'profile_cta' : null),
      // 使った長さ条件を記録（A/Bテストの集計に使う。設定は後から変わるため投稿側に残す）
      postLength: effectiveLength,
      metaAiAskText,
      // ★ネタ帳のどのネタから作ったか（使った記録・2026-09-30）
      materialItemId: ledgerItem?.id ?? null,
      // ★写真・動画を付ける回（2026-10-26）
      mediaItemId: opts.mediaItem?.id ?? null,
    } as any);
    if (opts.mediaItem) {
      try { await (await import('./mediaItems')).markMediaUsed(opts.mediaItem.id); } catch { /* 記録の失敗で止めない */ }
    }
    // ★ここから先で失敗しても、投稿は保存済み。false を返すと呼び出し側が同じ枠をもう1件作り、
    //   契約本数を超える（2026-10-04 比嘉様 acc26：契約3件で4件の日が続いた）。
    saved = true;

    if (adminReviewRequired) {
      try {
        const { notifyOwner } = await import('./_core/notification');
        const base = process.env.APP_BASE_URL || 'https://threads-studio.com';
        await notifyOwner({
          title: '新規のお客様の最初の投稿（参考）',
          content: `${(project as any).storeName || ''}（user ${userId}）の投稿を作りました。お客様の承認で公開されます（運営の操作は不要）。気になる点があれば管理画面で取り下げられます。\n${base}/admin/questions\n\n${fullContent}`,
        });
      } catch (e) { console.warn(`[AutoPost] 運営への確認依頼に失敗: ${(e as Error)?.message}`); }
    }

    // ★#3 自動投稿は手動AI生成の月間枠(maxAiGenerations)を消費しない。
    //   料金表記「AI投稿生成 ◯回/月」は手動生成の回数を指す。自動投稿でこれを
    //   消費すると、(a)手動生成が月途中で枠切れになり、(b)自動投稿は枠を超えても
    //   止まらず表記と矛盾する（=以前指摘の「プロ100件」と同種の問題）。
    //   自動投稿の本数は maxAutoPostsPerDay とアカウント別の月間上限で別途制限済み。
    //   そのため incrementAiGenerationUsage はここでは呼ばない。

    // Save to history
    await db.saveAiGenerationHistory({
      userId,
      projectId: project.id,
      postType,
      content: JSON.stringify(result),
      metadata: JSON.stringify({ autoGenerated: true, purpose }),
    });

    console.log(`[AutoPost] Generated ${postType} post for user ${userId}, scheduled at ${scheduledAt.toISOString()}`);
    return true;
  } catch (error) {
    console.error(`[AutoPost] Failed to generate post for user ${userId}:`, error);
    if (saved) {
      console.warn(`[AutoPost] 投稿は保存済みのため作れた扱いにする user=${userId} account=${threadsAccountId}`);
      return true;
    }
    return false;
  }
}

/**
 * Get number of posts to generate based on frequency setting
 */
function getPostCount(frequency: string): number {
  switch (frequency) {
    case 'three_daily': return 3;
    case 'twice_daily': return 2;
    case 'daily':
    default: return 1;
  }
}

/**
 * Process all eligible users and generate auto-posts
 */
export type AutoPostRunOptions = {
  /** この1人だけを対象にする（「今すぐ作る」ボタン・お申し込み直後の当日補充） */
  onlyUserId?: number;
  /**
   * 当日分の補充モード。今日すでに予約・公開済みの本数を数え、足りない分だけを
   * 今日の残り時間に配置する。朝6時の定例では false（翌回の勝ち時間帯に置く）。
   */
  fillToday?: boolean;
  /**
   * 前の晩に「明日の分」を作る（2026-09-24 三上様指示・shared/reviewTime.ts）。
   * 夕方以降に確認されるお客様（reviewHour 15〜23時）だけが対象。その時間の30分前に走る。
   * 作った投稿には forDate＝明日 を付け、日をまたいでも見送りにならないようにする。
   */
  forTomorrow?: boolean;
  /**
   * 承認カード・承認メールをこの回では送らない（2026-11-28 三上様「3つまとめて送るようにして」）。
   * 朝6時の回の中で足りない分を作り直すときに使い、カードは朝の回の最後に1通へまとめる。
   */
  skipApprovalNotify?: boolean;
};

/** アカウントごとに、いま動いている枠づくりの数（同時に動いているかを見分ける） */
const activeSlotLoops = new Map<number, number>();

export async function processAutoPostGeneration(opts: AutoPostRunOptions = {}): Promise<{ processed: number; generated: number; failed: number }> {
  let processed = 0;
  let generated = 0;
  let failed = 0;

  try {
    // ★閲覧の落ち込みを数え直す（server/autoRecovery.ts・2026-11-26）
    try { await (await import('./autoRecovery')).refreshAutoRecovery(); } catch (e) { console.warn(`[AutoRecovery] 数え直しに失敗: ${(e as Error)?.message}`); }
    // Get all users eligible for auto-posting
    const users = await db.getAutoPostEligibleUsers(opts.onlyUserId);

    if (!users || users.length === 0) {
      console.log('[AutoPost] No eligible users found');
      return { processed: 0, generated: 0, failed: 0 };
    }

    console.log(`[AutoPost] Processing ${users.length} eligible users`);

    // ★2026-09-12 三上様指示：生成を並列化（それまでは1人ずつ順番＝14人40枠で75分）。
    //   ユーザー単位で並列に走らせ、1人の中では従来どおり順番に作る（同じ日の投稿の重複を避けるため）。
    //   並列数は AUTO_POST_CONCURRENCY（既定4）。当日補充（onlyUserId）は1。開始を3秒ずつずらしてAPIの瞬間集中を避ける。
    const processUser = async (user: any): Promise<void> => {
      processed++;

      try {
        // ★#7 すべてのプロジェクトを対象に。複数店舗運営ユーザに対応。
        //   完成済みプロジェクト（必須項目埋まっている）だけを対象にし、
        //   日替わりでローテーションして1つ選ぶ（postCount のぶんだけ）。
        const allProjects = await db.getUserProjects(user.id);
        if (!allProjects || allProjects.length === 0) return;
        // ★デモプロジェクト（idが demo_ で始まる架空店舗データ。例:「東京都渋谷区の整体院」）は
        //   自動投稿の対象から除外する。過去にMeta審査用デモユーザーの自動投稿が
        //   本物のThreadsアカウントへ「渋谷区」の投稿を公開してしまった事故の再発防止。
        // ★必要な項目は shared/autoPostRequirements.ts に一本化してある。
        //   こことお客様への案内で条件が別々に書かれていると、
        //   「案内では始まると書いてあるのに1本も作られない」という食い違いが起きる。
        const { canAutoPost } = await import('../shared/autoPostRequirements');
        const eligibleProjects = allProjects.filter((p) =>
          !String(p.id).startsWith('demo_') && canAutoPost(p),
        );
        if (eligibleProjects.length === 0) {
          console.log(`[AutoPost] Skipping user ${user.id} - no project with required fields`);
          return;
        }

        // ★複数店舗対応：連携している「すべての有効アカウント」に自動投稿する
        const accounts = await db.getActiveThreadsAccounts(user.id);
        if (!accounts || accounts.length === 0) return;

        // ★プラン別の「1日あたり自動投稿上限」を適用（料金表示と実態を一致させる）。
        //   フリー等 maxAutoPostsPerDay=0 のプランは自動投稿しない。
        const subscription = await db.getSubscriptionByUserId(user.id);
        // ★契約が生きているかどうかまで見る（2026-09-22）。
        //   以前は planId だけを見ていたため、解約したあとも・決済が失敗したあとも
        //   投稿が作られ続けていた。解約は「お支払いずみの期間の終わりまで使える」に
        //   したので、期間が終われば status が canceled になり、ここで止まる。
        const { resolveEffectivePlanId } = await import('@shared/plans');
        const plan = getPlan(resolveEffectivePlanId(subscription?.planId, subscription?.status));
        const maxPerDay = plan?.features.maxAutoPostsPerDay ?? 0;
        if (maxPerDay <= 0) {
          console.log(`[AutoPost] Skipping user ${user.id} - plan does not allow auto-posting`);
          return;
        }
        const monthlyCap = plan?.features.maxScheduledPosts ?? -1;

        // ★投稿設定はアカウント別の上書きを合成して使う（shared/accountSettings.ts）。
        //   各アカウントのループで上書きを反映する。
        const { effectiveAccountSettings } = await import('../shared/accountSettings');
        let anyApproval = false;
        // ★この回で作った分だけを承認カードにする目印（2026-09-12）。
        //   当日補充を続けて実行した日に、直前の回の分まで混ざって同じカードが何度も届いた。
        const postIdBefore = await db.getMaxScheduledPostId().catch(() => 0);
        // ★この回で届かなかった枠の合計（朝の回の中で作り直すかの判定に使う）
        let userFailed = 0;

        // ★本人の実績から「反応が高い時間帯」を取得（データ8件未満はnull＝デフォルト時刻）。
        //   使うほど、その先生の当たり時間に自動で寄っていく。
        let bestHours: number[] | null = null;
        try {
          bestHours = await db.getUserBestPostingHours(user.id);
          if (bestHours) console.log(`[AutoPost] user ${user.id} best hours(JST): ${bestHours.join(',')}`);
        } catch { /* データ取得失敗時はデフォルト時刻で続行 */ }

        // Generate posts with rotation
        let typeIdx = user.lastAutoPostTypeIndex;
        let purposeIdx = user.lastAutoPurposeIndex;

        // 日替わりでプロジェクトを巡回するためのオフセット
        const dayOffset = Math.floor(Date.now() / (24 * 60 * 60 * 1000)) + (opts.forTomorrow ? 1 : 0);

        // 各アカウントごとに postCount 本ずつ自動投稿（月間上限はアカウント単位で判定）
        for (const account of accounts) {
          // ★学習用アカウント（自社の 10・12・36）は月の上限で止めない（2026-10-23 夜間整備）。
          //   学習の枠（1日30本）が月の本数に数えられ、プロの120本を超えた月中から契約の枠まで止まっていた
          //   （acc12 は 10/19〜冷却の1日1件も出ず0本。「monthly cap (244/120) - skip」）。お客様のアカウントは従来どおり。
          // ★月の上限に届いても、契約の1日分（プロ3件・ライト1件）は必ず作る。上乗せ（補填・慣らし明けの追加）だけ止める
          //   （2026-10-26 三上様「契約通りの本数が消化されるように」）。補填や試しで多く出した分まで上限に数えられ、
          //   月末の数日が0本になっていた（acc11 は 124/120 で 10/26〜0本）。身内のアカウントは上限で止めない。
          let capReached = false;
          if (monthlyCap !== -1 && !inLearning(account.id) && !isUncappedAccount(account.id)) {
            // B-5: 当月公開済み＋当月予約済みの合計で判定（自動投稿の予約で枠超過を防ぐ）。
            const used = await db.countAccountMonthlyUsage(account.id);
            if (used >= monthlyCap) {
              capReached = true;
              console.log(`[AutoPost] account ${account.id} reached monthly cap (${used}/${monthlyCap}) - 契約の1日分だけ作る（上乗せなし）`);
            }
          }

          // ★#2 このアカウントに「店舗(プロジェクト)」が紐付いていれば、その店舗の
          //   内容だけを投稿する（複数店舗で「店舗Aのアカウントに店舗Bの内容」を防ぐ）。
          //   紐付けが無い／対象外なら従来どおり全店舗を日替わりローテーション。
          const pinnedProject = (account as any).defaultProjectId
            ? eligibleProjects.find((p) => p.id === (account as any).defaultProjectId)
            : undefined;
          if ((account as any).defaultProjectId && !pinnedProject) {
            console.log(`[AutoPost] account ${account.id} の紐付け店舗が対象外のためスキップ`);
            continue;
          }
          // ★アカウントが2つ以上あるのに、このアカウントのお店の情報が決まっていない。
          //   ここで下の日替わりローテーションに落ちると、もう一方のお店の情報で
          //   文章を作ってしまう（2026-09-19 プレステージ様：新しく作ったサロン用の
          //   アカウントに、先に登録してあった求人の投稿が回っていた）。
          //   勝手に別の情報で作らず、止めてLINEでご案内する。
          if (!(account as any).defaultProjectId && accounts.length >= 2) {
            console.log(`[AutoPost] account ${account.id} はお店の情報が未設定のためスキップ（ご案内を送る）`);
            try {
              const { notifyProjectMissing } = await import('./accountProjectNotice');
              await notifyProjectMissing(user as any, account as any);
            } catch (e) { console.warn('[AutoPost] 未設定のご案内を送れませんでした', String(e)); }
            continue;
          }

          // ★このアカウントの実効設定（アカウント別 → 無ければ共通）
          const eff = effectiveAccountSettings(user as any, account as any);
          if (!eff.autoPostEnabled) {
            console.log(`[AutoPost] account ${account.id} は自動投稿OFF（${eff.overridden.autoPostEnabled ? 'アカウント別設定' : '共通設定'}）のためスキップ`);
            continue;
          }
          if (eff.autoPostRequireApproval) anyApproval = true;
          // ★投稿時間の試験（shared/postingTimeTest.ts・2026-09-24 三上様指示）。
          //   対象アカウントだけ、時間を候補から日替わりで回す。本数・中身は変えない。
          const { postingTimeTestHours } = await import('../shared/postingTimeTest');
          const testHours = postingTimeTestHours(account.id);
          let acctHours = testHours ?? bestHours;
          // ★案を確認しやすい時間（2026-09-24 三上様指示・shared/reviewTime.ts）。公開前確認のお客様だけ。
          //   昼まで → 朝に作り、公開は確認の1時間後から／夕方以降 → 前の晩に翌日分（forTomorrow の回）
          const { normalizeReviewHour, isDaytimeReview, isEveningReview, hoursAfterReview } = await import('../shared/reviewTime');
          const reviewHour = eff.autoPostRequireApproval ? normalizeReviewHour((user as any).reviewHour) : null;
          if (opts.forTomorrow && !isEveningReview(reviewHour)) {
            // 夜の回は「夕方以降に確認される・公開前確認あり」のアカウントだけ（それ以外は朝6時に作る）
            continue;
          }
          // ★明日の分を数える前に、今日の数に届いていれば今日の残りを先に明日へ回す（2026-11-01）。
          //   回す前に作ると、明日に回ってくる投稿を数えずに明日の分を作り、明日が契約より多くなる。
          if (opts.forTomorrow) {
            try {
              const { deferOverCapToday } = await import('./dailyCapCheck');
              const n = await deferOverCapToday(account.id);
              if (n > 0) console.log(`[AutoPost] 今日の数に届いていたため ${n}件を先に明日へ account=${account.id}`);
            } catch (e) { console.warn(`[AutoPost] 先に明日へ回す判定に失敗 account=${account.id}: ${(e as Error)?.message}`); }
          }
          if (!opts.fillToday && isDaytimeReview(reviewHour)) {
            acctHours = hoursAfterReview(acctHours ?? POSTING_HOURS, reviewHour as number);
            console.log(`[AutoPost] 確認は${reviewHour}時ごろ account=${account.id} → 公開は${(reviewHour as number) + 1}時以降（${acctHours.slice(0, 3).join(',')}時）`);
          }
          const acctIdBefore = await db.getMaxScheduledPostId().catch(() => 0);
          // ★お客様が決めた自動投稿の時刻（threadsAccounts.fixedPostHours・shared/fixedPostHours.ts・2026-11-04）。null＝今まで通り
          const fixedHours = parseFixedPostHours((account as any).fixedPostHours);
          if (fixedHours) console.log(`[AutoPost] 決めてある時刻 account=${account.id}: ${fixedHours.join(',')}時`);
          if (testHours) console.log(`[AutoPost] 投稿時間の試験 account=${account.id} 今日の時間(JST): ${testHours.slice(0, 3).join(',')}（4件目以降 ${testHours.slice(3).join(',')}）`);
          // 1日の回数（アカウント別の設定をプラン上限で頭打ち）
          let postCount = Math.min(getPostCount(eff.autoPostFrequency), maxPerDay);
          let pendingDecrement: 'deleted' | 'apology' | null = null;
          // ★学習用アカウント（自社の Moveact 2店）の学習の枠の数（shared/learningAccounts.ts）
          let learningN = 0;
          let rampCappedHere = false;
          // ★新しいアカウントの慣らし運転（shared/accountRamp.ts）。連携7日未満は1件、14日未満は2件。
          //   2026-09-06 連携4日目・フォロワー0のアカウントが本人確認→停止になった再発防止。
          {
            const { rampForAccount } = await import('./accountRampCheck');
            const r = await rampForAccount(account as any, postCount);
            // ★学習の枠は朝の回では作らない。毎時の生成（server/learningBurstJob.ts）が次の1時間分ずつ作る（1日30本・2026-10-10）
            const learningInRamp = Number(r.learning ?? 0);
            learningN = 0;
            if (r.capped) { console.log(`[AutoPost] account ${account.id} ${r.note}（契約${postCount}→${r.count}）`); postCount = r.count; rampCappedHere = true; }
            else if (r.extra) {
              console.log(`[AutoPost] account ${account.id} 補填: ${r.note}（契約${postCount}→${r.count}）`); postCount = r.count;
              // ★消えた投稿の補填（R6）・お詫びの補填（2026-09-21）は朝の生成で1日1件ずつ消化する。
              //   消化は「その日の分を実際に作る」と決まってから（下の alreadyToday の後）。
              //   先に減らすと、前の晩に作ってある日（2026-09-24 reviewHour）に朝の回が二重に減らしてしまう。
              if (!opts.fillToday && (r.reason === 'deleted' || r.reason === 'apology')) pendingDecrement = r.reason;
            }
            else if (r.established) console.log(`[AutoPost] account ${account.id} はThreads歴が長いため慣らし運転なし`);
            if (learningInRamp > 0) postCount = Math.max(0, postCount - learningInRamp);
          }

          // ★昨日届かなかった分を今日に足す（自動補填・2026-09-10 三上様指示）。
          //   品質チェックで3回落ちて枠ごと消えた分は、翌朝の生成で＋1〜2件にして届ける。
          //   手動の補填（extraPosts*）と合わせて1日＋2件まで。当日補充のときは足さない（朝に足した分と二重になる）。
          const contractCount = Math.min(getPostCount(eff.autoPostFrequency), maxPerDay);
          slotsPerDayByAccount.set(account.id, Math.max(1, contractCount));
          let carried = 0;
          // ★前の晩の回（forTomorrow）では足さない。届かなかった枠は翌朝6時の回が「今日の不足」として作り直す
          if (!opts.fillToday && !opts.forTomorrow && !capReached) {
            try {
              const { carryOverCount, jstDateString, inCooldown } = await import('../shared/accountRamp');
              const fullAcct: any = await db.getThreadsAccountById(account.id);
              const alreadyExtra = Math.max(0, postCount - contractCount);
              // ★冷却中は足さない（2026-09-19）。冷却の頭打ち（1日1件）を見ずに後から足していたため、
              //   9/19 朝に香取様（acc21・冷却〜9/25）と しっとる公式（acc14）が2件になった。
              //   docs/safe-operation-rules.md の「冷却中は補填も乗せない」が守られていなかった。
              carried = inCooldown(fullAcct) ? 0 : carryOverCount(fullAcct, alreadyExtra);
              if (carried > 0) {
                postCount += carried;
                await db.updateThreadsAccount(account.id, { carryDate: jstDateString(0), carryCount: carried } as any);
                console.log(`[AutoPost] account ${account.id} 自動補填: 昨日届かなかった${fullAcct?.shortfallCount}件のうち${carried}件を今日に足す（→${postCount}件）`);
              }
            } catch (e) { console.warn(`[AutoPost] 自動補填の判定に失敗 account=${account.id}: ${(e as Error)?.message}`); }
          }
          // ★月の上限に届いた日は、上乗せを外して契約の1日分にそろえる（慣らし運転・冷却で少ない日はそのまま）
          if (capReached && postCount > contractCount) {
            console.log(`[AutoPost] account ${account.id} 月の上限のため上乗せなし（${postCount}→${contractCount}件）`);
            postCount = contractCount;
            pendingDecrement = null;
          }

          // ★R1（2026-09-13）：今日すでに予定・公開されている自動投稿（前日に上限で翌日へ送られた分など）を先に数え、
          //   新規はその差だけ作る。これが無いと翌日へ送った分と新規が重なって、また上限超えになる。
          if (!opts.fillToday) {
            // ★前の晩の回は「明日の分」を数える。朝の回は、前の晩に作った今日の分もここで数える（二重に作らない）
            let alreadyToday = await db.countAccountAutoPostsScheduledToday(account.id, opts.forTomorrow ? 1 : 0).catch(() => 0);
            // ★1日の数を抑えている間は、自動ではない投稿（LINEで送られた文章・担当が入れた告知）もその日の数に入れる（2026-11-01・11-02 告知も）。
            //   数えないと、ご本人の投稿と自動の投稿が同じ日に並び、自動の方が翌日に回されてしまう。
            if (rampCappedHere) alreadyToday += await db.countAccountLinePostsOnDay(account.id, opts.forTomorrow ? 1 : 0).catch(() => 0);
            if (alreadyToday > 0) {
              const before = postCount;
              postCount = Math.max(0, postCount - alreadyToday);
              console.log(`[AutoPost] account ${account.id} ${opts.forTomorrow ? '明日の分がすでに' : '今日すでに'}${alreadyToday}件（翌日へ送られた分・前の晩に作った分など）→ 新規は${before}→${postCount}件`);
              if (postCount === 0) continue;
            }
            if (pendingDecrement === 'deleted') await db.decrementDeletedShortfall(account.id).catch(() => undefined);
            if (pendingDecrement === 'apology') await db.decrementApologyShortfall(account.id).catch(() => undefined);
          }

          // ★当日補充: 今日すでにある分を引いて、残り時間に入る本数だけ作る
          let todayCount = postCount;
          let sameDaySlots: Date[] | null = null;
          let fillTarget = postCount; // 当日補充で「今日そろえる」本数（既存＋置けた枠）
          if (opts.fillToday) {
            // ★自動投稿だけを数える（手動の固定投稿の下書きを「既存」に数えない。2026-09-11 廿日市様）
            const already = await db.countAccountAutoPostsScheduledToday(account.id).catch(() => 0);
            const shortfall = Math.max(0, postCount - already);
            const occupied = shortfall > 0 ? await db.getAccountScheduledTimesToday(account.id).catch(() => [] as Date[]) : [];
            if (fixedHours && shortfall > 0) {
              // ★時刻を決めてあるアカウント（fixedPostHours）：まだ来ていない決めた時刻を前から使い、残りは今まで通り（決めた時刻からも離す）
              const { jstDateString } = await import('../shared/accountRamp');
              const dayTimes = await db.getAccountSlotTimesOnDate(account.id, jstDateString(0)).catch(() => [] as Date[]);
              const nowD = new Date();
              const fixedToday = fixedSlotTimes({ hours: fixedHours, count: shortfall, dayOffset: 0, now: nowD, occupied: dayTimes, gapMinutes: OCCUPIED_GAP_MINUTES });
              sameDaySlots = [...fixedToday, ...buildSameDaySlots(shortfall - fixedToday.length, acctHours, nowD, [...occupied, ...dayTimes, ...fixedToday])];
            } else {
              sameDaySlots = buildSameDaySlots(shortfall, acctHours, new Date(), occupied);
            }
            todayCount = sameDaySlots.length;
            fillTarget = already + todayCount;
            console.log(
              `[AutoPost] 当日補充 user=${user.id} account=${account.id} 上限${postCount} 既存${already} ` +
              `→ ${todayCount}本を配置 (${sameDaySlots.map((t) => new Date(t.getTime() + JST_OFFSET_MS).toISOString().slice(11, 16)).join(' / ') || 'なし'})`,
            );
            if (todayCount === 0) continue;
          }

          // ★Meta AI 呼びかけ投稿は「追加」ではなく契約本数のうちの1件（2026-09-06 三上様指示）。
          //   1日1件のプランでは出さない。当日補充のときは不足分の中で1件を充てる。
          let regularCount = todayCount;
          try {
            const { splitDailyQuota, META_AI_CALL_AUTO_PUBLISH } = await import('../shared/metaAiAsk');
            if (!META_AI_CALL_AUTO_PUBLISH) throw new Error('__skip__'); // ★呼びかけ投稿はAPIで公開しない（下の catch で静かに抜ける）
            const already = await db.countMetaAiAskToday(account.id).catch(() => 0);
            const q = splitDailyQuota(postCount, (user as any).metaAiAskEnabled !== false);
            if (q.call > 0 && already === 0 && todayCount > 0) {
              const project = pinnedProject || eligibleProjects[dayOffset % eligibleProjects.length];
              const made = await scheduleMetaAiCallPost(user.id, project, account.id, eff.autoPostRequireApproval, dayOffset);
              if (made) regularCount = todayCount - 1;
            }
          } catch (e) {
            if (!(e instanceof Error && e.message === '__skip__')) console.error(`[AutoPost] Meta AI呼びかけ投稿の作成に失敗 user=${user.id} account=${account.id}:`, e);
          }

          // ★時刻を決めてあるアカウント：朝の回・前の晩の回は、この回で作る枠の時刻を先に決めておく（i 番目＝i 番目の枠）。
          //   決めた時刻を前から使い（その時刻に投稿があれば次へ）、足りない分は今までの決め方で決めた時刻・既存の投稿から離す。
          let plannedTimes: Date[] | null = null;
          if (fixedHours && !opts.fillToday && regularCount > 0) {
            try {
              const { jstDateString } = await import('../shared/accountRamp');
              const dOff = opts.forTomorrow ? 1 : 0;
              const dayTimes = await db.getAccountSlotTimesOnDate(account.id, jstDateString(dOff));
              plannedTimes = planFixedDaySlots({
                hours: fixedHours, count: regularCount, dayOffset: dOff, now: new Date(), occupied: dayTimes,
                gapMinutes: OCCUPIED_GAP_MINUTES,
                defaultAt: (k) => (opts.forTomorrow ? postingTimeOnDay(k, acctHours, 1) : getNextPostingTime(k, acctHours)),
              });
              console.log(`[AutoPost] 決めてある時刻で配置 account=${account.id} → ${plannedTimes.map((t) => new Date(t.getTime() + JST_OFFSET_MS).toISOString().slice(11, 16)).join(' / ')}`);
            } catch (e) { console.warn(`[AutoPost] 決めてある時刻の配置に失敗（今まで通りに置く） account=${account.id}: ${(e as Error)?.message}`); plannedTimes = null; }
          }
          // ★時刻を決めていないアカウントも、その日すでに置かれている投稿（前の晩に上限で送られてきた分など）から離す（2026-11-28）。
          //   その日にまだ何も無ければ何もしない（今まで通り generateAutoPost の中で決める）。
          // ★2026-12-02：本数が時間帯の数より多いとき（自社アカウントの1日8〜10本）も離す。
          //   getNextPostingTime は時間帯を一巡すると同じ時間帯に重ねて置き、分だけ0〜29でばらすため、
          //   acc12 で 10:28 に2本・13:01と13:02 など、0〜数分差の連投が毎日出ていた（安全運用ルール「25分以上あける」）。
          const hoursLen = (acctHours && acctHours.length > 0 ? acctHours : POSTING_HOURS).length;
          if (!plannedTimes && !fixedHours && !opts.fillToday && regularCount > 0) {
            try {
              const { jstDateString } = await import('../shared/accountRamp');
              const dOff = opts.forTomorrow ? 1 : 0;
              const dayTimes = await db.getAccountSlotTimesOnDate(account.id, jstDateString(dOff));
              if (dayTimes.length > 0 || regularCount > hoursLen) {
                const out: Date[] = [];
                for (let k = 0; k < regularCount; k++) {
                  const base = opts.forTomorrow ? postingTimeOnDay(k, acctHours, 1) : getNextPostingTime(k, acctHours);
                  out.push(nudgeAwayFromOccupied(base, [...dayTimes, ...out], MIN_GAP_MINUTES));
                }
                plannedTimes = out;
                console.log(`[AutoPost] すでにある投稿から離して配置 account=${account.id} 既存${dayTimes.length}件 → ${out.map((t) => new Date(t.getTime() + JST_OFFSET_MS).toISOString().slice(11, 16)).join(' / ')}`);
              }
            } catch (e) { console.warn(`[AutoPost] すでにある投稿から離す配置に失敗（今まで通りに置く） account=${account.id}: ${(e as Error)?.message}`); }
          }
          // 枠 i の時刻（外で決めた時刻が無ければ null＝generateAutoPost の中で今まで通り決める）
          const slotTimeFor = (i: number): Date | null => slotTimeForIndex(i, {
            sameDaySlots, plannedTimes, forTomorrow: !!opts.forTomorrow, tomorrowAt: (k) => postingTimeOnDay(k, acctHours, 1),
          });

          let accFailed = 0;
          // ★保証パスでお届けした件数（お客様への説明に使う。materialDepth の facts.guaranteed）
          let guaranteedHere = 0;

          // ★3案からお選びいただく形（2026-09-22 三上様指示・shared/threeChoice.ts）。
          //   2日続けて公開に至らなかったアカウントは、最初の枠だけ1案ではなく3案を作る。
          //   3案は「1つの枠に対する選択肢」で、公開されるのは選ばれた1件だけ。契約本数は増やさない。
          let startIndex = 0;
          if (!opts.fillToday && regularCount > 0) {
            try {
              const { decideChoiceMode } = await import('./threeChoiceMode');
              const decision = await decideChoiceMode(account.id, eff.autoPostRequireApproval);
              console.log(`[AutoPost] 3案の判定 account=${account.id}: ${decision.note}`);
              if (decision.on) {
                const { newChoiceGroupId, CHOICE_ANGLE_IDS, CHOICE_COUNT } = await import('../shared/threeChoice');
                const { jstDateString } = await import('../shared/accountRamp');
                const groupId = newChoiceGroupId(account.id, jstDateString(opts.forTomorrow ? 1 : 0));
                const project = pinnedProject || eligibleProjects[dayOffset % eligibleProjects.length];
                let made = 0;
                for (let k = 0; k < CHOICE_COUNT; k++) {
                  // 同じ枠ですでに作った案（前の案と同じ話題を主役にしないため）
                  const siblingTexts: string[] = await db.getChoiceGroupContents(groupId).catch(() => [] as string[]);
                  // 枠は1つなので作り直しは2回まで（時間を掛けすぎない）
                  let ok = false;
                  const rk = rejectKey(user.id, account.id, 100 + k);
                  clearReject(rk);
                  for (let attempt = 1; attempt <= 2 && !ok; attempt++) {
                    ok = await generateAutoPost(
                      user.id, project, typeIdx, purposeIdx, account.id, 0,
                      true, acctHours, eff.postLength, slotTimeFor(0),
                      lastRejectReason.get(rk) ?? null, attempt === 2, false,
                      { choiceGroupId: groupId, forcedAngleId: CHOICE_ANGLE_IDS[k], choiceIndex: k, siblingTexts },
                    );
                  }
                  clearReject(rk);
                  if (ok) { made++; generated++; }
                  await new Promise((r) => setTimeout(r, 2000));
                }
                if (made >= 2) {
                  startIndex = 1;               // 最初の枠は3案で埋まった
                  anyApproval = true;           // 承認カードを必ずお送りする
                  console.log(`[AutoPost] 3案をご用意 account=${account.id} ${made}案（group=${groupId}）`);
                } else {
                  // ★1案しか作れなかったときは印を外し、今までどおりの1件として扱う。
                  //   印が残ったままだと「選択肢」とみなされ、自動公開の対象から外れたまま
                  //   誰にも選ばれずに消える（「見送らなければ公開」の方で起きる）。
                  const cleared = await db.clearChoiceGroup(groupId).catch(() => 0);
                  if (made === 1) { startIndex = 1; anyApproval = true; }
                  console.warn(`[AutoPost] 3案を作れず account=${account.id}（${made}案・印を${cleared}件外した）→ 通常の1件として扱う`);
                }
              }
            } catch (e) {
              console.warn(`[AutoPost] 3案の判定・作成に失敗 account=${account.id}: ${(e as Error)?.message}`);
            }
          }

          // ★作り直しの前に「その枠はもう保存されているか」を確かめる（2026-10-04 比嘉様 acc26）。
          //   作れなかったと判定されても実は保存されていた場合に、同じ枠をもう1件作らない。
          const loopIdBefore = await db.getMaxScheduledPostId().catch(() => 0);
          const countSavedInLoop = async (): Promise<number> =>
            loopIdBefore ? await db.countAccountAutoPostsSinceId(account.id, loopIdBefore).catch(() => -1) : -1;
          // ★同じアカウントで当日補充・「今すぐ作る」が同時に動いていると、相手の投稿まで「保存済み」と数えて
          //   枠を飛ばしてしまう。同時に動いている間は数えない（作れたかは generateAutoPost の戻り値だけで見る）。
          // ★学習の枠（2026-10-07 三上様「Moveactの店舗をもっと投稿数を増やして、リーチが取れる投稿の傾向を取れるように」）。
          //   最後の learningN 枠を「1つの条件だけ変えた投稿」にし、時刻はその日の枠のあいだでいちばん空いている所の真ん中に置く。
          //   当日補充では作らない（時刻を詰めると連投になる）。置けない枠は作らない（本数を減らす）。
          let learningStart = Number.POSITIVE_INFINITY;
          let learningTimes: Date[] = [];
          if (!opts.fillToday && learningN > 0 && regularCount - startIndex > 0) {
            try {
              const { learningSlotTimes } = await import('../shared/learningAccounts');
              const { jstDateString } = await import('../shared/accountRamp');
              const want = Math.min(learningN, regularCount - startIndex);
              const normal = regularCount - want;
              const hrs = acctHours && acctHours.length > 0 ? acctHours : POSTING_HOURS;
              const usedHours = Array.from({ length: normal }, (_, k) => {
                if (plannedTimes?.[k]) return new Date(plannedTimes[k].getTime() + JST_OFFSET_MS).getUTCHours();
                const list = k >= hrs.length && hrs.length < 4 ? [...hrs, 12] : hrs;
                return list[k % list.length];
              });
              const earliest = Date.now() + 10 * 60_000;
              learningTimes = learningSlotTimes(usedHours, want, jstDateString(opts.forTomorrow ? 1 : 0))
                .map((t) => new Date(t.getTime() + Math.floor(Math.random() * 10) * 60_000))
                .filter((t) => t.getTime() >= earliest);
              regularCount = normal + learningTimes.length;
              learningStart = normal;
              console.log(`[AutoPost] 学習の枠 account=${account.id} ${learningTimes.length}/${want}本 → ${learningTimes.map((t) => new Date(t.getTime() + JST_OFFSET_MS).toISOString().slice(11, 16)).join(' / ') || 'なし'}`);
            } catch (e) { console.warn(`[AutoPost] 学習の枠を置けませんでした account=${account.id}: ${(e as Error)?.message}`); learningTimes = []; learningStart = Number.POSITIVE_INFINITY; regularCount = Math.max(startIndex, regularCount - learningN); }
          }

          activeSlotLoops.set(account.id, (activeSlotLoops.get(account.id) ?? 0) + 1);
          try {
          for (let i = startIndex; i < regularCount; i++) {
            const learningTrial = i >= learningStart
              ? (await import('../shared/learningAccounts')).trialFor(account.id, i - learningStart)
              : null;
            const learningAt = learningTrial ? learningTimes[i - learningStart] : null;
            if (learningTrial) console.log(`[AutoPost] 学習の試し account=${account.id} slot=${i} → ${learningTrial.key}（${learningTrial.label}）`);
            const project = pinnedProject || eligibleProjects[(dayOffset + i) % eligibleProjects.length];
            const savedBeforeSlot = await countSavedInLoop();
            const slotAlreadySaved = async (): Promise<boolean> => {
              if (savedBeforeSlot < 0 || (activeSlotLoops.get(account.id) ?? 0) > 1) return false;
              return (await countSavedInLoop()) > savedBeforeSlot;
            };

            // ★他店の当たり型の試し（2026-09-28 三上様指示・shared/hitPatterns.ts）。
            //   試しのアカウントだけ、契約の本数より後ろの枠（4本目・5本目）を当たり型で作る。契約の3本は今までどおり。
            let hitPatternId: number | null = null;
            try {
              const { isHitPatternSlot, businessGroupOf } = await import('../shared/hitPatterns');
              if (!opts.fillToday && !learningTrial && isHitPatternSlot(account.id, i, contractCount) && !(await import('../shared/accountRecovery')).inRecovery(account.id)) {
                const { looksLikeRecruiting } = await import('../shared/recruitingPost');
                const { pickHitPatternId } = await import('./hitPatterns');
                hitPatternId = await pickHitPatternId(account.id, businessGroupOf((project as any).businessType, { recruiting: looksLikeRecruiting(project as any) }));
                console.log(`[AutoPost] 当たり型の枠 account=${account.id} slot=${i} → ${hitPatternId ?? '型なし（通常の切り口）'}`);
              }
            } catch (e) { console.warn(`[AutoPost] 当たり型を選べませんでした account=${account.id}: ${(e as Error)?.message}`); }

            // ★Threads の機能の投稿（2026-09-28 三上様指示・shared/threadsFeatures.ts）。
            //   試しのアカウントだけ、2本目を曜日で決めた機能（火=アンケート・金=答えを隠すクイズ）で作る。本数は変えない。
            let feature: import('../shared/threadsFeatures').FeatureKind | null = null;
            try {
              const { featureForSlot } = await import('../shared/threadsFeatures');
              const day = opts.forTomorrow ? new Date(Date.now() + 86400_000) : new Date();
              feature = !opts.fillToday && !hitPatternId && !learningTrial ? featureForSlot(account.id, i, day) : null;
              if (feature) console.log(`[AutoPost] Threadsの機能の枠 account=${account.id} slot=${i} → ${feature}`);
            } catch (e) { console.warn(`[AutoPost] 機能の枠を判定できませんでした account=${account.id}: ${(e as Error)?.message}`); }

            // ★品質ガードで落ちた日に「投稿ゼロ」で終わらせない（2026-09-08 比嘉先生の当日補充で
            //   1回目が健康表現ガードに落ち、generated=0 のまま終わっていた）。最大3回まで作り直す。
            let success = false;
            const rk = rejectKey(user.id, account.id, i);
            clearReject(rk);
            // ★1か所だけ変えた投稿の比べ（2026-11-13 三上様「進めて」・shared/oneSpotVariant.ts）。
            //   学習用の自社3アカウントだけ、その日の最後の枠（上乗せの枠）で、自分の当たり投稿を1か所だけ変えて出す。
            //   元にできる投稿が無い・作れないときは、下の通常の作り方（当たり型）にそのまま進む。
            try {
              const os = await import('../shared/oneSpotVariant');
              if (!opts.fillToday && !learningTrial && os.isOneSpotSlot(account.id, i, contractCount, postCount)) {
                const osv = await import('./oneSpotVariant');
                const source = await osv.pickOneSpotSource(account.id);
                let made = source ? await osv.makeOneSpotVariant(source) : null;
                // 何のお店か分からない投稿は1か所変えでも出さない（2026-12-15 金光の雑談が検査を通らずに出ていた）
                if (made) {
                  const bi = await import('../shared/businessIdentity');
                  const words = bi.coreServiceWords(project as any);
                  if (bi.identityApplies(project as any) && words.length > 0 && !bi.hasBusinessIdentity(made.text, words)) {
                    console.log(`[AutoPost] 1か所変え：何のお店か入っていないので使わない account=${account.id}`);
                    made = null;
                  }
                }
                if (source && made && !(await slotAlreadySaved())) {
                  const postId = await db.createScheduledPostReturningId({
                    userId: user.id,
                    projectId: project.id,
                    threadsAccountId: account.id,
                    scheduledAt: slotTimeFor(i) ?? getNextPostingTime(i, acctHours),
                    postContent: made.text,
                    status: eff.autoPostRequireApproval ? 'awaiting_approval' : 'pending',
                    source: 'auto',
                    angle: 'one_spot',
                    experimentKey: os.oneSpotExperimentKey(source.spot),
                    postLength: eff.postLength,
                  } as any);
                  await osv.recordOneSpotVariant({ accountId: account.id, source, changedFrom: made.changedFrom, changedTo: made.changedTo, variantText: made.text, scheduledPostId: postId || null })
                    .catch((e) => console.warn(`[AutoPost] 1か所変えの記録に失敗 account=${account.id}: ${(e as Error)?.message}`));
                  console.log(`[AutoPost] 1か所だけ変えた投稿 account=${account.id} slot=${i} 場所=${source.spot} 元=${source.threadsPostId}（普段の${source.ratio}倍）`);
                  success = true;
                } else {
                  console.log(`[AutoPost] 1か所変えの枠 account=${account.id} slot=${i} → ${source ? '作れず' : '元にできる投稿なし'}（通常の作り方へ）`);
                }
              }
            } catch (e) { console.warn(`[AutoPost] 1か所変えをとばしました account=${account.id}: ${(e as Error)?.message}`); }
            // ★言葉の試し（2026-12-04 三上様「言葉の試しを学習用アカウントで進めて」・shared/wordTrial.ts）。
            //   学習用の自社3アカウントだけ、上乗せのある日の3本目（当たり型の枠）で、同じ悩みを違う言い方の1行で出す。
            //   ふだんの検査をすべて通す（generateAutoPost）。書けなければ下の通常の作り方（当たり型）にそのまま進む。
            try {
              const wt = await import('../shared/wordTrial');
              if (!success && !opts.fillToday && !learningTrial && wt.isWordTrialSlot(account.id, i, contractCount, postCount)) {
                const turn = await (await import('./wordTrial')).pickWordTrialTurn(account.id, project as any);
                if (turn) {
                  const trial = wt.wordTrialFor(turn.themeId, turn.index, turn.theme, turn.wording);
                  for (let attempt = 1; attempt <= 3 && !success; attempt++) {
                    if (await slotAlreadySaved()) { success = true; break; }
                    success = await generateAutoPost(
                      user.id, project, typeIdx, purposeIdx, account.id, i, eff.autoPostRequireApproval, acctHours, eff.postLength,
                      slotTimeFor(i), lastRejectReason.get(rk) ?? null, false, false, { learningTrial: trial },
                    );
                  }
                  if (!success) {
                    clearReject(rk);
                    await (await import('./wordTrial')).markWordingFailed(turn.themeId, turn.index).catch(() => undefined);
                  }
                }
                console.log(`[AutoPost] 言葉の試しの枠 account=${account.id} slot=${i} → ${turn ? `お題「${turn.theme}」言い方「${turn.wording}」${success ? '作成' : '書けず（通常の作り方へ）'}` : 'お題を作れず（通常の作り方へ）'}`);
              }
            } catch (e) { console.warn(`[AutoPost] 言葉の試しをとばしました account=${account.id}: ${(e as Error)?.message}`); }
            // ★ツリーの利点を生かした投稿の試し（2026-11-21 三上様・shared/treeDesign.ts）。
            //   学習用の自社3アカウントだけ、期間中は上乗せの1本目の枠を、ツリー向けの3つの型（BEST3／Q&A／言い切り→理由）で日替わりに書く
            //   （試しの仕組み＝検査は通常どおり）。3回書けなければ、下の通常の作り方（当たり型）にそのまま進む
            //   （11/21 試し書き：金光は2回では通らなかった）。公開のときの分け方は scheduledPostExecutor 側。
            try {
              const td = await import('../shared/treeDesign');
              if (!success && !opts.fillToday && !learningTrial && td.isTreeDesignSlot(account.id, i, contractCount, postCount)) {
                const design = td.treeDesignFor(account.id);
                for (let attempt = 1; attempt <= 3 && !success; attempt++) {
                  if (await slotAlreadySaved()) { success = true; break; }
                  success = await generateAutoPost(
                    user.id, project, typeIdx, purposeIdx, account.id, i, eff.autoPostRequireApproval, acctHours, eff.postLength,
                    slotTimeFor(i), lastRejectReason.get(rk) ?? null, false, false, { learningTrial: design },
                  );
                }
                console.log(`[AutoPost] ツリー設計の枠 account=${account.id} slot=${i} 型=${design.key} → ${success ? '作成' : '書けず（通常の作り方へ）'}`);
                if (!success) clearReject(rk);
              }
            } catch (e) { console.warn(`[AutoPost] ツリー設計の枠をとばしました account=${account.id}: ${(e as Error)?.message}`); }
            // ★写真・動画を付ける回（2026-10-26・プロ以上・1日1本・同じものは2週間あける）。その日の1本目（21時の枠）に付ける
            let mediaItem: { id: number; kind: string; description: string | null } | null = null;
            if (i === 0 && !learningTrial && !hitPatternId && !feature) {
              try {
                const mi = await import('./mediaItems');
                const { MEDIA_POSTS } = await import('../shared/mediaPosts');
                if ((await mi.mediaPostsToday(user.id, account.id)) < MEDIA_POSTS.perDay) mediaItem = await mi.pickMediaForUser(user.id, account.id);
                if (mediaItem) console.log(`[AutoPost] 写真・動画つきの回 account=${account.id} media=${mediaItem.id}（${mediaItem.kind}）`);
              } catch (e) { console.warn(`[AutoPost] 写真・動画の選択をとばしました: ${(e as Error)?.message}`); }
            }
            for (let attempt = 1; attempt <= 3 && !success; attempt++) {
              if (attempt > 1 && await slotAlreadySaved()) {
                console.warn(`[AutoPost] slot=${i} は保存済みのため作り直さない account=${account.id}`);
                success = true;
                break;
              }
              const hint = lastRejectReason.get(rk) ?? null;
              success = await generateAutoPost(
                user.id,
                project,
                typeIdx,
                purposeIdx,
                account.id,
                i,
                eff.autoPostRequireApproval,
                acctHours,
                eff.postLength,
                learningAt ?? slotTimeFor(i),
                hint,
                attempt === 3,
                false,
                learningTrial ? { learningTrial } : hitPatternId ? { hitPatternId } : feature ? { feature } : mediaItem ? { mediaItem } : {},
              );
              if (!success && attempt < 3) console.log(`[AutoPost] user=${user.id} account=${account.id} slot=${i} 作り直し ${attempt + 1}回目${hint ? '（前回の理由を渡す）' : ''}`);
            }

            // ★意味が通らない文で3回目が落ちた枠は、別の話題であと2回作り直す（2026-12-03 三上様「1で進めて」）。
            //   以前は3回目を「最後なので通す」としており、検査で見つけたおかしい文がそのまま出ていた。本数は減らさない。
            if (!success && !learningTrial && lastRejectGuard.get(rk) === 'coherence') {
              const OTHER_TOPIC_HINT = '- ここまでの話題・書き出しをやめ、まったく別の話題で、短い文だけで書く。1文ごとに意味が通るかを確かめる。';
              for (let k = 1; k <= 2 && !success; k++) {
                if (await slotAlreadySaved()) { success = true; break; }
                console.log(`[AutoPost] 意味が通らない文のため、別の話題で作り直し ${k}/2 account=${account.id} slot=${i}`);
                success = await generateAutoPost(
                  user.id, project, typeIdx + k, purposeIdx + k, account.id, i,
                  eff.autoPostRequireApproval, acctHours, eff.postLength,
                  learningAt ?? slotTimeFor(i),
                  [lastRejectReason.get(rk) ?? '', OTHER_TOPIC_HINT].filter(Boolean).join('\n'),
                  true, false,
                );
              }
            }

            // ★契約本数の保証（2026-09-18 三上様指示「プロプランであれば必ず3投稿できるように」）。
            //   3回作り直しても書けなかった枠を捨てない。材料が尽きて同じ言い回しへ戻るのが原因なので、
            //   まだ投稿に使っていない材料を名指しで渡して、もう1回だけ書かせる。
            //   ここで作った投稿は必ず承認カードになる（黙って似た投稿を公開しない）。
            if (!success && await slotAlreadySaved()) {
              console.warn(`[AutoPost] slot=${i} は保存済みのため保証パスに進まない account=${account.id}`);
              success = true;
            }
            // ★自社アカウント（shared/accountStyle.ts strictAccount・2026-11-26）は、3回で書けなければ
            //   地元への問いかけで2回まで作り直す。それでも書けなければその枠は出さない（保証パス＝承認カードにも回さない）
            //   ★12/4 三上様「関係のない投稿ばかり」：埋め合わせを地元の会話にすると玉島は半分が雑談になっていた。
            //   1回目は体の使い方のコツ（回復期間の指示でも認めている形）。2回目は、地元の会話が1日の上限に
            //   達していなければ地元の会話（町か体に寄せる）、達していればもう一度コツ
            if (!success && !learningTrial && (await import('../shared/accountStyle')).strictAccount(account.id)) {
              const TIP_HINT = '- 店の宣伝・実績・予約の話にしない。暮らしの場面（座る・寝る・家事・抱っこ・運転など）で、自宅でできる体の使い方のコツを1つだけ、短く具体的に書く。効果は言い切らない。';
              const LOCAL_HINT = '- 店の宣伝・実績にしない。地元の道・場所・名物・方言を名前を出して聞くか、暮らしの場面の体のこと（寝る向き・座り方など）を、地元の人に1つだけ問いかける短い投稿にする。';
              for (let k = 1; k <= 2 && !success; k++) {
                if (await slotAlreadySaved()) { success = true; break; }
                const recentNow = await db.getRecentAngles(account.id, 12).catch(() => [] as string[]);
                // 地元の会話は直近7日で2本まで（shared/businessIdentity.ts・2026-12-14）
                const ltWeek = await (async () => {
                  try {
                    const bi = await import('../shared/businessIdentity');
                    const at = slotTimeFor(i) ?? new Date();
                    const { end } = bi.jstDayRange(at);
                    const rows = await db.getAccountPostsBetween(account.id, new Date(end.getTime() - bi.LOCAL_TALK_WEEKLY_DAYS * 86400_000), end);
                    if (localTalkPlanFor(account.id)?.capped) return false; // 自社の2店は週の上限なし（3本に1本の上限だけ）
                    return bi.localTalkWeeklyCapped(bi.dayAndWeekCounts(rows, at).localTalkInWeek);
                  } catch { return true; }
                })();
                const useLocal = k === 2 && !ltWeek && !localTalkCapped(localTalkPlanFor(account.id), recentNow);
                console.log(`[AutoPost] 自社アカウント：${useLocal ? '地元への問いかけ' : '体の使い方のコツ'}で作り直し ${k}/2 account=${account.id} slot=${i}`);
                success = await generateAutoPost(
                  user.id, project, typeIdx, purposeIdx, account.id, i,
                  eff.autoPostRequireApproval, acctHours, eff.postLength,
                  learningAt ?? slotTimeFor(i),
                  [lastRejectReason.get(rk) ?? '', useLocal ? LOCAL_HINT : TIP_HINT].filter(Boolean).join('\n'),
                  true, false,
                  { forcedAngleId: useLocal ? 'local_talk' : 'pro_tip' },
                );
              }
              if (!success) {
                console.warn(`[AutoPost] 自社アカウント：NGの形しか書けず、この枠は出さない account=${account.id} slot=${i}`);
                clearReject(rk);
                continue;
              }
            }
            // ★学習の枠は契約の外なので、書けなければそのまま見送る（保証パス・翌日の補填に回さない）
            if (!success && learningTrial) {
              console.log(`[AutoPost] 学習の枠を書けず見送り account=${account.id} slot=${i}（${learningTrial.key}）`);
              clearReject(rk);
              await new Promise(r => setTimeout(r, 2000));
              continue;
            }
            if (!success) {
              try {
                const { unusedMaterials } = await import('../shared/materialDepth');
                const recent = await db.getRecentPostContents(account.id, 10, 1).catch(() => [] as string[]);
                const unused = unusedMaterials(project, recent, 4);
                const guaranteeHint = [
                  lastRejectReason.get(rk) ?? '',
                  unused.length > 0
                    ? `- まだ投稿に使っていない材料がある。次のどれか1つだけを主役にして書く：\n${unused.map((u) => `  ・${u}`).join('\n')}`
                      // ★2026-09-21：材料を渡しても「寝る前5分で翌日が変わるワザ」のような
                      //   どの店でも書ける一般論に逃げ、自然さ2/5で落ちて枠ゼロになっていた（香取様 acc21）。
                      //   実際にあった一件を、その場面のまま書かせる。
                      + '\n- ★一般論・豆知識・「〜のコツ」にしない。上の材料に書かれている'
                      + '「誰が・どうなって・どうしたか」を、その順番のまま短く書くこと。'
                      + '材料に無い効果や結果は足さない。'
                    : '- これまでと違う入り方（季節・お客様との会話・よくある質問）から書く。',
                  '- 直近の投稿に出てきた言葉・決め台詞・実績の数字は使わない。信条（主張）もそのまま書かない。',
                ].filter(Boolean).join('\n');
                // ★2026-10-05 三上様「こちらで勝手に文章を作っていて、自動チェックで公開されませんでしたと言うのは論外」。
                //   保証パスが1回で落ちると枠が消えていた。落ちた理由を渡して最大3回まで書き直し、
                //   最後の1回は「登録内容だけで書く短い1本」（効果・体験談・数字・作り話の入りようがない形）にする。
                //   ガードは緩めない。書き方を、ガードに掛からない形へ寄せていく。
                const SAFE_LAST_HINT = [
                  '- ★最後の1本。登録されているお店の情報（店名・地域・営業時間・どんな方が来ているか・お店の考え）だけで、60〜120字の短い投稿を書く。',
                  '- 効果・改善・体の変化・お客様の体験談・数字・価格・無料の申し出・登録に無い出来事は、1つも書かない。',
                  '- 例の形：「（地域）の（店名）です。（どんな方が来ているか）。（お店の考えを自分の言葉で一文）。」',
                ].join('\n');
                const GUARANTEE_TRIES = 3;
                for (let g = 1; g <= GUARANTEE_TRIES && !success; g++) {
                  if (g > 1 && await slotAlreadySaved()) { success = true; break; }
                  const hintNow = g === 1
                    ? guaranteeHint
                    : [lastRejectReason.get(rk) ?? '', g === GUARANTEE_TRIES ? SAFE_LAST_HINT : guaranteeHint].filter(Boolean).join('\n');
                  console.log(`[AutoPost] 保証パス ${g}/${GUARANTEE_TRIES} user=${user.id} account=${account.id} slot=${i}（未使用の材料 ${unused.length}件）`);
                  success = await generateAutoPost(
                    user.id, project, typeIdx, purposeIdx, account.id, i,
                    eff.autoPostRequireApproval, acctHours, eff.postLength,
                    slotTimeFor(i),
                    hintNow, true, true,
                  );
                }
                if (!success) {
                  success = await retrySameDayTopic({
                    lastGuard: () => lastRejectGuard.get(rk),
                    lastReason: () => lastRejectReason.get(rk),
                    lastHint: SAFE_LAST_HINT,
                    alreadySaved: slotAlreadySaved,
                    generate: (h) => generateAutoPost(
                      user.id, project, typeIdx, purposeIdx, account.id, i,
                      eff.autoPostRequireApproval, acctHours, eff.postLength,
                      slotTimeFor(i),
                      h, true, true,
                    ),
                  });
                }
                if (success) {
                  guaranteedHere++;
                  anyApproval = true; // 承認カードを作ったので、まとめの案内を必ず送る
                  console.log(`[AutoPost] 保証パスでお届け user=${user.id} account=${account.id} slot=${i}（承認カード）`);
                } else {
                  console.warn(`[AutoPost] 保証パスでも書けず user=${user.id} account=${account.id} slot=${i} → 明日の生成で補填`);
                }
              } catch (e) {
                console.warn(`[AutoPost] 保証パスに失敗 user=${user.id} account=${account.id} slot=${i}: ${(e as Error)?.message}`);
              }
            }
            clearReject(rk);

            if (success) {
              generated++;
              typeIdx = (typeIdx + 1) % POST_TYPES.length;
              purposeIdx = (purposeIdx + 1) % PURPOSES.length;
            } else {
              failed++;
              accFailed++;
            }

            // Small delay between generations to avoid API rate limits
            await new Promise(r => setTimeout(r, 2000));
          }
          } finally {
            const left = (activeSlotLoops.get(account.id) ?? 1) - 1;
            if (left > 0) activeSlotLoops.set(account.id, left); else activeSlotLoops.delete(account.id);
          }

          // ★前の晩に作った分に「明日の分」の印を付ける（日をまたいでも見送りにしない・2026-09-24）
          if (opts.forTomorrow) {
            try {
              const { jstDateString } = await import('../shared/accountRamp');
              const marked = await db.markForDate(account.id, acctIdBefore, jstDateString(1));
              console.log(`[AutoPost] 前の晩に明日の分 account=${account.id} ${marked}件（確認は${reviewHour}時ごろ）`);
            } catch (e) { console.warn(`[AutoPost] 明日の分の印に失敗 account=${account.id}: ${(e as Error)?.message}`); }
          }

          // ★落ちた枠の数を記録（翌朝の自動補填に使う）。朝の生成は上書き、当日補充は同じ日なら足す。
          //   前の晩の回では記録しない（翌朝6時の回が今日の不足を数えて作り直す）
          if (!opts.forTomorrow) try {
            const { jstDateString, dateColToJst, sameDayShortfall } = await import('../shared/accountRamp');
            const today = jstDateString(0);
            if (!opts.fillToday) {
              await db.updateThreadsAccount(account.id, { shortfallDate: today, shortfallCount: accFailed } as any);
            } else {
              // 当日補充のあとは「今日まだ足りない数」に置き換える（回数の累計にしない。翌朝の自動補填の元になる）
              // ★数えるのは「置けた枠のうち作れなかった数」だけ。夜遅いお申し込みで時間が足りず置かなかった枠は
              //   不足に数えない。数えていたため、翌朝に1件足されて契約より多く出ていた
              //   （2026-09-26 川邊様 acc34：9/25 23:08 に2枠だけ置けた→翌日 自動4件）。
              const have = await db.countAccountAutoPostsScheduledToday(account.id).catch(() => 0);
              await db.updateThreadsAccount(account.id, { shortfallDate: today, shortfallCount: sameDayShortfall(fillTarget, have) } as any);
            }
            void dateColToJst;
            userFailed += accFailed;
            if (accFailed > 0) console.log(`[AutoPost] account ${account.id} 届かなかった枠 ${accFailed}件 → 明日の生成で自動補填`);
            if (guaranteedHere > 0) console.log(`[AutoPost] account ${account.id} 保証パスでお届け ${guaranteedHere}件（承認カード・お店の情報の追記をお願いする対象）`);
          } catch (e) { console.warn(`[AutoPost] 不足分の記録に失敗 account=${account.id}: ${(e as Error)?.message}`); }

          // ★2日続けて1本も届かなかったら、お詫びして「これを送ってください」とお願いする
          //   （2026-09-21 三上様指示）。黙って翌日へ回すと、お客様からは
          //   「投稿が来ていません」というお問い合わせになる（香取様・9/10 と 9/21 の2度）。
          if (!opts.fillToday && !opts.forTomorrow) {
            try {
              const { runZeroPostCheck } = await import('./zeroPostApology');
              // 追記のお願いは、そのアカウントが実際に使う「お店の情報」に対して出す
              const projectForAccount = pinnedProject || eligibleProjects[dayOffset % eligibleProjects.length];
              await runZeroPostCheck(account.id, user.id, projectForAccount, contractCount);
            } catch (e) { console.warn(`[AutoPost] 連続ゼロの確認に失敗 account=${account.id}: ${(e as Error)?.message}`); }
          }

        }

        // Update rotation indices
        await db.updateUserAutoPostIndices(user.id, typeIdx, purposeIdx);

        // ★朝6時の回で枠が足りなかったら、カードを送る前にこの場で1度だけ作り直す
        //   （2026-11-28 三上様「3つまとめて送るようにして」）。
        //   以前は朝の点検（scripts/ops/fill-shortfall.mts）が後から足し、そのたびに承認カードが別に届いた。
        //   岩根様 acc25 11/28：6:07に1件、6:33に1件と分かれて届き「いつもは3件まとめてなのに」とお問い合わせ。
        //   作り直した分も postIdBefore より後の番号なので、下の案内に1通でまとめて入る。
        //   ★契約の本数にそろうまで最大3回くり返す（2026-11-28 三上様「ちゃんと数は合わせて」）。
        //   1回ごとに当日補充が「今日まだ足りない数」を shortfallCount に書き直すので、それが0になったら止める。
        if (!opts.fillToday && !opts.forTomorrow && userFailed > 0) {
          const { jstDateString, dateColToJst } = await import('../shared/accountRamp');
          const remaining = async (): Promise<number> => {
            const accts = await db.getActiveThreadsAccounts(user.id).catch(() => [] as any[]);
            const today = jstDateString(0);
            return (accts as any[]).reduce((sum, a) => sum + (dateColToJst(a.shortfallDate) === today ? Number(a.shortfallCount ?? 0) : 0), 0);
          };
          let left = userFailed;
          for (let round = 1; round <= 3 && left > 0; round++) {
            try {
              console.log(`[AutoPost] user ${user.id} 届かなかった枠 ${left}件 → カードを送る前にこの場で作り直す（${round}回目）`);
              const r = await processAutoPostGeneration({ onlyUserId: user.id, fillToday: true, skipApprovalNotify: true });
              if (r.generated > 0) generated += r.generated;
              left = await remaining();
            } catch (e) { console.warn(`[AutoPost] 朝の回の作り直しに失敗 user=${user.id}: ${(e as Error)?.message}`); break; }
          }
          if (left > 0) console.warn(`[AutoPost] user ${user.id} 3回作り直してもまだ ${left}件足りない（朝の点検で理由を見る）`);
        }

        // ★承認モードONのユーザーには、作成した直後に1通だけまとめて案内する。
        //   予定時刻を過ぎるまで気づけず投稿がゼロになる、という事故を防ぐため。
        //   メール内で本文を読み、そのまま承認できる（ログイン不要）。
        if (anyApproval && !opts.skipApprovalNotify) {
          try {
            const fresh = await db.getRecentAwaitingApprovalPosts(user.id, 30, postIdBefore);
            const owner = fresh.length > 0 ? await db.getUserById(user.id) : null;
            if (fresh.length > 0 && owner?.email) {
              const { sendApprovalDigestEmail } = await import('./approvalEmail');
              await sendApprovalDigestEmail({
                to: owner.email,
                userId: user.id,
                posts: fresh.map((p) => ({ id: p.id, postContent: p.postContent, scheduledAt: p.scheduledAt, choiceGroupId: (p as any).choiceGroupId ?? null })),
              });
              console.log(`[AutoPost] 承認依頼メール送信: user=${user.id} ${fresh.length}件`);
            }
            // LINE連携済みなら連携者全員にLINEでも通知（複数人管理対応。
            // 承認ボタンは既存のワンタップ承認URLを開くだけ）
            if (fresh.length > 0) {
              try {
                const { getLineUserIdsForUser } = await import('./db');
                const lineIds = await getLineUserIdsForUser(user.id);
                if (lineIds.length > 0) {
                  const { sendApprovalPush } = await import('./lineNotify');
                  const { createApprovalToken } = await import('./approvalToken');
                  const base = process.env.APP_BASE_URL || 'https://threads-studio.com';
                  const posts = fresh.map((p) => ({ id: p.id, postContent: p.postContent, scheduledAt: p.scheduledAt, threadsAccountId: (p as any).threadsAccountId, choiceGroupId: (p as any).choiceGroupId ?? null, angle: (p as any).angle ?? null, pollOptions: (p as any).pollOptions ?? null }));
                  const urlFor = (postId: number) => `${base}/api/post-approval?token=${createApprovalToken(postId, user.id, 'approve')}`;
                  let sentCount = 0;
                  for (const lineId of lineIds) {
                    const sent = await sendApprovalPush(lineId, posts, urlFor);
                    if (sent) sentCount++;
                  }
                  if (sentCount > 0) console.log(`[AutoPost] 承認依頼LINE送信: user=${user.id} ${fresh.length}件×${sentCount}人`);
                }
              } catch (e) {
                console.error(`[AutoPost] 承認依頼LINE送信失敗 user=${user.id}:`, e);
              }
            }
          } catch (e) {
            console.error(`[AutoPost] 承認依頼メール送信失敗 user=${user.id}:`, e);
          }
        }

      } catch (error) {
        console.error(`[AutoPost] Error processing user ${user.id}:`, error);
        failed++;
      }
    };
    const concurrency = opts.onlyUserId ? 1 : Math.max(1, Math.min(8, Number(process.env.AUTO_POST_CONCURRENCY || 4)));
    const queue = [...users];
    const startedAt = Date.now();
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async (_, w) => {
      await new Promise((r) => setTimeout(r, w * 3000));
      while (queue.length > 0) {
        const u = queue.shift();
        if (u) await processUser(u);
      }
    }));
    console.log(`[AutoPost] 並列${concurrency}で${users.length}人を処理（${Math.round((Date.now() - startedAt) / 60000)}分）`);

    console.log(`[AutoPost] Complete: ${processed} processed, ${generated} generated, ${failed} failed`);
  } catch (error) {
    console.error('[AutoPost] Fatal error:', error);
  }

  return { processed, generated, failed };
}

/**
 * ★お申し込み・連携・自動投稿ONの直後に呼ぶ「今日の分をいま作る」。
 *
 * 呼び出し元（どれか1つで条件がそろった瞬間に動く。何度呼んでも今日の不足分しか作らない）:
 *   ・決済完了（UnivaPay webhook）
 *   ・Threadsアカウント連携
 *   ・お店の情報の登録完了
 *   ・設定で自動投稿をON／回数を増やした
 * 条件がそろっていなければ何もしない（getAutoPostEligibleUsers が0件を返す）。
 * 本体の処理を待たせないよう、呼び出し側は await せず投げっぱなしにしてよい。
 */
/**
 * ★Meta AI 呼びかけ投稿を1日1件つくる（shared/metaAiAsk.ts の buildMetaAiCallPost）。
 *   本文は「@meta.ai ＋ 依頼文」だけ。10:00〜11:00 JST に出す（実測で朝〜昼の投稿が伸びた）。
 *   その日すでにあれば作らない。当日補充で時間を過ぎていれば、いまから30分後（21時まで）。
 */
async function scheduleMetaAiCallPost(
  userId: number,
  project: any,
  threadsAccountId: number,
  requireApproval: boolean,
  dayIndex: number,
): Promise<boolean> {
  const already = await db.countMetaAiAskToday(threadsAccountId).catch(() => 0);
  if (already > 0) return false;
  // ★アカウントごとの書かない言葉（acc10「マシン」）は、業種などから外してから作る（2026-10-18）
  project = scrubProjectForAccount(threadsAccountId, project);
  const { buildMetaAiCallPost, META_AI_CALL_ANGLE } = await import('../shared/metaAiAsk');
  let menu: string[] | null = null;
  try {
    const cr = (project as any).counselingResult ? JSON.parse((project as any).counselingResult) : null;
    menu = Array.isArray(cr?.menu) ? cr.menu : null;
  } catch { menu = null; }
  const text = buildMetaAiCallPost({
    storeName: (project as any).storeName, businessType: project.businessType, area: project.area,
    localTerms: (project as any).localTerms,
    target: project.target, mainProblem: project.mainProblem, menu,
  }, dayIndex);
  if (!text) { console.log(`[AutoPost] Meta AI呼びかけ投稿: 材料不足のため見送り project=${project.id}`); return false; }
  if (findAccountBannedWord(threadsAccountId, text)) { console.warn(`[AutoPost] Meta AI呼びかけ投稿: 書かない言葉が残るため見送り account=${threadsAccountId}`); return false; }
  // 10:00〜11:00 JST のどこか
  const nowJst = new Date(Date.now() + JST_OFFSET_MS);
  const slot = new Date(Date.UTC(nowJst.getUTCFullYear(), nowJst.getUTCMonth(), nowJst.getUTCDate(), 10, 0) - JST_OFFSET_MS + Math.floor(Math.random() * 60) * 60 * 1000);
  let scheduledAt = slot;
  if (scheduledAt.getTime() < Date.now() + 5 * 60 * 1000) {
    const later = new Date(Date.now() + 30 * 60 * 1000);
    const limit = new Date(Date.UTC(nowJst.getUTCFullYear(), nowJst.getUTCMonth(), nowJst.getUTCDate(), 21, 0) - JST_OFFSET_MS);
    if (later.getTime() > limit.getTime()) { console.log('[AutoPost] Meta AI呼びかけ投稿: 本日は時間切れ'); return false; }
    scheduledAt = later;
  }
  await db.createScheduledPost({
    userId, projectId: project.id, threadsAccountId, scheduledAt,
    postContent: text,
    status: requireApproval ? 'awaiting_approval' : 'pending',
    source: 'auto',
    angle: META_AI_CALL_ANGLE,
  } as any);
  console.log(`[AutoPost] Meta AI呼びかけ投稿を予約 user=${userId} account=${threadsAccountId} at=${new Date(scheduledAt.getTime() + JST_OFFSET_MS).toISOString().slice(11, 16)}JST 「${text}」`);
  return true;
}

export async function runAutoPostCatchUpForUser(userId: number, reason: string): Promise<void> {
  // ★ローカルQA（本番スナップショットのDBを使う）では走らせない。
  //   はじめの設定を保存した瞬間にここが動くため、QA_SAFE_MODE でも
  //   実在のお客様あてに投稿の生成・ご案内が動いてしまう（2026-09-18）。
  if (process.env.QA_SAFE_MODE === '1') {
    console.log(`[AutoPost] QA_SAFE_MODE のため当日補充は動かしません user=${userId} (${reason})`);
    return;
  }
  try {
    const r = await processAutoPostGeneration({ onlyUserId: userId, fillToday: true });
    if (r.processed > 0) {
      console.log(`[AutoPost] 当日補充完了 user=${userId} (${reason}) generated=${r.generated} failed=${r.failed}`);
    }
  } catch (e) {
    console.error(`[AutoPost] 当日補充に失敗 user=${userId} (${reason}):`, e);
  }
}

/**
 * Start the auto-post scheduler
 * Runs daily at 6:00 AM JST
 */
export function startAutoPostScheduler() {
  console.log('[AutoPost Scheduler] Starting...');

  // Run daily at 6:00 AM (JST = UTC+9, so 21:00 UTC previous day)
  cron.schedule('0 6 * * *', async () => {
    console.log('[AutoPost Scheduler] Running daily auto-post generation...');
    // 実行記録＋失敗時の運営通報は runTrackedJob に一元化（起動時キャッチアップ対応）
    const { runTrackedJob } = await import('./jobRunner');
    await runTrackedJob('auto_post_generation', async () => {
      const result = await processAutoPostGeneration();
      console.log(`[AutoPost Scheduler] Complete: ${result.generated} generated, ${result.failed} failed out of ${result.processed} users`);
    });
  }, {
    timezone: 'Asia/Tokyo',
  });

  console.log('[AutoPost Scheduler] Scheduled for 6:00 AM JST daily');

  // ★慣らし・冷却中のアカウントは、今日の数に届いたら残りをその場で明日へ回す（2026-11-01・server/dailyCapCheck.ts）。
  //   公開の直前まで待つと、そのあいだ画面とLINEに「今日」の予定が残り、お客様が食い違いに迷う。
  cron.schedule('15 7-22 * * *', async () => {
    try {
      const ids = await db.listAccountIdsUnderDailyCap();
      if (ids.length === 0) return;
      const { deferOverCapToday } = await import('./dailyCapCheck');
      for (const id of ids) {
        try { await deferOverCapToday(id); }
        catch (e) { console.warn(`[DailyCap] 先に明日へ回す判定に失敗 account=${id}: ${(e as Error)?.message}`); }
      }
    } catch (e) { console.warn(`[DailyCap] 毎時の判定に失敗: ${(e as Error)?.message}`); }
  }, { timezone: 'Asia/Tokyo' });

  // ★前の晩に「明日の分」を作る（2026-09-24 三上様指示・shared/reviewTime.ts）。
  //   夕方以降に確認されるお客様（reviewHour 15〜23時）について、その時間の30分前に作ってお届けする。
  //   朝6時の回は「前の晩に作った今日の分」を数えて差分だけ作るので、二重にはならない。
  cron.schedule('30 * * * *', async () => {
    const { isEveningReview } = await import('../shared/reviewTime');
    const hourJst = new Date(Date.now() + JST_OFFSET_MS).getUTCHours();
    const reviewHour = hourJst + 1;
    if (!isEveningReview(reviewHour)) return;
    const ids = await db.listUserIdsByReviewHour(reviewHour).catch(() => [] as number[]);
    if (ids.length === 0) return;
    const { runTrackedJob } = await import('./jobRunner');
    await runTrackedJob(`auto_post_evening_${reviewHour}`, async () => {
      for (const id of ids) {
        const r = await processAutoPostGeneration({ onlyUserId: id, forTomorrow: true });
        console.log(`[AutoPost Scheduler] 前の晩の回（確認${reviewHour}時） user=${id}: ${r.generated}件作成・失敗${r.failed}`);
      }
    });
  }, { timezone: 'Asia/Tokyo' });
}

/** ご本人のThreads直近投稿（返信を除く・本文のみ）。アカウントごとに1日1回だけ取得してキャッシュ */
const ownPostsCache = new Map<number, { day: string; posts: string[] }>();
async function recentOwnThreadsPosts(accountId: number): Promise<string[]> {
  if (process.env.QA_SAFE_MODE === '1') return [];
  const day = new Date().toISOString().slice(0, 10);
  const c = ownPostsCache.get(accountId);
  if (c && c.day === day) return c.posts;
  let posts: string[] = [];
  try {
    const acct: any = await db.getThreadsAccountById(accountId);
    if (acct?.accessToken) {
      const r: any = await (await fetch(`https://graph.threads.net/v1.0/me/threads?fields=id,text,is_reply&limit=12&access_token=${acct.accessToken}`, { signal: AbortSignal.timeout(8000) })).json();
      posts = (r?.data ?? []).filter((p: any) => !p.is_reply && String(p.text || '').trim()).map((p: any) => String(p.text)).slice(0, 10);
    }
  } catch { posts = []; }
  ownPostsCache.set(accountId, { day, posts });
  return posts;
}

/**
 * 見送りにした投稿の「代わり」を1本作る（LINEの「代わりを作る」ボタン。2026-09-10 三上様指示）。
 * 同じアカウント・同じ店舗で、見送った下書きと同じ切り口・言い回しを避けて作り、
 * 元の予定時刻がまだ先ならその時刻に、過ぎていれば今日の次の時間帯（21時以降は翌朝10時台）に置く。
 * @returns 作れたら true（承認カードは呼び出し側が出す）
 */
/** 代わりの投稿で選ばない切り口：見送った投稿と、同じアカウント・同じ枠（予定時刻）で見送られた投稿の切り口 */
export async function replacementAvoidAngles(userId: number, post: any): Promise<string[]> {
  const out = new Set<string>();
  if (post?.angle) out.add(String(post.angle));
  try {
    const slot = new Date(post.scheduledAt).getTime();
    const mine = (await db.getScheduledPostsByUserId(userId, Number(post.threadsAccountId))) as any[];
    for (const p of mine) {
      if (p.status !== 'canceled' || p.clientRating !== 'bad' || !p.angle) continue;
      // 代わりは元の時刻が過ぎていると時刻がずれるので、30分以内の見送りも同じ枠の続きとみなす
      const recent = Date.now() - new Date(p.updatedAt ?? 0).getTime() < 30 * 60 * 1000;
      if (new Date(p.scheduledAt).getTime() !== slot && !recent) continue;
      out.add(String(p.angle));
    }
  } catch { /* 読めなければ見送った1本の切り口だけ外す */ }
  return Array.from(out);
}

/** 代わりの投稿の保証で渡す指示（見送った下書きを避けつつ、まだ使っていない材料を1つ主役にする） */
export function replacementGuaranteeHint(declinedHint: string, unused: string[]): string {
  return [
    declinedHint,
    unused.length > 0
      ? `- まだ投稿に使っていない材料がある。次のどれか1つだけを主役にして書く：\n${unused.map((u) => `  ・${u}`).join('\n')}`
        + '\n- ★一般論・豆知識・「〜のコツ」にしない。上の材料に書かれていることを、そのまま短く書く。材料に無い効果や結果は足さない。'
      : '- これまでと違う入り方（季節・お客様との会話・よくある質問）から書く。',
    '- 直近の投稿に出てきた言葉・決め台詞・実績の数字は使わない。信条（主張）もそのまま書かない。',
  ].filter(Boolean).join('\n');
}
export const REPLACEMENT_SAFE_LAST_HINT = [
  '- ★最後の1本。登録されているお店の情報（店名・地域・営業時間・どんな方が来ているか・お店の考え）だけで、60〜120字の短い投稿を書く。',
  '- 効果・改善・体の変化・お客様の体験談・数字・価格・無料の申し出・登録に無い出来事は、1つも書かない。',
  '- お客様が見送った下書きと同じ話題・同じ書き出しにしない。',
].join('\n');

export async function generateReplacementPost(userId: number, canceledPostId: number): Promise<boolean> {
  const post: any = await db.getScheduledPostById(canceledPostId);
  if (!post || Number(post.userId) !== Number(userId)) return false;
  // ★同じアカウントの「代わりを作る」は順に動かす（shared/serialByKey.ts・2026-11-11）。
  //   続けて押すと同時に走り、互いの文を知らないまま書いて、書き出しまで同じ2本が届いていた。
  const { serialByKey } = await import('../shared/serialByKey');
  return serialByKey(`replacement:${Number(post.threadsAccountId)}`, () => generateReplacementPostNow(userId, post));
}

async function generateReplacementPostNow(userId: number, post: any): Promise<boolean> {
  const canceledPostId = Number(post.id);
  const user: any = await db.getUserById(userId);
  if (!user) return false;
  const projects = await db.getUserProjects(userId);
  const project = (projects || []).find((p: any) => String(p.id) === String(post.projectId)) || (projects || [])[0];
  if (!project) return false;
  const accountId = Number(post.threadsAccountId);
  const account: any = await db.getThreadsAccountById(accountId);
  if (!account || Number(account.userId) !== Number(userId)) return false;
  const common = await db.getAutoPostSettings(userId);
  const { effectiveAccountSettings } = await import('../shared/accountSettings');
  const eff = effectiveAccountSettings(common as any, account);

  // 予定時刻：元の時刻が15分より先ならそのまま。過ぎていれば今日の次の正時（21時まで）、それ以降は翌朝10時台
  const now = Date.now();
  let at = new Date(post.scheduledAt);
  if (at.getTime() < now + 15 * 60 * 1000) {
    const nowJst = new Date(now + JST_OFFSET_MS);
    const h = nowJst.getUTCHours();
    const minute = Math.floor(Math.random() * 30);
    if (h < 21) {
      at = new Date(Date.UTC(nowJst.getUTCFullYear(), nowJst.getUTCMonth(), nowJst.getUTCDate(), h + 1, minute) - JST_OFFSET_MS);
    } else {
      at = new Date(Date.UTC(nowJst.getUTCFullYear(), nowJst.getUTCMonth(), nowJst.getUTCDate() + 1, 10, minute) - JST_OFFSET_MS);
    }
  }
  const hint = `お客様が見送った下書き：「${String(post.postContent || '').replace(/\s+/g, ' ').slice(0, 160)}」。同じ切り口・同じ言い回し・同じ書き出しを避け、別の話題で書く`;
  const typeIdx = Math.floor(Math.random() * POST_TYPES.length);
  const purposeIdx = Math.floor(Math.random() * PURPOSES.length);
  // 見送った切り口は選ばない。同じ枠で「代わりを作る」を続けて見送った分も含める
  //   （acc37：deep_worry ✕ → 代わり local_talk ✕ → 代わり local_talk ✕）
  const avoidAngleIds = await replacementAvoidAngles(userId, post);
  const rk = rejectKey(userId, accountId, 99);
  clearReject(rk);
  let ok = false;
  for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
    const h = attempt === 1 ? hint : `${hint}。${lastRejectReason.get(rk) ?? ''}`;
    ok = await generateAutoPost(userId, project, typeIdx, purposeIdx, accountId, 99, true, null, eff.postLength, at, h, attempt === 3,
      false, { avoidAngleIds });
  }
  // ★代わりの投稿にも保証の書き直しを入れる（2026-11-19 岩根様「見送って代わりを頼むと『出来ませんでした』で1個減る事が多い」）。
  //   通常の枠には 9/18 から保証があるのに、代わりは3回で諦めて枠が消えていた。
  //   まだ使っていない材料を名指しで渡して最大3回。最後の1回は登録内容だけで書く短い1本（検査は緩めない）。
  if (!ok) {
    try {
      const { unusedMaterials } = await import('../shared/materialDepth');
      const recent = await db.getRecentPostContents(accountId, 10).catch(() => [] as string[]);
      const unused = unusedMaterials(project, recent, 4);
      const guaranteeHint = replacementGuaranteeHint(hint, unused);
      const TRIES = 3;
      for (let g = 1; g <= TRIES && !ok; g++) {
        const hintNow = [g === 1 ? '' : (lastRejectReason.get(rk) ?? ''), g === TRIES ? REPLACEMENT_SAFE_LAST_HINT : guaranteeHint].filter(Boolean).join('\n');
        console.log(`[AutoPost] 代わりの投稿 保証 ${g}/${TRIES} user=${userId} account=${accountId}（未使用の材料 ${unused.length}件）`);
        ok = await generateAutoPost(userId, project, typeIdx, purposeIdx, accountId, 99, true, null, eff.postLength, at, hintNow, true, true, { avoidAngleIds });
      }
      if (!ok) {
        ok = await retrySameDayTopic({
          lastGuard: () => lastRejectGuard.get(rk),
          lastReason: () => lastRejectReason.get(rk),
          lastHint: REPLACEMENT_SAFE_LAST_HINT,
          generate: (h) => generateAutoPost(userId, project, typeIdx, purposeIdx, accountId, 99, true, null, eff.postLength, at, h, true, true, { avoidAngleIds }),
        });
      }
      if (!ok) console.warn(`[AutoPost] 代わりの投稿を保証でも書けず user=${userId} account=${accountId} 元=${canceledPostId}`);
    } catch (e) {
      console.warn(`[AutoPost] 代わりの投稿の保証に失敗 account=${accountId}: ${(e as Error)?.message}`);
    }
  }
  clearReject(rk);
  if (ok) console.log(`[AutoPost] 代わりの投稿を作成 user=${userId} account=${accountId} 元=${canceledPostId}`);
  return ok;
}


/** 運用スクリプト用（試験用の切り口の見本を、公開せずに作って確かめる）。本番の処理からは使わない */
export { generateAutoPost as _generateAutoPostForOps };

/**
 * ◯✕アンケートの案を作る（2026-09-29・server/draftSurveyWeekly.ts）。
 * 切り口を1つずつ指定して通常の生成を通し（検査もすべて通常どおり）、投稿にはせず本文だけ集める。
 * 作れなかった切り口は飛ばして次へ。同じ本文は入れない。
 */
export async function generateSurveyDrafts(
  userId: number,
  project: any,
  threadsAccountId: number,
  angleIds: readonly string[],
  want: number,
): Promise<Array<{ content: string; angleId: string }>> {
  const out: Array<{ content: string; angleId: string }> = [];
  for (const angleId of angleIds) {
    if (out.length >= want) break;
    let got: { content: string; angleId: string | null } | null = null;
    // 毎朝の生成と同じく3回まで。落ちた理由を次の作り直しに渡す（渡さないと同じ所で落ち続ける）
    const rk = rejectKey(userId, threadsAccountId, 0);
    clearReject(rk);
    for (let attempt = 1; attempt <= 3 && !got; attempt++) {
      // 枠の番号（投稿の種類・目的・今日の主題の選び方に効く）を案ごとにずらし、同じ題材に寄らないようにする
      const k = out.length;
      await generateAutoPost(
        userId, project, k, k, threadsAccountId, 0, true, null, null, null,
        lastRejectReason.get(rk) ?? null, attempt === 3, false,
        { forcedAngleId: angleId, collect: (d) => { got = d; }, extraRecent: out.map((o) => o.content) },
      ).catch(() => false);
    }
    clearReject(rk);
    const g = got as { content: string; angleId: string | null } | null;
    if (g && g.content && !out.some((o) => o.content === g.content)) out.push({ content: g.content, angleId: g.angleId ?? angleId });
    await new Promise((r) => setTimeout(r, 1500));
  }
  return out;
}

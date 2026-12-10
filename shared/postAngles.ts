import { blendWithPooled } from './pooledViews';
import { reactionMultiplier, type PooledReactions } from "./reactionBoost";
import { LOCAL_TALK, LOCAL_TALK_ANGLE_ID, LOCAL_TALK_HINT } from "./localTalk";
/**
 * 自動投稿の「切り口」カタログ＋◯✕フィードバックによる重み付け選択。
 *
 * 従来は投稿タイプ（あるある/共感/Q&A…）の決まった巡回だけで、書き出しも
 * 「冒頭数字」型に寄りがちだった。ここでは「切り口（アングル）」という
 * もう1つの軸をランダム（重み付き）で掛け合わせ、投稿の幅を広げる。
 *
 * クライアントは投稿履歴の◯✕（clientRating）で好みを教える：
 *   ◯が付いた切り口 → 出やすくなる ／ ✕が付いた切り口 → 出にくくなる
 *
 * 重要: どの切り口も「カウンセリングで入力された事実だけを使う」大原則の
 * 内側で動く。事実が無い切り口を無理に書かせないよう、hintには
 * 「入力情報に無ければ別の面から書く」逃げ道を必ず含めている。
 */

export interface PostAngle {
  id: string;
  /** 履歴画面などで表示する短いラベル */
  label: string;
  /** 生成プロンプトに注入する切り口の指示 */
  hint: string;
}

export const POST_ANGLES: PostAngle[] = [
  {
    id: 'number_result',
    label: '数字・実績',
    hint: '入力情報にある「数字」（実績・期間・回数・人数など）を冒頭に置いて言い切る型。入力情報に数字が無ければ、悩みの言語化から始める。',
  },
  {
    id: 'aruaru',
    label: 'あるある',
    hint: 'ターゲットの日常に起きる「あるある」な瞬間をひとつだけ切り取って共感を作る。大げさにせず、具体的な場面（時間帯・場所・動作）で描く。',
  },
  {
    id: 'customer_voice',
    label: 'お客様の声',
    hint: '入力情報にある実際のお客様の言葉・エピソードを1つだけ紹介する。入力情報に無いセリフや人物を作らない。無ければ「よくいただく質問」の形にする。',
  },
  {
    id: 'behind_scenes',
    label: '裏側・こだわり',
    hint: 'お店の裏側のこだわり（なぜその施術・手順・道具なのか）を1つだけ語る。入力情報の「強み」「こだわり」を素材にする。',
  },
  {
    id: 'misconception',
    label: 'よくある誤解',
    hint: '「実は逆」「それ、もったいない」など、ターゲットが信じがちな誤解を1つ取り上げて正す。断定できる一般論の範囲で書き、誇大にしない。',
  },
  {
    id: 'qa',
    label: 'Q&A',
    hint: 'お客様からよく聞かれる質問を1つ取り上げ、短く答える。入力情報のFAQ・悩みを素材にする。',
  },
  {
    id: 'seasonal',
    label: '季節ネタ',
    hint: '今の季節の体調・生活の変化とお店の専門性をつなげる。プロンプト内の「今月の季節の話題」の範囲から選ぶ。',
  },
  {
    id: 'local',
    label: '地元ネタ',
    hint: '地域を「県」や「市」でなく**できるだけ狭く**言い切る（例：県名ではなく「◯◯駅から徒歩5分」）。実測では、広い地域名より駅＋徒歩分数のほうが新規の反応が明確に大きい。読み手が「うちの商圏だ」「通勤ルートだ」「仕事帰りに寄れる」と自分事にできるかが分かれ目。入力情報にある地域・駅・目印だけを使い、無い地名は作らない。',
  },
  {
    id: 'change_story',
    label: '変化の物語',
    hint: '来店前→来店後の変化を1人分だけ描く（ビフォーアフター）。入力情報にある実際の変化・実績だけを使い、無ければ「こうなったら理想」ではなく施術の目的を語る。',
  },
  {
    id: 'personality',
    label: '人柄・日常',
    hint: '先生・スタッフの人柄が伝わる小さな日常や考え方をひとこと。売り込みゼロで距離を縮める回。入力情報の人物・方針を素材にする。',
  },
  {
    id: 'lesson',
    label: '気づき・学び',
    hint: '仕事の中で得た気づき・学びを1つ共有する（失敗から学んだことも可）。説教にならないよう、自分の話として書く。',
  },
  {
    id: 'surprise_fact',
    label: '意外な事実',
    hint: '専門家には常識でも一般には意外な事実を1つだけ紹介する。一般論として正しい範囲で書き、数値や研究を捏造しない。',
  },
  // ── 実際のThreadsで伸びている「ポジティブ型」を反映（2026-08-15調査）──
  //   高反応だった投稿に共通していたのは「専門家に教わった小さな方法」＋
  //   「やってみたらこう変わった」の型。否定・煽り・同情喚起ではない。
  {
    id: 'pro_tip',
    label: 'プロの小ワザ',
    hint: '今日から自宅で無料でできる小さな方法を1つだけ、出し惜しみせず具体的に渡す（「1日5分」「10秒」など時間を添えると伝わる）。入力情報にある施術方針・強みの範囲で書き、効果を断定しない（「〜と言われています」「〜しやすくなります」）。',
  },
  {
    id: 'reassurance',
    label: '不安をほどく',
    hint: 'お客様が「自分には無理かも」と思っている不安を1つ取り上げ、「実は逆なんです」とやさしく解いて安心を渡す。人・同業・特定の方法は絶対に批判しない。最後は「だから大丈夫ですよ」と背中を押す。',
  },

  // ★2026-08-28追加：予約導線型（Threads上の集客ノウハウ投稿から採用）。
  //   悩みの名指し→信頼の根拠→変化→初回オファー、の順でCVへ運ぶ構成。
  //   出典のノウハウにあった「予約枠に限りあり」等の希少性の煽りは、
  //   検証不能な盛り表現（factGuard禁止）かつ景表法リスクなので不採用。
  //   数字・資格・価格・お客様の声は入力済みの事実のみ使う。
  {
    id: 'reservation_funnel',
    label: '予約導線',
    hint:
      '順番を守って書く。'
      + '(1)悩みを持つ人を名指しする（症状名でなく、その人の生活場面まで具体的に）。'
      + '(2)信頼の根拠を1つだけ（入力情報にある資格・年数・実績のみ。無ければ施術方針を一言）。'
      + '(3)施術名ではなく「受けた後どうなるか」の変化を1つ。'
      + '(4)初回の価格・所要時間が入力情報にあれば示し、試しやすさを伝える（「初回◯円」「◯分」）。'
      + '締めは言い切り。予約の直接の催促や「残り◯枠」「お早めに」等の煽りは絶対に書かない。'
      + '他店・他の方法をダメだったと批判しない（「合わなかった方も」の受け止めはよい）。',
  },

  // ★2026-08-23追加：個人サロン向けの「悩み深掘り」型（三上さん提供の型）。
  //   悩み→原因/勘違い→変わった後→小さな問いかけ、の順で書く。
  //   コメントを取りにいく会話型なので、締めの問いかけは許可される
  //   （autoPostScheduler の CONVERSATION_POST_TYPES に含める）。
  {
    id: 'deep_worry',
    label: '悩み深掘り',
    hint:
      '順番を守って書く。'
      + '(1)お客様の悩みを、その人にしか分からない場面まで具体的に描く'
      + '（「毛穴に悩む人」ではなく「ファンデを塗っても鼻の黒ずみが隠れない」まで落とす）。'
      + '(2)その悩みの原因、またはよくある勘違いを1つだけ伝える。'
      + '(3)施術を受けた後どう変わるかを、施術名ではなく「お客様が手に入れたい状態」で書く'
      + '（「フェイシャル60分」ではなく「すっぴんで人に会えるようになる」）。'
      + '(4)最後は一言で答えられる小さな問いかけで終える。予約は直接促さない。'
      + 'きれいにまとめすぎず、普段お客様に話している言葉のままで書く。',
  },

  // ★2026-10-18追加：地元の会話（shared/localTalk.ts）。店主が手で書いた「地元の人への小さな問いかけ」が
  //   AIの投稿より桁違いに見られ・返信が付いていた（Moveact 玉島の実データ）。
  //   出る割合は pickAngle で LOCAL_TALK.share（約22%）に合わせる。会話型なので問いかけの締めを許す。
  {
    id: LOCAL_TALK_ANGLE_ID,
    label: '地元の会話',
    hint: LOCAL_TALK_HINT,
  },
];

/** id→定義の逆引き */
/**
 * 個人ブランディングモード専用の追加切り口（shared/personalBrand.ts）。
 * 店舗モードの回転には入れない（店舗の発信で「持論」が強すぎると浮くため）。
 */
export const PERSONAL_EXTRA_ANGLES: PostAngle[] = [
  {
    id: 'opinion',
    label: '持論・スタンス',
    hint: '入力情報の「持論・業界の違うと思うこと」から1つ選び、自分の意見として言い切る。攻撃・煽りにせず、理由を1つ添える。意見が入力に無ければ「大事にしていること」を語る。',
  },
  {
    id: 'failure_story',
    label: '失敗談',
    hint: '入力情報にある自分の失敗・遠回りを1つだけ正直に書き、そこから得た学びで締める。武勇伝にしない。入力に失敗談が無ければ原体験の苦労を素材にする。',
  },
  {
    id: 'journey',
    label: '挑戦の途中経過',
    hint: 'いま取り組んでいること・挑戦の途中経過を過程のまま見せる（完成した成果でなくてよい）。入力情報の活動・サービスづくりの文脈で書き、数字や結果を作らない。',
  },
];

/**
 * 勉強会の型を試す「試験用の切り口」（2026-09-24）。
 *
 * 三上様「ムーブアクトと株式会社しっとるのアカウントは私のアカウントになるので、
 * いろいろ試してみてください。明らかに危ないのは絶対やめてください」。
 * スレッズ集客勉強会（全28回）で教わったのに、アプリにまだ無かった型だけを入れる
 * （docs/study-sessions/reflection-check.md で「入っていない」と判定したもの）。
 *
 * ★試すのは書き方だけ。本数・誘導・安全の決まりは一切ゆるめない。
 *   健康表現ガード・作り話の禁止・いいね/フォローの直接誘導の禁止はすべてそのまま効く。
 * ★三上様のアカウント（STUDY_EXPERIMENT_USER_IDS）でだけ使う。結果が出たら
 *   伸びたものだけ全体の切り口へ移す。
 */
export const STUDY_EXPERIMENT_ANGLES: PostAngle[] = [
  {
    id: 'future_worry',
    label: '未来の不安（試験）',
    hint: 'ターゲットが「このままだと数年後こうなるかも」と薄々感じている未来の一場面を、1行目で地の文として描く'
      + '（方向性の例：家族と出かけた先で自分だけ座って待っている）。そのあと、今から変えられることを1つだけ示して締める。'
      + '★健康系のお店では病名・病気の悪化・「放っておくと危ない」のような医療的な脅しは書かない。日常生活の困りごとの範囲にとどめる。'
      + '数字や統計は作らない。疑問形（〜していませんか？）にしない。'
      + '★健康系のお店では、他の施術・方法（揉みほぐし・湿布・マッサージ・薬など）を否定・批判しない。「体が変わる」「繰り返す」「逆効果」「意味がない」など、結果や効果を言い切らない。',
  },
  {
    id: 'odd_feeling',
    label: '日常の違和感（試験）',
    hint: 'ターゲットが日常でふと感じている小さな違和感（「なんか前と違う」と思う瞬間）を1つだけ、時間・場所・動作まで具体的に地の文で描く。'
      + 'そのあと、その違和感の正体を一言で言い当て、専門家としての見方を1つ添えて締める。大げさにしない。疑問形にしない。効果の断定はしない。'
      + '★健康系のお店では、他の施術・方法（揉みほぐし・湿布・マッサージ・薬など）を否定・批判しない。「体が変わる」「繰り返す」「逆効果」「意味がない」など、結果や効果を言い切らない。',
  },
  {
    id: 'contrast',
    label: '行動の対比（試験）',
    hint: '「〇〇な人は、〜する。△△な人は、〜する。」の形で、ターゲットの中にいる2種類の人の、日常の小さな行動の違いを対比して見せる。'
      + 'どちらかを見下したり責めたりしない。最後にこの店の考え方を一言で添える。事実・数字・結果を作らない。'
      + '★健康系のお店では、他の施術・方法（揉みほぐし・湿布・マッサージ・薬など）を否定・批判しない。「体が変わる」「繰り返す」「逆効果」「意味がない」など、結果や効果を言い切らない。',
  },
  {
    id: 'insider',
    label: '分かる人には分かる（試験）',
    hint: 'ターゲットにしか分からない、ごく細かい「あるある」の瞬間を1つだけ書き、「分かる人には分かる」と感じさせる。'
      + '一般の人に伝わらなくてよい。業種やターゲットの間で自然に使う言葉を1つ入れてよい。売り込みはしない。'
      + '★健康系のお店では、他の施術・方法（揉みほぐし・湿布・マッサージ・薬など）を否定・批判しない。「体が変わる」「繰り返す」「逆効果」「意味がない」など、結果や効果を言い切らない。',
  },
  {
    id: 'warning',
    label: '気をつけて（試験）',
    hint: '日常のよくある習慣・動作のうち、ターゲットがついやってしまうものを1つ取り上げ、「〜している人は、気をつけて」の短い一言で締める。'
      + 'なぜ気をつけた方がよいかは一言で言い切る。'
      + '★健康系のお店では病名・症状の悪化・受診が必要などの医療的な警告はしない。「疲れが抜けにくい」「姿勢が崩れやすい」程度の日常の言葉にとどめる。怖がらせすぎない。'
      + '★健康系のお店では、他の施術・方法（揉みほぐし・湿布・マッサージ・薬など）を否定・批判しない。「体が変わる」「繰り返す」「逆効果」「意味がない」など、結果や効果を言い切らない。',
  },
  {
    id: 'invite_reply',
    label: '返信で教えて（試験）',
    hint: '読んだ人が返信で気軽に答えられる「参加のお願い」の投稿にする（2026-10-02 三上様共有の伸びているアカウントの型）。'
      + '1行目で、地元の人なら誰でも一言で答えられる小さなお題を1つ出す（例の方向性：この辺りで好きな散歩道・朝のルーティン）。'
      + '最後の行は「返信で教えてください。」のように、何を返信すればよいかが分かる言い切りで締める（「？」で終えない）。'
      + 'お題は店の専門に近い日常にとどめ、売り込み・予約の案内はしない。答えにくいお題（体の悩み・病名・個人情報）は出さない。',
  },
  {
    id: 'dialogue',
    label: '会話でオチ（試験）',
    hint: '鍵かっこの短いやりとり（2〜4往復）で書く。お客様からよく言われる一言→店主の返し→最後にちょっと笑える、または腑に落ちるオチ。'
      + '★特定のお客様の実話として書かない（「よく言われる」「こんなやりとりがよくある」の形にする）。数字・効果・実績は入れない。会話の中で売り込まない。'
      + '★健康系のお店では、他の施術・方法（揉みほぐし・湿布・マッサージ・薬など）を否定・批判しない。「体が変わる」「繰り返す」「逆効果」「意味がない」など、結果や効果を言い切らない。',
  },
];

/** 試験用の切り口を使うユーザー（三上様のアカウント＝Moveact 2店と株式会社しっとる） */
export const STUDY_EXPERIMENT_USER_IDS: readonly number[] = [78];
export const isStudyExperimentUser = (userId: number | null | undefined): boolean =>
  userId != null && STUDY_EXPERIMENT_USER_IDS.includes(Number(userId));

/** 試験中は、個人モード専用だった「失敗談」「持論」も店舗で試す */
const STUDY_EXPERIMENT_EXTRA_IDS: readonly string[] = ['failure_story', 'opinion'];

/** 試験用の切り口が出る割合（全体の約半分。比べられるだけの本数を早く集める） */
export const STUDY_EXPERIMENT_SHARE = 0.5;

/** 表示用だけの切り口（自動の選択には使わない） */
const LABEL_ONLY_ANGLES: PostAngle[] = [
  { id: 'meta_ai_call', label: 'Meta AI呼びかけ', hint: '' },
];
const ANGLE_BY_ID = new Map([...POST_ANGLES, ...PERSONAL_EXTRA_ANGLES, ...STUDY_EXPERIMENT_ANGLES, ...LABEL_ONLY_ANGLES].map((a) => [a.id, a]));

export function getAngle(id: string | null | undefined): PostAngle | undefined {
  if (!id) return undefined;
  return ANGLE_BY_ID.get(id);
}

/**
 * ◯✕実績から切り口を重み付きランダムで1つ選ぶ。
 * stats: angleId → { good, bad }
 * 重み = 1 + 0.6×◯ − 0.5×✕（下限0.1＝✕が続いた切り口もゼロにはしない。
 * 好みは変わるので、たまに出して再確認できる余地を残す）
 */
export interface AnglePerformance {
  /** 切り口ごとの実測平均インプレッションと母数（avgReactions＝いいね＋再投稿の平均・2026-10-02〜） */
  perAngle: Record<string, { avgImpressions: number; count: number; avgReactions?: number }>;
  /** 全切り口をならした平均インプレッション（比較の基準） */
  overallAvg: number;
  /** 全切り口をならした平均反応（いいね＋再投稿） */
  overallAvgReactions?: number;
  /** 全アカウントの実測（反応が取れていないアカウントだけ使う。shared/reactionBoost.ts） */
  pooled?: PooledReactions;
  /** 全アカウントの実測：切り口ごとの「普段の何倍見られたか」（全員に使う・shared/pooledViews.ts・2026-10-25） */
  pooledViews?: import('./pooledViews').PooledViews;
  /** 1か月動かして反応が取れていないアカウントか */
  lowReaction?: boolean;
}

/**
 * 実績（実際に何回見られたか）から重みの倍率を出す。
 *
 * 全体平均を1.0として、平均の2倍見られている切り口は最大1.8倍出やすく、
 * 半分以下しか見られていない切り口は最大0.5倍まで出にくくなる。
 * ただし母数が少ないうちは偶然のブレが大きいので、
 * 3件で効き始め、8件で満額になるよう段階的に効かせる。
 */
function performanceMultiplier(angleId: string, perf?: AnglePerformance): number {
  if (!perf) return 1;
  const p = perf.perAngle[angleId];
  // ★他のアカウントで伸びている切り口を、自分の数がたまるまでの目安にする（横展開・2026-10-25）。
  //   以前は自分の数が3件未満だと一律1倍で、他店で2倍見られている型も、半分しか見られない型も同じ扱いだった。
  // ただし体験談・変化の話（OUTCOME_RISK_ANGLES）は、他店で伸びていても押し上げない（健康系の広告の決まりに当たりやすい）
  const pooled0 = perf.pooledViews?.[angleId];
  const pooled = pooled0 && OUTCOME_RISK_ANGLES.includes(angleId) ? { ...pooled0, ratio: Math.min(1, pooled0.ratio) } : pooled0;
  const ownRaw = perf.overallAvg > 0 && p && p.count >= 3 ? Math.min(1.8, Math.max(0.5, p.avgImpressions / perf.overallAvg)) : null;
  if (!pooled) {
    if (ownRaw == null) return 1;
    const confidence = Math.min(1, (p!.count - 2) / 6); // 3件=0.17 … 8件=1.0
    return 1 + (ownRaw - 1) * confidence;
  }
  return blendWithPooled(ownRaw, p?.count ?? 0, pooled);
}

/**
 * 表示回数の倍率 × 反応（いいね＋再投稿）の倍率（2026-10-02 三上様指示・shared/reactionBoost.ts）。
 * 反応が取れていないアカウントは、全アカウントの実測を先に効かせる。
 */
function performanceAndReactionMultiplier(angleId: string, perf?: AnglePerformance): number {
  const views = performanceMultiplier(angleId, perf);
  if (!perf) return views;
  const r = reactionMultiplier(angleId, perf.perAngle[angleId], perf.overallAvgReactions, perf.pooled, !!perf.lowReaction);
  return views * r;
}

/**
 * 切り口の集中検証期間（2026-08-29〜09-11の2週間・三上さん承認）。
 *
 * 15切り口に1日12本が分散すると各切り口のデータが貯まらないため、
 * 期間限定で「検証したい8切り口」だけにローテーションを絞る。
 *   - 新規採用の2つ: reservation_funnel（予約導線）/ deep_worry（悩み深掘り）
 *   - 実測上位6つ: pro_tip 707表示 / misconception 191 / change_story 165 /
 *     customer_voice 157 / surprise_fact 152 / seasonal 132（2026-08-28時点の平均）
 *
 * 期限を過ぎると自動で全切り口のローテーションに戻る（手動の後始末は不要）。
 * 延長・変更するときはこの until とidリストを書き換える。
 */
export const ANGLE_FOCUS: { until: string; ids: readonly string[] } = {
  until: '2026-09-11',
  ids: [
    'reservation_funnel', 'deep_worry',
    'pro_tip', 'misconception', 'change_story',
    'customer_voice', 'surprise_fact', 'seasonal',
  ],
};

/**
 * 現時点で回転対象の切り口（集中検証期間中は絞られる）。
 * mode='personal'（個人ブランディング）は来店・商圏前提の切り口を外し、
 * 持論・失敗談・挑戦の途中経過を加えたプールを使う。
 * ANGLE_FOCUSの集中検証は店舗の実測実験なので個人モードには適用しない。
 */
/**
 * 通常の自動投稿から外す切り口（2026-09-11 三上様指示「リンク先へ促すものは入れない」）。
 * 予約導線（reservation_funnel）は「まずはご相談ください」型で、固定投稿の役割と重なる。
 */
export const LINK_PUSH_ANGLES: readonly string[] = ['reservation_funnel'];

export function activeAngles(now: number = Date.now(), mode: string = 'store'): PostAngle[] {
  // 地元の会話は割合を 0 にすると候補から外れる（shared/localTalk.ts）
  const localTalkOff = !(LOCAL_TALK.share > 0) ? [LOCAL_TALK_ANGLE_ID] : [];
  if (mode === 'personal') {
    // 個人ブランディングは来店・商圏が前提でないため、地元ネタ・地元の会話は使わない
    const EXCLUDED = ['local', LOCAL_TALK_ANGLE_ID, ...LINK_PUSH_ANGLES];
    return [
      ...POST_ANGLES.filter((a) => !EXCLUDED.includes(a.id)),
      ...PERSONAL_EXTRA_ANGLES,
    ];
  }
  // 期限はJSTの終日まで有効
  const until = Date.parse(ANGLE_FOCUS.until + 'T23:59:59+09:00');
  if (Number.isFinite(until) && now <= until) {
    const focused = POST_ANGLES.filter((a) => ANGLE_FOCUS.ids.includes(a.id) && !LINK_PUSH_ANGLES.includes(a.id));
    if (focused.length > 0) return focused;
  }
  return POST_ANGLES.filter((a) => !LINK_PUSH_ANGLES.includes(a.id) && !localTalkOff.includes(a.id));
}

/**
 * 治療の結果（ビフォーアフター・お客様の声）を語らせる切り口。
 *
 * ★健康系のお店（整体・整骨・接骨・鍼灸など）の新しいアカウントでは使わない。
 *   2026-09-08 @haisaiseikotsuin（整骨院・連携2日目）の公開3件がThreads側で削除された。
 *   消された投稿も、承認待ちだった投稿も、この2つの切り口で作られたもので、
 *   「つらい症状から解放された」「眠りが変わった」のような結果の断定が入っていた。
 *   下流の言い換えガードで直すより、新しいアカウントには最初から書かせないほうが安全。
 *   慣らし運転を抜けたら（Threads歴のあるアカウントも含め）通常どおり使う。
 */
export const OUTCOME_RISK_ANGLES: readonly string[] = ['change_story', 'customer_voice'];

/**
 * 全お客様の実測から決めた切り口の下地の重み（2026-11-26 三上様「解約が続出します。責任もってリーチを伸ばして」）。
 * 直近45日・お客様のアカウントの公開2,129本を、各アカウントの普段（中央値）との比で比べた：
 *   地元の会話 1.48・数字と実績 1.27・お客様の声 1.21 ／ アンケート 0.44・持論 0.60・失敗談 0.66・悩みの深掘り 0.66・
 *   プロの小ワザ 0.67・あるある 0.67・不安をほどく 0.73。
 * 落とす切り口も消さない（◯✕と各アカウントの実績の学習はそのまま掛かる）。地元の会話は下の LOCAL_TALK.share で別に合わせる。
 */
export const ANGLE_PRIOR: Readonly<Record<string, number>> = {
  number_result: 1.25,
  customer_voice: 1.15,
  poll: 0.45,
  opinion: 0.6,
  failure_story: 0.65,
  deep_worry: 0.65,
  pro_tip: 0.7,
  aruaru: 0.7,
  reassurance: 0.75,
};

/** 地元の会話の実測の掛け率（そのアカウントで5本以上たまってから。0.6〜1.25） */
export function localTalkPerformanceFactor(perf?: AnglePerformance): number {
  const p = perf?.perAngle?.[LOCAL_TALK_ANGLE_ID];
  if (!p || p.count < 5 || !(perf!.overallAvg > 0)) return 1;
  return Math.min(1.25, Math.max(0.6, p.avgImpressions / perf!.overallAvg));
}

export function pickAngle(
  stats: Record<string, { good: number; bad: number }>,
  random: () => number = Math.random,
  perf?: AnglePerformance,
  now: number = Date.now(),
  mode: string = 'store',
  opts: {
    excludeOutcomeAngles?: boolean; preferredAngles?: readonly string[]; recentAngles?: readonly string[]; studyExperiment?: boolean;
    /** 地元の会話を使わない（地域の登録が無い・言い切りで終えると決めた方・求人のアカウントなど。shared/localTalk.ts） */
    excludeLocalTalk?: boolean;
    /** 地元の会話の割合（既定は LOCAL_TALK.share。テスト・調整用） */
    localTalkShare?: number;
    /** 今回は選ばない切り口（「代わりを作る」で、見送られた切り口を避ける・2026-10-30） */
    excludeAngleIds?: readonly string[];
  } = {},
): PostAngle {
  let pool = activeAngles(now, mode);
  if (opts.excludeLocalTalk) pool = pool.filter((a) => a.id !== LOCAL_TALK_ANGLE_ID);
  // ★2026-10-30 どい接骨院様（acc37）：「地元の会話」に✕→「代わりを作る」がまた地元の会話（#5322→#5323）で、続けて見送り。
  //   代わりの投稿は見送った切り口を外して選ぶ（外すと候補が無くなるときだけ元のまま）。
  // ★2026-11-01 夜間整備：外した切り口が「希望の型」「試験用の切り口」の再追加で候補に戻っていた
  //   （acc37 は希望の型「常識・逆説型」＝surprise_fact・misconception。misconception ✕ #5561 →「代わりを作る」が
  //   また misconception #5573 で、同じ「安静は逆効果」の話が公開された）。外しが効いた間は、再追加でも戻さない
  const excluded = new Set<string>();
  if (opts.excludeAngleIds?.length) {
    const rest = pool.filter((a) => !opts.excludeAngleIds!.includes(a.id));
    if (rest.length > 0) {
      pool = rest;
      for (const id of opts.excludeAngleIds) excluded.add(id);
    }
  }
  // ★試験用の切り口（三上様のアカウントだけ）。勉強会の型を足して比べる。
  const experimentIds = new Set<string>();
  if (opts.studyExperiment) {
    for (const a of STUDY_EXPERIMENT_ANGLES) experimentIds.add(a.id);
    // ★健康系のお店では「失敗談」「持論」は試さない。見本で「湿布は逆効果かも」
    //   「揉みほぐしでは意味ない」「根本から見ないと繰り返します」が出た（2026-09-24）。
    if (!opts.excludeOutcomeAngles) for (const id of STUDY_EXPERIMENT_EXTRA_IDS) experimentIds.add(id);
    for (const id of Array.from(experimentIds)) {
      if (excluded.has(id)) continue;
      if (!pool.some((a) => a.id === id)) {
        const a = ANGLE_BY_ID.get(id);
        if (a) pool = [...pool, a];
      }
    }
  }
  // ★はじめの設定で選んだ「多めに作りたい型」の切り口は、集中検証期間で候補が絞られていても必ず候補に入れる
  //   （お客様の希望が実験より優先。2026-09-08）
  const preferred = new Set((opts.preferredAngles ?? []).filter((id) => !(opts.excludeOutcomeAngles && OUTCOME_RISK_ANGLES.includes(id))));
  for (const id of Array.from(preferred)) {
    if (excluded.has(id)) continue;
    if (!pool.some((a) => a.id === id)) {
      const a = ANGLE_BY_ID.get(id);
      if (a) pool = [...pool, a];
    }
  }
  if (opts.excludeOutcomeAngles) {
    const safe = pool.filter((a) => !OUTCOME_RISK_ANGLES.includes(a.id));
    if (safe.length > 0) pool = safe;
  }
  // ★希望の切り口は、候補の数に関係なく「合計で約35%」出るように重みを合わせる（2026-09-12）。
  //   以前は固定4倍で、集中検証期間（8候補）では約33%だったが、期間が明けて候補が18になると約19%に落ちていた。
  const PREFERRED_SHARE = 0.35;
  // ★同じ切り口に偏らない（2026-09-18 三上様「いろいろなパターンを試せるのが売り」）。
  //   直近12本で1度も出ていない切り口は2倍出やすく、3回以上出た切り口は半分にする。
  //   ◯✕と実績の学習はそのまま掛かる（好きな切り口が消えることはない）。
  //   実測：直近30日で上位3切り口が1アカウントの35〜56%を占めていた。
  const recentCount = new Map<string, number>();
  for (const id of opts.recentAngles ?? []) recentCount.set(id, (recentCount.get(id) ?? 0) + 1);
  const exploration = (id: string): number => {
    if (recentCount.size === 0) return 1;
    const c = recentCount.get(id) ?? 0;
    return c === 0 ? 2.0 : c >= 3 ? 0.5 : 1;
  };
  const base = pool.map((a) => {
    const s = stats[a.id] ?? { good: 0, bad: 0 };
    // 好み（◯✕）× 結果（実測インプレッション）× 偏り防止 の掛け合わせ
    const preference = Math.max(0.1, 1 + 0.6 * s.good - 0.5 * s.bad);
    return Math.max(0.05, preference * performanceAndReactionMultiplier(a.id, perf) * exploration(a.id) * (ANGLE_PRIOR[a.id] ?? 1));
  });
  const prefSum = pool.reduce((sum, a, i) => sum + (preferred.has(a.id) ? base[i] : 0), 0);
  const otherSum = pool.reduce((sum, a, i) => sum + (preferred.has(a.id) ? 0 : base[i]), 0);
  const scale = prefSum > 0 && otherSum > 0 ? (PREFERRED_SHARE / (1 - PREFERRED_SHARE)) * (otherSum / prefSum) : 1;
  let weights = pool.map((a, i) => (preferred.has(a.id) ? base[i] * Math.max(1, scale) : base[i]));
  // ★試験中は、試験用の切り口が合計で約半分になるように重みを合わせる
  if (experimentIds.size > 0) {
    const expSum = pool.reduce((sum, a, i) => sum + (experimentIds.has(a.id) ? weights[i] : 0), 0);
    const restSum = pool.reduce((sum, a, i) => sum + (experimentIds.has(a.id) ? 0 : weights[i]), 0);
    if (expSum > 0 && restSum > 0) {
      const k = (STUDY_EXPERIMENT_SHARE / (1 - STUDY_EXPERIMENT_SHARE)) * (restSum / expSum);
      weights = pool.map((a, i) => (experimentIds.has(a.id) ? weights[i] * k : weights[i]));
    }
  }
  // ★地元の会話（2026-10-18）は、ほかの重みに関係なく合計の約 LOCAL_TALK.share になるように合わせる。
  //   ◯✕だけは効かせる（✕が多い方は下がり、◯が多い方は上がる・上限 LOCAL_TALK.maxShare）。
  //   希望の切り口（約35%）・試験用の切り口（約半分）の割合は変えず、残りの切り口の分から取る。
  const ltIndex = pool.findIndex((a) => a.id === LOCAL_TALK_ANGLE_ID);
  if (ltIndex >= 0 && pool.length > 1) {
    const s = stats[LOCAL_TALK_ANGLE_ID] ?? { good: 0, bad: 0 };
    const preference = Math.max(0.1, 1 + 0.6 * s.good - 0.5 * s.bad);
    // ★2026-12-10 三上様「いろいろなパターンで出して、どれが反応がいいか見極めて、それを使うように」。
    //   地元の会話だけ実測（見られた数）が効いていなかったので、そのアカウントの実測でも上げ下げする。
    //   5本以上たまったら「地元の会話の平均 ÷ 全体の平均」を 0.6〜1.25 に収めて掛ける（見送り＝✕は上の preference で下がる）。
    let share = Math.min(LOCAL_TALK.maxShare, Math.max(0, (opts.localTalkShare ?? LOCAL_TALK.share) * preference * localTalkPerformanceFactor(perf)));
    const kept = (a: PostAngle) => preferred.has(a.id) || experimentIds.has(a.id);
    const keptSum = pool.reduce((sum, a, i) => sum + (i !== ltIndex && kept(a) ? weights[i] : 0), 0);
    const restSum = pool.reduce((sum, a, i) => sum + (i !== ltIndex && !kept(a) ? weights[i] : 0), 0);
    const all = keptSum + restSum;
    if (!(share > 0) || all <= 0) {
      weights = weights.map((w, i) => (i === ltIndex ? 0 : w));
    } else {
      const keptShare = keptSum / all;
      // 残りの切り口が少なくとも 5% は出るように、地元の会話の割合を抑える
      share = Math.min(share, Math.max(0, 1 - keptShare - 0.05));
      const restScale = restSum > 0 ? (all * (1 - keptShare - share)) / restSum : 1;
      weights = pool.map((a, i) => (i === ltIndex ? all * share : kept(a) ? weights[i] : weights[i] * restScale));
    }
  }
  const total = weights.reduce((sum, w) => sum + w, 0);
  let r = random() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}

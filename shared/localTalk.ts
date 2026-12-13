/**
 * 「地元の会話」の投稿（切り口 local_talk・2026-10-18 三上様「普段の投稿やスレッドスタジオにもこれを活かして」）。
 *
 * 実データ（Moveact 玉島・直近45日）：
 *  - 店主が手で書いた、地元の人への小さな問いかけが大きく見られ、返信も付いた。
 *      「雨降ってますが、今日玉島まつりはあるんですかね？💦」        5,587表示・返信15
 *      「新倉敷・玉島の名産品と言えば？ 地元の方のおすすめも…」      4,222表示・返信25
 *      「倉敷・新倉敷・玉島周辺の方！ 産後ダイエットモニターを…」   1,741表示・返信14
 *      「新倉敷・玉島のみなさん おはようございます☀」                 753表示・返信10
 *    （他院：「ちょこっとウチナーグチ『リバテープ』=絆創膏…皆様の地域はどうでしょうか」658表示・返信8）
 *  - AIで作った投稿は平均約108表示・2,889本のうち返信が1件でも付いたのは183本だけ。
 *  - 三上様の直し：広告っぽい → AIっぽい・不自然 → 「もっと人間味」 → 「絵文字も適宜」 → 次の形で「かなりいい感じ」：
 *      「鴨方のそうめん、冬でも食べる派ですか？笑」「浅口の人に聞きたいんですけど、肩こったとき『はる』って言います？」
 *      「寝るとき横向きの人ー！ 朝起きたら肩バキバキになってません？」
 *
 * 決まり（プロンプト localTalkNote と、出来上がりの検査 angleGuard の local_talk）：
 *  - 地元の人に、町のこと（食べ物・場所・季節の地元のこと・方言・暮らしのあるある）を話しかける
 *  - 一言で答えられる小さな質問で終える（会話型と同じく問いかけの締めを許す）
 *  - 話し言葉・少し崩す・絵文字は「ときどき」（毎回入れない・最大2個）
 *  - 宣伝の言葉・「〜な人へ」・「国家資格者が〜」・効果の話・URL は書かない。短い（多くは60字以内）
 *  - その日の出来事・イベント・天気は言い切らない（確かめられない）。日付が変わっても通じる話題だけ
 *
 * 割合はここだけで変える（0 にすれば止まる・夜間に反映）。
 */

/** 切り口の id（postAngles・angleGuard・記録の angle 列で共通） */
export const LOCAL_TALK_ANGLE_ID = 'local_talk';

export const LOCAL_TALK = {
  /**
   * ふだんの生成（全員）で「地元の会話」が出る割合の目安（重み付きの選択でこの割合に合わせる）。
   * 0.22 ≒ 4〜5本に1本。0 にすると候補から外れる（止める）。
   * ◯✕で ✕ が多い方は下がり、◯ が多い方は上がる（上限 0.4）。
   */
  // ★10/25 0.22→0.33（三上様「伸びる投稿を横展開させて」）。10/15〜10/24 のお客様12アカウント・89本で普段の1.89倍・返信21%（ほかの切り口は返信0〜8%）
  // ★11/26 0.33→0.4（三上様「解約が続出します。責任もってリーチを伸ばして」）。直近45日のお客様389本で普段の1.48倍（切り口で1位）
  // ★12/14 0.4→0.1（三上様「全体的におかしい。何のアカウントか分からない」）。直近7日のお客様の切り口で最多（85本）になり、
  //   お店と関係の無い雑談が並んでいた。週2本の上限（shared/businessIdentity.ts LOCAL_TALK_WEEKLY_MAX）に合わせて
  //   1日3本の方で週2本前後になる割合にする（第13回：人柄・地元の投稿も効くので0にはしない）。
  share: 0.1,
  /** ◯✕で上げるときの上限 */
  maxShare: 0.15,
  /**
   * 学習用アカウント（10・12・36）の学習の枠で、何枠に1枠を「地元の会話」にするか（2 ＝ 約半分）。
   * 0 にすると学習の枠では使わない。
   */
  learningEvery: 2,
  /**
   * 地元の会話を作らないお客様（users.id）。「この形は合わない」とお聞きした方を運営が足す（夜間に反映）。
   * ✕ を付けていただくだけでも出にくくなる（pickAngle の◯✕）が、0 にはならないため。
   */
  // ★2026-12-01 user 17641：地元の会話を2日続けて見送り、「整骨院と関係の無い話題が出てきている」と書かれた
  optOutUserIds: [17641] as readonly number[],
  /** 本文の目安（字） */
  targetMin: 20,
  targetMax: 60,
  /** これを超えたら作り直し（字・空白を除く） */
  hardMax: 90,
} as const;

/** 切り口の説明（postAngles の hint・angleNote に入る） */
export const LOCAL_TALK_HINT =
  'お店の宣伝ではなく、地元に住む人へ町のこと（地元の食べ物・身近な場所・この季節の地元のこと・方言・暮らしのあるある）を話しかける、短いつぶやき。'
  + '最後は地元の人が一言で答えられる小さな質問で終える。お店の名前・メニュー・予約・効果の話は書かない。詳しい決まりは末尾の【地元の会話の回】に従う。';

/**
 * プロンプトに渡す地名（登録の地域を市区町村に分けたもの＋承認済みの地元の言葉）。
 * identityGuard の「この店を指す言葉」と同じ考え方（都道府県だけは弱いので外す）。
 */
export function localTalkPlaces(area: string | null | undefined, localTerms?: string | null): string[] {
  const out: string[] = [];
  const add = (s: string) => {
    const t = s.replace(/\s+/g, '').trim();
    if (Array.from(t).length < 2 || Array.from(t).length > 10) return;
    if (/^(なし|無し|未定|特になし|オンライン.*|全国.*)$/.test(t)) return;
    if (/[0-9０-９]|徒歩|から|車で|より/.test(t)) return; // 「JR新倉敷駅から車で約7分」のような道案内は地名に入れない
    if (!out.includes(t)) out.push(t);
  };
  const a = String(area || '').replace(/\s+/g, '');
  const parts = a.split(/(?<=[都道府県市区町村郡])/).filter(Boolean);
  // ★2026-11-24 夜間整備（acc40）：「岡山県小田郡矢掛町…」から「小田」「矢掛」を渡すと、AIが「小田郡矢掛」とつなげて書き、
  //   ご本人が2回「小田郡矢掛町」へ直していた。郡は地元の人が自分の町を呼ぶ名前ではないので渡さず、
  //   郡の中の町村は「矢掛町」の形で渡す（市の中の地名「玉島」などは今までどおり）。
  const hasDistrict = parts.some((p) => /郡$/.test(p));
  for (const p of parts) {
    if (/[都道府県]$/.test(p) && parts.length > 1) continue;
    if (/郡$/.test(p)) continue;
    if (hasDistrict && /[町村]$/.test(p)) { add(p); continue; }
    const bare = p.replace(/[市区町村郡]$/, '');
    add(Array.from(bare).length >= 2 ? bare : p);
  }
  for (const t of String(localTerms || '').split(/[、,\/／\s　\n・]+/)) add(t.replace(/駅$/, ''));
  return out.slice(0, 6);
}

/**
 * 「〇〇郡△△」と町村の「町・村」を落として書いた地名を、登録どおり「〇〇郡△△町」に直す。
 * 2026-11-24 夜間整備：acc40（登録「岡山県小田郡矢掛町矢掛81-1」）で AI が「小田郡矢掛」と書き、
 *   ご本人が #7578・#7583 の2回「小田郡矢掛町」へ直していた。郡を付けて町を落とす書き方は地元では使わない。
 * 郡の付かない「矢掛の道」はそのまま（ご本人も直していない）。登録に郡が無ければ何もしない。
 */
export function fixDistrictTownName(text: string, area: string | null | undefined): string {
  const a = String(area || '').replace(/\s+/g, '');
  const m = a.match(/([^都道府県市区町村郡\d０-９]{1,5}郡)([^都道府県市区町村郡\d０-９]{1,5}?)([町村])/);
  if (!m) return text;
  const [, gun, town, suffix] = m;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`${esc(gun)}${esc(town)}(?![町村])`, 'g'), `${gun}${town}${suffix}`);
}

/**
 * 生成プロンプトの末尾に付ける「地元の会話の回」の決まり（長さ・絵文字・締めの共通指示より優先）。
 * places が空なら呼ばない（地域の無いお店では使わない）。
 */
/**
 * 直近の投稿のうち「季節の食べ物」を聞いた短い投稿を1本返す（無ければ null）。
 *
 * 2026-11-20 夜間整備：同じ日に同じ問いかけが2本並んでいた。
 *   acc34 #7319「岐阜の秋といえば、やっぱり美味しいものが…一番食べたくなるものって何ですか？」
 *         #7321「岐阜の秋といえば、やっぱり富有柿ですよね。…どんな食べ方が好きですか？」（同じ日・2日前にも柿）
 *   acc33 #7295「横須賀中央の秋といえば、何を思い浮かべますか？」 #7297「川崎の秋といえば、やっぱり梨や柿ですよね」（同じ日）
 *   使い回しの検査は、地名を外すと「の秋といえばやっぱり」（漢字1字）しか残らず、決まり文句扱いで通していた。
 *   話題は5種類あるのに「食べ物・季節」に寄るため、直近で出していたら今回は別の種類を指定する（作り直しはしない＝枠を減らさない）。
 */
export function recentSeasonFoodTalk(recentPosts: readonly string[] | null | undefined): string | null {
  const RE = /[春夏秋冬](?:の味覚|といえば|の楽しみ)|この(?:季節|時期)[^。？?]{0,14}(?:食べ|楽しみ)|食べたくな|食べすぎ|食べとかないと|旬の(?:食べ物|もの)/;
  for (const p of recentPosts ?? []) {
    const t = String(p ?? '').replace(/\s+/g, ' ').trim();
    // 地元の会話は短い（長くても90字）。長い投稿の中の一言は別の話なので数えない
    if (!t || Array.from(t).length > LOCAL_TALK.hardMax + 20) continue;
    if (RE.test(t)) return t;
  }
  return null;
}

/**
 * 直近の投稿のうち「地元の会話」の形（短い・問いかけで終わる）のものを新しい順に返す（最大 max 本）。
 *
 * 2026-11-21 夜間整備：同じ日に同じ話題の地元の会話が2本並んでいた（朝の生成は1日分を続けて作る）。
 *   acc36 #7369「…『そろそろコタツ出す？』って返ってくるのは、あるあるだと思う。」 #7378「岡山も朝晩は冷えるね。コタツはもう出した？」
 *   acc24 #7359「廿日市もすっかり秋の深まりを感じますね。」 #7361「廿日市もすっかり秋ですね。」
 *   acc40 #7387「運転中、つい口ずさんでしまう曲ってありますか？」 #7389「矢掛の道って、運転中につい『あるある』って思う瞬間…」
 *   直近の投稿は上の【直近の投稿】で渡してあるが、お店の投稿に混ざって埋もれ、同じ物・同じ場面に戻っていた。
 *   地元の会話の決まりの中で「もう使った話」として名指しする（作り直しはしない＝枠は減らさない・ガードは変えていない）。
 */
export function recentLocalTalks(recentPosts: readonly string[] | null | undefined, max = 4): string[] {
  const out: string[] = [];
  for (const p of recentPosts ?? []) {
    const t = String(p ?? '').replace(/\s+/g, ' ').trim();
    if (!t || Array.from(t).length > LOCAL_TALK.hardMax + 20) continue;
    // 地元の会話は問いかけ・同意・「あるある」で終える（#7381「…急いでるとやっちゃいますよね😅」）。
    // 短いだけのお店の投稿（「車検は2か月前から受けられます😊」）は数えない
    if (!/[?？]|教えて|あるある|よね|かな|笑/.test(t)) continue;
    if (!out.includes(t)) out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * 直近60日に出した「地元の会話」の書き出し（自社の学習用アカウントだけに使う・server/autoPostScheduler.ts）。
 *   recent＝直近の recentTalks に入っていない1行目（新しい順・最大 max 本）
 *   frequent＝何度も使った書き出しの頭8字（3回以上・多い順・最大 max 本）
 *
 * 2026-11-29 夜間整備：玉島（acc10）が目標5本のうち2本しか出なかった。地元の問いかけで作り直した3回とも
 *   「倉敷の人に聞きたいんですけど、秋といえば何ですか？」（前に出した1行目）に戻り、1行目の重なりの検査（60日）で落ちていた。
 *   生成に渡していた「もう使った話」は直近10本の中の4本までで、検査が見る60日分（玉島は882本）より狭かった。
 *   60日分を数えると「玉島中央町を歩く…」8回・「玉島中央町も朝晩…」8回・「玉島で秋といえば…」5回と、地名から始める同じ頭に戻っている。
 *   検査は変えず、検査が見るのと同じ期間の書き出しを先に渡す（ガードは緩めていない）。
 */
export function usedLocalTalkOpeners(pastPosts: readonly string[] | null | undefined, alreadyNamed: readonly string[] | null | undefined = [], max = 12): { recent: string[]; frequent: string[] } {
  const named = new Set((alreadyNamed ?? []).map((t) => String(t ?? '').replace(/\s+/g, ' ').trim()));
  const recent: string[] = [];
  const count = new Map<string, number>();
  for (const t of recentLocalTalks(pastPosts, 5000)) {
    const first = (String(t).split(/(?<=[。？?！!])/)[0] ?? t).trim();
    const stem = Array.from(first.replace(/[\s　、。，．,.!！?？…「」『』（）()・:：;；]/g, '')).slice(0, 8).join('');
    if (Array.from(stem).length >= 6) count.set(stem, (count.get(stem) ?? 0) + 1);
    if (named.has(t)) continue;
    const head = Array.from(first).slice(0, 36).join('');
    if (head && recent.length < max && !recent.includes(head)) recent.push(head);
  }
  const frequent = Array.from(count.entries()).filter(([, c]) => c >= 3).sort((x, y) => y[1] - x[1]).slice(0, max).map(([k]) => k);
  return { recent, frequent };
}

/**
 * 書き出しが出尽くしているアカウント（usedOpeners.frequent がある＝自社の学習用アカウント）で、回ごとに1つ指定する話題。
 * 2026-11-29 夜間整備：書き出しを名指ししても「〇〇で冬といえば」「冬の味覚」「冬の景色」に戻り、試し生成16回のうち11回が落ちた。
 * 季節・食べ物・景色は60日で出し切っているので、まだ薄い「暮らしの小さな場面」から1つ選んで渡す。
 */
export const LOCAL_TALK_FRESH_TOPICS: readonly string[] = [
  '言い方・呼び方の違い（物の呼び名、あいさつ、語尾。「〜って言います？」の形）',
  '買い物の習慣（いつ・どのあたりで・何曜日に。店の名前は挙げない）',
  '朝の習慣（起きて最初にすること、朝ごはんの決まり）',
  '寝る前の習慣（寝る前に必ずすること）',
  '家事のあるある（洗濯・掃除・片づけの小さなこだわり）',
  '運転・通勤のあるある（信号待ち、駐車、よく使う道の選び方）',
  '子どもの頃の遊び・学校や部活の思い出',
  '休みの日の過ごし方（家派か外派か、午前と午後の使い方）',
  '待ち合わせや集まりの決まりごと（何分前に着くか、どこで待つか）',
  '好きな時間帯・音・匂い（一日のうちでほっとする時）',
  // ★2026-12-03：10個では、同じ話の繰り返しの検査（直近14日）に当たって書けない回が出た（試し生成で玉島の4枠中4回「洗濯物」「休みの日」が同じ話）。幅を広げる
  '食べ方の好み（目玉焼きに何をかけるか、カレーに入れる具、おにぎりの具など。店の名前は挙げない）',
  '飲み物の好み（コーヒーに何を入れるか、お茶は温かいか冷たいか）',
  'お風呂の習慣（朝か夜か、湯船につかる長さ、上がってから最初にすること）',
  '料理・台所のあるある（献立の決め方、作り置き、洗い物をいつするか）',
  '片づけ・収納のこだわり（捨てられない物、しまう場所の決まり）',
  '天気と関係のない外出の習慣（散歩の時間帯、歩くか自転車か）',
  '季節の行事の過ごし方（年末の大掃除をいつ始めるか、正月の過ごし方。天気・気温の話にしない）',
  '学生の頃の思い出（給食、部活、通学のしかた、文化祭）',
  'スマホ・連絡の習慣（返信の速さ、通知を切るか、電話かメッセージか）',
  '音楽・テレビ・ラジオの習慣（家事のあいだに流すもの、車の中で聞くもの）',
  '贈り物・手みやげの選び方（何を基準に選ぶか。店の名前は挙げない）',
  '靴・かばん・服の小さなこだわり（玄関で靴をそろえるか、かばんの中身）',
  '時間の使い方（早起き派か夜型か、予定を詰める派か空ける派か）',
  'ペット・植物・家の中の小さな楽しみ',
  '言いまちがい・勘ちがいのあるある（ずっと違う読み方をしていた言葉など）',
];
export function pickFreshLocalTopic(pick: number = Math.random()): string {
  const i = Math.min(LOCAL_TALK_FRESH_TOPICS.length - 1, Math.max(0, Math.floor(pick * LOCAL_TALK_FRESH_TOPICS.length)));
  return LOCAL_TALK_FRESH_TOPICS[i]!;
}

export function localTalkNote(opts: { places: readonly string[]; allowEmoji: boolean; recentSeasonFood?: string | null; recentTalks?: readonly string[] | null; focus?: string | null; usedOpeners?: { recent: readonly string[]; frequent: readonly string[] } | null; freshTopicPick?: number; relevantOnly?: boolean; winners?: readonly string[] | null }): string {
  const places = opts.places.length ? opts.places.map((p) => `「${p}」`).join('') : '登録の地域';
  // ★自社の店（relevantOnly・12/4）は、書き出しの重なりを避けるときも「土地と関係のない暮らしの話・地名なし・体の話なし」へ寄せない。
  //   書き出しを避ける指示だけ残し、話題は寄せ方（focus）に従わせる
  const usedFrequentAll = (opts.usedOpeners?.frequent ?? []).filter(Boolean);
  const genericFresh = usedFrequentAll.length > 0 && !opts.relevantOnly;
  const emoji = opts.allowEmoji
    ? '絵文字は「ときどき」。入れない回のほうが多くてよい。入れるなら1〜2個まで（上の「絵文字を1〜3個、毎回」の指示よりこちらを優先）。'
    : '絵文字は使わない。';
  const avoidFood = opts.recentSeasonFood
    ? `- ★直近で「季節の食べ物」をもう聞いている（「${Array.from(opts.recentSeasonFood.replace(/[〇○◯]{2,}/g, '…')).slice(0, 60).join('')}」）。今回は食べ物・味覚・季節の話にしない。「〜の秋（冬）といえば」でも始めない。身近な場所や景色／方言・言い方の違い／暮らしのあるある のどれかで書く。\n`
    : '';
  const talks = (opts.recentTalks ?? []).filter(Boolean);
  const avoidSame = talks.length
    ? `- ★直近の「地元の会話」はこれ（${talks.map((t) => `「${Array.from(t.replace(/[〇○◯]{2,}/g, '…')).slice(0, 50).join('')}」`).join('')}）。ここに出てくる物・場面・季節の言い方と同じ話をもう一度書かない。書き出しも変える。上の話題の種類のうち、これらと違う種類から選ぶ。\n`
    : '';
  const usedRecent = (opts.usedOpeners?.recent ?? []).filter(Boolean);
  const usedFrequent = (opts.usedOpeners?.frequent ?? []).filter(Boolean);
  const clean = (t: string) => t.replace(/[〇○◯]{2,}/g, '…');
  const avoidUsed = usedRecent.length || usedFrequent.length
    ? (usedFrequent.length ? (genericFresh ? `- ★今回の話題は「${pickFreshLocalTopic(opts.freshTopicPick)}」に限る（上の話題の種類より優先）。季節・天気・気温・食べ物・味覚・景色の話にしない。\n` : '') + `- ★このアカウントは、次の頭で始まる書き出しを何度も使っている（${usedFrequent.map((t) => `「${clean(t)}…」`).join('')}）。この頭で始めない。1行目を地名や「〜の人に聞きたいんですけど」から書き出さず、聞きたい物・場面そのものから書き出す。「秋（冬）といえば」でも始めない。\n` : '')
      + (usedRecent.length ? `- ★次の書き出しは、この2か月にもう出した（${usedRecent.map((t) => `「${clean(t)}」`).join('')}）。同じ書き出し・同じ問いをもう一度書かない。言い換えただけの形も不可。聞くことそのものを変える。\n` : '')
    : '';
  return `

【今回は「地元の会話」の回（ここまでの長さ・1行目・絵文字・締めの指示より優先・厳守）】
お店の宣伝ではなく、地元に住む人に話しかける、ふだんのつぶやきを1つだけ書く。店主が自分のスマホで、ふと打ったような文にする。
（実測：このアプリのお店で、店主が手で書いた「地元の人への小さな問いかけ」はAIの投稿より桁違いに見られ、返信も多く付いた。）
- 話題は次のどれか1つ：地元の食べ物・名物／地元の身近な場所や景色（川・海・駅・通り・公園など）／この季節の地元のこと／方言・言い方の違い／暮らしのあるある（家事・仕事・寝るとき・運転など、だれにでもあるちょっとした場面）。
- ★実測（2026-12-04・全アカウントの地元の会話540本）：よく見られたのは「この土地の人にしか答えられない具体的な話」。運転・道（普段の3.4倍）／場所・景色（2.8倍）／食べ物・名物（2.5倍）／方言・言い方（1万回以上見られた投稿の多くがこれ）。天気・季節のあいさつ（1.3倍）と、どの町でも言える暮らしの話（0.9倍）は伸びない。迷ったら、方言・道・食べ物・場所から1つ選び、物の名前を1つ入れて聞く。
${(opts.winners ?? []).length ? `- ★このお店（自社）で実際によく読まれ、返信も付いた地元への問いかけ（形の手本）：${(opts.winners ?? []).map((w) => `「${Array.from(w).slice(0, 60).join('')}」`).join('')}。同じ物・同じ問いは使わず、物や場所や言い方を変えて、この形（この土地の物の名前を出して、一言で答えられることを聞く）で書く。ほかの地域の地名は、このお店の地域の物に置きかえる。\n` : ''}${avoidFood}${avoidSame}${avoidUsed}${opts.focus ? `- ★このお店の「地元の会話」の寄せ方（上の話題の種類より優先）：${opts.focus}\n` : ''}${genericFresh ? `- ★今回の話題は土地と関係のない暮らしの話なので、地名（${places}）は1つも書かない。「（地名）で、」「（地名）でタオルを干すとき」「（地名）でも〜な人」「（地名）の人に聞きたいです」のように地名を付け足さない。「笑」は付けない。体の不調（腰が重い・肩がこる など）の話にしない。` : `- 地名（${places}のどれか）は、話の中身として自然なときだけ1回入れる。「（県名）、秋の夜長に何してます？」のように地名を頭に付け足すだけの形はしない。地元の食べ物・場所の名前そのものが地名になっていればそれで十分（10/26 三上様「地域名を無理やり入れて不自然」）。`}
- 1文目を「（地名）も冷え込んできましたね」「（地名）もすっかり冬ですね」「（地名）の冬は寒いですね」のような、地名＋季節・天気のあいさつにしない（どの町でも言える文になる）。聞きたい物・場所・言い方そのものから書き出す。
- 最後は、地元の人が一言で答えられる具体的な小さな質問で終える（形の例：「〜派ですか？」「〜って言います？」「〜ですかね？」「〜教えてください」）。
- 長さは${LOCAL_TALK.targetMin}〜${LOCAL_TALK.targetMax}字（長くても80字）。1〜3行。説明・理由・オチ・締めの挨拶は足さない。
- 話し言葉で、きれいに整えすぎない。「…」「笑」「ー！」のような、人が打つ崩しを1つ入れてよい。
- ${emoji}
- 書かないこと：お店の名前・メニュー・施術・予約・料金・営業時間・「〜な人へ」・「国家資格」・体が良くなる／効果の話・宣伝の言葉・URL・ハッシュタグ。
- 書かないこと：「今日はお祭りがある」「今日は雨」のような、その日の出来事・イベント・天気の言い切り（確かめられないため）。日付が変わっても通じる話題にする。
- 地元の名物・場所・方言は、広く知られていて確かなものだけ。自信がなければ「〜の名物といえば何ですか？」のように相手に聞く形にして、自分では言い切らない。登録に無い地元のお店の名前・人の名前・数字は書かない。
- 書き手自身や家族の体験・過去は作らない（「うちの子が」「昔の私は」「私だけ？」など）。自分が最近したことの報告（「ついにコタツ出しちゃいました」「〜食べてきました」「〜行ってきました」）も作らない。自分の話はせず、相手に聞くだけにする。
- 「〇〇」「○○」のような伏せ字・空欄は一切書かない（「私はやっぱり〇〇かな」「やっぱり〇〇！」は使えない）。名前を知らないものは、名前を出さずに質問だけで終える。「私はやっぱり、あの懐かしいメロディですね」「私はあの角を曲がる時ですね」のように、「あの〜」「例の〜」と名前を伏せた自分の答えも書かない。「やっぱりアレですよね」「あの甘い香り」「あのカーブ」のように、名前を言わずにぼかす言い方もしない（読む人には何のことか分からない）。
- 「〜いませんか？」「〜と思いませんか？」「〜ですよね？」の形は使わない。「〜とは？」「何でしょう？」のように答えを伏せて終えない。
${genericFresh ? '- 形の参考（言い回し・話題はそのまま使わない）：「朝起きて最初に飲むもの、お茶派ですか？コーヒー派ですか？」／「待ち合わせ、何分前に着くようにしてますか？」' : '- 形の参考（言い回し・話題はそのまま使わない。この地域の話に置きかえる）：「（地名）の（食べ物）、（季節）でも食べる派ですか？笑」／「（地名）の人に聞きたいんですけど、（方言の言い方）って言います？」／「（だれにでもある場面）の人ー！ （ちょっとした体のこと）になってません？」'}`;
}

/**
 * 「私はあの川沿いの道が好きです」のように、名前を伏せたまま自分の答えを言う文を落とす（地元の会話だけ）。
 *
 * 2026-11-22 夜間整備：11/20 に伏せ字「〇〇」を止めてから、代わりに「あの〜」で伏せる形が増えた
 *   （地元の会話のうち 11/21 12本中3本・11/22 18本中5本。11/9〜11/20 は 116本中3本）。11/21 に指示文へ足したが止まらなかった。
 *     #7438「…夜の散歩が気持ちいい場所ってどこでしょう？／私はあの川沿いの道が好きです。」
 *     #7444「岡山って、冬支度何から始めますか？／私はまず、あの温かい飲み物からですね。」
 *     #7447「…思わず目を奪われる景色ってありますか？／私はあの、夕焼けに染まる川沿いの道が好きです。」
 *     #7387「…口ずさんでしまう曲ってありますか？／私はやっぱり、あの懐かしいメロディですね。」 #7389「私はあの角を曲がる時ですね。」
 *   どれも質問のあとに付けた一文で、決まりは「自分の話はせず、相手に聞くだけ」。その一文を落とせば決まりどおりの文になる
 *   （事実は増えない・作り直さない＝枠は減らない）。落としたあとに問いかけが残らないときは触らない。
 */
export function stripVagueSelfAnswer(text: string): string {
  const src = String(text ?? '');
  const RE = /(?:^|(?<=[。！!？?\n]))[ \t　]*(?:私|わたし|僕|ぼく|うち)は[^。！!？?\n]{0,10}(?:あの|例の|アレ)[^。！!？?\n]{0,30}(?:です|ます|かな|だな)[ねよ]?[。！!]?(?:[ \t　]*(?:[\u2600-\u27BF]|[\uD800-\uDBFF][\uDC00-\uDFFF])\uFE0F?)*[ \t　]*(?=\n|$)/g;
  if (!RE.test(src)) return src;
  RE.lastIndex = 0;
  const out = src.replace(RE, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!/[?？]|教えて/.test(out) || localTalkLength(out) < 10) return src;
  return out;
}

/**
 * 名前を伏せた言い方（「あの、雪が降る前にやるアレ、もう済ませましたか？」「ついあの道の横道に…」）を見つける。無ければ null。
 *
 * 2026-11-22 夜間整備：#7412（acc16）・#7425（acc24）。読んだ人には何のことか分からず、答えようがない。
 *   - 「アレ」のあと名前を言わないまま質問している（「やっぱりアレですよね。／香箱ガニ、もう食べましたか？」は後で名前を言うので当てない）
 *   - 書き出しの文の「あの＋場所・物」（前に指すものが無い。「金木犀の香り。あの香りがすると…」は前の文を指すので当てない）
 *   直近120日の公開済みの地元の会話で当たるのは8本（#6411・#6624・#6734・#7412・#7425 ほか）。作り直しの理由に使う（最後の作り直しでは公開する＝枠は減らさない）。
 */
export function findVagueName(text: string): string | null {
  const t = String(text ?? '').trim();
  // 「コアレ」「アレルギー」のような言葉の一部は数えない
  const are = t.match(/(?<![ァ-ヶー])アレ(?![ァ-ヶー])[、,]?[^。\n「『]{0,14}[?？]/);
  if (are) return are[0];
  const first = t.split(/[。！!？?\n]/).map((x) => x.trim()).find(Boolean) ?? '';
  const ano = first.match(/(?:あの|例の)(?:道|通り|橋|川|坂|角|店|場所|公園|景色|味|匂い|香り|音|曲|メロディ|飲み物|食べ物)[^、。]{0,8}/);
  return ano ? ano[0] : null;
}

/** 名前を伏せた言い方で作り直すときに渡す一言 */
export function vagueNameRetryHint(found: string): string {
  return `前の案は「${found}」と名前を伏せた言い方で、読んだ人には何のことか分からない。「あの〜」「例の〜」「アレ」を使わない。広く知られた物の名前（こたつ・おでん・みかん など）をそのまま書くか、名前を出さずに「どこですか？」「何ですか？」と相手に聞くだけにする。`;
}

/** 本文の字数（空白を除く） */
/**
 * 土地と関係のない話に付け足した地名を外す（自社の学習用アカウントで、話題を「暮らしの小さな場面」に限っている回だけ）。
 *
 * 2026-12-03 三上様「ムーブアクトも特に玉島店が不自然すぎます」。12/2〜12/3 の玉島（acc10）は出た10本が全部この形：
 *   #8102「倉敷市玉島で、／子どもの頃、絆創膏のこと『カットバン』って呼んでました？」
 *   #8092「洗濯物を畳むとき、ハンガーから外す順番って決まってますか？／玉島の人に聞きたいです。」
 *   #8161「布団に入ってからスマホを見る時間、 倉敷市玉島でもやめられない人って多いですかね？笑」
 *   #8217「玉島中央町でタオルを干すとき、物干し竿の端っこに詰めがちです。」
 *   11/29 に話題を洗濯・朝の習慣・寝る前などに限ったが、地名は「自然なときだけ」のままだったので、毎回付け足されていた。
 * ここでは付け足しだと言い切れる形（「地名で、」「地名でも」「地名の人に聞きたいです。」）だけを外す。
 * 「地名でタオルを干すとき」のように外すと文が崩れる形は外さず、remainingPlace で見つけて作り直しに回す。
 * 外したあとに問いかけが残らない・短すぎるときは触らない。
 */
function placePattern(places: readonly string[]): string | null {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = Array.from(new Set(places.map((p) => String(p || '').trim()).filter((p) => Array.from(p).length >= 2))).sort((a, b) => b.length - a.length);
  if (!names.length) return null;
  return `(?:(?:${names.map(esc).join('|')})[市区町村]?){1,3}`;
}
export function stripTackedOnPlace(text: string, places: readonly string[]): string {
  const src = String(text ?? '');
  const P = placePattern(places);
  if (!P) return src;
  let out = src
    // 「玉島の人に聞きたいです。」だけの一文
    .replace(new RegExp(`(^|(?<=[。！!？?\\n]))[ \\t　]*${P}の(?:人|方|みなさん|皆さん)に聞きたい(?:です|んです)?[。！!]?[ \\t　]*(?=\\n|$)`, 'g'), '$1')
    // 文の頭の「倉敷市玉島で、」「倉敷市玉島でも、」
    .replace(new RegExp(`(^|(?<=[。！!？?\\n]))([ \\t　]*)${P}でも?、[ \\t　]*\\n*`, 'g'), '$1$2')
    // 文の途中の「、倉敷市玉島でも」
    .replace(new RegExp(`、[ \\t　]*${P}でも(?=[^、。])`, 'g'), '、');
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  if (out === src.trim()) return src;
  if (Array.from(out.replace(/\s+/g, '')).length < 12) return src;
  if (/[?？]/.test(src) && !/[?？]/.test(out)) return src;
  return out;
}
/** 地名がまだ残っていればその地名を返す（無ければ null） */
export function remainingPlace(text: string, places: readonly string[]): string | null {
  const P = placePattern(places);
  if (!P) return null;
  return String(text ?? '').match(new RegExp(P))?.[0] ?? null;
}
export function tackedOnPlaceRetryHint(found: string): string {
  return `- 「${found}」と地名を書いている。今回は土地と関係のない暮らしの話なので、地名は1つも書かない。「（地名）で〜するとき」「（地名）の人に聞きたい」の形にせず、聞きたい場面そのものから書き出す。`;
}

/**
 * 1文目が「（地名）も冷え込んできましたね。」のような、地名＋季節・天気のあいさつなら、その文を返す（無ければ null）。
 *
 * 2026-12-03 三上様「残っている課題も全部直して」。お客様の直近5日の地元の会話63本を読むと、ほぼ全アカウントでこの形から始まっていた：
 *   「神崎本宿もすっかり冷えてきました。」「廿日市も本格的に寒くなってきましたね。」「岐阜市も朝晩は冷え込みますね。」
 *   「川崎の街も、すっかり秋めいてきましたね。」「矢掛町も冬本番ですね。」
 * どの町でも言える文で、地名は頭に付けただけ（10/26 三上様「地域名を無理やり入れて不自然」）。
 * 問いかけの文（「金沢の冬支度、そろそろ始めましたか？」）は対象外。
 */
export function findPlaceGreetingOpener(text: string, places: readonly string[]): string | null {
  const P = placePattern(places);
  if (!P) return null;
  const first = (String(text ?? '').trim().split(/(?<=[。！!？?\n])/)[0] ?? '').trim();
  if (!first || /[?？]|か[。]?$/.test(first)) return null;
  // 「（地名）も／でも／は／の街も」＋季節・天気の言い方だけ。「金沢の冬、雪が降ると車のフロントガラス凍りますよね。」のように
  // 土地の具体的な場面を言っている文は対象外（12/3 見本集で止めすぎ3本）
  if (!new RegExp(`^${P}(?:の街|の町)?(?:でも|も|は)[、 　]?`).test(first)) return null;
  if (!/冷え|寒く|寒い|涼し|暑|秋め|秋が深|すっかり(?:秋|冬|春|夏)|冬景色|冬本番|本格的|朝晩/.test(first)) return null;
  if (!/(ね|ました|ます|です)[。！!]?$/.test(first)) return null;
  return first;
}
export function placeGreetingRetryHint(found: string): string {
  return `- 1文目「${Array.from(found).slice(0, 30).join('')}」は、地名に季節・天気のあいさつを付けただけで、どの町でも言える。この形で始めない。季節・天気・気温のあいさつは書かず、聞きたい物・場所・言い方そのものから書き出す。`;
}

export function localTalkLength(text: string): number {
  return Array.from(String(text ?? '').replace(/\s+/g, '')).length;
}

/** このお客様は地元の会話を作らない方か */
export function localTalkOptedOut(userId: number | null | undefined): boolean {
  return userId != null && LOCAL_TALK.optOutUserIds.includes(Number(userId));
}

/**
 * ご本人の✕で「地元の会話」を止めるか（2026-12-13 夜間整備 acc37）。
 *
 *   お知らせ（10/22）で「合わないと感じたら✕を付けてください。出にくくなります」とお伝えしているが、✕は割合を下げるだけで 0 にはならない。
 *   お店の話がほかの検査で書けない日は、検査に当たりにくい地元の会話が保証パスの最後に選ばれ、
 *   6本すべてに✕（公開0本）の方へ 12/6・12/9・12/11・12/12 と届いていた（地元の飲食店を尋ねる問いかけ）。
 *   直近 days 日に✕が LOCAL_TALK_REJECT_MIN 回以上・◯が0・公開した地元の会話が0本なら、その方には作らない。
 *   1本でも公開している方（✕は話題への✕で、形そのものは使っている＝acc25・acc33・acc34）は今までどおり。
 *   ◯が付く・✕が期間から外れると自動で戻る。
 */
export const LOCAL_TALK_REJECT_MIN = 3;
export const LOCAL_TALK_REJECT_DAYS = 30;
export function localTalkRejectedByOwner(v: { bad: number; good: number; posted: number } | null | undefined): boolean {
  if (!v) return false;
  return Number(v.bad) >= LOCAL_TALK_REJECT_MIN && !(Number(v.good) > 0) && !(Number(v.posted) > 0);
}

/**
 * お客様が書き方の決まりで「地元の投稿はいらない」と決めているか（2026-10-21 お知らせ：
 * 「止めたいときは『決まり：地元の投稿はいらない』と送ってください」）。アカウントごと・コードの書き換えなしで止まる。
 */
export function localTalkOptedOutByRules(rules: readonly string[] | null | undefined): boolean {
  return (rules ?? []).some((r) => /(地元|地域)/.test(r) && /(いらない|要らない|不要|作らない|つくらない|止め|やめ|出さない|書かない|なし|無し)/.test(r));
}

/**
 * アカウントごとの「地元の会話」の入れ方（運営が足す・夜間に反映）。
 *
 * 2026-11-28 acc25：よく見られるのは地元の会話だけ（17本で平均729表示。お店の話は54本で平均136）なのに、
 *   ご本人の✕が4つ付いて割合が 40%→4% まで下がり、11/13 以降はほぼお店の話だけ・1本100表示前後になっていた。
 *   ✕が付いたのは天気・気温・季節の食べ物・景色の感想（「岡山もすっかり秋ですね。…何を食べたくなりますか？」など）で、
 *   そのまま公開されてよく見られたのは、土地の文化や受け継ぐものを聞く形
 *   （「岡山に代々受け継がれてきたものって、何かありますか？」1,993表示／「岡山で紅葉を見に行く時、着物でお出かけするのも素敵ですよね。どこかおすすめの場所はありますか？」1,063表示）。
 *   → ✕の付いた話題は外したまま、見られた形に寄せて everyN 本に1本は入れる（三上様「岩根さんのフォローを進めて」）。
 *
 *  - everyN：直近 everyN-1 本（見送り・取り消しも数える）に地元の会話が無ければ、次の1本を地元の会話にする（3 ＝ 1日3本の方で1日1本）。
 *    ご本人が見送った直後は「直近にある」と数えるので、続けては出さない。「代わりを作る」で外された回も出さない。
 *  - focus：その回の指示に足す寄せ方（localTalkNote）。
 *  止めるときはこの表から消す（地元の会話そのものを止めるのは optOutUserIds・ご本人の決まり「地元の投稿はいらない」）。
 */
export interface LocalTalkPlan {
  everyN: number;
  focus: string;
  /** true：直近 everyN-1 本に地元の会話があれば、重みの選択でも選ばない（everyN 本に1本まで） */
  capped?: boolean;
  /** true：町とも体とも関係のない「どこでも言える暮らしの話」にしない（自社の店・12/4） */
  relevantOnly?: boolean;
}

/**
 * 自社の店（Moveact）の地元の会話の寄せ方（2026-12-04 三上様「全然関係のなさすぎる投稿ばかり。エリアも関係ない。集客につながらない」）。
 * 実測：玉島は直近14日43本中22本が地元の会話で、「目玉焼き」「ラジオ」「洗濯物の畳み方」など町とも体とも関係ない話・地名なしが並んだ
 * （同じ書き出しを避ける 11/29 の直しが「土地と関係のない暮らしの話・地名なし・体の話なし」へ寄せていた）。
 * 守る決まり：12/3 場面に地名を付け足さない／10/26 地名を無理に入れない／地元の会話では宣伝・効果・施術を書かない／
 * 玉島の回復期間（〜12/07）の宣伝の文なし。
 */
const MOVEACT_LOCAL_FOCUS =
  '体の店の「地元の会話」は、次の2つのどちらかだけにする。'
  + '(1) この町の人にしか答えられない話：地元の道・場所・名物・方言（物や場所の名前を1つ入れて聞く）。'
  + '(2) だれにでもある暮らしの場面の体のこと（寝る向き・枕・座り方・抱っこ・家事や運転のときの姿勢・靴 など）を聞く。'
  + '目玉焼きの味付け・朝の飲み物・ラジオと音楽・洗濯物の畳み方・大掃除・手みやげのような、町とも体とも関係のない話はしない。'
  + '(1)では、場所・名物・言い方の名前そのものを話の主役にする（地名を頭に付け足すだけにしない）。'
  + '(2)では地名を1つも書かない（体の話に地名を付けると不自然＝12/3 三上様）。良くなる・効果・施術・お店の話もしない（聞くだけで終える）。'
  + '形の参考（言い回しはそのまま使わない）：「寝るとき横向き派の人、朝どっちの肩が固まってます？」／「（地元の名物の名前）、家ではどうやって食べてます？」';

export const LOCAL_TALK_ACCOUNT_PLAN: Readonly<Record<number, LocalTalkPlan>> = {
  // 玉島（1日5本）：5本に1本＝1日1本まで
  10: { everyN: 5, focus: MOVEACT_LOCAL_FOCUS, capped: true, relevantOnly: true },
  // 金光（1日10本）：10本に1本＝1日1本まで
  12: { everyN: 10, focus: MOVEACT_LOCAL_FOCUS, capped: true, relevantOnly: true },
  25: {
    everyN: 3,
    focus:
      '地元の人に「和の文化・代々受け継ぐもの・着物でのお出かけ・お茶やお稽古ごと・晴れの日の思い出」のどれかを聞く。'
      + '天気・気温・朝晩の冷え込み・季節のあいさつ・季節の食べ物や飲み物・景色の感想は書かない（ご本人が見送っている）。'
      + 'お店の品ぞろえ・お手入れ・仕立て・相談の話にはつなげず、聞くだけで終える。必ず質問で終える。'
      + '形の参考（言い回しはそのまま使わない）：「（地名）で着物を着て出かけるなら、どこに行きたいですか？」／「おばあちゃんから受け継いだもの、何かありますか？」／「成人式や七五三の着物、今もしまってありますか？」',
  },
  // ★acc38 は 11/29 夜に「3本に1本」で入れたが、12/1 に外した：ご本人が2日続けて見送り、
  //   「整骨院と関係の無い話題が出てきている」と書かれた（お客様がいらないと言った投稿は出さない）。
  //   止め方は optOutUserIds（下）と、アカウントの書き方の決まり「地元の投稿はいらない」。
};

export function localTalkPlanFor(accountId: number | null | undefined): LocalTalkPlan | null {
  return accountId != null ? LOCAL_TALK_ACCOUNT_PLAN[Number(accountId)] ?? null : null;
}

/** 上限のあるアカウントで、直近 everyN-1 本にもう地元の会話がある（＝今回は選ばない） */
export function localTalkCapped(plan: LocalTalkPlan | null | undefined, recentAngles: readonly string[] | null | undefined): boolean {
  if (!plan?.capped || !(plan.everyN >= 2)) return false;
  return (recentAngles ?? []).slice(0, plan.everyN - 1).includes(LOCAL_TALK_ANGLE_ID);
}

const BODY_WORDS = /(肩|腰|首|背中|背筋|姿勢|猫背|寝る|寝方|寝返り|寝相|寝つき|枕|座り|座る|座って|立ち仕事|抱っこ|膝|ひざ|足|脚|かかと|靴|体|からだ|カラダ|ストレッチ|歩き|歩く|太もも|お尻|ふくらはぎ|手首|腕|階段|骨盤|産後|こり|凝り|むくみ|冷え)/;

/**
 * 自社の店の地元の会話が、町とも体とも関係のない話になっていないか（true＝関係がない・作り直し）。
 * 地名（登録の地域・地元の言葉）か、体の言葉が1つでもあれば関係あり。
 */
/** 体の話か（自社の店の地元の会話で、地名を付けてはいけない側の話） */
export function bodyTalk(text: string): boolean {
  return BODY_WORDS.test(String(text ?? ""));
}

export function offTopicLocalTalk(text: string, places: readonly string[]): boolean {
  const t = String(text ?? "");
  if (BODY_WORDS.test(t)) return false;
  return !places.some((p) => p && t.includes(p));
}

/** 入れ方を決めてあるアカウントで、次の1本を地元の会話にするか（recentAngles は新しい順） */
export function localTalkDue(plan: { everyN: number } | null | undefined, recentAngles: readonly string[] | null | undefined): boolean {
  if (!plan || !(plan.everyN >= 1)) return false;
  return !(recentAngles ?? []).slice(0, plan.everyN - 1).includes(LOCAL_TALK_ANGLE_ID);
}

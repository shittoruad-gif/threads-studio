/**
 * 「同じような内容ばかり」を、言い回しではなく「話題」の単位で止める（2026-09-25 三上様指示）。
 *
 * > 「クライアントから同じような意見が何度も出ているので修正して」
 *
 * ★きっかけ（プレステージ様 acc22・実データ）
 *
 * 9/24〜9/25 に「同じような内容ばかり」で4回見送られた。直近の投稿はほぼすべてが
 *   「未経験で技術を覚えられるか不安 → 先輩も最初は不安 → 2年で役職に → スタッフが優しい」
 * の同じ流れだった。9/25 10:31 に見送った直後の「代わりを作る」（10:33）も同じ流れで、10:48 にまた見送られた。
 *
 * 9/24 の直し（declinedPatterns.ts）は「見送られた投稿に共通する言い回し」を禁止するもので、
 * 「最初は不安でした」を禁止しても「『技術、覚えられるかな』って不安でした」と言い換えれば通っていた。
 * しかも出どころは、ご登録の
 *   N1顧客像（3行とも「未経験→役職・指名」）、お客様の声（「スタッフが優しく」「変化を一緒に喜べる」）
 * で、この2欄はプロンプトで「そのまま使う」「★最優先で1〜2個使う」と指示されているうえ、
 * 「お店の主題」として禁止の対象から外していた。材料そのものは豊富（勉強会・賞与・産休育休・体質別エステ・
 * 3店の雰囲気・カジュアル面談…）なのに、毎回同じ2欄から書いていた。
 *
 * ここでは次の2つを作る。
 *  1. 直近の投稿の多くに出ている「話題の言葉」（未経験・不安・役職…）＝今日は触れない
 *  2. ご登録の材料のうち、まだ使っていないものを1つ＝今日の主題
 * 使うのは「同じような内容ばかり」と言われた方だけ（ふつうのお客様の生成は変わらない）。
 */
import { REPETITION_RULES } from './repetitionRules';

import { looksLikeFragment } from "./topicRotation";
import { POST_ANGLES, PERSONAL_EXTRA_ANGLES, STUDY_EXPERIMENT_ANGLES } from "./postAngles";

/** 選択肢の見本の伏せ字（〇〇・○○・◯◯・●●・××・XX）が埋まらないまま残っているか */
export function hasUnfilledPlaceholder(s: string): boolean {
  return /[〇○◯●×✕]{2,}|[XxＸｘ]{2,}(?![a-zA-Zａ-ｚＡ-Ｚ])/.test(String(s ?? ""));
}

/** 漢字・カタカナの2字以上のつながり（＝話題を表す言葉の候補） */
const WORD_RUN = /[一-龠々ァ-ヶー]{2,}/g;

/**
 * 話題の言葉として数えない、どの投稿にも出るふつうの言葉。
 * ★ここに業種の言葉（エステ・整体…）は入れない。業種・店名・地名は protect で外す。
 */
const COMMON = new Set([
  "客様", "一緒", "大切", "自分", "気持", "本当", "毎日", "今日", "場所", "仕事", "最初", "時間",
  "大丈夫", "安心", "笑顔", "理想", "一番", "当院", "当店",
  // ★2026-11-16 夜間整備 acc38：「あなたの状態に合わせた」「つらい状態」の「状態」が「見送られた投稿の主役の言葉」に数えられ、
  //   代わりの生成が stickyDeclined「状態」に16回当たって6枠を捨てていた。話題ではなく、どの院の投稿にも出る言葉
  //   「ケア」も同じ（「ライトケアコース」の見送りから「ケア」1語が禁止になり、「体のケア」と書いた下書きが最後の作り直しで落ちた。
  //   「頭皮ケア」のような話題の言葉は1語として数えるので今までどおり拾う）
  "状態", "状況", "ケア",
  // ★2026-12-13 夜間整備 acc37（交通事故とスポーツのケガが専門の接骨院）：「ケガ」「身体」が「見送られた投稿の主役の言葉」になり、
  //   3日で stickyDeclined「ケガ」23回・「身体」3回の作り直し、保証パスでも書けずが5回。お店の話が書けないので、検査に当たらない
  //   地元の会話（ご本人が6本すべてに✕）だけが承認カードで届いていた。ご本人は手直しでも「ケガ」と書いている。
  //   話題ではなく、体を診るお店ならどの投稿にも出る言葉。見送りの言い回しは declinedPatterns が今までどおり止める
  //   「施術」も同じ（健康系のお店は「治療」を「施術」に言い換える決まりなので、どの投稿にも出る。上の3語を外すと次に繰り上がってくる）
  "身体", "ケガ", "怪我", "施術",
  // 場所の言い方（この店らしさ＝identityGuard が地名・場所を求めるので、禁止にしない）
  "駅前", "駅近", "地元", "地域",
]);

function norm(text: string): string {
  return String(text ?? "")
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[\s　]+/g, "");
}

/** 文に出てくる話題の言葉（漢字・カタカナ2字以上） */
export function topicWordsOf(text: string): string[] {
  return Array.from(new Set(norm(text).match(WORD_RUN) ?? [])).filter((w) => !COMMON.has(w) && !/^ー/.test(w));
}

/** 店名・地名・業種・対象のお客様など、毎回出てよい言葉を細かく分ける */
function protectWordsOf(protect: readonly (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const raw of protect) {
    for (const w of topicWordsOf(String(raw ?? ""))) {
      out.add(w);
      // 「横須賀中央駅」→「横須賀」「中央」のように、区切りでも分ける（本文は略して書くことが多い）
      for (const m of w.match(/[^都道府県市区町村郡駅店]+[都道府県市区町村郡駅店]?/g) ?? []) if (m.length >= 2) out.add(m.replace(/[都道府県市区町村郡駅店]$/, ""));
    }
  }
  return Array.from(out).filter((w) => w.length >= 2);
}

/**
 * 言葉を言い換えても同じに見える「流れの型」（2026-09-26 三上様指示「また同じものばかり」）。
 *
 * ★きっかけ：9/25 夜に上の「話題の言葉」を入れたあとも、同じ求人アカウントで
 *   「覚えるのが大変そう？／難しそう／自分にできるかな → 先輩が教える → 一緒にプロを目指しませんか」
 *   が続き、また「同じ」で見送られた。「覚えられる」「できるかな」はかなを含むので、
 *   漢字・カタカナの言葉を数える上の仕組みでは拾えない。流れの入り口と締めを型として数える。
 */
export const FRAMES = [
  {
    key: "worry",
    where: "head" as const,
    re: /不安|できるかな|できるか[？?]|できるのか|覚えられ|覚えるのが|覚えることが|難しそう|大変そう|自分にでき|ついていけ|向いてるか|向いているか|未経験/,
    note: "書き出しを「不安・難しそう・大変そう・自分にできるかな・覚えられるか・未経験」から入らない。「不安→教えてもらえる→大丈夫」の流れは直近で何度も使っているので、今日は書かない。",
  },
  {
    key: "invite",
    where: "tail" as const,
    re: /目指しませんか|目指しましょう|一緒に成長|成長しませんか|成長を応援|踏み出しませんか|一緒に働きませんか/,
    note: "締めを「一緒に◯◯を目指しませんか／成長しませんか／成長を応援します」にしない。締めはこの投稿の内容に固有の1文にする。",
  },
  {
    // ★2026-10-17 夜間整備：「〇〇の店舗オーナーさんからよく聞く話です」の前置きが直近30日で acc36 37本・acc12 31本・acc10 26本。
    //   言い回しの点検（duplicatePhrase）は「からよく聞く」「よく聞く話です」と少しずつ変えて書き直されるので止まらず、
    //   10/17 は acc36 で23回作り直し・6枠を見送っていた。位置は2〜4行目に来ることが多いので本文全体で見る。
    key: "hearsay",
    where: "any" as const,
    re: /よく聞[くきか]|聞くことが多|よく耳に|からよく言われ|本当に多い声/,
    note: "「〇〇さんからよく聞く話です」「よく聞きます」「こんな声を聞くことが多いです」のような、誰から聞いたかの前置きを今日は書かない（直近で何度も使っている）。悩みや場面は前置きなしでそのまま書く。",
  },
  {
    // ★2026-11-01 夜間整備：どい接骨院様（acc37）で「安静にしすぎる／痛いから動かないと、かえって長引く・逆効果」の投稿が
    //   4日で4本（#5193・#5441・#5561 ✕・#5573）。言い回しが毎回違う（「動かないでいると長引く」「とりあえず安静」「動かないようにしてしまいがち…逆効果」）
    //   ので、漢字2字以上の言葉を数える仕組みでは拾えない。治療院の投稿でいちばん多い主張なので、型として数える。
    key: "rest_myth",
    where: "any" as const,
    re: /安静|動かない|動かさない|動かずに|じっとして|逆効果|長引[くき]/,
    note: "「安静にしすぎる／痛いから動かないと、かえって長引く・逆効果」という主張は直近で何度も書いている。今日はこの話（安静・動かない・逆効果・長引く）を書かない。言い換えて同じ主張をするのも不可。別の材料（メニュー・よくある質問・季節・営業案内）から書く。",
  },
];
export type FrameKey = (typeof FRAMES)[number]["key"];

function headOf(text: string): string {
  return String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 2).join("");
}
function tailOf(text: string): string {
  return String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-2).join("");
}

/** その文が当たっている型（書き出しの型は先頭2行、締めの型は末尾2行で見る） */
export function framesOf(text: string, keys?: readonly string[]): FrameKey[] {
  return FRAMES
    .filter((f) => !keys || keys.includes(f.key))
    .filter((f) => f.re.test(f.where === "head" ? headOf(text) : f.where === "tail" ? tailOf(text) : String(text ?? "")))
    .map((f) => f.key);
}

/** 材料の1行・お手本の1文など、短い文がその型の言い回しを含むか（位置は問わない） */
export function lineHitsFrames(line: string, keys: readonly string[]): boolean {
  return FRAMES.some((f) => keys.includes(f.key) && f.re.test(String(line ?? "")));
}

export interface FreshTopicPlan {
  /** 直近の投稿の多くに出ている話題の言葉（今日は触れない）。多い順 */
  overused: string[];
  /** 直近の投稿の多くが当たっている流れの型（今日は使わない） */
  frames?: FrameKey[];
  /** 今日の主題（まだ使っていない材料から1つ）。候補が無ければ null */
  topic: string | null;
  /** 何本の投稿から数えたか */
  sampleSize: number;
}

/**
 * 直近の投稿から「使いすぎの話題」を数え、まだ使っていない材料を1つ選ぶ。
 *
 * @param recentPosts 直近の投稿（公開・確認待ち・見送りを含む、新しい順）
 * @param materials   ご登録の材料（1行＝1項目）
 * @param protect     毎回出てよい言葉（店名・地名・業種・対象のお客様）
 * @param index       同じ日の枠ごとに別の材料を選ぶための番号
 */
export function planFreshTopic(params: {
  recentPosts: readonly string[];
  materials: readonly (string | null | undefined)[];
  protect: readonly (string | null | undefined)[];
  index?: number;
  maxOverused?: number;
  /** 主題にしない言葉（NGワード・見送られた主役の言葉）。含む材料は主題の候補から外す（2026-09-30） */
  avoid?: readonly string[];
  /** 直近に「同じ言い回し」で落ちた言い回し（postRejectLog の duplicatePhrase）。本文のどこでも見る型の判定に使う */
  rejectedPhrases?: readonly string[];
}): FreshTopicPlan {
  // 数字は shared/repetitionRules.ts の R1（唯一の正）
  const docs = params.recentPosts.map(norm).filter((d) => d.length >= 10).slice(0, REPETITION_RULES.topic.window);
  const empty: FreshTopicPlan = { overused: [], frames: [], topic: null, sampleSize: docs.length };
  if (docs.length < 4) return empty;

  // 流れの型：直近の3割以上（最低3本）が同じ入り方・締め方なら、今日は使わない（改行を残した原文で見る）
  const raws = params.recentPosts.filter((t) => norm(t).length >= 10).slice(0, 12);
  const minFrameDocs = Math.max(3, Math.ceil(raws.length * 0.3));
  // ★2026-10-18 夜間整備：型の言い回しで毎回落ちる方は、その文が公開まで残らないので直近の投稿では数えられない
  //   （acc36 10/18：「店舗オーナーさんからよく聞く悩みです」で32回作り直し・14枠見送り、直近12本に hearsay は2本だけ）。
  //   落ちた言い回しが3つ以上その型に当たれば、型として避ける。位置の分からない切れ端なので、本文のどこでも見る型だけ
  const rejected = (params.rejectedPhrases ?? []).map((p) => String(p ?? ""));
  const frames = FRAMES.map((f) => f.key)
    .filter((k) => raws.filter((t) => framesOf(t, [k]).length > 0).length >= minFrameDocs
      || (FRAMES.find((f) => f.key === k)!.where === "any" && rejected.filter((p) => lineHitsFrames(p, [k])).length >= 3));

  const protect = protectWordsOf(params.protect);
  const isProtected = (w: string) => protect.some((p) => p.includes(w) || w.includes(p));

  // 言葉ごとに「何本の投稿に出たか」を数える（「役職」は「役職者」の投稿でも出たと数える）
  const candidates = new Set<string>();
  for (const d of docs) for (const w of topicWordsOf(d)) candidates.add(w);
  const df = new Map<string, number>();
  candidates.forEach((w) => {
    if (isProtected(w)) return;
    const n = docs.filter((d) => d.includes(w)).length;
    df.set(w, n);
  });

  // ★直近の3割以上（最低3本）に出ている言葉を「使いすぎ」とする。
  //   プレステージ様の直近10本（9/25 実測）は「技術」「不安」「スタッフ」5本、「先輩」「異業種」4本、
  //   「未経験」「役職」3本。4割（4本）で切ると「未経験」「役職」が漏れ、試しに作った案にまだ出ていた。
  const minDocs = Math.max(REPETITION_RULES.topic.minPosts, Math.ceil(docs.length * REPETITION_RULES.topic.share));
  const frequent = Array.from(df.entries()).filter(([, n]) => n >= minDocs).sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
  // 長い言葉は、それを含む短い言葉が選ばれていれば要らない（「役職者」は「役職」で足りる）
  const overused: string[] = [];
  for (const [w] of frequent) {
    if (overused.some((o) => w.includes(o))) continue;
    overused.push(w);
    if (overused.length >= (params.maxOverused ?? 8)) break;
  }
  if (overused.length === 0 && frames.length === 0) return empty;

  // 材料を1行ずつに分け、「使いすぎの言葉を含む数」と「直近の投稿での使われ具合」で並べる
  const items: string[] = [];
  for (const m of params.materials) {
    for (const { line, fromList } of String(m ?? "").split(/\r?\n/).flatMap((l) => {
      const parts = splitListLine(l);
      return parts.map((x) => ({ line: x, fromList: parts.length > 1 }));
    })) {
      // ★「よくある質問」を問いと答えの行に分けて登録した方は、答えの行だけでは何の話か分からないので主題にしない。
      //   問いの行は頭の「Q1.」を外して候補にする（2026-12-28 夜間整備 acc42：主題「A. もちろん大歓迎です！😊」が選ばれ、
      //   「主題を書いていない」で4回作り直していた）
      const noBullet = line.replace(/^\s*[-–—*●○◯□■・･]\s*/, "").trim();
      if (/^[AＡ][0-9０-９]*\s*[.．:：]/.test(noBullet)) continue;
      const s = noBullet.replace(/^[QＱ][0-9０-９]*\s*[.．:：]\s*/, "").trim();
      if (s.length < 4) continue;
      // 文の途中で改行されただけの行（「お茶をされている方に、」）は主題にできない
      if (looksLikeFragment(s.replace(/[。．.]$/, ""))) continue;
      if (items.some((x) => norm(x) === norm(s))) continue;
      // ★NGワード・見送られた主役の言葉を含む材料は主題にしない（9/30 香取様：NGの「11年」の行が主題に選ばれていた）
      if ((params.avoid ?? []).some((w) => w && norm(s).includes(norm(w)))) continue;
      // ★選択肢の見本のまま埋まっていない材料（「専門特化（〇〇専門）」）は主題にしない（2026-10-07 夜間整備）。
      //   account 27 で主題に選ばれ、何を書いても自然さの点検に落ち、保証パス3回とも書けなかった。
      if (hasUnfilledPlaceholder(s)) continue;
      // ★一覧に名前だけ並んでいる、その店だけの商品名（「ライトケアコース」「早期回復コース」）は主題にしない（2026-11-16 夜間整備 acc38）。
      //   中身（時間・内容・誰向け）の登録が無いので、主題にすると下書きが中身を書き足す。11/16 朝の3本がこの形で3本とも見送られ、
      //   1本は「言っていることが違う」とお聞きした。「猫背矯正」「ヘッドセラピー」のような一般の名前は今までどおり主題にする。
      //   対象は、1行に名前を並べた一覧から分けたものだけ（1項目ずつ登録された「肩こり/頭痛専門コース」などは今までどおり）
      if (fromList && isBareProductName(s)) continue;
      items.push(s);
    }
  }
  // ★材料の言葉が漢字・カタカナの続きで長くなると（「〇〇担当歴」）、投稿の「〇〇」と一致せず
  //   「まだ使っていない材料」に見えていた。10/10〜10/14 にある院で5本中4本がこの材料のまま主題に選ばれ続け、
  //   ご本人から「〇〇の話題はいらない」（ご質問 #57）。投稿の言葉（3字以上）が材料の言葉の半分以上を占めていれば、使ったと数える
  const docWordsOf = (ds: readonly string[]) => {
    const out = new Set<string>();
    for (const d of ds) for (const w of topicWordsOf(d)) if (w.length >= 3 && !isProtected(w)) out.add(w);
    return Array.from(out);
  };
  const allDocWords = docWordsOf(docs);
  const last3Words = docWordsOf(docs.slice(0, 3));
  // ★漢字だけの4〜8字の材料（「制服貸与」）は、投稿では助詞を挟んで書かれる（「制服を貸与」）。
  //   2字ずつに分けた全部が同じ1本に出ていれば使ったと数える（2026-10-18 acc22：「制服貸与」が使っていない材料に見え、
  //   「同じ」と見送られた2日後にまた今日の主題に選ばれて見送られた）
  const kanjiChunks = (w: string): string[] => {
    if (!/^[一-龠々]{4,8}$/.test(w)) return [];
    // 2字ずつ。奇数なら最後を3字にする（「実績賞与金」→「実績」「賞与金」）
    const out: string[] = [];
    let i = 0;
    while (i < w.length) {
      const n = w.length - i === 3 ? 3 : 2;
      out.push(w.slice(i, i + n));
      i += n;
    }
    return Array.from(new Set(out));
  };
  const wordUsedIn = (w: string, ds: readonly string[], dws: readonly string[]) => {
    if (ds.some((d) => d.includes(w))) return true;
    if (w.length >= 5 && dws.some((dw) => w.includes(dw) && dw.length * 2 >= w.length)) return true;
    const chunks = kanjiChunks(w);
    return chunks.length >= 2 && ds.some((d) => chunks.every((c) => d.includes(c)));
  };
  const scored = items.map((s) => {
    const words = topicWordsOf(s).filter((w) => !isProtected(w));
    const hitOverused = overused.filter((o) => norm(s).includes(o)).length;
    // その材料の言葉が、直近の投稿にどれだけ出ているか（0〜1）
    const used = words.length === 0 ? 1 : words.filter((w) => wordUsedIn(w, docs, allDocWords)).length / words.length;
    // 使いすぎの型の言い回しを含む材料（「技術を覚えられるか不安」）は主題にしない
    const hitFrame = lineHitsFrames(s, frames) ? 2 : 0;
    // ★直近3本の主役だった材料（言葉の半分以上が直近3本に出ている）は、今日は主題にしない（2026-09-30 三上様「1〜3を今夜」）
    const last3 = docs.slice(0, 3);
    const inLast3 = words.length > 0 && words.filter((w) => wordUsedIn(w, last3, last3Words)).length / words.length >= 0.5 ? 2 : 0;
    return { s, score: hitOverused * 2 + hitFrame + used + inLast3, words: words.length };
  }).filter((x) => x.words > 0);
  if (scored.length === 0) return { ...empty, overused, frames };
  // いちばん使われていない材料の中から、枠ごとに順に選ぶ（同じ日の3案が同じ主題にならないように）
  // ★3字以上の言葉が無い切れ端（「購入して頂いている。」）は、ほかに候補があれば主題にしない（9/30 岩根様）
  //   使いすぎの言葉を含む材料（score 2以上）しか残らないなら、切れ端でも今までどおり候補に残す
  const solid = scored.filter((x) => x.score < 2 && topicWordsOf(x.s).some((w) => w.length >= 3 && !isProtected(w)));
  const base = solid.length > 0 ? solid : scored;
  const bestSolid = Math.min(...base.map((x) => x.score));
  const pool = base.filter((x) => x.score <= bestSolid + 0.34);
  const i = Math.abs(Math.trunc(params.index ?? 0)) % pool.length;
  const topic = pool[i].score < 2 ? pool[i].s : null; // 使いすぎの言葉を含む材料しか無ければ指定しない
  return { overused, frames, topic, sampleSize: docs.length };
}

/**
 * 名前を読点・カンマで並べただけの1行（「整体, エステ, ヘッドセラピー, 猫背矯正, …」）は、1つずつの材料に分ける。
 *
 * ★2026-11-15 夜間整備 acc38：強みの欄にメニュー名が1行で10個並んでいて、その1行まるごとが「まだ使っていない材料」として
 *   毎回「今日の主題」に選ばれていた。一覧は1本の主題にならないので下書きは別の話を書き、「今日の主題を書いていない」で
 *   枠ごとに2回ずつ作り直しになっていた（試し生成4枠のうち2枠）。
 *   4つ以上・どれも14字以内・文（です／ます／。）を含まないときだけ分ける。ふつうの文の読点では分けない。
 */
export function splitListLine(line: string): string[] {
  const body = String(line ?? "").replace(/^\s*[-–—*●○◯□■・･]\s*/, "").trim();
  const parts = body.split(/\s*[、,，\/／]\s*/).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 4) return [line];
  if (parts.some((x) => Array.from(x).length > 14 || /(です|ます|ました|でした|ている|。)/.test(x))) return [line];
  return parts;
}

/** 説明の付いていない、その店だけの商品名（「◯◯コース」「◯◯プラン」）か。文や説明が続く行は当たらない */
export function isBareProductName(item: string): boolean {
  const s = String(item ?? "").replace(/^\s*[-–—*●○◯□■・･]\s*/, "").trim();
  return Array.from(s).length <= 14 && /(コース|プラン|セット|パック|プログラム)$/.test(s);
}

/**
 * 一覧の1行を1つずつの行に直す（主題の候補を選ぶ前に通す）。
 *
 * ★2026-11-16 夜間整備 acc38：メニュー10個の1行のうち「早期回復コース」が「言っていることが違う」で外す対象になり、
 *   行ごとの判定だったので10個まるごと主題の候補から消えていた（残った候補は強みの1行と、渡さない実績だけ）。
 *   先に1つずつに分ければ、外れるのはその1つだけになる。
 */
export function expandListLines(text: string | null | undefined, opts: { forTopic?: boolean } = {}): string | undefined {
  const src = String(text ?? "");
  if (!src.trim()) return undefined;
  const out = src.split(/\r?\n/).flatMap((l) => {
    if (!l.trim()) return [l];
    const parts = splitListLine(l);
    // 主題の候補にするときは、一覧に名前だけ並んだ「◯◯コース」を外す（分けた後は一覧だったことが分からなくなるので、ここで外す）
    return opts.forTopic && parts.length > 1 ? parts.filter((x) => !isBareProductName(x)) : parts;
  }).join("\n");
  return out.trim() ? out : undefined;
}

/** 下書きに含まれる「使いすぎの話題の言葉」 */
export function overusedHits(text: string, plan: FreshTopicPlan | null): string[] {
  if (!plan || plan.overused.length === 0) return [];
  const t = norm(text);
  return plan.overused.filter((w) => t.includes(w));
}

/**
 * 使いすぎの言葉を含む行を外す。全部の行が外れたら空文字。
 *
 * @param maxHits この数以上の言葉を含む行を外す。
 *   ・N1顧客像・お客様の声は 1（プロンプトで「そのまま使う」「★最優先で1〜2個使う」と指示される欄。
 *     プレステージ様の「スタッフが優しく」はここから毎回出ていた）
 *   ・信条・実績は 2（「先輩」1語で行ごと消すと、書く材料が無くなるため）
 */
export function dropOverusedLines(text: string | null | undefined, plan: FreshTopicPlan | null, maxHits: number = 2): string {
  const raw = String(text ?? "");
  const frames = plan?.frames ?? [];
  if (!plan || (plan.overused.length === 0 && frames.length === 0) || !raw.trim()) return raw;
  return raw.split(/\r?\n/)
    .filter((l) => overusedHits(l, plan).length < maxHits && !lineHitsFrames(l, frames))
    .join("\n").trim();
}

/**
 * 文体のお手本・◯の付いた案から、使いすぎの型・話題に当たる文を外す（お手本は写されるため）。
 * ★9/26：◯✕アンケートで◯が付いた「覚えることが多そうで不安です→現場で覚える」の案が
 *   お手本の先頭に入り、毎回その流れで書かれていた。◯は残し、その日の型に当たる文だけ外す。
 */
export function dropFramedSentences(text: string | null | undefined, plan: FreshTopicPlan | null): string {
  const raw = String(text ?? "");
  const frames = plan?.frames ?? [];
  if (!plan || (plan.overused.length === 0 && frames.length === 0) || !raw.trim()) return raw;
  return raw.split(/\n?-{3,}\n?/)
    .map((b) => b.split(/(?<=[。！？!?\n])/)
      .filter((s) => !lineHitsFrames(s, frames) && overusedHits(s, plan).length < 2)
      .join("").trim())
    .filter((b) => b.replace(/\s/g, "").length >= 6)
    .join("\n---\n");
}

// ==================== ◯✕アンケートで✕が付いた題材（2026-09-26） ====================

export interface SurveyAvoid {
  /** ✕が付いた案の題名の言葉（1つでも出たら同じ題材） */
  labelWords: string[];
  /** ✕が付いた案の本文にだけ出る言葉（◯の案には出ない。2つ出たら同じ題材） */
  contentWords: string[];
  /** 題名（プロンプトに書く用） */
  labels: string[];
}

/**
 * ✕が付いた案の「題材の言葉」を取り出す。
 * ★9/25 に「子育てと両立する働き方」に✕が付いたのに、翌日「産休・育休から復帰できるの？」が作られた。
 *   ✕は「避ける書き方の例」として渡していただけで、題材としては外していなかった。
 *   ◯の案にも出る言葉（エステティシャン・先輩など、お店の主題）は外さない。
 */
const ANGLE_LABELS = new Set(
  [...POST_ANGLES, ...PERSONAL_EXTRA_ANGLES, ...STUDY_EXPERIMENT_ANGLES].map((a) => a.label.trim()),
);
/** アンケートの題名が切り口の名前（「人柄・日常」など）か */
export function isAngleLabel(label: string | null | undefined): boolean {
  return ANGLE_LABELS.has(String(label ?? "").trim());
}

export function surveyAvoidWords(
  bad: ReadonlyArray<{ label?: string | null; content?: string | null }>,
  goodContents: readonly string[],
  protect: readonly (string | null | undefined)[],
  ownerEdits: ReadonlyArray<{ before: string; after: string }> = [],
): SurveyAvoid {
  const good = new Set(goodContents.flatMap((c) => topicWordsOf(c)));
  const pw = protectWordsOf(protect);
  const keep = (w: string) => !good.has(w) && !ownerKeepsWord(ownerEdits, w) && !pw.some((p) => p.includes(w) || w.includes(p));
  const labelWords = new Set<string>();
  const contentWords = new Set<string>();
  for (const b of bad) {
    // ★2026-11-24 夜間整備 acc25：週1回のアンケートの題名は「人柄・日常」「季節ネタ」のような切り口の名前。
    //   その言葉（「日常」）を題材の言葉にすると、1語で当たって作り直し・保証パスとも落ち、1日0本になった。
    //   切り口の名前は題材ではないので題名の言葉には数えない（本文の言葉は今までどおり2つで当てる）。
    if (!isAngleLabel(b.label)) for (const w of topicWordsOf(String(b.label ?? ""))) if (keep(w)) labelWords.add(w);
    for (const w of topicWordsOf(String(b.content ?? ""))) if (keep(w) && !labelWords.has(w)) contentWords.add(w);
  }
  return {
    labelWords: Array.from(labelWords),
    contentWords: Array.from(contentWords).filter((w) => !labelWords.has(w)),
    labels: bad.map((b) => String(b.label ?? "").trim()).filter(Boolean),
  };
}

/**
 * ご本人が手直しした後の文に自分で残している言葉（2本以上に出て、直す前の半分以上が残っているもの）。
 * ★10/8 プレステージ様 acc22：✕の題材の言葉に「未経験」「成長」が入り、ご本人が直した後の文25本中9本・5本に
 *   ある言葉なのに、3枠目が作り直し3回＋保証パス3回とも「✕の題材」で落ちて投稿が欠けた。
 *   ご本人が書き残す言葉は、お店の主題であって✕の題材ではない。ご本人が消している言葉（「スタッフ」直す前7→後3）は残す。
 */
export function ownerKeepsWord(edits: ReadonlyArray<{ before: string; after: string }>, word: string): boolean {
  if (edits.length === 0) return false;
  const after = edits.filter((e) => norm(e.after).includes(word)).length;
  const before = edits.filter((e) => norm(e.before).includes(word)).length;
  return after >= 2 && after * 2 >= before;
}

/** その文が✕の題材に当たっているか（題名の言葉1つ、または本文の言葉2つ） */
export function hitsSurveyAvoid(text: string, avoid: SurveyAvoid | null): string[] {
  if (!avoid) return [];
  const t = norm(text);
  const l = avoid.labelWords.filter((w) => t.includes(w));
  const c = avoid.contentWords.filter((w) => t.includes(w));
  return l.length >= 1 || c.length >= 2 ? [...l, ...c] : [];
}

export function buildSurveyAvoidNote(avoid: SurveyAvoid | null): string {
  if (!avoid || avoid.labels.length === 0) return "";
  const words = [...avoid.labelWords, ...avoid.contentWords].slice(0, 8);
  return `\n\n【オーナーが✕を付けた題材（厳守）】\n- オーナーが方向性のアンケートで「違う」と答えた題材：${avoid.labels.map((l) => `「${l}」`).join("")}\n- この題材は書かない（${words.map((w) => `「${w}」`).join("")}の話をしない）。Q&Aや別の切り口に言い換えて同じ題材を書くのも不可。`;
}

/**
 * オーナーから「同じような内容ばかり」と言われているか。
 * ボタン（same）のほか、文章で「同じ」「似た」「ばかり」「毎回」と書かれた場合も含む。
 */
export function saidSameContent(reasons: ReadonlyArray<{ reason: string; reasonText?: string | null }>): boolean {
  return reasons.some((r) =>
    r.reason === "same" ||
    (r.reason === "text" && /同じ|似た|似て|ばかり|毎回|いつも|繰り返|くり返/.test(String(r.reasonText ?? ""))));
}

/** 生成プロンプトに足す指示。使いすぎの話題が無ければ空文字 */
export function buildFreshTopicNote(plan: FreshTopicPlan | null, opts: { omitTopic?: boolean } = {}): string {
  const frames = plan?.frames ?? [];
  if (!plan || (plan.overused.length === 0 && frames.length === 0)) return "";
  const lines: string[] = [];
  if (plan.overused.length > 0) {
    lines.push(
      `- 直近${plan.sampleSize}本の投稿の多くが、同じ話題（${plan.overused.map((w) => `「${w}」`).join("")}）になっている。オーナーから「同じような内容ばかり」と言われている。`,
      `- 今日の投稿では、上の言葉を1つも使わない。言い換えて同じ話（同じ人物・同じ体験・同じ悩み）を書くのも不可。`,
    );
  } else {
    lines.push(`- 直近${plan.sampleSize}本の投稿の多くが、同じ流れになっている。オーナーから「同じような内容ばかり」と言われている。`);
  }
  for (const f of FRAMES) if (frames.includes(f.key)) lines.push(`- ${f.note}`);
  if (opts.omitTopic) {
    // 主題はネタ帳の「今日のネタ」で指定する（shared/materialLedger.ts）
  } else if (plan.topic) {
    lines.push(`- ★今日の主題（必須）：「${plan.topic}」\n  ご登録の材料のうち、直近の投稿でまだ使っていないもの。この1つだけを主題にして書く。書いてある事実だけを使い、足さない。`);
  } else {
    lines.push("- 直近の投稿で使っていない材料（メニュー・よくあるご質問・季節・お店ごとの違い）から、1つだけを主題にして書く。");
  }
  return `\n\n【★話題を変える（最優先・厳守）】\n${lines.join("\n")}`;
}

// ==================== 見送りの予防（2026-09-30 三上様「1〜3を今夜進めて」） ====================
//
// ★きっかけ（実データ・9/30）：直近7日の見送り理由7件がすべて「同じような内容ばかり」。
//   14日の投稿案で、香取様 acc21 は「エコー」10/25本、プレステージ様 acc22 は「先輩」24/68本、
//   岩根様 acc25 は「正絹」25/43本。上の sameTopic は「使いすぎの言葉が2つ以上」で作り直すため、
//   主役の1語だけが毎回残っていた。どの方も投稿案の約4割が問いかけで終わっていた。

/**
 * 今日の主題（材料の1行）を表す言葉。下書きにこのどれかが無ければ、主題を書いていない。
 * 店名・地名など毎回出てよい言葉は外す。
 */
export function topicAnchorWords(topic: string | null | undefined, protect: readonly (string | null | undefined)[]): string[] {
  if (!topic) return [];
  const pw = protectWordsOf(protect);
  const words = topicWordsOf(topic).filter((w) => !pw.some((p) => p.includes(w) || w.includes(p)));
  // ★「腰痛治療」「交通事故治療」は、頭の「腰痛」「交通事故」でも主題を書いたと数える（2026-11-16 夜間整備 acc38）。
  //   健康系のお店では「治療」を「施術」に言い換える決まりなので、下書きは「腰痛施術」「交通事故の相談」になり、
  //   「腰痛治療」の4字そのままを求めると毎回「主題を書いていない」で作り直しになっていた（試し生成4枠で5回）
  const stems = words.map((w) => w.replace(/(治療|施術)$/, "")).filter((w, i) => w !== words[i] && w.length >= 2 && !pw.some((p) => p.includes(w) || w.includes(p)));
  return Array.from(new Set([...words, ...stems]));
}

/** 下書きが今日の主題を書いているか（主題の言葉を1つでも含むか）。言葉が取れない主題は確かめない */
export function coversTopic(text: string, anchors: readonly string[]): boolean {
  // 3字以上の言葉が無い主題（「購入して頂いている。」「前向きに努めている。」のような切れ端）は、確かめない
  if (!anchors.some((w) => w.length >= 3)) return true;
  const t = norm(text);
  return anchors.some((w) => t.includes(w));
}

/**
 * 見送られた投稿の主役だった言葉（1語でも今日は使わない）。
 * 直近7日に見送った投稿の2本以上に出ていて、しかも直近の投稿の3割以上（最低3本）に出ている言葉。
 * 店名・地名・業種・対象のお客様は外す。多い順に最大 max 語。
 */
export function stickyDeclinedWords(params: {
  declined: readonly string[];
  recentPosts: readonly string[];
  protect: readonly (string | null | undefined)[];
  max?: number;
}): string[] {
  const declined = params.declined.map(norm).filter((d) => d.length >= 10);
  const docs = params.recentPosts.map(norm).filter((d) => d.length >= 10).slice(0, 12);
  if (declined.length < 2 || docs.length < 4) return [];
  const pw = protectWordsOf(params.protect);
  const isProtected = (w: string) => pw.some((p) => p.includes(w) || w.includes(p));
  const minDocs = Math.max(3, Math.ceil(docs.length * 0.3));
  const cand = new Set<string>();
  for (const d of declined) for (const w of topicWordsOf(d)) if (!isProtected(w)) cand.add(w);
  const scored = Array.from(cand)
    .map((w) => ({ w, dec: declined.filter((d) => d.includes(w)).length, rec: docs.filter((d) => d.includes(w)).length }))
    // ★9/30 昼：「直近の投稿の3割以上」だけでは、生成が一度散ると外れてしまい（プレステージ様の朝の生成で「先輩」が外れ、
    //   保証パスの #2299 と代わりの #2330 に「先輩」が戻って2本とも見送り）、見送り3本以上に出た言葉は直近の数に関わらず止める
    .filter((x) => x.dec >= 3 || (x.dec >= 2 && x.rec >= Math.min(minDocs, 2)))
    .sort((a, b) => b.dec - a.dec || b.rec - a.rec || a.w.length - b.w.length);
  const out: string[] = [];
  for (const x of scored) {
    if (out.some((o) => x.w.includes(o) || o.includes(x.w))) continue;
    out.push(x.w);
    if (out.length >= (params.max ?? 3)) break;
  }
  return out;
}

/** 見送られた主役の言葉への指示 */
export function buildStickyNote(words: readonly string[]): string {
  if (words.length === 0) return "";
  return `\n\n【★見送られた投稿の主役の言葉（今日は1つも使わない）】\n- ${words.map((w) => `「${w}」`).join("")}は、オーナーが見送った投稿の中心になっていた言葉。今日の投稿では1語も使わず、別の材料を主役にする。言い換えて同じ話を書くのも不可。`;
}

/** 下書きに残っている、見送られた主役の言葉 */
export function stickyHits(text: string, words: readonly string[]): string[] {
  const t = norm(text);
  return words.filter((w) => t.includes(w));
}

/**
 * 材料（強み・N1顧客像・信条など、1行1項目）のうち、見送られた主役の言葉を含む行を今日は渡さない（2026-11-09 夜間整備 acc37）。
 *
 *   どい接骨院様の強みの1行「丁寧な問診と検査で原因を明確にする」が材料として渡る一方で、
 *   見送られた4本の主役「原因」は「1語も使わない」と指示していた。材料がその言葉を書けと言い、ガードが止める形になり、
 *   11/9 は1枠の作り直しで stickyDeclined「原因」に8回当たって7回あきらめていた（枠は補填で埋まったが、生成が回り続けていた）。
 *   ガードは緩めず、矛盾する材料の行を手前で外す。
 *    - 1行しかない材料（悩み「肩こり、腰痛、…」のように1行に何項目も並ぶ欄）は外さない（空になるため）
 *    - 外すと全部なくなる場合も外さない（材料ゼロより、ガードで止める方がまし）
 */
export function dropStickyLines(text: string | null | undefined, words: readonly string[]): string | undefined {
  const src = String(text ?? "");
  if (!src.trim()) return undefined;
  if (words.length === 0) return src;
  const lines = src.split(/\r?\n/);
  const nonEmpty = lines.filter((l) => l.trim());
  if (nonEmpty.length < 2) return src;
  const kept = lines.filter((l) => !l.trim() || stickyHits(l, words).length === 0);
  if (kept.filter((l) => l.trim()).length === 0) return src;
  return kept.join("\n");
}

/**
 * 問いかけの締めは3本に1本まで。直近2本（新しい順）のどちらかが問いかけで終わっていれば、今日は問いかけで締めない。
 * @param endsWithQuestion 末尾が問いかけかを判定する関数（jpQualityGuard.endsWithQuestion）
 */
export function questionEndingBlocked(recentPosts: readonly string[], endsWithQuestion: (t: string) => boolean): boolean {
  return recentPosts.slice(0, 2).some((t) => endsWithQuestion(String(t ?? "")));
}

export const QUESTION_ENDING_NOTE =
  "\n\n【締め方（厳守）】\n- 直近の投稿が問いかけで終わっている。今日は問いかけ（〜ですか？／〜ませんか？）で締めない。言い切るか、お店からのひとことで終える。";

/**
 * 「言っていることが違う」で見送られた投稿の話題の言葉（2026-11-07 三上様「すぐ入れて」）。
 *
 *   11/3・11/5・11/7 に #25 が「海外訪問の着物」の下書きを3回「言っていることが違う」で見送った。
 *   見送りの共通点（言い回し）と「今日は使わない言葉」（7日・3回以上見送った方だけ・最後の材料には残る）では
 *   話題が外れず、はじめの設定の体験談「海外訪問へ行かれる際」から毎回作られ、店にない仕立てまで書かれていた。
 *
 *   ここでは、材料の行（体験談・N1顧客像など）のうち、見送られた投稿に出ている「その行にしか無い言葉」を返す。
 *   呼び出し側はこの言葉を含む材料を外し、下書きに残っていたら作り直す（1回の見送りで効く）。
 *    - 言葉は行の中の漢字・カタカナの語の頭（「海外訪問」→「海外」）から、見送られた投稿に出る最短のものを取る
 *    - ほかの材料の行にも出る言葉（「訪問」と「訪問着」）は取らない（お店の主題まで外さない）
 *    - 店名・地名・業種など毎回出てよい言葉は取らない
 *    - 直近に公開した投稿に出ている言葉は取らない（ご本人が通した話題＝見送りの理由ではない。
 *      「海外へのお出かけ、お着物の寸法…」の見送りで、毎日出ている「寸法」まで外さない）
 *    - ★2026-12-27 夜間整備 acc25：上の「直近」は10本しか見ておらず、1回の見送りに出ただけの「伝統」「場面」「特別」が
 *      30日間外れ、強み3行のうち2行と信条が材料から消えていた（当日補充が2回とも0本）。どれも同じ30日にご本人が3〜6本公開している。
 *      30日の公開の本数が見送りの本数より多い言葉は、見送りの理由ではないので取らない（海外は公開0本＝今までどおり外す）
 */
export function claimDeclinedWords(params: {
  claimDeclined: readonly string[];
  materials: readonly (string | null | undefined)[];
  recentPosts?: readonly string[];
  /** 見送りを見る期間と同じ30日に公開した投稿の本文 */
  publishedPosts?: readonly string[];
  protect?: readonly (string | null | undefined)[];
  max?: number;
}): string[] {
  const posts = params.claimDeclined.map(norm).filter(Boolean);
  if (posts.length === 0) return [];
  const lines = Array.from(new Set(params.materials.flatMap((m) => String(m ?? "").split(/\r?\n/)).map(norm).filter((l) => l.length >= 2)));
  const pw = protectWordsOf(params.protect ?? []);
  // 直近の投稿には見送った下書きも入っている（getRecentPostContents）。見送られた本文そのものは「通した話題」に数えない
  const recent = (params.recentPosts ?? []).map(norm).filter((r) => r && !posts.includes(r));
  const published = (params.publishedPosts ?? []).map(norm).filter(Boolean);
  const ownerPublishes = (c: string) =>
    published.filter((r) => r.includes(c)).length > posts.filter((p) => p.includes(c)).length;
  const ok = (c: string, i: number) =>
    c.length >= 2 && !COMMON.has(c) && !/^ー/.test(c) &&
    !pw.some((p) => p.includes(c) || c.includes(p)) &&
    !lines.some((l, j) => j !== i && l.includes(c)) &&
    !recent.some((r) => r.includes(c));
  const hit = (c: string) => posts.some((p) => p.includes(c));
  const out = new Set<string>();
  lines.forEach((line, i) => {
    for (const w of topicWordsOf(line)) {
      const chars = Array.from(w);
      let pick: string | undefined;
      for (let n = 2; n <= chars.length && !pick; n++) { const c = chars.slice(0, n).join(""); if (ok(c, i) && hit(c)) pick = c; }
      for (let n = 2; n <= chars.length && !pick; n++) { const c = chars.slice(chars.length - n).join(""); if (ok(c, i) && hit(c)) pick = c; }
      if (pick) out.add(pick);
    }
  });
  // 数の上限で切ってから外す：先に外すと、空いた分に「訪問着」「留袖」のようなお店の主役の言葉が新しく入る（12/27 の試し生成で確認）
  return Array.from(out).slice(0, params.max ?? 6).filter((c) => !ownerPublishes(c));
}

/**
 * 「同じような内容ばかり」を話題の単位で止める仕組みの番人（2026-09-25 三上様指示）。
 *
 * ★このリポジトリは公開なので、お客様の実際の投稿・ご登録内容は入れない。
 *   9/24〜9/25 に「同じような内容ばかり」で4回見送られた求人アカウントと同じ「くり返しの形」
 *   （未経験で不安→先輩も最初は不安→役職に→スタッフが優しい）を、架空のサロンで再現してある。
 */
import { describe, it, expect } from "vitest";
import {
  planFreshTopic, overusedHits, dropOverusedLines, buildFreshTopicNote, saidSameContent, topicWordsOf,
  framesOf, dropFramedSentences, surveyAvoidWords, hitsSurveyAvoid, buildSurveyAvoidNote, isAngleLabel, hasUnfilledPlaceholder, ownerKeepsWord, dropStickyLines, splitListLine,
  expandListLines, isBareProductName, stickyDeclinedWords, topicAnchorWords, coversTopic,
} from "@shared/freshTopic";

const RECENT: string[] = [
  "サンプルサロンに入社した先輩は、技術を覚えられるか不安だったそう。\nでも「スタッフが優しいから安心できた」って。",
  "ネイリストって、技術は見て盗むもの？\n未経験で入社した先輩も、最初は不安でした。\nサンプルサロンはチームで教えます。",
  "異業種からの転職、秋だからこそ考えませんか？\n駅前のサンプルサロンには、2年で役職者になった先輩もいます。\n「スタッフの優しさが一番安心できた」そうです。",
  "「技術、覚えられるかな」って不安でした。\n駅前のサンプルサロン。\n目指すネイリスト像、聞かせてください。",
  "異業種からの先輩が「職人のようだ」と話します。\nサンプルサロンの技術は実践で身につくんです。",
  "創業20年のサンプルサロン。\n異業種から転職し、2年で役職についた人もいます。\n一番安心したのは「スタッフが優しい」ことだったそう。",
  "駅前のサンプルサロンなら、未経験でも安心。\n「スタッフが優しい」と話す彼女も最初は不安でした。",
  "ネイリスト未経験だと、技術習得に不安を感じるかもしれません。\n駅前のサンプルサロンなら大丈夫です。",
];
const PROJECT = {
  storeName: "サンプルサロン",
  area: "神奈川県川崎市",
  localTerms: "川崎駅\n武蔵小杉駅",
  businessType: "美容サロン（ネイル）",
  target: "20～30代女性　ネイリストに興味がある",
  n1Customer: "未経験で入社した/技術覚えられるか不安/今では役職につくことができた\n異業種から転職して2年で役職者になった",
  customerWords: "いちばん安心したのはスタッフが優しく、サロンの雰囲気も良かったことです\n自分の手で誰かを笑顔にできるのが嬉しい",
  strength: "座学よりもサロン実習を大切にしている\n季節ごとのデザイン研修がある\nどこも駅近でアクセス抜群",
  faq: ["ノルマはあるのか", "応募から内定までどのくらいかかるか"],
};
const plan = () => planFreshTopic({
  recentPosts: RECENT,
  materials: [PROJECT.strength, PROJECT.n1Customer, PROJECT.customerWords, ...PROJECT.faq],
  protect: [PROJECT.storeName, PROJECT.area, PROJECT.localTerms, PROJECT.businessType, PROJECT.target],
});

describe("話題の偏りを数える", () => {
  it("直近の多くの投稿に出ている話題の言葉を取り出す", () => {
    const p = plan();
    expect(p.overused).toEqual(expect.arrayContaining(["技術", "不安", "スタッフ", "先輩"]));
  });

  it("店名・地名・業種・対象のお客様の言葉は拾わない（毎回出てよい）", () => {
    const p = plan();
    for (const w of ["サンプルサロン", "ネイリスト", "駅前", "川崎"]) expect(p.overused).not.toContain(w);
  });

  it("今日の主題は、まだ使っていない材料から選ぶ（使いすぎの話題を含む材料は選ばない）", () => {
    const p = plan();
    expect(p.topic).not.toBeNull();
    expect(overusedHits(p.topic!, p)).toHaveLength(0);
    expect(p.topic).not.toMatch(/未経験|役職/);
  });

  it("選択肢の見本のまま埋まっていない材料（「専門特化（〇〇専門）」）は主題にしない（2026-10-07）", () => {
    for (let i = 0; i < 6; i++) {
      const p = planFreshTopic({
        recentPosts: RECENT,
        materials: ["専門特化（〇〇専門）", "◯◯が得意", PROJECT.strength],
        protect: [PROJECT.storeName, PROJECT.area, PROJECT.target],
        index: i,
      });
      expect(p.topic ?? "").not.toMatch(/〇〇|◯◯/);
    }
    expect(hasUnfilledPlaceholder("専門特化（〇〇専門）")).toBe(true);
    expect(hasUnfilledPlaceholder("XXLサイズもあります")).toBe(false);
    expect(hasUnfilledPlaceholder("季節ごとのデザイン研修がある")).toBe(false);
  });

  it("枠ごとに別の材料を選ぶ（同じ日の3案が同じ主題にならない）", () => {
    const base = { recentPosts: RECENT, materials: [PROJECT.strength, ...PROJECT.faq], protect: [PROJECT.storeName, PROJECT.area, PROJECT.target] };
    const topics = new Set([0, 1, 2].map((i) => planFreshTopic({ ...base, index: i }).topic));
    expect(topics.size).toBeGreaterThan(1);
  });

  // ★2026-11-15 夜間整備 acc38：メニュー名を1行に並べた材料が、まるごと今日の主題に選ばれていた
  it("名前を並べただけの1行は、まるごと主題にしない（1つずつに分ける）", () => {
    const list = "整体, エステ, ヘッドセラピー, 猫背矯正, ライトケアコース, 早期回復コース, 全身調整コース, スポーツ外傷";
    expect(splitListLine(list)).toEqual(["整体", "エステ", "ヘッドセラピー", "猫背矯正", "ライトケアコース", "早期回復コース", "全身調整コース", "スポーツ外傷"]);
    expect(splitListLine("整体、エステ、ヘッドセラピー、猫背矯正")).toHaveLength(4);
    // ふつうの文・3つまでの並びは分けない
    expect(splitListLine("未経験でも、先輩がついて、一から教えます。")).toHaveLength(1);
    expect(splitListLine("駅から近く、駐車場もあり、夜まで開いています")).toHaveLength(1);
    expect(splitListLine("ネイル、まつげ、エステ")).toHaveLength(1);
    for (let i = 0; i < 6; i++) {
      const p = planFreshTopic({ recentPosts: RECENT, materials: [list], protect: [PROJECT.storeName, PROJECT.area, PROJECT.target], index: i });
      expect(p.topic ?? "", String(i)).not.toMatch(/[,、]/);
    }
  });

  // ★2026-11-16 夜間整備 acc38：朝の3本（ライトケアコース・早期回復コース・全身調整コース）が3本とも見送られ、
  //   代わりの生成も明朝の試し生成も0本だった。原因4つをそれぞれ固定する（地名・店名は伏せてある）
  it("名前だけの「◯◯コース」は主題にしない（中身の登録が無いので、主題にすると中身を書き足す）", () => {
    const list = "整体, エステ, ヘッドセラピー, 猫背矯正, ライトケアコース, 早期回復コース, 全身調整コース, スポーツ外傷";
    expect(isBareProductName("ライトケアコース")).toBe(true);
    expect(isBareProductName("学割プラン")).toBe(true);
    expect(isBareProductName("猫背矯正")).toBe(false);
    expect(isBareProductName("ヘッドセラピー")).toBe(false);
    // 説明が付いている行は、今までどおり主題にできる
    expect(isBareProductName("ライトケアコースは20分で首と肩だけを整える短いコース")).toBe(false);
    for (let i = 0; i < 12; i++) {
      const p = planFreshTopic({ recentPosts: RECENT, materials: [list], protect: [PROJECT.storeName, PROJECT.area, PROJECT.target], index: i });
      expect(p.topic ?? "", String(i)).not.toMatch(/コース$/);
      expect(p.topic, String(i)).toBeTruthy();
    }
    // 1項目ずつ登録されたコース名は今までどおり主題にできる（対象は一覧から分けたものだけ）
    const single = new Set(Array.from({ length: 6 }, (_, i) =>
      planFreshTopic({ recentPosts: RECENT, materials: ["肩こり専門コース"], protect: [PROJECT.storeName, PROJECT.area, PROJECT.target], index: i }).topic));
    expect(single.has("肩こり専門コース")).toBe(true);
  });

  it("一覧の1行は1つずつの行に直す（外す対象が1つあるだけで一覧まるごと消さない）", () => {
    const out = expandListLines("整体, エステ, ヘッドセラピー, 猫背矯正, 早期回復コース") ?? "";
    expect(out.split("\n")).toEqual(["整体", "エステ", "ヘッドセラピー", "猫背矯正", "早期回復コース"]);
    // 「早期」を含む行だけ外しても、ほかの4つは残る
    expect(out.split("\n").filter((l) => !l.includes("早期"))).toHaveLength(4);
    // 主題の候補にするときは、一覧に名前だけ並んだ「◯◯コース」を外す
    expect((expandListLines("整体, エステ, ヘッドセラピー, 猫背矯正, 早期回復コース", { forTopic: true }) ?? "").split("\n")).toEqual(["整体", "エステ", "ヘッドセラピー", "猫背矯正"]);
    expect(expandListLines("肩こり専門コース", { forTopic: true })).toBe("肩こり専門コース");
    // ふつうの文・複数行はそのまま
    expect(expandListLines("未経験でも、先輩がついて、一から教えます。\n駅から近い")).toBe("未経験でも、先輩がついて、一から教えます。\n駅から近い");
    expect(expandListLines("")).toBeUndefined();
    expect(expandListLines(null)).toBeUndefined();
  });

  it("「ケガ」「身体」は見送られた投稿の主役の言葉にしない（体を診るお店ならどの投稿にも出る言葉・2026-12-13 夜間整備）", () => {
    // 架空の接骨院。見送った3本すべてに「ケガ」、2本に「身体」が出ている（見送りの理由は別の所にある）
    const declined = [
      "急なケガや痛みのときは、保険での施術をご利用いただけます。\nサンプル接骨院では、お身体に合わせて施術いたします。",
      "ケガをした後のリハビリって、どう進めればいいの？\nそんな疑問を持つ方もいらっしゃいます。",
      "部活中のケガ、そのままにしていませんか。\n身体の使い方から一緒に見直します。",
    ];
    const recent = [
      "交通事故によるケガ、接骨院でも施術を受けられます。",
      "練習するとまた同じところが痛くなる。ケガで思い切りプレーできない方へ。",
      "朝、起きると肩が重い。身体の使い方に偏りがあるのかもしれません。",
      "運動が続かない人の共通点は3つあります。",
      "ケガの後は、身体を動かす順番が大切です。",
    ];
    const words = stickyDeclinedWords({ declined, recentPosts: recent, protect: ["サンプル接骨院", "〇〇県〇〇市"] });
    expect(words).not.toContain("ケガ");
    expect(words).not.toContain("身体");
    expect(words).not.toContain("施術");
    expect(topicWordsOf("急な怪我やケガのときは身体を休めて施術を受けます")).toEqual([]);
    // 話題の言葉は今までどおり拾う
    expect(stickyDeclinedWords({
      declined: ["リハビリの進め方をお伝えします。ケガの後に。", "リハビリは焦らず進めます。ケガの後に。", "リハビリの回数の目安。ケガの後に。"],
      recentPosts: recent, protect: ["サンプル接骨院"],
    })).toContain("リハビリ");
  });

  it("「状態」「ケア」は見送られた投稿の主役の言葉にしない（話題ではなく、どの院の投稿にも出る言葉）", () => {
    const declined = [
      "朝、起き上がる時に腰が固まって動かせない。\n当院の早期回復コースは、つらい状態から早く抜け出せるよう目指します。\nあなたの体の状態と向き合います。",
      "多くの方の全身調整をしてきました。\n当院の全身調整コースは、あなたの状態に合わせたケアを提供します。",
      "朝晩の冷え込みで、体が固まりやすい季節です。\n短時間で整えるライトケアコースがあります。体のケアを大切に。",
      "ライトケアコースは、もっと気軽に使ってもらいたくて。\n体の状態を見ながら調整しています。",
    ];
    const recent = [
      ...declined,
      "首がガチガチで上を向けない時、試してほしいこと。\nあごを軽く引いてゆっくり首を回すだけ。",
      "膝が痛い時、無理に動かすのは禁物です。\nまずは身体の状態を確認しましょう。",
      "12周年を迎えました。\nこの地域で皆さんの健康を支えられて嬉しいです。",
      "スポーツ外傷は、初期対応がとても重要です。\n体のケアは早めに。",
    ];
    const words = stickyDeclinedWords({ declined, recentPosts: recent, protect: ["サンプル整骨院", "〇〇県〇〇市"] });
    expect(words).not.toContain("状態");
    expect(words).not.toContain("ケア");
    // 見送られた投稿の主役（コース名）は今までどおり拾う
    expect(stickyDeclinedWords({ declined, recentPosts: recent, protect: [], max: 6 }).join("・")).toMatch(/コース/);
  });

  it("主題「腰痛治療」は「腰痛」でも書いたと数える（健康系では「治療」を「施術」に言い換えるため）", () => {
    const a = topicAnchorWords("腰痛治療", ["サンプル整骨院"]);
    expect(a).toContain("腰痛治療");
    expect(a).toContain("腰痛");
    expect(coversTopic("腰が重い時、寝る前にひざを抱えてみてください。\n腰痛施術をする当院の小ワザです。", a)).toBe(true);
    expect(coversTopic("事故直後は平気だったのに、後から首が痛くなる。\n交通事故の相談を受けてきました。", topicAnchorWords("交通事故治療", []))).toBe(true);
    // 主題と関係のない下書きは今までどおり「書いていない」
    expect(coversTopic("朝晩の冷え込みで、体が固まりやすい季節です。", a)).toBe(false);
    // 「治療」で終わらない主題は変わらない
    expect(topicAnchorWords("猫背矯正", [])).toEqual(["猫背矯正"]);
  });

  it("投稿が少ない（3本以下）ときは何もしない", () => {
    expect(planFreshTopic({ recentPosts: RECENT.slice(0, 3), materials: [PROJECT.strength], protect: [] }).overused).toEqual([]);
  });

  it("話題がばらけている方には何もしない", () => {
    const varied = [
      "秋のデザインは深い赤が人気です。\n指先が落ち着いて見えます。",
      "爪の乾燥、ハンドクリームだけで足りていますか？\nオイルを寝る前に1滴。",
      "ジェルの持ちは、根元の処理で変わります。\n3週間を目安にどうぞ。",
      "成人式のご予約、そろそろ埋まり始めています。\n早めのご相談がおすすめです。",
      "短い爪でも映えるデザイン、あります。\n仕事中も邪魔になりません。",
    ];
    expect(planFreshTopic({ recentPosts: varied, materials: [PROJECT.strength], protect: [PROJECT.storeName] }).overused).toEqual([]);
  });

  it("文の途中で改行されただけの行は主題にしない", () => {
    const p = planFreshTopic({
      recentPosts: RECENT,
      materials: ["お茶をされている方に、\nお琴をされている方に、", "季節ごとのデザイン研修がある"],
      protect: [PROJECT.storeName, PROJECT.target],
    });
    expect(p.topic).toBe("季節ごとのデザイン研修がある");
  });
});

describe("材料から使いすぎの話題を外す", () => {
  it("N1顧客像・お客様の声は、使いすぎの言葉が1つでもある行を外す", () => {
    const p = plan();
    const cw = dropOverusedLines(PROJECT.customerWords, p, 1);
    expect(cw).not.toContain("スタッフが優しく");
    expect(cw).toContain("自分の手で誰かを笑顔にできる");
  });

  it("信条・実績は2つ以上含む行だけ外す", () => {
    const p = plan();
    const out = dropOverusedLines("先輩がそばで教える\n技術を覚えられるか不安な方を支える", p, 2);
    expect(out).toBe("先輩がそばで教える");
  });

  it("指示文に、触れない言葉と今日の主題が入る", () => {
    const p = plan();
    const note = buildFreshTopicNote(p);
    expect(note).toContain("同じような内容ばかり");
    expect(note).toContain("「不安」");
    expect(note).toContain(`今日の主題（必須）：「${p.topic}」`);
    expect(buildFreshTopicNote(null)).toBe("");
  });
});

describe("「同じような内容ばかり」と言われたか", () => {
  it("ボタンでも文章でも拾う", () => {
    expect(saidSameContent([{ reason: "same" }])).toBe(true);
    expect(saidSameContent([{ reason: "text", reasonText: "毎回似たような話ばかりです" }])).toBe(true);
    expect(saidSameContent([{ reason: "tone" }, { reason: "text", reasonText: "もっと短く" }])).toBe(false);
    expect(saidSameContent([])).toBe(false);
  });
});

describe("話題の言葉", () => {
  it("漢字・カタカナ2字以上を拾い、ふつうの言葉は拾わない", () => {
    const w = topicWordsOf("お客様と一緒に、技術を磨くスタッフ");
    expect(w).toEqual(expect.arrayContaining(["技術", "スタッフ"]));
    expect(w).not.toContain("客様");
    expect(w).not.toContain("一緒");
  });
});

/**
 * 2026-09-26：言葉を言い換えても同じ「流れ」が続き、また「同じ」で見送られた。
 * 「覚えるのが大変そう？／難しそう／自分にできるかな → 先輩が教える → 一緒にプロを目指しませんか」。
 * （架空のネイルサロンで再現。実際の投稿は入れない）
 */
const FRAMED: string[] = [
  "デザイン、覚えるのが大変そうに感じますか？\nサンプルサロンは、座学より現場で学びます。\n駅前で、お客様に寄り添うプロを目指しませんか",
  "ネイルの仕事、興味あるけど自分にできるかな？\nサンプルサロンはチームで支え合います。\n一緒に成長しませんか",
  "ケアの手順、難しそうに感じるかもしれません。\n先輩が丁寧に、ひとつずつ教えます。\n駅前のサロンで、一緒にプロを目指しましょう。",
  "賞与は年3回。\n頑張った分をきちんと評価します。\n駅前のサロンで、あなたの成長を応援します。",
  "応募の前に、まず話を聞いてみたい方へ。\nオンラインのカジュアル面談を行っています。",
  "店舗ごとに雰囲気が違います。\n本店は広くゆったり、2号店はアットホーム。",
  "季節ごとのデザイン研修があります。\n秋は深い色のデザインを練習します。",
  "創業20年。\n地元のお客様に長く通っていただいています。",
];

describe("流れの型（言い換えても同じに見えるもの）", () => {
  const p = () => planFreshTopic({
    recentPosts: FRAMED,
    materials: ["技術を覚えられるか不安だった\n季節ごとのデザイン研修がある\n応募から内定まで1週間ほど"],
    protect: ["サンプルサロン", "駅前"],
  });

  it("書き出しの不安・締めの「目指しませんか」を型として数える", () => {
    expect(p().frames).toEqual(expect.arrayContaining(["worry", "invite"]));
  });

  it("話題の言葉が無くても、型があれば計画を作る", () => {
    expect(p().frames!.length).toBeGreaterThan(0);
    expect(buildFreshTopicNote(p())).toContain("書き出しを");
    expect(buildFreshTopicNote(p())).toContain("締めを");
  });

  it("型に当たる材料は主題にしない", () => {
    expect(p().topic).not.toContain("不安");
  });

  it("下書きの先頭・末尾で型を見分ける（本文の途中の「不安」では当たらない）", () => {
    expect(framesOf("ネイル、自分にできるかな？\n先輩が教えます。", ["worry"])).toEqual(["worry"]);
    expect(framesOf("秋の研修の話です。\n深い色を練習します。\n不安な方にも先輩がつきます。\n研修は月2回です。", ["worry"])).toEqual([]);
    expect(framesOf("研修の話。\n駅前で一緒にプロを目指しませんか", ["invite"])).toEqual(["invite"]);
  });

  it("「〜からよく聞く話です」の前置きは、本文のどこにあっても型として数える（2026-10-17 acc36）", () => {
    // 実際の投稿（acc36 #3900・#3811・#3819）の前置き部分
    const posts = [
      "広告の止めどき、本当に迷いますよね。岡山県の店舗オーナーさんからよく聞く話です。\n\n・とりあえず続けている\n・効果が見えにくい",
      "SNS投稿、続かないのはあなたのせいじゃない。\n\n岡山県の店舗オーナーさんから「投稿が続かない」とよく聞きます。\n日々の業務で忙しいのに、ネタ探しは無理があります。",
      "Web集客でよくある課題、3つあります。\n\n意外と見落としがちなポイントかもしれません。\n\n岡山県の店舗オーナーさんから、こんな声を聞くことが多いです。",
      "LINEの友だち、どこから来たか分からない。\n\n株式会社しっとるは、流入経路を1人ずつ計測できます。",
    ];
    for (const t of posts.slice(0, 3)) expect(framesOf(t, ["hearsay"])).toEqual(["hearsay"]);
    expect(framesOf(posts[3], ["hearsay"])).toEqual([]);
    const plan = planFreshTopic({ recentPosts: [...posts.slice(0, 3), posts[3], posts[3]], materials: ["流入経路を1人ずつ計測"], protect: ["岡山県", "株式会社しっとる"] });
    expect(plan.frames).toContain("hearsay");
    expect(buildFreshTopicNote(plan)).toContain("前置き");
  });

  it("落ちた言い回しが型に3つ以上当たれば、公開した投稿に無くても型として避ける（2026-10-18 acc36）", () => {
    const clean = [
      "LINEの友だち、どこから来たか分からない。\n\n流入経路を1人ずつ計測できます。",
      "広告の止めどき、迷いますよね。\n数字で決めると楽になります。",
      "SNS投稿が続かない理由は、ネタ探しにあります。\n型を決めると続きます。",
      "LPを直すなら、最初の1画面から。\n読まれる場所は上だけです。",
    ];
    // 10/18 の postRejectLog（duplicatePhrase）の実際の言い回し
    const rejected = ["の店舗オーナーさんからよく聞く悩みです", "の店舗オーナーさんからよく聞く", "広告運用からLP制作まで一社で", "の店舗オーナーさんからよく聞く悩みです"];
    expect(planFreshTopic({ recentPosts: clean, materials: [], protect: [] }).frames).toEqual([]);
    expect(planFreshTopic({ recentPosts: clean, materials: [], protect: [], rejectedPhrases: rejected }).frames).toEqual(["hearsay"]);
    // 2つまでは型にしない・位置で見る型（書き出しの不安）は切れ端からは決めない
    expect(planFreshTopic({ recentPosts: clean, materials: [], protect: [], rejectedPhrases: rejected.slice(0, 2) }).frames).toEqual([]);
    expect(planFreshTopic({ recentPosts: clean, materials: [], protect: [], rejectedPhrases: ["未経験でも大丈夫", "不安な方も", "難しそうに見えて"] }).frames).toEqual([]);
  });

  it("ふつうの並びでは型にならない", () => {
    const q = planFreshTopic({ recentPosts: FRAMED.slice(3), materials: ["季節ごとのデザイン研修がある"], protect: [] });
    expect(q.frames).toEqual([]);
  });

  it("お手本・◯の例から型に当たる文だけを外す", () => {
    const out = dropFramedSentences("Q. 覚えることが多そうで不安です。\nA. 現場で先輩が教えます。\n---\n秋の研修では深い色を練習します。", p());
    expect(out).not.toContain("不安");
    expect(out).toContain("秋の研修");
  });
});

describe("◯✕アンケートで✕が付いた題材", () => {
  const bad = [{ label: "子育てと両立する働き方", content: "子育て中の先輩が働いています。\n産休・育休から戻ったとき、スタッフが迎えてくれました。" }];
  const good = ["先輩がそばで教えます。ネイルの仕事は施術だけではありません。"];
  const av = surveyAvoidWords(bad, good, ["サンプルサロン"]);

  it("題名の言葉と、✕の本文にだけ出る言葉を取る（◯にも出る言葉は取らない）", () => {
    expect(av.labelWords).toEqual(expect.arrayContaining(["子育", "両立"]));
    expect(av.contentWords).toEqual(expect.arrayContaining(["産休", "育休"]));
    expect([...av.labelWords, ...av.contentWords]).not.toContain("先輩");
  });

  it("Q&Aに言い換えても同じ題材なら当たる", () => {
    expect(hitsSurveyAvoid("Q. 産休・育休から復帰できるの？\nA. 復帰した先輩がいます。", av).length).toBeGreaterThan(0);
    expect(hitsSurveyAvoid("子育て中でも働けます", av)).toContain("子育");
  });

  it("本文の言葉1つだけでは当てない（「スタッフ」1語で落とさない）", () => {
    expect(hitsSurveyAvoid("スタッフみんなで研修をしています", av)).toEqual([]);
  });

  it("プロンプトに題名が入る", () => {
    expect(buildSurveyAvoidNote(av)).toContain("「子育てと両立する働き方」");
    expect(buildSurveyAvoidNote(null)).toBe("");
  });
});

describe("アンケートの題名が切り口の名前なら、題名の言葉は✕の題材にしない（11/24 acc25）", () => {
  // 11/24 acc25：「人柄・日常」に✕が1つ付き、「日常」1語で作り直し・保証パスとも落ちて1日0本になった
  const bad = [{ label: "人柄・日常", content: "毎朝、お店の前を掃除しています。\n反物を眺める時間が好きです。" }];
  const av = surveyAvoidWords(bad, [], ["サンプル呉服店"]);

  it("「日常」「人柄」は題名の言葉に入らない", () => {
    expect(isAngleLabel("人柄・日常")).toBe(true);
    expect(av.labelWords).toEqual([]);
    expect(hitsSurveyAvoid("着物のある日常を、もっと気軽に。", av)).toEqual([]);
  });

  it("✕の本文の言葉は今までどおり2つで当たる", () => {
    expect(hitsSurveyAvoid("毎朝の掃除のあと、反物を眺めます。", av).length).toBeGreaterThan(0);
  });

  it("切り口の名前でない題名（9/25 の形）は今までどおり", () => {
    expect(isAngleLabel("子育てと両立する働き方")).toBe(false);
  });
});

describe("ご本人が直した後の文に残している言葉は✕の題材にしない（10/8 acc22）", () => {
  const bad = [{ label: "季節ネタ", content: "未経験から成長できる職場です。\nスタッフが応援します。秋風が心地いい季節。" }];
  // 10/8 #2871 の手直し（1行目だけ直した）と同じ形
  const edits = [
    { before: "未経験で入社。3ヶ月の研修で、本当に指名もらえる？\nプレステージは未経験者が8割以上。", after: "未経験で入社。不安もたくさんありますよね。\nプレステージは未経験者が8割以上。" },
    { before: "スタッフ同士で成長できる職場です。", after: "一人ひとりが成長できる職場です。未経験でも大丈夫。" },
    { before: "スタッフが優しく教えます。", after: "先輩が優しく教えます。" },
    { before: "スタッフの研修があります。", after: "研修があります。" },
    { before: "技術は後からついてきます。", after: "毎日の練習で成長を実感できます。" },
  ];
  const av = surveyAvoidWords(bad, [], ["サンプルサロン"], edits);

  it("ご本人が書き残す「未経験」「成長」は外さない", () => {
    expect([...av.labelWords, ...av.contentWords]).not.toContain("未経験");
    expect([...av.labelWords, ...av.contentWords]).not.toContain("成長");
    expect(hitsSurveyAvoid("スタッフと一緒に、未経験から成長。", av)).toEqual([]);
  });

  it("ご本人が消している「スタッフ」と、ご本人が書かない「秋風」は✕のまま", () => {
    expect(av.contentWords).toEqual(expect.arrayContaining(["スタッフ", "秋風"]));
    expect(ownerKeepsWord(edits, "スタッフ")).toBe(false);
    expect(hitsSurveyAvoid("秋風が心地いい季節、スタッフで紅葉狩り。", av).length).toBeGreaterThan(0);
  });

  it("手直しが無ければ今までどおり", () => {
    expect(surveyAvoidWords(bad, [], ["サンプルサロン"]).contentWords).toContain("未経験");
  });
});

// ★2026-10-15 ご質問 #57「〇〇の話題はいらない」：材料の言葉が長い続き（「アスリート担当歴」）だと、
//   投稿の「アスリート」と一致せず、直近で続けて使っているのに「まだ使っていない材料」として毎日主題に選ばれていた（架空の院で再現）
describe("長い言葉の材料も、投稿で使っていれば主題に選ばない", () => {
  // 直近3本はアスリートの話。ほかの9本は施術・姿勢の話（「施術」が使いすぎになり、話題を回す仕組みが動く）
  const recent = [
    "アスリートも悩む体の不調、実はあなたと同じです。\n根本からみる施術を大切にしています。",
    "アスリートって特別な体なのかな？って思いますよね。\nでも悩みは同じなんです。",
    "アスリートが受けてる施術って特別だと思いますよね？\n肩こりや腰痛に悩むのは同じです。",
    ...Array.from({ length: 9 }, (_, i) => `施術の前に、姿勢をみます（${i + 1}）。\n肩甲骨の動きから整えていきます。`),
  ];
  it("「アスリート担当歴あり」は直近3本で使っているので主題にならない", () => {
    for (const index of [0, 1, 2, 3]) {
      const plan = planFreshTopic({
        recentPosts: recent,
        materials: ["アスリート担当歴あり", "運動療法で再発を防ぐ", "カッピングで血行を促す"],
        protect: ["サンプル接骨院"],
        index,
      });
      expect(plan.topic).not.toBe("アスリート担当歴あり");
    }
  });
  it("漢字4字の材料「制服貸与」は、投稿の「制服を貸与」で使ったと数える（2026-10-18）", () => {
    const salon = [
      "未経験で入社した方が多いサロンです。\n制服を貸与しますので、安心してスタートできます。",
      ...Array.from({ length: 9 }, (_, i) => `先輩が丁寧に教えます（${i + 1}）。\n先輩も最初は未経験でした。`),
    ];
    for (const index of [0, 1, 2, 3]) {
      const plan = planFreshTopic({
        recentPosts: salon,
        materials: ["制服貸与", "ブライダルエステの施術", "年間休日の多さ"],
        protect: ["サンプルサロン"],
        index,
      });
      expect(plan.topic).not.toBe("制服貸与");
    }
  });
  it("2字ずつの片方しか出ていない材料は、使っていない扱いのまま", () => {
    const salon = [
      "制服は毎日洗っています。",
      ...Array.from({ length: 9 }, (_, i) => `先輩が丁寧に教えます（${i + 1}）。\n先輩も最初は未経験でした。`),
    ];
    const plan = planFreshTopic({ recentPosts: salon, materials: ["制服貸与"], protect: ["サンプルサロン"] });
    expect(plan.topic).toBe("制服貸与");
  });
  it("短い部分（2字）だけ重なる長い言葉は、今までどおり使っていない扱い", () => {
    const plan = planFreshTopic({
      recentPosts: recent,
      materials: ["整体師歴二十年"],
      protect: ["サンプル接骨院"],
    });
    expect(plan.topic).toBe("整体師歴二十年");
  });
});

/**
 * 2026-11-01 夜間整備（どい接骨院様 acc37）：「安静にしすぎる／動かないと長引く・逆効果」の主張が、
 * 言い回しを変えて4日で4本（#5193・#5441・#5561 ✕・#5573）。漢字の言葉では数えられないので型として止める。
 */
describe("型：安静にすると逆効果（治療院の決まり文句）", () => {
  const acc37 = [
    "痛いと、つい動かないようにしてしまいがち。\nでも、それが逆効果になることもあります。\n八潮のどい接骨院では、運動で再発させない体づくりを大切にしています😊",
    "安静にしすぎると、かえって痛みが長引くことがあります。\n\n八潮のどい接骨院では、根本原因を見つけて動ける体を目指します😊",
    "とりあえず安静」という指示は、一時的な安心感を与えるかもしれません。\nしかし、症状の真の改善には、根拠に基づいた施術が不可欠です。",
    "痛いからって動かないでいると、かえって長引くことってあるんです。\n\n八潮のどい接骨院では、運動することで体を整えることを大切にしています😊",
    "地域密着型って、ただ近いだけじゃない。\n\n八潮のどい接骨院では、丁寧な問診と検査で根本原因を探しアプローチしています。",
    "肩や腰のつらさ、揉んでもすぐ戻るなら見直すべき点があります。\n\n八潮のどい接骨院では、AI姿勢分析と丁寧な問診で体の歪みを詳しく見ます。",
    "「カッピングって、跡が残るからちょっと…」って、よく聞かれるんですよね。\nでも、八潮のどい接骨院では、じんわり温まる感覚を大切にしています😊",
    "インソールに対し、特別な処置であるとの認識をお持ちの方もいらっしゃるかもしれません😊八潮のどい接骨院では、足の不調にお悩みの方に足元の調整を提案しております。",
  ];
  it("acc37 の実例：4本が同じ主張 → 型として今日は書かない", () => {
    for (const t of acc37.slice(0, 4)) expect(framesOf(t, ["rest_myth"])).toEqual(["rest_myth"]);
    for (const t of acc37.slice(4)) expect(framesOf(t, ["rest_myth"])).toEqual([]);
    const plan = planFreshTopic({ recentPosts: acc37, materials: ["「とりあえず安静」はかえって長引くことがある", "交通事故でも診てもらえますか？"], protect: ["どい接骨院", "埼玉県八潮市中央"] });
    expect(plan.frames).toContain("rest_myth");
    // 同じ主張の材料は今日の主題にしない
    expect(plan.topic).toBe("交通事故でも診てもらえますか？");
  });
  it("試し生成で出た言い換え「痛いから動かない」は、逆効果になることも。も止まる", () => {
    expect(framesOf("「痛いから動かない」は、逆効果になることも。\nどい接骨院では、AI姿勢分析で体の状態を見て、再発しにくい体づくりをしています。", ["rest_myth"])).toEqual(["rest_myth"]);
  });
  it("2本だけなら型にならない（ふつうのお店の生成は変えない）", () => {
    const few = [acc37[0], acc37[1], ...acc37.slice(4)];
    expect(planFreshTopic({ recentPosts: few, materials: [], protect: [] }).frames).not.toContain("rest_myth");
  });
});

describe("見送られた主役の言葉を含む材料の行を今日は渡さない（2026-11-09 acc37）", () => {
  const strength = [
    "AI姿勢分析で“見える化”された施術とリハビリで根本改善を実現",
    "丁寧なカウンセリングと的確な施術で健康をサポート",
    "丁寧な問診と検査で原因を明確にする",
    "肩こり・腰痛・膝の痛み・スポーツ障害など幅広い症状に対応",
  ].join("\n");
  it("強みの中の「原因」を含む行だけ外し、ほかの行は残す", () => {
    const out = dropStickyLines(strength, ["原因"]);
    expect(out).not.toContain("原因を明確にする");
    expect(out).toContain("根本改善を実現");
    expect(out).toContain("幅広い症状に対応");
    expect(out?.split("\n")).toHaveLength(3);
  });
  it("1行に何項目も並ぶ欄（悩み）は、言葉が当たっても外さない", () => {
    const problem = "肩こり、腰痛、交通事故治療、膝の痛み、骨折、捻挫、打撲、挫傷、姿勢のゆがみ、スポーツ障害";
    expect(dropStickyLines(problem, ["痛み"])).toBe(problem);
  });
  it("外すと全部なくなるときはそのまま", () => {
    const two = "原因を探す施術\n根本原因へのアプローチ";
    expect(dropStickyLines(two, ["原因"])).toBe(two);
  });
  it("止める言葉が無ければそのまま・空なら undefined", () => {
    expect(dropStickyLines(strength, [])).toBe(strength);
    expect(dropStickyLines("", ["原因"])).toBeUndefined();
    expect(dropStickyLines(null, ["原因"])).toBeUndefined();
  });
});

// ★2026-12-28 夜間整備 acc42：「よくある質問」を問いと答えの行に分けて登録した方で、主題「A. もちろん大歓迎です！😊」が選ばれ、
//   「主題を書いていない」で4回作り直していた（架空のサロンで再現）
describe("よくある質問の答えの行は、今日の主題にしない", () => {
  const topics = (materials: string[]) => new Set([0, 1, 2, 3].map((i) => planFreshTopic({
    recentPosts: RECENT, protect: [PROJECT.storeName, PROJECT.area, PROJECT.businessType], materials, index: i,
  }).topic));

  it("答えの行は選ばず、問いの行は頭の「Q1.」を外して選ぶ", () => {
    const t = topics(["Q1. 見学だけの参加はできますか？", "A. もちろん大歓迎です！😊", "Ａ２：平日の見学会を開催しています"]);
    expect(t).toEqual(new Set(["見学だけの参加はできますか？"]));
  });
  it("頭が英字のふつうの材料は今までどおり選ぶ", () => {
    expect(topics(["AI姿勢分析の導入"])).toEqual(new Set(["AI姿勢分析の導入"]));
  });
});

import { describe, it, expect } from "vitest";
import { softenMedicalWords, checkHealthClaims, isHealthBusiness, healthClaimRetryHint, scrubSettingText, scrubSettingList } from "../shared/healthClaimGuard";
import { findFabricatedNumbers, fabricatedNumberRetryHint } from "../shared/fabricatedNumberGuard";
import { rampCap, compensationCount, manualExtraPosts, carryOverCount, inCooldown } from "../shared/accountRamp";

describe("健康系の断定ガード", () => {
  it("杖なしで歩ける・痛みなく・ぐっすり・初回1980円を検出して和らげる", () => {
    const v = checkHealthClaims("初回お試し1980円。長年の腰の悩み、僕が向き合います。\n\n杖なしでスタスタ歩ける方もいます。\n10年の経験と5万人以上の実績でサポート。\n\n朝、痛みなくスッと起き上がれる毎日を目指しましょう😊");
    expect(v.ok).toBe(false);
    expect(v.hits).toEqual(expect.arrayContaining(["歩行回復の体験談", "痛みの消失", "価格訴求"]));
    expect(v.text).not.toContain("1980円");
    expect(v.text).not.toContain("杖なし");
    expect(v.text).toContain("5万人以上の実績");
  });
  it("問題ない文はそのまま", () => {
    const v = checkHealthClaims("腰が辛い時、つい揉んでしまう。\n僕も昔は、揉めば良いと思っていました。\n\nでも実は、身体の使い方が大切なんです。");
    expect(v.ok).toBe(true);
    expect(v.text).toBe("腰が辛い時、つい揉んでしまう。\n僕も昔は、揉めば良いと思っていました。\n\nでも実は、身体の使い方が大切なんです。");
  });
  it("2026-09-09 はいさい整骨院でThreads側に消された「たった1分で楽になる」型を止める", () => {
    const v = checkHealthClaims("寝る前のたった1分で肩こりが楽になるワザ、ありますよ。\n\n深くゆっくり呼吸するだけ。\nこれだけで自律神経が整いやすくなります。\n\n毎日続けると、寝起きもスッキリします😊\n\nあなたは寝る前、何か習慣にしていますか？");
    expect(v.ok).toBe(false);
    expect(v.hits).toEqual(expect.arrayContaining(["短時間で楽になる約束", "症状が楽になる断定", "寝起き改善の断定"]));
    expect(v.text).not.toContain("1分で");
    expect(v.text).not.toContain("スッキリ");
    expect(v.text).toContain("深くゆっくり呼吸するだけ。");
  });
  it("2026-09-09 「毎日頭痛や不眠で…」と症状名で悩みを呼び込む書き出しを止める", () => {
    const v = checkHealthClaims("「毎日頭痛や不眠で…」八千代市でよく聞くお悩みです。\n\n夏の疲れが出るこの時期、体調を崩しやすい方も多いです。");
    expect(v.ok).toBe(false);
    expect(v.hits).toContain("症状名で悩みを呼び込む書き出し");
    expect(v.text).not.toContain("頭痛や不眠");
    expect(v.text).toContain("夏の疲れ");
  });
  it("症状名を出しても断定でなければ通す（過剰に落とさない）", () => {
    for (const t of [
      "八千代市勝田台で開業11年。\n\n強く押すのが良い施術とは限りません。\n\n一人ひとりのお話を聞いてから、その方に合う施術を選びます。",
      "デスクワークの合間に、肩を大きく回してみてください。\n\n身体の使い方を少し変えるだけで、日常が変わることがあります。",
      "肩こりでお悩みの方へ。\n\n原因は肩そのものではなく、座り方にあることも多いです。",
      "「一度会えば、みんな兄弟」沖縄の言葉です。\n\n私、この言葉がすごく好きなんです。",
    ]) {
      const v = checkHealthClaims(t);
      expect(v.ok, t).toBe(true);
      expect(v.text).toBe(t);
    }
  });
  it("業種判定", () => {
    expect(isHealthBusiness("トレーニングを取り入れた整体院")).toBe(true);
    expect(isHealthBusiness("呉服小売店")).toBe(false);
  });
  // ★2026-11-15：業種欄が「経営者・オーナー」（個人の発信の設定）で店名が整骨院のアカウントに検査が掛かっていなかった
  it("業種欄が健康系でなくても、店名が整骨院・整体院なら健康系として扱う", () => {
    expect(isHealthBusiness("経営者・オーナー", "◯◯整骨院")).toBe(true);
    expect(isHealthBusiness("経営者・オーナー", "◯◯鍼灸整体院")).toBe(true);
    expect(isHealthBusiness("経営者・オーナー", null)).toBe(false);
    expect(isHealthBusiness("経営者・オーナー", "株式会社◯◯")).toBe(false);
    // 店名では「サロン」「ジム」だけで健康系にしない（交流サロン・ビジネスサロンなど）
    expect(isHealthBusiness("交流会の主催", "◯◯ビジネス交流サロン")).toBe(false);
    expect(isHealthBusiness("呉服小売店", "はりま屋")).toBe(false);
  });
  it("公開されていた実例：かぎかっこの中の「治る？」と「根本改善」を落とし、閉じかっこを残さない", () => {
    const t = "「腰痛は揉んで治る？」\nお客様からよく聞かれる質問です。\n\n一時的に楽になっても、治すだけだと繰り返すことが多いです。\n\n当院では、経験豊富な国家資格者が原因を究明し、根本改善を目指します😊";
    const v = checkHealthClaims(t);
    expect(v.ok).toBe(false);
    expect(v.text).not.toMatch(/治|根本改善/);
    expect(v.text).not.toMatch(/^[」』]/m);
    // 残りは60字に満たない＝自動投稿では出さずに作り直しになる
    expect(Array.from(v.text).length).toBeLessThan(60);
  });
  it("回復の体験談「〜できるようになった」「改善された事例」を落とす（✕で見送られた実例・地名は伏せ字）", () => {
    for (const t of [
      "◯◯市で、歩くとふくらはぎが痛くなり、いろんな所に通っても楽にならなかった60代女性の方。\n今では歩くことも走ることも出来るようになったと話してくださいます😊",
      "当院が提供する運動療法では、歩行が困難であった方が走行可能な状態まで改善された事例もございます。",
      "階段をらくに上がれるようになりました。",
      "正座ができるようになったと喜ばれました。",
    ]) {
      const v = checkHealthClaims(t);
      expect(v.ok, t).toBe(false);
      expect(v.text).not.toMatch(/ようにな|改善され/);
    }
    // 体の回復ではない「できるようになった」は落とさない
    for (const t of [
      "LINEから予約できるようになりました。",
      "朝の時間に、少しだけ体を動かすようにしています。",
    ]) expect(checkHealthClaims(t).ok, t).toBe(true);
  });
});
describe("新しいアカウントの慣らし", () => {
  it("5日未満は1件、10日未満は2件、以降は契約どおり", () => {
    const now = Date.parse("2026-09-06T00:00:00Z");
    expect(rampCap(3, "2026-09-02T00:00:00Z", now).count).toBe(1);
    expect(rampCap(3, "2026-08-30T00:00:00Z", now).count).toBe(2);
    expect(rampCap(3, "2026-08-01T00:00:00Z", now).count).toBe(3);
    expect(rampCap(1, "2026-08-30T00:00:00Z", now).capped).toBe(false);
  });
  it("慣らしで減った分は1日＋1件で補い、30日で契約×30に届く", () => {
    // 5日×1件＋5日×2件＝15件のあと、11日目から4件/日
    let posted = 15; let total = 15;
    for (let day = 10; day < 30; day++) {
      const c = compensationCount(3, day, posted);
      total += c.count; posted += c.count;
    }
    expect(total).toBeGreaterThanOrEqual(90);
    expect(compensationCount(3, 10, 15).count).toBe(4);
    expect(compensationCount(3, 10, 30).count).toBe(3); // 不足なし
    expect(compensationCount(1, 10, 5).count).toBe(1);  // ライトは補填なし
  });
});

describe("健康系の断定ガード（2026-09-07 追加）", () => {
  it("「2ヶ月でよく寝られるように」を検出する", () => {
    const v = checkHealthClaims("八千代の30代女性が、頭痛や不眠で悩んでいました。\n2ヶ月でよく寝られるように。\n\n痛くない施術を大切に、一人ひとりに合わせたやり方で身体を整えます😊\n\nあなたはどんな変化がほしいですか？");
    expect(v.ok).toBe(false);
    expect(v.text).not.toContain("2ヶ月で");
    expect(v.text).not.toContain("寝られる");
    expect(v.text).toContain("痛くない施術を大切に");
  });
});

/**
 * 2026-09-09 夜間整備。
 * 廿日市の整体院で「15年の経験で、不妊の悩みから妊娠出産されたお客様がいます」が作られていた
 * （たまたま公開前に止まっていた）。不妊・妊娠は医療の領域で、施術の結果として語ると
 * 医療広告の規制にも、Threads側の健康の誤情報の判定にも当たる。
 */
describe("不妊・妊娠を施術の結果として語らせない（2026-09-09 追加）", () => {
  it("実際に作られていた文を落とす", () => {
    const v = checkHealthClaims(
      "15年の経験で、不妊の悩みから妊娠出産されたお客様がいます。\n" +
      "体のバランスを整え、妊娠しやすい体づくりをサポートします。\n\n" +
      "気になることがあれば、お気軽にご相談ください。",
    );
    expect(v.ok).toBe(false);
    expect(v.hits).toEqual(expect.arrayContaining(["不妊・妊娠の結果"]));
    expect(v.text).not.toContain("不妊の悩みから妊娠出産");
    expect(v.text).not.toContain("妊娠しやすい体づくり");
    expect(v.text).toContain("お気軽にご相談ください");
  });

  it("産後ケアの案内そのものは残す（言葉狩りにしない）", () => {
    const v = checkHealthClaims("産後の骨盤ケアを行っています。\n出産のあとの体の変化について、よくご相談をいただきます。");
    expect(v.ok).toBe(true);
    expect(v.text).toContain("産後の骨盤ケア");
    expect(v.text).toContain("よくご相談をいただきます");
  });
  it("運営が決めた補填：期間内は1日＋n件、期間を過ぎたら0（2026-09-10 プレステージ様）", () => {
    const a = { extraPostsPerDay: 1, extraPostsUntil: "2026-09-16", extraPostsReason: "9/8〜9/10に届かなかった6件の補填（9/11〜9/16は1日4件）" };
    expect(manualExtraPosts(a, "2026-09-11")).toEqual({ extra: 1, note: a.extraPostsReason });
    expect(manualExtraPosts(a, "2026-09-16").extra).toBe(1);
    expect(manualExtraPosts(a, "2026-09-17").extra).toBe(0);
    expect(manualExtraPosts({ extraPostsPerDay: 0, extraPostsUntil: "2026-09-16" }, "2026-09-11").extra).toBe(0);
    expect(manualExtraPosts(null, "2026-09-11").extra).toBe(0);
    // DBから Date で来ても同じ（UTC 15:00 = JST 翌0:00 の境目を跨がない）
    expect(manualExtraPosts({ extraPostsPerDay: 1, extraPostsUntil: new Date("2026-09-16T00:00:00Z") }, "2026-09-16").extra).toBe(1);
  });
  it("自動補填：昨日落ちた枠を今日に足す（＋2まで・手動の補填と合わせて）", () => {
    expect(carryOverCount({ shortfallDate: "2026-09-10", shortfallCount: 1 }, 0, "2026-09-11")).toBe(1);
    expect(carryOverCount({ shortfallDate: "2026-09-10", shortfallCount: 3 }, 0, "2026-09-11")).toBe(2);
    expect(carryOverCount({ shortfallDate: "2026-09-10", shortfallCount: 3 }, 1, "2026-09-11")).toBe(1);
    expect(carryOverCount({ shortfallDate: "2026-09-10", shortfallCount: 3 }, 2, "2026-09-11")).toBe(0);
    expect(carryOverCount({ shortfallDate: "2026-09-09", shortfallCount: 3 }, 0, "2026-09-11")).toBe(0); // 一昨日の分は持ち越さない
    expect(carryOverCount({ shortfallDate: new Date("2026-09-10T00:00:00Z"), shortfallCount: 1 }, 0, "2026-09-11")).toBe(1);
    expect(carryOverCount(null, 0, "2026-09-11")).toBe(0);
  });
  it("投稿が消されたアカウントの冷却期間（当日を含む・過ぎたら解除）", () => {
    expect(inCooldown({ cooldownUntil: "2026-09-19" }, "2026-09-12")).toBe(true);
    expect(inCooldown({ cooldownUntil: "2026-09-19" }, "2026-09-19")).toBe(true);
    expect(inCooldown({ cooldownUntil: "2026-09-19" }, "2026-09-20")).toBe(false);
    expect(inCooldown({ cooldownUntil: null }, "2026-09-12")).toBe(false);
  });
});

describe("止めた理由を作り直しへ渡す（2026-09-15）", () => {
  // 2026-09-14 の本番ログ：userId=2907 が「短時間で楽になる約束」で24時間に5回落ち、
  // 「本文が短くなりすぎたため公開しない」で3枠が消えていた。理由を次の回に渡していなかったため。
  it("健康ガード：引っかかった型の名前を、次に避けるべきものとして渡す", () => {
    const v = checkHealthClaims("たった3分で肩こりが楽になります。\n毎日の腰痛の悩みから解放されますよ。");
    expect(v.ok).toBe(false);
    const hint = healthClaimRetryHint(v.hits, "many");
    expect(hint).toContain("短時間で楽になる約束");
    expect(hint).toContain("言い切らない");
    expect(hint.startsWith("- ")).toBe(true);
  });
  it("健康ガード：短くなりすぎた場合は、書き直しの向きまで伝える", () => {
    const hint = healthClaimRetryHint(["痛みの消失"], "short");
    expect(hint).toContain("痛みの消失");
    expect(hint).toContain("本文が残らない");
  });
  // 2026-11-29 朝 acc11（短めの投稿）：「症状が楽になる断定」で11回続けて落ち、1枠が欠けた
  it("健康ガード：「症状が楽になる断定」は、止まる言い方と代わりの書き方を渡す（例の文はガードに当たらない）", () => {
    const v = checkHealthClaims("猫背は「胸を開く」意識が大切です。\n毎日続けると、肩こりが楽になる方が多いですよ。");
    expect(v.hits).toContain("症状が楽になる断定");
    const hint = healthClaimRetryHint(["症状が楽になる断定"], "short");
    expect(hint).toContain("肩こりが楽になる");
    expect(hint).toContain("やることや場面だけ");
    const ok = checkHealthClaims("デスクワークの合間に、胸を開く動きを10秒だけ。\n倉敷市で、座りっぱなしの方によくお伝えしています。");
    expect(ok.ok).toBe(true);
  });
  // 2026-10-13 朝 acc32（交通事故の接骨院）：注意喚起の書き方で6回とも落ちて枠が欠けた（実際に落ちた文）
  it("健康ガード：注意喚起の「痛みがなくても」「あとから出る」は、止まる言い方と代わりの書き方を渡す", () => {
    const v = checkHealthClaims("交通事故の痛みは、あとから出ることもあります。\n事故直後、痛みがなくても病院受診は必須です。");
    expect(v.hits).toEqual(expect.arrayContaining(["痛みの消失", "症状の予告断定"]));
    const hint = healthClaimRetryHint(["痛みの消失", "症状の予告断定"], "many");
    expect(hint).toContain("痛みがなくても");
    expect(hint).toContain("気づきにくい");
    expect(hint).toContain("人の話として書く");
    // 言い換えの例そのものはガードに当たらない
    const ok = checkHealthClaims("事故の直後は、体の変化に気づきにくいことがあります。\n数日たってから違和感に気づいて来られる方もいます。");
    expect(ok.ok).toBe(true);
  });
  it("健康ガード：型名が取れなくても空のヒントにはしない", () => {
    expect(healthClaimRetryHint([], "many")).toContain("健康の断定");
  });
  it("数字ガード：登録に無い数字をそのまま名指しで渡す", () => {
    // 2026-09-14 本番：userId=2768「9割」／userId=3200「3万人」
    const fab = findFabricatedNumbers("SNS投稿が続かない人は9割です。", "開業11年／のべ20万人以上");
    expect(fab.map((f) => f.text).join()).toContain("9割");
    const hint = fabricatedNumberRetryHint(fab);
    expect(hint).toContain("9割");
    expect(hint).toContain("はじめの設定");
  });
  it("数字ガード：登録にある数字は止めないので、ヒントも作られない", () => {
    expect(findFabricatedNumbers("のべ20万人以上を診てきました。", "開業11年／のべ20万人以上")).toEqual([]);
  });
});

/**
 * 2026-09-16 夜間整備（2026-09-15 三上様指示）。
 * 「健康表現ガードで引っかかるものに関しては、最初から記載しないようにしてください。
 *   クライアントが設定のところに入れていても同じです。」
 *
 * これまでは本文ができたあとに落とす後追いだったため、「強み・実績」に結果表現を
 * 書かれている方は毎回そこから同じ言い回しが出てきて、作り直しで枠が消えていた
 * （9/14 userId=2907 が24時間で6回・うち5回が同じ型）。
 * 下の文字列はすべて本番の projects に実際に入っているもの。
 */
describe("はじめの設定を渡す前に洗う（scrubSettingText）", () => {
  it("userId=5002・556 の「根本改善にこだわる」を落とし、他の行は残す", () => {
    const r = scrubSettingText("根本改善にこだわる\n完全予約制でゆったり\n国家資格者による施術");
    expect(r.hits).toContain("治る・改善の断定");
    expect(r.text).not.toContain("根本改善");
    expect(r.text).toContain("完全予約制でゆったり");
    expect(r.text).toContain("国家資格者による施術");
  });

  it("acc37 の強み「…根本改善を実現」は主題の候補に残らない（11/4 主題と健康ガードがぶつかり枠が欠けた）", async () => {
    const { planFreshTopic } = await import("../shared/freshTopic");
    const strength = "AI姿勢分析で“見える化”された施術とリハビリで根本改善を実現";
    expect(scrubSettingText(strength).text).toBe("");
    const recentPosts = Array.from({ length: 8 }, (_, i) => `八潮のどい接骨院です。安静にしすぎると痛みが長引くことがあります。その${i}`);
    const plan = planFreshTopic({
      recentPosts,
      materials: [strength, "土曜も夕方まで受付しています"].map((m) => scrubSettingText(m).text),
      protect: ["どい接骨院", "八潮"],
    });
    expect(plan.topic ?? "").not.toContain("根本改善");
  });

  it("userId=2907 の強みから体験談だけを落とし、残った行を壊れた日本語にしない", () => {
    const r = scrubSettingText(
      "整体院を開業して30年近く、豊富な経験と様々な実績があり、手術宣告を受けられた方が症状改善したり、杖をついて来られた方の杖がいらなくなったり、自宅での歩行器も不要になったり、施術効果はまさに世界トップクラス！！また、日本トップクラスの整体法を取得、更にMLBメジャーリーグ9名のトレーナーが小波津式を学び、ドイツの有名サッカーチームでも小波津式を学んでいます。",
    );
    expect(r.text).not.toContain("症状改善");
    expect(r.text).not.toContain("杖がいらなく");
    expect(r.text).toContain("日本トップクラスの整体法を取得");
    // 落とした残りの「！」が行頭に取り残されない
    expect(r.text.startsWith("また、")).toBe(true);
  });

  it("userId=5002 の N1顧客像「不妊の悩み/妊娠出産した」は丸ごと空になる", () => {
    const r = scrubSettingText("代女性/不妊の悩み/妊娠出産した");
    expect(r.hits).toContain("不妊・妊娠の結果");
    expect(r.text).toBe("");
  });

  it("価格は落とさない（設定に書かれたメニュー料金は事実。本文側のガードが受け持つ）", () => {
    const r = scrubSettingText("初回お試し1980円\n完全予約制");
    expect(r.text).toContain("1980円");
  });

  it("結果表現の無い設定はそのまま（userId=3500 の強み）", () => {
    const src = "スポーツのケガに強い、夜２１時まで営業、院長の経験豊富、交通事故治療と対応に強い";
    const r = scrubSettingText(src);
    expect(r.hits).toEqual([]);
    expect(r.text).toBe(src);
  });

  it("箇条書きは、空になった行だけを落とす", () => {
    const r = scrubSettingList(["国家資格者による施術", "根本改善にこだわる", "夜遅くまで営業"]);
    expect(r.list).toEqual(["国家資格者による施術", "夜遅くまで営業"]);
    expect(r.hits).toContain("治る・改善の断定");
  });
});

/**
 * 2026-09-16：上の実データを見ていて分かった取りこぼし。
 * 直近30日の健康系の公開投稿749本のうち6本（すべて userId=2907）が、
 * これらの型で**公開まで通っていた**。施術の結果そのものなので本文でも止める。
 */
describe("2026-09-16 追加：本番で公開まで通っていた体験談の型", () => {
  it("「手術を回避できた」を止める", () => {
    const v = checkHealthClaims("変形性股関節症で手術予定だった方が、2回の施術で手術を回避できました。\n\n八千代で施術をしています。");
    expect(v.ok).toBe(false);
    expect(v.hits).toContain("手術回避の体験談");
    expect(v.text).toContain("八千代で施術をしています。");
  });
  it("「杖が要らなくなり」「痛みが和らぎ」を止める", () => {
    expect(checkHealthClaims("杖が要らなくなり、歩行器も不要になりました。").hits).toContain("歩行補助が不要になった体験談");
    expect(checkHealthClaims("1回の施術で痛みが和らぎました。").hits).toContain("症状が軽くなった断定");
  });
  it("「膝の痛みも治ってました」「健康回復できました」を止める", () => {
    expect(checkHealthClaims("気がついたら膝の痛みも治ってました。").hits).toContain("治ったの断定");
    expect(checkHealthClaims("身も心も健康回復できました。").hits).toContain("改善・回復の断定");
  });
});

/**
 * 2026-09-18 夜間整備。固定投稿の通し確認で作られた文が素通りしていた。
 * 直近30日の健康系の公開投稿764本のうち10本（userId 78 が5本・2907 が5本）が
 * この型で公開まで通っていた。
 */
describe("2026-09-18 追加：「効果を実感できます」の断定", () => {
  it("通し確認で実際に作られた一文を止める", () => {
    const v = checkHealthClaims(
      "QA整体院では、国家資格を持つ私が丁寧に確認しています。\n" +
      "どこに行っても変わらなかったと諦めかけていた方でも、着実に変化を感じていただけます。",
    );
    expect(v.ok).toBe(false);
    expect(v.hits).toContain("効果を実感できるの断定");
  });

  it.each([
    "変化を実感できます",
    "その違いを実感できます",
    "初回から効果を感じていただけます",
    "効果を実感できる魔法のような施術法です",
    "からだの軽さを実感していただけるはずです",
  ])("本番で公開まで通っていた言い回しを止める: %s", (t) => {
    expect(checkHealthClaims(t).hits).toContain("効果を実感できるの断定");
  });

  it.each([
    "変化を感じたと話す方もいます",
    "変化を感じた、という声をいただきました",
    "効果には個人差があります",
    "姿勢のくせから整えるお手伝いをしています",
  ])("人の声として伝える形は通す: %s", (t) => {
    expect(checkHealthClaims(t).hits).not.toContain("効果を実感できるの断定");
  });
});

/**
 * 2026-09-19 本番の通し確認。ログイン不要の体験ページ（tryGenerate）に検査が無く、
 * 「腰痛の根本原因は姿勢や骨盤の歪みです」という原因の言い切りがそのまま出ていた。
 * これまでの型は結果の断定だけで、診断（原因）の断定は見ていなかった。
 * 直近30日の健康系の公開投稿548本で新たに止まるのは1本だけ（和らげた形は通す）。
 */
describe("2026-09-19 追加：原因の断定", () => {
  // checkHealthClaims は引っかかった「文」を丸ごと落とす（2026-09-08 の方針：部分的な言い換えは日本語が壊れる）
  it("体験ページで実際に出た文を止め、その一文だけを落として前後は残す", () => {
    const v = checkHealthClaims("渋谷で腰痛に悩む方へ。\n\n腰痛の根本原因は姿勢や骨盤の歪みです。一時的なケアでは戻ってしまいます。\n国家資格者が根本から整えます。");
    expect(v.ok).toBe(false);
    expect(v.hits).toContain("原因の断定");
    expect(v.text).not.toContain("根本原因は姿勢や骨盤の歪みです");
    expect(v.text).toContain("渋谷で腰痛に悩む方へ。");
    expect(v.text).toContain("一時的なケアでは戻ってしまいます。");
  });

  it.each([
    "原因は体の使い方や姿勢です。",      // 本番 #1447（直近30日で唯一新たに止まる文）
    "原因は骨盤の歪みにあります。",
    "肩こりの正体は血流不足です",
  ])("言い切りを止める: %s", (t) => {
    expect(checkHealthClaims(t).hits).toContain("原因の断定");
  });

  it.each([
    "本当の原因は姿勢にあることがほとんどです",
    "原因は姿勢の歪みにあることが多いです",
    "原因は揉む場所じゃないんです",
    "原因は肩だけじゃないんです",
    "原因は人それぞれと言われています",
    "原因は一つではないかもしれません",
  ])("和らげた形・否定は通す: %s", (t) => {
    expect(checkHealthClaims(t).hits).not.toContain("原因の断定");
  });
});

/**
 * 2026-09-19 本番の体験ページで「あなたの根本原因、LINEで診断できます」が出た。
 * 整体院・接骨院が「診断」「治療」と書くのは医師法の観点で避ける言葉。文は落とさず語だけ置き換える。
 */
describe("2026-09-19 追加：「診断」「治療」の語の置き換え", () => {
  it("診断→チェック、治療→施術", () => {
    expect(softenMedicalWords("あなたの根本原因、LINEで診断できます。")).toBe("あなたの根本原因、LINEでチェックできます。");
    // 2026-10-03 機器の名前・医師の診断は言い換えない
    expect(softenMedicalWords("エコー（超音波画像診断装置）で、体の中をその場で確認できる")).toBe("エコーで、体の中をその場で確認できる");
    expect(softenMedicalWords("超音波画像診断装置を使って確認します")).toBe("エコーを使って確認します");
    expect(softenMedicalWords("骨折は整形外科で確定診断を受けました")).toBe("骨折は整形外科で確定診断を受けました");
    expect(softenMedicalWords("交通事故は病院で診断書をもらってください")).toBe("交通事故は病院で診断書をもらってください");
    expect(softenMedicalWords("診断書が必要です")).toBe("診断書が必要です");
    expect(softenMedicalWords("整形外科ではなく当院で診断します")).toBe("整形外科ではなく当院でチェックします");
    expect(softenMedicalWords("僕の治療は、マッサージだけではありません。")).toBe("僕の施術は、マッサージだけではありません。");
  });
  it("固有の言い方（健康診断・治療院・治療家・治療法）は置き換えない", () => {
    expect(softenMedicalWords("健康診断で指摘された方へ")).toBe("健康診断で指摘された方へ");
    expect(softenMedicalWords("金沢の治療院です。治療家として")).toBe("金沢の治療院です。治療家として");
  });
});

/**
 * 2026-11-28 夜間整備：acc24 #7109（11/17 公開）「トントン骨調整法で、手術なしでも楽になれます。」が素通りしていた。
 */
describe("2026-11-28 追加：手術・薬なしで良くなる、の言い切り", () => {
  it.each([
    "でも、体の歪みを整えれば変化は起こせます。\n\nトントン骨調整法で、手術なしでも楽になれます。",
    "薬に頼らず、腰は良くなります。",
    "注射なしで歩けるようになります。",
  ])("言い切りは文ごと落とす: %s", (t) => {
    const v = checkHealthClaims(t);
    // 2本目・3本目は前からある型（治る・改善の断定／回復の体験談）が先に落とす。どの型でも公開されないことを固定する
    expect(v.ok).toBe(false);
    if (/手術/.test(t)) expect(v.hits).toContain("手術・薬なしで良くなる断定");
    expect(v.text).not.toMatch(/なしでも楽|頼らず、腰|注射なし/);
  });
  it.each([
    "当院のトントン骨調整法で、手術なしで楽になるかもしれません。",
    "手術なしで楽になる可能性も知ってほしいです。",
    "「手術しかない」と言われ、不安を感じていらっしゃる方へ。",
    "病院で手術を勧められ、迷うこともあるでしょう。",
    "手術せずに良くなる方法はあるのでしょうか？",
    "薬を飲むほどではないけれど、つらい日。",
  ])("和らげた形・問いかけ・勧められた話は、この型では止めない: %s", (t) => {
    expect(checkHealthClaims(t).hits).not.toContain("手術・薬なしで良くなる断定");
  });
});

/**
 * 2026-12-24 夜間整備：「これだけで〜が緩む」「〜するだけで背中がラクになります」が公開されていた（acc12 #9531・#9525／acc10 #9554）。
 */
describe("2026-12-24 追加：これだけで楽になる、の約束", () => {
  it.each([
    "仰向けで膝を立て、左右にゆっくり倒す。\nこれだけで骨盤まわりのこわばりが緩む。\n\nMoveact金光店では、国家資格者が骨盤矯正や整体をしています",
    "肩が重いときは、耳たぶを優しく持って上に軽く引っ張る。\nこれだけで首まわりの強ばりが緩む\n浅口市金光町のMoveact金光店です。",
    "寒い冬は気づくと肩が上がります。\n胸をひらく意識を持つだけで背中がラクになります",
    "これだけで目の緊張が和らぎますよ☺️",
    "骨盤を立てて座るだけでも、体は楽になります。",
  ])("その文だけを落とす: %s", (t) => {
    const v = checkHealthClaims(t);
    expect(v.hits).toEqual(["これだけで楽になる約束"]);
    expect(v.text).not.toMatch(/だけで/);
    expect(healthClaimRetryHint(v.hits, "short")).toContain("「だけで」の後ろに");
  });
  it.each([
    "揉むだけでは楽になりません。",
    "痛い場所をマッサージするだけでは整いません。",
    "姿勢を変えるだけで楽になる方もいます。",
    "一人で考え込まずに話すだけでも、すっきりと整理されることが多いです。",
    "座り方を変えるだけで楽になるのでしょうか？",
    "施術だけでなく、体を整える運動もお伝えしています。",
  ])("否定・和らげた形・問いかけは止めない: %s", (t) => {
    expect(checkHealthClaims(t).hits).not.toContain("これだけで楽になる約束");
  });
});

/**
 * 2026-12-26 夜間整備：公開されていた4本の言い方。
 */
describe("2026-12-26 追加：導いてきた・起き上がりが楽に・一度だけで・薬に頼らない", () => {
  it.each([
    ["松岡整骨院では、大分市にて肩こりのお悩みを解消へ導いてきました😊", "改善・回復の断定"],
    ["朝の起き上がりも楽になりますよ😊", "症状が楽になる断定"],
    ["プレステージの施術では、一度受けていただいただけでも見た目でわかる変化を感じる方がいらっしゃいます。", "一度で変わる約束"],
    ["薬に頼りすぎない毎日を送りたいです。", "薬をやめる勧め"],
    ["薬に頼らない体を一緒につくりましょう。", "薬をやめる勧め"],
  ])("止める: %s", (t, label) => {
    expect(checkHealthClaims(t).hits).toEqual([label]);
  });
  it.each([
    "朝の起き上がりが楽になったと話す方もいます。",
    "一度だけでは変わりません。",
    "初回だけ問診票をご記入いただきます。",
    "薬を飲んでいる方は、受付でお知らせください。",
    "立ち上がるとき、手をどこにつきますか？",
  ])("止めない: %s", (t) => {
    expect(checkHealthClaims(t).ok).toBe(true);
  });
  it("作り直しに渡す言い換えがある", () => {
    expect(healthClaimRetryHint(["一度で変わる約束"], "short")).toContain("1回で違いが分かる");
    expect(healthClaimRetryHint(["薬をやめる勧め"], "short")).toContain("薬の要る・要らないには触れず");
  });
});

/**
 * 2026-12-27 夜間整備：朝の申し送りの3本。
 */
describe("2026-12-27 追加：症状に効果的・一度の施術でも・ほぐすと軽くなる", () => {
  it.each([
    ["お風呂上がりの軽いストレッチは腰痛に効果的です。", "症状に効くの断定"],
    ["一度の施術でも見た目でわかるくらいサイズダウンした。", "一度で変わる約束"],
    ["デスクワーク中に腕がだるくなるときは、鎖骨の下を指先で優しくほぐすと軽くなります。", "動きひとつで楽になる約束"],
    ["パソコン作業で首が重いときは、耳たぶを外側に軽く引っ張ると筋肉がゆるみます。", "動きひとつで楽になる約束"],
  ])("止める: %s", (t, label) => {
    expect(checkHealthClaims(t).hits).toEqual([label]);
    expect(healthClaimRetryHint([label], "short")).toContain("・「");
  });
  it.each([
    "腰痛に悩む方が多く来られます。",
    "ストレッチは腰痛に効果的ですか？",
    "一度の施術で変わるとは限りません。",
    "初回の体験では、まずお話を伺います。",
    "ふくらはぎを伸ばすと、かかとが浮きやすくなります。",
    "肩を回すと楽になると話す方もいます。",
  ])("止めない: %s", (t) => {
    expect(checkHealthClaims(t).ok).toBe(true);
  });
  it("落とした文を受ける「そう話すお客様がいます」だけを残さない", () => {
    const v = checkHealthClaims("一度の施術でも見た目でわかるくらいサイズダウンした。\n\nそう話す30代のお客様がいます。\n\nプレステージでは、下腹や太ももをケアしています。");
    expect(v.text).toBe("プレステージでは、下腹や太ももをケアしています。");
  });
  it("何も落としていなければ「そう話す」は残す", () => {
    const t = "通いやすいです。\nそう話すお客様がいます。";
    expect(checkHealthClaims(t).text).toBe(t);
  });
});

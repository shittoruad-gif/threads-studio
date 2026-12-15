import { describe, it, expect } from "vitest";
import {
  coreServiceWords, identityApplies, hasBusinessIdentity, identityFreeAllowance, identityRequiredNow,
  localTalkWeeklyCapped, LOCAL_TALK_WEEKLY_MAX, worryOnly, fabricatedInteraction, unregisteredMenu,
  localTalkJoke, localTalkUnrelated, isBodyBusiness, auditAccountPosts, jstDayRange, dayAndWeekCounts,
} from "../shared/businessIdentity";
import { LOCAL_TALK } from "../shared/localTalk";

// 文はすべて作った例（実在のお店・お客様の投稿は使わない）
const studio = { businessType: "ピラティススタジオ", storeName: "サンプル店", strength: "整体と美容鍼もできます", area: "架空県みなと市" };

describe("何のお店かの言葉（2026-12-14）", () => {
  it("業種の欄と強みから、お店がしていることの言葉を取る", () => {
    const w = coreServiceWords(studio);
    expect(w).toEqual(expect.arrayContaining(["ピラティス", "整体", "美容鍼"]));
  });
  it("辞書に無い業種は欄そのものから取る（末尾の「店」などは外す）", () => {
    expect(coreServiceWords({ businessType: "古道具店" })).toEqual(["古道具"]);
  });
  it("業種の登録が無い・個人モードには掛けない", () => {
    expect(identityApplies({ businessType: "" })).toBe(false);
    expect(identityApplies({ businessType: "ピラティス", mode: "personal" })).toBe(false);
    expect(identityApplies(studio)).toBe(true);
  });
  it("投稿に言葉があるか（全角・空白を無視）", () => {
    const w = coreServiceWords(studio);
    expect(hasBusinessIdentity("みなと市のスタジオで ピラティス を始めませんか。", w)).toBe(true);
    expect(hasBusinessIdentity("今日は寒いですね。", w)).toBe(false);
  });
});

describe("1日の割り当て：3本なら2本は何のお店か", () => {
  const w = coreServiceWords(studio);
  it("自由な回は 3本で1本・5本で1本・10本で3本", () => {
    expect(identityFreeAllowance(3)).toBe(1);
    expect(identityFreeAllowance(5)).toBe(1);
    expect(identityFreeAllowance(10)).toBe(3);
    expect(identityFreeAllowance(1)).toBe(1);
  });
  it("まだ自由な回を使っていなければ必須ではない", () => {
    expect(identityRequiredNow([], w, 3)).toBe(false);
    expect(identityRequiredNow(["ピラティスで姿勢を整える話"], w, 3)).toBe(false);
  });
  it("自由な回を使い切ったら必須", () => {
    expect(identityRequiredNow(["朝の散歩が好きです。"], w, 3)).toBe(true);
  });
  it("3本の日、どの順でも2本は言葉入りになる", () => {
    // 1本目に自由な回を使う → 2・3本目は必須
    const day: string[] = ["朝の散歩が好きです。"];
    expect(identityRequiredNow(day, w, 3)).toBe(true);
  });
});

describe("地元の会話は週2本まで・割合を下げる", () => {
  it("週の本数で上限", () => {
    expect(LOCAL_TALK_WEEKLY_MAX).toBe(2);
    expect(localTalkWeeklyCapped(1)).toBe(false);
    expect(localTalkWeeklyCapped(2)).toBe(true);
  });
  it("割合は 0.4 から下げてある（1日3本で週2本前後）", () => {
    expect(LOCAL_TALK.share).toBeLessThanOrEqual(0.12);
    expect(LOCAL_TALK.maxShare).toBeLessThanOrEqual(0.15);
  });
  it("JST の1日と、週の数え方", () => {
    const at = new Date("2026-12-14T23:30:00Z"); // JST 12/15 08:30
    const { start, end } = jstDayRange(at);
    expect(start.toISOString()).toBe("2026-12-14T15:00:00.000Z");
    expect(end.toISOString()).toBe("2026-12-15T15:00:00.000Z");
    const posts = [
      { content: "a", angle: "local_talk", scheduledAt: new Date("2026-12-10T03:00:00Z") },
      { content: "b", angle: "local_talk", scheduledAt: new Date("2026-12-07T03:00:00Z") }, // 8日前＝数えない
      { content: "c", angle: "pro_tip", scheduledAt: new Date("2026-12-15T01:00:00Z") },
      { content: "d", angle: null, scheduledAt: new Date("2026-12-14T14:59:00Z") }, // 前日（JST 23:59）
    ];
    const r = dayAndWeekCounts(posts, at);
    expect(r.dayTexts).toEqual(["c"]);
    expect(r.localTalkInWeek).toBe(1);
  });
});

describe("悩みだけで終わる投稿", () => {
  const w = coreServiceWords(studio);
  it("悩みと気分だけ → 作り直し", () => {
    expect(worryOnly("何をしても続かない。\n気づけばソファでスマホを見ている。", w)).toBe(true);
    expect(worryOnly("鏡に映った猫背に、ため息が出る日。", w)).toBe(true);
  });
  it("解決の糸口があれば止めない", () => {
    expect(worryOnly("続かないときは、まず週1回だけ決めてみると続けやすいです。", w)).toBe(false);
    expect(worryOnly("肩がつらい日は、肩甲骨を回すと楽になります。", w)).toBe(false);
  });
  it("お店の言葉・店名があれば止めない", () => {
    expect(worryOnly("運動が続かない。そんな方もピラティスなら自分のペースで。", w)).toBe(false);
    expect(worryOnly("運動が続かない。サンプル店にも同じ声が届きます。", w, ["サンプル店"])).toBe(false);
  });
  it("悩みの言葉が無ければ対象外", () => {
    expect(worryOnly("今日はいい天気ですね。", w)).toBe(false);
  });
});

describe("登録に無い読み手とのやりとり（作り話）", () => {
  const reg = "架空県みなと市のピラティススタジオ";
  it("返信・コメントをもらった話を作っていたら止める", () => {
    expect(fabricatedInteraction("「ほげ」と書いた投稿に、地元の方から返信をいただきました。うれしいです。", reg)).not.toBeNull();
    expect(fabricatedInteraction("前回の投稿にたくさんコメントが届きました。", reg)).not.toBeNull();
  });
  it("頼む・仮定の言い方は止めない", () => {
    expect(fabricatedInteraction("みなさんの答え、返信で教えてください。", reg)).toBeNull();
    expect(fabricatedInteraction("コメントをいただけたら嬉しいです。", reg)).toBeNull();
    expect(fabricatedInteraction("気になることはDMで気軽に聞いてくださいね。", reg)).toBeNull();
    expect(fabricatedInteraction("どこがおすすめか、コメントで教えてもらえますか？", reg)).toBeNull();
  });
  it("ネタ帳に実際の返信があれば止めない", () => {
    const source = "投稿「港の朝市…」に、読んだ方から「朝市の焼きイカが好き」と返信をいただいた。";
    expect(fabricatedInteraction("港の朝市の投稿に、焼きイカが好きと返信をいただきました。", reg, source)).toBeNull();
    expect(fabricatedInteraction("「朝市の焼きイカが好き」と返信をいただきました。", reg, source)).toBeNull();
  });
  it("ネタ帳と別の話なら止める", () => {
    const source = "投稿「港の朝市…」に、読んだ方から「朝市の焼きイカが好き」と返信をいただいた。";
    expect(fabricatedInteraction("山の温泉の投稿に、露天風呂が最高と返信をいただきました。", reg, source)).not.toBeNull();
  });
});

describe("登録に無いメニュー", () => {
  it("登録に無いメニューを用意していると書いたら止める", () => {
    expect(unregisteredMenu("みなと市の店舗でもペアレッスンを用意しています。", "ピラティス マンツーマン")).toBe("ペアレッスン");
  });
  it("登録にあれば止めない（言い換え・前半だけの一致も可）", () => {
    expect(unregisteredMenu("ペアレッスンを用意しています。", "二人でピラティス（ペアレッスン）")).toBeNull();
    expect(unregisteredMenu("ペアのレッスンもご用意しています。", "ペアで受けられます")).toBeNull();
  });
  it("問いかけ・一般の言い方・お店が出している話でない文は見ない", () => {
    expect(unregisteredMenu("よく行く散歩コース、ありますか？", "ピラティス")).toBeNull();
    expect(unregisteredMenu("初回レッスンを受け付けています。", "ピラティス")).toBeNull();
    expect(unregisteredMenu("川沿いの散歩コースが気持ちいい季節です。", "ピラティス")).toBeNull();
  });
});

describe("地元の会話：冗談・関係の無い雑談", () => {
  it("言葉の意味を当て推量して笑で締める冗談は止める", () => {
    expect(localTalkJoke("このあたりで「ほにゃ」って言うと、お皿が滑るときですかね？笑")).toBe(true);
  });
  it("素直に聞く形・ふつうの笑は止めない", () => {
    expect(localTalkJoke("みなと市の名物の焼きイカ、冬でも食べる派ですか？笑")).toBe(false);
    expect(localTalkJoke("このあたりで「ほにゃ」って言いますか？")).toBe(false);
  });
  const w = coreServiceWords(studio);
  it("どこでも言える雑談は関係なし", () => {
    expect(localTalkUnrelated("目玉焼き、しょうゆとソースどっち派ですか？", ["みなと"], w, true)).toBe(true);
    expect(localTalkUnrelated("休日はテントを張る場所の確保に一苦労しませんか笑", ["みなと"], w, true)).toBe(true);
  });
  it("地名・名前のある場所・お店の世界・体の話は関係あり", () => {
    expect(localTalkUnrelated("みなとの朝市、何を買いますか？", ["みなと"], w, true)).toBe(false);
    expect(localTalkUnrelated("北山神社の参道のお団子、何味が好きですか？", [], w, true)).toBe(false);
    expect(localTalkUnrelated("寝るとき横向き派の人、朝どっちの肩が固まってます？", [], w, true)).toBe(false);
    expect(localTalkUnrelated("寝るとき横向き派の人、朝どっちの肩が固まってます？", [], ["着物"], false)).toBe(true);
  });
  it("体のお店の判定", () => {
    expect(isBodyBusiness("ピラティススタジオ")).toBe(true);
    expect(isBodyBusiness("呉服小売店")).toBe(false);
  });
});

describe("朝の点検の集計（文は返さない）", () => {
  it("印の付くアカウント", () => {
    const posts = [
      { id: 1, content: "何をしても続かない。気づけばソファでテレビ。", angle: "aruaru" },
      { id: 2, content: "目玉焼き、しょうゆ派ですか？", angle: "local_talk" },
      { id: 3, content: "みなと市でピラティスを始めた方の話です。", angle: "customer_voice" },
      { id: 4, content: "前回の投稿に返信をいただきました。", angle: "personality" },
    ];
    const a = auditAccountPosts(posts, studio, "ピラティス");
    expect(a.total).toBe(4);
    expect(a.noIdentityIds).toEqual([1, 2, 4]);
    expect(a.localTalkIds).toEqual([2]);
    expect(a.worryOnlyIds).toEqual([1]);
    expect(a.fabricationIds).toEqual([4]);
    expect(a.flagged).toBe(true);
    expect(JSON.stringify(a)).not.toContain("ソファ");
  });
  it("何のお店か伝わる投稿ばかりなら印なし", () => {
    const posts = [
      { id: 1, content: "ピラティスで背中を伸ばすコツ。息を吐きながら行うと楽です。", angle: "pro_tip" },
      { id: 2, content: "整体のあとは水分をとると楽になります。", angle: "pro_tip" },
      { id: 3, content: "美容鍼について、よくある質問にお答えします。", angle: "qa" },
    ];
    expect(auditAccountPosts(posts, studio, "ピラティス 整体 美容鍼").flagged).toBe(false);
  });
});

describe('人に聞いた答えの作り話（2026-12-15 金光）', async () => {
  const bi = await import('../shared/businessIdentity');
  const os = await import('../shared/oneSpotVariant');
  it('ネタに無い「聞いたら〜と教えてもらいました」は止める', () => {
    expect(bi.fabricatedInteraction('金光町で質問したら、コンビニのオープン前の立看板と教えてもらいました\n地元ならではの会話、嬉しいです。', '金光町 整体', '')).not.toBeNull();
  });
  it('「聞いてください」のような頼みは止めない', () => {
    expect(bi.fabricatedInteraction('気になることがあれば、何でも聞いてくださいね。', '整体', '')).toBeNull();
  });
  it('人から聞いた話は1か所変えの元にしない', () => {
    expect(os.reportsOthersWords('金光町で質問したら、マクドナルドの建設中の立看板と教えてもらいました')).toBe(true);
    expect(os.reportsOthersWords('朝起きたときの腰の重さ、座り方で変わります。')).toBe(false);
  });
});

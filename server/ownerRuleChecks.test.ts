import { describe, it, expect } from "vitest";
import { ownerRuleChecks, ownerRuleViolation } from "../shared/ownerRules";

const IWANE = [
  "「岡山市北区京橋町」という言い方は使わない",
  "化繊の話題は書かない",
  "海外訪問や旅行向けの着物の話は書かない",
  "お店がしていない仕立て・加工・サービスを書かない（書いてよいのは、はじめの設定に書いてあることだけ）",
  "「本物の正絹」「代々」「寄り添う」「130年」は毎回入れない。使うのは1投稿に1つまで、続けて使わない",
];

describe("お客様の決まりを機械で確かめる（2026-12-20 岩根様）", () => {
  const c = ownerRuleChecks(IWANE);
  it("読み取り", () => {
    expect(c.banned).toEqual(["岡山市北区京橋町", "化繊", "海外訪問", "旅行"]);
    expect(c.limitGroups).toEqual([{ words: ["本物の正絹", "代々", "寄り添", "130年"], noConsecutive: true }]);
  });
  it("1投稿に2つは止める（11/21 実例）", () => {
    expect(ownerRuleViolation("岡山で130年、本物の正絹にこだわっております。", c)).not.toBeNull();
  });
  it("寄り添い・寄り添って も当たる", () => {
    expect(ownerRuleViolation("お客様に寄り添い、本物の正絹で。", c)).not.toBeNull();
  });
  it("直前の投稿に入っていれば、続けて使わない", () => {
    expect(ownerRuleViolation("代々受け継がれる一枚を。", c, "本物の正絹にこだわりぬいて")).not.toBeNull();
  });
  it("1つだけ・直前に無ければ通す", () => {
    expect(ownerRuleViolation("代々受け継がれる一枚を。", c, "お茶席にお出かけの時。")).toBeNull();
  });
  it("使わない言葉は止める", () => {
    expect(ownerRuleViolation("化繊のお着物もございます。", c)).not.toBeNull();
    expect(ownerRuleViolation("岡山市北区京橋町の店舗です。", c)).not.toBeNull();
  });

  it("ほかのお客様の決まりで、関係のない言葉を止めない", () => {
    const sora = ownerRuleChecks(["「営業13年」「のべ4000名」「口コミの点数」は院の数字。自分の実績のようには書かない（書くときは「院は」「たきもと鍼灸整骨院は」を主語にする）"]);
    expect(sora).toEqual({ banned: [], limitGroups: [] });
    const sin = ownerRuleChecks(["院長の経歴は「整形外科で5年、整骨院で5年、開業して9年目」。「接骨院に10年」とは書かない"]);
    expect(sin.banned).toEqual([]);
    expect(ownerRuleChecks(["地元の投稿はいらない（整骨院と関係のない話題は書かない）"]).banned).toEqual([]);
    expect(ownerRuleChecks(["資格（30種類以上の資格など）の話は書かない。ラジオ・交流会など今の活動の話にする"]).banned).toEqual(["資格"]);
    expect(ownerRuleChecks(["整理収納・お片付けの話は書かない（このアカウントは交流サロン『MIRACLE Link💫』の発信用）"]).banned).toEqual(["整理収納", "お片付け"]);
    expect(ownerRuleChecks(["スポーツ選手の話題は書かない"]).banned).toEqual(["スポーツ選手"]);
    expect(ownerRuleChecks(["「〜さー」「〜じゃん」のような、くだけすぎた話し言葉は使わない"]).banned).toEqual([]);
  });
});

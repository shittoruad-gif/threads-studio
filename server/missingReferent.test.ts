import { describe, it, expect } from "vitest";
import { missingReferent } from "../shared/missingReferent";

describe("missingReferent（2026-12-21 プレステージ様 #9234）", () => {
  it("肝心の言葉が無い投稿を当てる", () => {
    expect(missingReferent("横浜のほうでよく聞く言葉なんですけど、これってほかでも言いますか？\n\nふとした瞬間に気になっちゃいました笑")).toBe("言葉");
  });
  it("言葉が「」で書いてあれば通す・言葉の話でなければ通す", () => {
    expect(missingReferent("横浜でよく聞く「〜じゃん」って、ほかでも言いますか？")).toBeNull();
    expect(missingReferent("初めてのエステは緊張するもの。気軽にご相談ください😊")).toBeNull();
    expect(missingReferent("お客様の言葉がうれしかったです。ありがとうございます。")).toBeNull();
    expect(missingReferent("ざっくりでいいと返信をいただきました。その言葉にホッとします")).toBeNull();
  });
});

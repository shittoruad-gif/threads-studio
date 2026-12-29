/** 2026-12-29 夜間整備：禁止語の掃除がNGワード欄を壊し、本文から「る」が全部消えていた */
import { describe, expect, it } from "vitest";
import { scrubProjectForAccount } from "../shared/accountBannedWords";
import { parseNgWords, stripNgWords } from "../shared/ngwords";
import { findOffSeasonPhrase } from "../shared/jpQualityGuard";
import { checkHealthClaims } from "../shared/healthClaimGuard";

describe("NGワード欄は掃除しない", () => {
  const raw = "マシンピラティス\n治る\n治せる\n改善\n効果的\n必ず";
  it("acc12：「治せる」が「る」に、「効果的」が「的」にならない", () => {
    const p: any = scrubProjectForAccount(12, { id: "x", ngWords: raw, strength: "国家資格者が担当、完全個室" } as any);
    expect(p.ngWords).toBe(raw);
    expect(p.strength).not.toContain("国家資格"); // 材料の欄は今までどおり外す
    const t = "寄島の牡蠣、家ではやっぱりフライにするのが定番ですか？";
    expect(stripNgWords(t, parseNgWords(p.ngWords))).toBe(t);
  });
  it("acc10：「マシンがサポート」が「がサポート」にならない", () => {
    const ng = "マシンがサポート、マシンで支え、マシンのサポート";
    const p: any = scrubProjectForAccount(10, { id: "x", ngWords: ng } as any);
    expect(p.ngWords).toBe(ng);
    const t = "トレーナーがサポートします。手で支えながら動きます。";
    expect(stripNgWords(t, parseNgWords(p.ngWords))).toBe(t);
  });
  it("ひらがな1字はNGワードとして使わない。漢字1字と2字以上は今までどおり", () => {
    expect(parseNgWords("る、癌、必ず")).toEqual(["癌", "必ず"]);
  });
});

describe("月に合わない季節の言い方", () => {
  it("12月の「秋が深まると」を見つける", () => {
    const t = "秋が深まると、お茶会、お琴や踊りの会に出られるお客様が来店されます😌";
    expect(findOffSeasonPhrase(t, 12)).toBe("秋が深まる");
    expect(findOffSeasonPhrase(t, 10)).toBeNull();
  });
  it("名前・一般の話・合っている季節は止めない", () => {
    for (const t of ["廿日市の宮島の紅葉谷、歩くだけでも癒やされますよね。", "梅雨の時期は体が重くなりがちです。", "矢掛町も冬本番ですね。", "理解が深まりました。"]) {
      expect(findOffSeasonPhrase(t, 12), t).toBeNull();
    }
  });
});

describe("工夫・意識で楽になる言い切り", () => {
  it("止める", () => {
    for (const t of ["妊娠中のお腹の張りや腰の重さは、少しの姿勢の工夫でラクになります😊", "自律神経の乱れからくる不調は、少しの工夫で楽になる。", "浅口市で働く方にも、この意識で肩がラクになりますよ"]) {
      expect(checkHealthClaims(t).ok, t).toBe(false);
    }
  });
  it("和らげた形は止めない", () => {
    expect(checkHealthClaims("倉敷市でも、この意識で呼吸が楽になる方が多いですよ😊").ok).toBe(true);
  });
});

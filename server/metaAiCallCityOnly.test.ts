import { describe, it, expect } from "vitest";
import { callAreaLabel, callAreaCityOnlyByRules, buildMetaAiCallPostOfKind } from "../shared/metaAiAsk";

/**
 * 2026-10-22 ご質問 #60（川邊様・しん整骨院）
 * 「Metaに返答してもらう投稿で、いつも岐阜市梅園町でという質問をしますが、岐阜市でと町名を無くした投稿にできますか？」
 * → お店の情報の地域は変えず、書き方の決まり「呼びかけは町名なしで」で、そのアカウントの呼びかけだけ市区町村までにする。
 */
describe("呼びかけの地域を市区町村までにする決まり", () => {
  it("決まりの文を見分ける（呼びかけの話だと分かるものだけ）", () => {
    expect(callAreaCityOnlyByRules(["呼びかけは町名なしで"])).toBe(true);
    expect(callAreaCityOnlyByRules(["Meta AIの質問は岐阜市まで"])).toBe(true);
    expect(callAreaCityOnlyByRules(["呼びかけの地域は市だけ"])).toBe(true);
    expect(callAreaCityOnlyByRules(["メタへの質問に町名を入れない"])).toBe(true);
    expect(callAreaCityOnlyByRules(["町名は入れない"])).toBe(false);
    expect(callAreaCityOnlyByRules(["最後は必ず「ご相談はLINEから」で締める"])).toBe(false);
    expect(callAreaCityOnlyByRules([])).toBe(false);
    expect(callAreaCityOnlyByRules(null)).toBe(false);
  });

  it("岐阜県岐阜市梅園町：ふだんは「岐阜市梅園町」・決まりがあれば「岐阜市」", () => {
    expect(callAreaLabel("岐阜県岐阜市梅園町")).toBe("岐阜市梅園町");
    expect(callAreaLabel("岐阜県岐阜市梅園町", null, { cityOnly: true })).toBe("岐阜市");
  });

  it("駅名が入る地域も、決まりがあれば市区町村まで", () => {
    expect(callAreaLabel("岡山県倉敷市玉島", "JR新倉敷駅から車で約7分")).toBe("新倉敷・玉島");
    expect(callAreaLabel("岡山県倉敷市玉島", "JR新倉敷駅から車で約7分", { cityOnly: true })).toBe("倉敷市");
  });

  it("呼びかけ文にも効く", () => {
    const src = { storeName: "しん整骨院", businessType: "整体院・整骨院", area: "岐阜県岐阜市梅園町" };
    expect(buildMetaAiCallPostOfKind(src, "local_specialty")).toContain("岐阜市梅園町");
    const t = buildMetaAiCallPostOfKind({ ...src, cityOnly: true }, "local_specialty")!;
    expect(t).toContain("岐阜市の");
    expect(t).not.toContain("梅園町");
  });
});

describe("呼びかけの地域の決まりは、ふつうの投稿の指示に入れない", () => {
  it("buildOwnerRulesNote から外れる・ほかの決まりは残る", async () => {
    const { buildOwnerRulesNote } = await import("../shared/ownerRules");
    const note = buildOwnerRulesNote(["呼びかけは町名なしで", "「完全予約制」と必ず書く"]);
    expect(note).not.toContain("町名");
    expect(note).toContain("完全予約制");
    expect(buildOwnerRulesNote(["呼びかけは町名なしで"])).toBe("");
  });
});

/**
 * 2026-12-16 夜間整備 acc45：書き方の決まりに「地名（福山・芦田町・広島など）は書かない。地元ではなく、全国の方に向けて書く」が
 * あるのに、Meta AI の呼びかけ文が「@meta.ai 福山市芦田町周辺で、冬に出かけるならおすすめの場所は？」で届いていた。
 */
describe("地名を書かない決まりのアカウントは、呼びかけに地域を使わない", async () => {
  const { callNoAreaByRules } = await import("../shared/metaAiAsk");
  const { chooseMetaAiCall, META_AI_CALL_ALL_KINDS } = await import("../shared/metaAiAsk");

  it("決まりの文を見分ける（地名そのものを書かない決まりだけ）", () => {
    expect(callNoAreaByRules(["地名（福山・芦田町・広島など）は書かない。地元ではなく、全国の方に向けて書く"])).toBe(true);
    expect(callNoAreaByRules(["地元ではなく全国の方に向けて書く"])).toBe(true);
    expect(callNoAreaByRules(["地名は入れない"])).toBe(true);
    // 地域を短くするだけ・別の話の決まりでは変えない
    expect(callNoAreaByRules(["呼びかけは町名なしで"])).toBe(false);
    expect(callNoAreaByRules(["「岡山市北区京橋町」という言い方は使わない"])).toBe(false);
    expect(callNoAreaByRules(["駅や町の様子の変わり方など、確かめていない地元のことを言い切らない"])).toBe(false);
    expect(callNoAreaByRules(["地元の投稿はいらない（整骨院と関係のない話題は書かない）"])).toBe(false);
    expect(callNoAreaByRules([])).toBe(false);
    expect(callNoAreaByRules(null)).toBe(false);
  });

  const src = {
    storeName: "つぐみ漢方堂", businessType: "漢方薬店", area: "広島県福山市芦田町",
    target: "更年期世代の女性", mainProblem: "何をやっても痩せられない",
  };

  it("どの種類でも地域が入らない（地元の話題の種類は作らない）", () => {
    for (const k of META_AI_CALL_ALL_KINDS) {
      for (let v = 0; v < 2; v++) {
        const t = buildMetaAiCallPostOfKind({ ...src, noArea: true }, k, new Date("2026-12-16T01:00:00Z"), v);
        if (t) expect(t).not.toMatch(/福山|芦田|広島/);
      }
    }
    expect(buildMetaAiCallPostOfKind({ ...src, noArea: true }, "local_season")).toBeNull();
    // 決まりが無ければ今までどおり地域を使う
    expect(buildMetaAiCallPostOfKind(src, "local_season")).toContain("福山市芦田町");
  });

  it("その日の呼びかけを選んでも、地域入りの文にならない", () => {
    for (let seed = 0; seed < 40; seed++) {
      const c = chooseMetaAiCall({ ...src, noArea: true }, [], seed, new Date("2026-12-16T01:00:00Z"));
      expect(c).not.toBeNull();
      expect(c!.text).not.toMatch(/福山|芦田|広島/);
      if (c!.alt) expect(c!.alt.text).not.toMatch(/福山|芦田|広島/);
    }
  });
});

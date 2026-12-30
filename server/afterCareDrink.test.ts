/** 2026-12-30 夜間整備：登録に無い「施術のあとのお茶」が19日で4本出ていた（acc33 #8730・#9303・#9708・#9920） */
import { describe, expect, it } from "vitest";
import { ruleBasedFabrications } from "../shared/fabricationCheck";

describe("施術のあとの飲み物", () => {
  it("登録に無ければ作り話として止める", () => {
    for (const t of ["施術のあとに温かいお茶を飲む時間。\n\n緊張がふっとほどけます。", "施術のあとに飲む温かいお茶。\n\nほっと一息ついて。"]) {
      expect(ruleBasedFabrications(t, "痩身エステ。創業40年。").length, t).toBe(1);
    }
  });
  it("登録にあるお店・施術と関係のないお茶の話は止めない", () => {
    expect(ruleBasedFabrications("施術のあとに温かいお茶を飲む時間。", "施術後にお茶をお出ししています")).toEqual([]);
    expect(ruleBasedFabrications("寒い季節は温かいお茶を選ぶ方が増えています。みなさんはどんなお茶を飲みますか？", "整体")).toEqual([]);
  });
});

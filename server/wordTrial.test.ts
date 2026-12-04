import { describe, expect, it } from "vitest";
import { checkWordTrialBody, isWordTrialSlot, nextWordingIndex, parseWordTrialKey, summarizeWordTrial, validateWordings, wordTrialFor, wordTrialKey } from "../shared/wordTrial";

const at = (ymd: string) => Date.parse(`${ymd}T12:00:00+09:00`);

describe("言葉の試し", () => {
  it("学習用アカウントの、上乗せのある日の3本目だけ", () => {
    expect(isWordTrialSlot(12, 2, 3, 5, at("2026-12-10"))).toBe(true);
    expect(isWordTrialSlot(12, 3, 3, 5, at("2026-12-10"))).toBe(false);
    expect(isWordTrialSlot(12, 2, 3, 3, at("2026-12-10"))).toBe(false); // 上乗せの無い日
    expect(isWordTrialSlot(25, 2, 3, 5, at("2026-12-10"))).toBe(false); // お客様のアカウント
    expect(isWordTrialSlot(12, 2, 3, 5, at("2026-12-04"))).toBe(false); // 始まる前
  });
  it("玉島（acc10）は回復の期間中（〜12/07）は行わない", () => {
    expect(isWordTrialSlot(10, 2, 3, 5, at("2026-12-06"))).toBe(false);
    expect(isWordTrialSlot(10, 2, 3, 5, at("2026-12-08"))).toBe(true);
  });
  it("鍵は40字以内で、読み戻せる", () => {
    const k = wordTrialKey(123456, 2);
    expect(k.length).toBeLessThanOrEqual(40);
    expect(parseWordTrialKey(k)).toEqual({ themeId: 123456, index: 2 });
    expect(parseWordTrialKey("tree_rank")).toBeNull();
  });
  it("言い方の検査：3つ・長さ・数字・似すぎ", () => {
    expect(validateWordings("猫背", ["姿勢がおじさん", "背中がガチガチ", "靴下がはきにくい"]).ok).toBe(true);
    expect(validateWordings("猫背", ["姿勢がおじさん", "背中がガチガチ"]).ok).toBe(false);
    expect(validateWordings("猫背", ["5歳老けて見える", "背中がガチガチ", "靴下がはきにくい"]).ok).toBe(false);
    expect(validateWordings("猫背", ["ガチガチ", "背中がガチガチ", "靴下がはきにくい"]).ok).toBe(false);
    expect(validateWordings("猫背", ["と", "背中がガチガチ", "靴下がはきにくい"]).ok).toBe(false);
  });
  it("次の言い方は、済んだものを飛ばし、アカウントごとに始まりをずらす", () => {
    expect(nextWordingIndex([], 10)).toBe(0);
    expect(nextWordingIndex([], 12)).toBe(1);
    expect(nextWordingIndex([], 36)).toBe(2);
    expect(nextWordingIndex([1], 12)).toBe(2);
    expect(nextWordingIndex([0, 1, 2], 12)).toBeNull();
  });
  it("本文の点検：言い方がそのまま入っているか・50字・2行まで", () => {
    expect(checkWordTrialBody("鏡を見たら、姿勢がおじさんだった。", "姿勢がおじさん")).toBeNull();
    expect(checkWordTrialBody("鏡を見たら、姿勢がおじさんっぽかった。", "姿勢がおじさんみたい")).not.toBeNull();
    expect(checkWordTrialBody("あ".repeat(51) + "姿勢がおじさん", "姿勢がおじさん")).not.toBeNull();
    expect(checkWordTrialBody("姿勢がおじさん。\nほんとに。\nまいった。", "姿勢がおじさん")).not.toBeNull();
  });
  it("試しの指示に言い方とお題が入る", () => {
    const t = wordTrialFor(7, 1, "猫背", "体がガチガチ");
    expect(t.key).toBe("word_7_1");
    expect(t.mustInclude).toBe("体がガチガチ");
    expect(t.note).toContain("猫背");
  });
  it("集計：3つそろって1.3倍以上の差があれば勝ち", () => {
    const base = { themeId: 1, theme: "猫背", impressions: 1, replies: 0 };
    const s = summarizeWordTrial([
      { ...base, index: 0, wording: "A", ratio: 2.0 },
      { ...base, index: 1, wording: "B", ratio: 1.2 },
      { ...base, index: 2, wording: "C", ratio: 0.8 },
    ]);
    expect(s[0].winner).toBe("A");
    const s2 = summarizeWordTrial([
      { ...base, index: 0, wording: "A", ratio: 1.3 },
      { ...base, index: 1, wording: "B", ratio: 1.2 },
      { ...base, index: 2, wording: "C", ratio: null },
    ]);
    expect(s2[0].winner).toBeNull();
    expect(s2[0].complete).toBe(false);
  });
});

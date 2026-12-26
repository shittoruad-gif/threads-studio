import { describe, it, expect } from "vitest";
import { bestFollowerGainDay, followerGainLines, jstDate } from "../shared/followerGain";

const trend = [
  { capturedOn: "2026-12-01", followers: 100 }, { capturedOn: "2026-12-02", followers: 101 }, { capturedOn: "2026-12-03", followers: 101 },
  { capturedOn: "2026-12-04", followers: 102 }, { capturedOn: "2026-12-05", followers: 110 }, { capturedOn: "2026-12-06", followers: 111 },
  { capturedOn: "2026-12-07", followers: 112 },
];

describe("フォロワーが増えた日と、その日の投稿（2026-12-27）", () => {
  it("3日でいちばん増えた日と、その日の投稿（表示の多い順に2本）を返す", () => {
    const g = bestFollowerGainDay(trend, [
      { date: "2026-12-01", text: "A", impressions: 10 },
      { date: "2026-12-04", text: "B", impressions: 5 }, { date: "2026-12-04", text: "C", impressions: 50 }, { date: "2026-12-04", text: "D", impressions: 1 },
    ]);
    expect(g).toMatchObject({ date: "2026-12-04", gain: 10, days: 3 });
    expect(g!.posts.map((p) => p.text)).toEqual(["C", "B"]);
    expect(followerGainLines(g, "shop")).toContain("@shop：12/4から3日で+10人");
    expect(followerGainLines(g)).not.toContain("@");
  });
  it("投稿の無い日・増えが小さい日・記録が足りないときは出さない", () => {
    expect(bestFollowerGainDay(trend, [{ date: "2026-12-05", text: "X" }])).toBeNull(); // 12/5→12/7 は +2
    expect(bestFollowerGainDay(trend, [])).toBeNull();
    expect(bestFollowerGainDay([{ capturedOn: "2026-12-01", followers: 5 }], [{ date: "2026-12-01", text: "X" }])).toBeNull();
    expect(followerGainLines(null)).toBe("");
  });
  it("3日後の記録が抜けていたら、近い日で代える", () => {
    const g = bestFollowerGainDay([{ capturedOn: "2026-12-01", followers: 10 }, { capturedOn: "2026-12-03", followers: 20 }], [{ date: "2026-12-01", text: "X" }]);
    expect(g).toMatchObject({ gain: 10, days: 2 });
  });
  it("日付は日本時間で数える", () => {
    expect(jstDate("2026-12-03T16:00:00Z")).toBe("2026-12-04");
  });
});

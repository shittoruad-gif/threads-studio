import { describe, it, expect } from "vitest";
import { localTalkPerformanceFactor, pickAngle } from "../shared/postAngles";

const perf = (lt: number, count: number, overall = 100) => ({
  perAngle: { local_talk: { avgImpressions: lt, count } }, overallAvg: overall,
}) as any;

describe("地元の会話の割合を実測で上げ下げする（2026-12-10）", () => {
  it("5本未満・データ無しは1倍", () => {
    expect(localTalkPerformanceFactor(undefined)).toBe(1);
    expect(localTalkPerformanceFactor(perf(300, 4))).toBe(1);
  });
  it("よく見られていれば上げる（上限1.25）・見られていなければ下げる（下限0.6）", () => {
    expect(localTalkPerformanceFactor(perf(300, 10))).toBe(1.25);
    expect(localTalkPerformanceFactor(perf(110, 10))).toBeCloseTo(1.1);
    expect(localTalkPerformanceFactor(perf(20, 10))).toBe(0.6);
  });
  it("見られていないアカウントでは地元の会話の出る割合が下がる", () => {
    const share = (p: any) => {
      let n = 0; let seed = 1;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      for (let i = 0; i < 4000; i++) if (pickAngle({}, rnd, p).id === "local_talk") n++;
      return n / 4000;
    };
    // 12/14 割合を 0.1 に下げたので、差は比で見る（0.6倍 対 1.25倍）
    expect(share(perf(20, 10))).toBeLessThan(share(perf(300, 10)) * 0.7);
  });
});

import { describe, it, expect } from "vitest";
import { declinedAngleIds } from "../shared/declinedPatterns";

describe("見送りが続く切り口は作らない（2026-12-20）", () => {
  it("見送り12・公開10（地元の会話）は止める", () => {
    expect(declinedAngleIds([{ angle: "local_talk", bad: 12, posted: 10 }])).toEqual(["local_talk"]);
  });
  it("見送り2回では止めない", () => {
    expect(declinedAngleIds([{ angle: "local_talk", bad: 2, posted: 0 }])).toEqual([]);
  });
  it("公開の方がずっと多ければ止めない", () => {
    expect(declinedAngleIds([{ angle: "pro_tip", bad: 3, posted: 20 }])).toEqual([]);
  });
  it("切り口の無い行は数えない", () => {
    expect(declinedAngleIds([{ angle: null, bad: 9, posted: 0 }])).toEqual([]);
  });
});

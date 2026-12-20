import { describe, it, expect } from "vitest";
import { registeredScenes, cooledScenes, sceneRepeat, sceneWords, sceneCooldownNote } from "../shared/sceneCooldown";

const IWANE = `園遊会に招待された方
文化勲章の授賞式に参列される方
講演会で登壇された方
海外訪問へ行かれる際
お茶席
発表会
同窓会
結婚式
成人式
入学式
卒業式`;

describe("sceneCooldown（2026-12-21 岩根様 acc25）", () => {
  it("登録された場面から言葉を取り出す", () => {
    const s = registeredScenes(IWANE).map((x) => x.label);
    expect(s).toEqual(["園遊会", "文化勲章", "講演会", "海外訪問", "お茶席", "発表会", "同窓会", "結婚式", "成人式", "入学式", "卒業式"]);
    expect(sceneWords("講演会で登壇された方")).toEqual(["講演会", "講演"]);
  });
  it("直近に出た場面を休ませ、同じ場面の下書きを止める", () => {
    const all = registeredScenes(IWANE);
    const cooled = cooledScenes(all, ["講演会で登壇される時のお着物👘", "園遊会に招待された方のお着物を誂えさせていただいております😌"]);
    expect(cooled.map((x) => x.label)).toEqual(["園遊会", "講演会"]);
    expect(sceneRepeat("講演会の壇上で着るお着物のご相談。", cooled)).toBe("講演会");
    expect(sceneRepeat("紬と小紋の違いをよく聞かれます😌", cooled)).toBeNull();
    expect(sceneCooldownNote(cooled, all)).toContain("文化勲章");
  });
  it("人の呼び名・年代は場面にしない（ほかの業種の登録で何も書けなくならない）", () => {
    expect(registeredScenes("40代の会社員\nお客様の肩こり\nデスクワークで肩が張る方").map((x) => x.label)).toEqual(["デスクワーク"]);
  });
});

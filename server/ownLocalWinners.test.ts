import { describe, it, expect } from "vitest";
import { pickOwnLocalWinners } from "./ownLocalWinners";
import { isLocalQuestionShape } from "../shared/hitPatterns";

describe("自社で伸びた地元への問いかけを手本にする（2026-12-04）", () => {
  const base = Array.from({ length: 10 }, (_, i) => ({ accountId: 10, impressions: 50, text: `ふつうの投稿${i}` }));
  it("普段の2倍以上・問いかけ・宣伝なしだけを、伸びた順に選ぶ", () => {
    const rows = [...base,
      { accountId: 10, impressions: 12629, text: "倉敷で「しわい」って聞くと、どんな意味だと思いますか？" },
      { accountId: 10, impressions: 3000, text: "国家資格者が施術します。ご予約は？" },
      { accountId: 10, impressions: 90, text: "少しだけ伸びた問いかけですか？" },
      { accountId: 10, impressions: 2000, text: "@meta.ai 玉島でおすすめは？" },
    ];
    expect(pickOwnLocalWinners(rows)).toEqual(["倉敷で「しわい」って聞くと、どんな意味だと思いますか？"]);
  });
  it("1つのアカウントに偏らない（各2本まで）", () => {
    const rows = [...base, ...[1, 2, 3].map((n) => ({ accountId: 10, impressions: 1000 * n, text: `玉島の名物${n}、何ですか？` }))];
    expect(pickOwnLocalWinners(rows)).toHaveLength(2);
  });
});

describe("業種に関係ない「地元への問いかけ」の型（2026-12-04）", () => {
  it("方言・地域ならではの事柄を聞く型は使える", () => {
    expect(isLocalQuestionShape("1行目の形：特定の地域の方言を使った問いかけで、読者の反応を促す。")).toBe(true);
    expect(isLocalQuestionShape("1行目の形：地域固有の事柄を提示し、他地域での受け止められ方について疑問を投げかける。")).toBe(true);
  });
  it("悩み・不調・宣伝へつなげる型は使わない", () => {
    expect(isLocalQuestionShape("1行目の形：特定の地域にいる、ある悩みを抱える人に向けて呼びかける形で始まる。問いかけ")).toBe(false);
    expect(isLocalQuestionShape("特定の地域と一般的な体の不調を挙げ、該当者に問いかける。施設名を記載")).toBe(false);
    expect(isLocalQuestionShape("自社のサービス名と、その特徴的なアプローチを提示する。")).toBe(false);
  });
});

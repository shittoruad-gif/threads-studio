/** 2026-12-29 夜間整備：「支払い画面のメールアドレスは会社の別のアドレスでもいいですか？」に、自動応答が「大丈夫です」と答えていた */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("お支払い画面のメールアドレスの知識", () => {
  const src = readFileSync(new URL("../shared/productKnowledge.ts", import.meta.url), "utf8");
  it("別のメールアドレスは使えないと書いてある", () => {
    expect(src).toContain("別のメールアドレスは使えません");
  });
  it("確認の画面のボタンの名前が、実際の画面と同じ", () => {
    const ui = readFileSync(new URL("../client/src/components/CheckoutEmailConfirmDialog.tsx", import.meta.url), "utf8");
    for (const t of ["お支払い画面のメールアドレスをご確認ください", "確認しました。支払いへ進む"]) {
      expect(ui).toContain(t);
      expect(src).toContain(t);
    }
  });
});

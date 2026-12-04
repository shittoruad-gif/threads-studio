import { describe, it, expect } from "vitest";
import { maskEmail, connectLinkUrl, connectMailHtml, CONNECT_MAIL_BUTTON } from "./connectMail";

describe("Threads連携のリンクをメールで送る", () => {
  it("メールアドレスは伏せて見せる", () => {
    expect(maskEmail("abcdef@example.com")).toBe("ab***@example.com");
    expect(maskEmail("broken")).toBe("登録のメールアドレス");
  });

  it("リンクは連携の画面（追加のボタンが上に出る形）", () => {
    expect(connectLinkUrl("https://threads-studio.com/")).toBe("https://threads-studio.com/threads-connect?add=1");
  });

  it("本文にリンクと手順の画像が入り、HTMLとして壊れない", () => {
    const h = connectMailHtml("https://x.test/threads-connect?add=1&a=<b>", ["https://img.test/1.png"]);
    expect(h).toContain("https://x.test/threads-connect?add=1&amp;a=&lt;b&gt;");
    expect(h).toContain('src="https://img.test/1.png"');
    expect(h).toContain("パソコンで開き");
  });

  it("LINEのボタンの文字はクイックリプライの上限（20字）に収まる", () => {
    expect(CONNECT_MAIL_BUTTON.label.length).toBeLessThanOrEqual(20);
  });
});

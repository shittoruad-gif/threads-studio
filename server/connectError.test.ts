import { describe, it, expect } from "vitest";
import { explainConnectError, connectErrorOwnerNote } from "../shared/connectError";

describe("Threads連携の失敗をお客様の言葉で返す", () => {
  it("使い済み・期限切れの受け付けは「押し直し」で、運営には知らせない", () => {
    for (const raw of [
      'Failed to exchange code for token: {"error":{"message":"This authorization code has been used.","type":"OAuthException","code":100}}',
      'Failed to exchange code for token: {"error":{"message":"This authorization code has expired."}}',
    ]) {
      const v = explainConnectError(raw);
      expect(v.kind).toBe("expired");
      expect(v.notifyOwner).toBe(false);
      expect(v.action).toContain("Threadsと連携する");
    }
  });

  it("redirect_uri の食い違いは、お客様では直せないので運営へ知らせる", () => {
    const v = explainConnectError('{"error":{"message":"Error validating verification code. Please make sure your redirect_uri is identical to the one you used in the OAuth dialog request"}}');
    expect(v.kind).toBe("our_side");
    expect(v.notifyOwner).toBe(true);
  });

  it("Threadsの画面でキャンセルした（?error=access_denied）", () => {
    expect(explainConnectError("access_denied").kind).toBe("denied");
  });

  it("連携数の上限（サーバーが日本語で返す文）", () => {
    expect(explainConnectError("Threadsアカウント連携数の上限（1件）に達しています。").kind).toBe("limit");
  });

  it("通信の失敗は時間をおいての押し直し", () => {
    expect(explainConnectError("TypeError: fetch failed").kind).toBe("network");
  });

  it("分からないものは、スクリーンショットのお願いと運営への知らせ", () => {
    const v = explainConnectError("something odd");
    expect(v.kind).toBe("unknown");
    expect(v.notifyOwner).toBe(true);
    expect(v.action).toContain("スクリーンショット");
  });

  it("お客様に見せる文に英語の生のエラーを出さない", () => {
    const v = explainConnectError('Failed to exchange code for token: {"error":{"message":"x"}}');
    expect(v.title + v.action).not.toMatch(/Failed|error|OAuth/i);
  });

  it("運営への知らせは長い生のエラーを切る", () => {
    const note = connectErrorOwnerNote({ userId: 1, storeName: "テスト店", kind: "unknown", raw: "x".repeat(1000), device: "pc" });
    expect(note.content.length).toBeLessThan(500);
  });
});

import { describe, it, expect } from "vitest";
import { isPhoneLike } from "../shared/mobileOAuth";

describe("isPhoneLike（スマホで連携を押したときの案内）", () => {
  it("iPhone・Android・iPad はスマホ扱い", () => {
    expect(isPhoneLike("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148")).toBe(true);
    expect(isPhoneLike("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/128 Mobile Safari/537.36")).toBe(true);
    expect(isPhoneLike("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Line/14.0.0")).toBe(true);
    // iPadOS の Safari は Mac の表記＋タッチ
    expect(isPhoneLike("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", 5)).toBe(true);
  });
  it("パソコンはそのまま飛ぶ", () => {
    expect(isPhoneLike("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128 Safari/537.36", 0)).toBe(false);
    expect(isPhoneLike("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128 Safari/537.36")).toBe(false);
    expect(isPhoneLike("")).toBe(false);
  });
});

describe("連携の出発点を自分のサイト経由にする（2026-12-27）", () => {
  it("Threadsの許可画面だけを通す", async () => {
    const { isThreadsAuthorizeUrl, threadsOAuthHop } = await import("../shared/mobileOAuth");
    const ok = "https://www.threads.com/oauth/authorize?client_id=1&redirect_uri=https%3A%2F%2Fthreads-studio.com%2Fx&scope=a%2Cb&response_type=code";
    expect(isThreadsAuthorizeUrl(ok)).toBe(true);
    expect(threadsOAuthHop(ok)).toBe(`/api/threads/oauth/go?u=${encodeURIComponent(ok)}`);
    for (const bad of ["", "https://evil.example/oauth/authorize", "https://www.threads.com.evil.example/oauth/authorize", "http://www.threads.com/oauth/authorize", "https://www.threads.com/login", "https://user@www.threads.com/oauth/authorize", "javascript:alert(1)", "//www.threads.com/oauth/authorize"]) {
      expect(isThreadsAuthorizeUrl(bad)).toBe(false);
      expect(threadsOAuthHop(bad)).toBe(bad);
    }
  });
});

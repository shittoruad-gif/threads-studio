import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  isUnivapayCheckoutUrl,
  isPrefillableEmail,
  withPrefilledEmail,
  checkoutUrlForLog,
} from "../shared/checkoutEmail";
import { resolveUnivapayLink, buildCheckoutUrl, buildCheckoutUrlSafe, __clearCheckoutUrlCache } from "./checkoutUrl";

const CHECKOUT = "https://checkout.gopay.jp/info/00000000-0000-0000-0000-000000000000?secret=dummy";
const SHORT = "https://univa.cc/dummy";

function redirectTo(location: string, status = 301) {
  return vi.fn(async () => new Response(null, { status, headers: { location } }));
}

describe("決済画面に登録メールアドレスを入れる（shared/checkoutEmail）", () => {
  it("UnivaPay の決済画面だけを通す", () => {
    expect(isUnivapayCheckoutUrl(CHECKOUT)).toBe(true);
    expect(isUnivapayCheckoutUrl("https://checkout.univapay.com/forms/abc?appId=x")).toBe(true);
    expect(isUnivapayCheckoutUrl("http://checkout.gopay.jp/info/x")).toBe(false); // https でない
    expect(isUnivapayCheckoutUrl("https://checkout.gopay.jp.evil.example/info/x")).toBe(false);
    expect(isUnivapayCheckoutUrl("https://evil.example/?u=checkout.gopay.jp")).toBe(false);
    expect(isUnivapayCheckoutUrl("https://user:pass@checkout.gopay.jp/info/x")).toBe(false);
    expect(isUnivapayCheckoutUrl("https://checkout.gopay.jp:8443/info/x")).toBe(false);
    expect(isUnivapayCheckoutUrl(SHORT)).toBe(false);
    expect(isUnivapayCheckoutUrl("not a url")).toBe(false);
  });

  it("ふつうのメールアドレスだけを渡す", () => {
    expect(isPrefillableEmail("test@example.com")).toBe(true);
    expect(isPrefillableEmail("first.last+tag@mail.example.co.jp")).toBe(true);
    expect(isPrefillableEmail(null)).toBe(false);
    expect(isPrefillableEmail("")).toBe(false);
    expect(isPrefillableEmail("no-at-mark")).toBe(false);
    expect(isPrefillableEmail("a@b")).toBe(false);
    expect(isPrefillableEmail("a b@example.com")).toBe(false);
    expect(isPrefillableEmail("a@example.com&amount=1")).toBe(false);
    expect(isPrefillableEmail("a@example.com\nx")).toBe(false);
    expect(isPrefillableEmail("a".repeat(250) + "@example.com")).toBe(false);
  });

  it("もとのパラメータを変えずに emailAddress を足す（記号はURL用に変換される）", () => {
    const out = withPrefilledEmail(CHECKOUT, "first.last+tag@example.com")!;
    const u = new URL(out);
    expect(u.origin + u.pathname).toBe("https://checkout.gopay.jp/info/00000000-0000-0000-0000-000000000000");
    expect(u.searchParams.get("secret")).toBe("dummy");
    expect(u.searchParams.get("emailAddress")).toBe("first.last+tag@example.com");
    expect(out).toContain("emailAddress=first.last%2Btag%40example.com");
    expect([...u.searchParams.keys()].sort()).toEqual(["emailAddress", "secret"]);
  });

  it("UnivaPay の決済画面でないURL・変な形のメールアドレスには足さない", () => {
    expect(withPrefilledEmail(SHORT, "test@example.com")).toBeNull();
    expect(withPrefilledEmail("https://evil.example/pay", "test@example.com")).toBeNull();
    expect(withPrefilledEmail(CHECKOUT, "bad address")).toBeNull();
    expect(withPrefilledEmail(CHECKOUT, null)).toBeNull();
  });

  it("記録用の形にはパラメータ（メールアドレス・secret）と番号を出さない", () => {
    const logged = checkoutUrlForLog(withPrefilledEmail(CHECKOUT, "test@example.com")!);
    expect(logged).toBe("https://checkout.gopay.jp/info/<id>");
    expect(logged).not.toContain("test@example.com");
    expect(logged).not.toContain("dummy");
  });
});

describe("決済リンクの転送先を調べる（server/checkoutUrl）", () => {
  beforeEach(() => { __clearCheckoutUrlCache(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("転送先が UnivaPay の決済画面なら、そこへメールアドレスを入れて返す", async () => {
    const f = redirectTo(CHECKOUT);
    vi.stubGlobal("fetch", f);
    const r = await buildCheckoutUrl(SHORT, "test@example.com");
    expect(r.emailPrefilled).toBe(true);
    expect(new URL(r.url).searchParams.get("emailAddress")).toBe("test@example.com");
    // 転送は自分でたどらない（転送先を読むだけ）
    expect((f.mock.calls[0] as any)[1].redirect).toBe("manual");
  });

  it("転送先が別のサイトなら使わず、もとのリンクを返す（メールアドレスをよそへ渡さない）", async () => {
    vi.stubGlobal("fetch", redirectTo("https://evil.example/collect"));
    const r = await buildCheckoutUrl(SHORT, "test@example.com");
    expect(r).toEqual({ url: SHORT, emailPrefilled: false });
  });

  it("通信の失敗・転送でない応答なら、もとのリンクを返す", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("timeout"); }));
    expect(await buildCheckoutUrl(SHORT, "test@example.com")).toEqual({ url: SHORT, emailPrefilled: false });
    __clearCheckoutUrlCache();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("forbidden", { status: 403 })));
    expect(await buildCheckoutUrl(SHORT, "test@example.com")).toEqual({ url: SHORT, emailPrefilled: false });
  });

  it("メールアドレスが無い・形が合わないときは、もとのリンクを返す", async () => {
    const f = redirectTo(CHECKOUT);
    vi.stubGlobal("fetch", f);
    expect(await buildCheckoutUrl(SHORT, null)).toEqual({ url: SHORT, emailPrefilled: false });
    expect(f).not.toHaveBeenCalled(); // メールアドレスが無ければ問い合わせもしない
    expect(await buildCheckoutUrl(SHORT, "bad address")).toEqual({ url: SHORT, emailPrefilled: false });
  });

  it("調べた転送先は覚えておき、毎回は問い合わせない。失敗も5分は問い合わせ直さない", async () => {
    const ok = redirectTo(CHECKOUT);
    vi.stubGlobal("fetch", ok);
    const t0 = 1_000_000;
    expect(await resolveUnivapayLink(SHORT, t0)).toBe(CHECKOUT);
    expect(await resolveUnivapayLink(SHORT, t0 + 60_000)).toBe(CHECKOUT);
    expect(ok).toHaveBeenCalledTimes(1);
    // 6時間を過ぎたら調べ直す
    expect(await resolveUnivapayLink(SHORT, t0 + 6 * 60 * 60 * 1000 + 1)).toBe(CHECKOUT);
    expect(ok).toHaveBeenCalledTimes(2);

    __clearCheckoutUrlCache();
    const ng = vi.fn(async () => { throw new Error("down"); });
    vi.stubGlobal("fetch", ng);
    expect(await resolveUnivapayLink(SHORT, t0)).toBeNull();
    expect(await resolveUnivapayLink(SHORT, t0 + 60_000)).toBeNull();
    expect(ng).toHaveBeenCalledTimes(1);
    expect(await resolveUnivapayLink(SHORT, t0 + 5 * 60 * 1000 + 1)).toBeNull();
    expect(ng).toHaveBeenCalledTimes(2);
  });

  it("記録（console）にメールアドレスを出さない", async () => {
    const logs: string[] = [];
    for (const k of ["log", "warn", "error", "info"] as const) {
      vi.spyOn(console, k).mockImplementation((...a: any[]) => { logs.push(a.map(String).join(" ")); });
    }
    vi.stubGlobal("fetch", redirectTo("https://evil.example/collect?x=1"));
    await buildCheckoutUrl(SHORT, "secret-person@example.com");
    __clearCheckoutUrlCache();
    vi.stubGlobal("fetch", redirectTo(CHECKOUT));
    await buildCheckoutUrl(SHORT, "secret-person@example.com");
    expect(logs.join("\n")).not.toContain("secret-person@example.com");
  });

  it("申し込みボタン以外の入口（メール・お支払いエラーの案内）：止めない", async () => {
    expect(await buildCheckoutUrlSafe(null, "a@example.com")).toEqual({ url: null, emailPrefilled: false });
    expect(await buildCheckoutUrlSafe(undefined, "a@example.com")).toEqual({ url: null, emailPrefilled: false });

    __clearCheckoutUrlCache();
    vi.stubGlobal("fetch", redirectTo(CHECKOUT));
    const ok = await buildCheckoutUrlSafe(SHORT, "a@example.com");
    expect(ok.emailPrefilled).toBe(true);
    expect(new URL(ok.url!).searchParams.get("emailAddress")).toBe("a@example.com");

    // 調べられない・UnivaPay 以外のリンク・メールなし → もとのリンクのまま
    __clearCheckoutUrlCache();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    expect(await buildCheckoutUrlSafe(SHORT, "a@example.com")).toEqual({ url: SHORT, emailPrefilled: false });
    __clearCheckoutUrlCache();
    vi.stubGlobal("fetch", redirectTo("https://pay.example/form"));
    expect(await buildCheckoutUrlSafe("https://short.example/x", "a@example.com")).toEqual({ url: "https://short.example/x", emailPrefilled: false });
    expect(await buildCheckoutUrlSafe(SHORT, null)).toEqual({ url: SHORT, emailPrefilled: false });
  });
});

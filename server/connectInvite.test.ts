import { describe, it, expect } from "vitest";
import { makeInviteToken, verifyInviteToken, inviteTokenFromState, inviteUrl } from "../shared/connectInvite";

const SECRET = "test-secret-0123456789abcdef";

describe("押すだけ連携のリンク（2026-12-27）", () => {
  it("作ったリンクは、その会員のものとして確かめられる", () => {
    const t = makeInviteToken(1234, SECRET, { hours: 1 });
    const v = verifyInviteToken(t, SECRET);
    expect(v.ok && v.userId).toBe(1234);
    expect(inviteUrl("https://threads-studio.com/", t)).toBe(`https://threads-studio.com/c/${t}`);
    expect(t).not.toMatch(/@/);
  });
  it("期限が過ぎたら使えない", () => {
    const now = Date.now();
    const t = makeInviteToken(5, SECRET, { hours: 1, now });
    expect(verifyInviteToken(t, SECRET, now + 3599_000).ok).toBe(true);
    expect(verifyInviteToken(t, SECRET, now + 3601_000)).toEqual({ ok: false, reason: "expired" });
  });
  it("書き換えたリンク・別の鍵・形のおかしいものは使えない", () => {
    const t = makeInviteToken(5, SECRET);
    const [u, e, n, s] = t.split(".");
    expect(verifyInviteToken(`${(6).toString(36)}.${e}.${n}.${s}`, SECRET).ok).toBe(false); // 別の会員に書き換え
    expect(verifyInviteToken(`${u}.zzzzzzz.${n}.${s}`, SECRET).ok).toBe(false);             // 期限を延ばす
    expect(verifyInviteToken(t, "another-secret-0123456789").ok).toBe(false);
    for (const bad of ["", "a.b.c", "../../etc", "x".repeat(300), null, undefined]) expect(verifyInviteToken(bad as any, SECRET).ok).toBe(false);
    expect(verifyInviteToken(t, "").ok).toBe(false);
  });
  it("鍵が無い・番号がおかしいときは作らない。期間は上限でそろえる", () => {
    expect(() => makeInviteToken(5, "")).toThrow();
    expect(() => makeInviteToken(0, SECRET)).toThrow();
    const now = Date.now();
    const v = verifyInviteToken(makeInviteToken(5, SECRET, { hours: 99999, now }), SECRET, now);
    expect(v.ok && v.exp).toBeLessThanOrEqual(Math.floor(now / 1000) + 14 * 24 * 3600);
  });
  it("Threads から戻ってきた印を読む（ふつうの連携は対象外）", () => {
    expect(inviteTokenFromState("inv.abc.def#_")).toBe("abc.def");
    expect(inviteTokenFromState(undefined)).toBeNull();
    expect(inviteTokenFromState("other")).toBeNull();
  });
});

import express from "express";
import { vi } from "vitest";
vi.mock("./_core/env", () => ({ ENV: { cookieSecret: "test-secret-0123456789abcdef", threadsRedirectBaseUrl: "https://threads-studio.com", threadsAppId: "111", threadsAppSecret: "x" } }));
vi.mock("./db", () => ({ getUserById: async (id: number) => (id === 77 ? { id: 77 } : null), getUserThreadsAppCreds: async () => null }));

describe("押すだけ連携の受け口", () => {
  const calls: any[] = [];
  let base = "";
  let server: any;
  const start = async (result: any) => {
    const { registerConnectInvite } = await import("./connectInvite");
    const app = express();
    registerConnectInvite(app, async (ctx, input) => { calls.push({ userId: ctx.user.id, code: input.code }); if (result instanceof Error) throw result; return result; });
    app.get("/threads-connect", (_req, res) => res.send("SPA"));
    await new Promise<void>((r) => { server = app.listen(0, () => r()); });
    base = `http://127.0.0.1:${server.address().port}`;
  };
  const get = (path: string) => fetch(base + path, { redirect: "manual" });

  it("リンクを開くと Threads の許可画面へ送り、戻ってきたらその会員として連携する", async () => {
    await start({ success: true, profile: { username: "shop_a" } });
    const t = makeInviteToken(77, SECRET);
    const r1 = await get(`/c/${t}`);
    expect(r1.status).toBe(302);
    const loc = new URL(r1.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe("https://www.threads.com/oauth/authorize");
    expect(loc.searchParams.get("redirect_uri")).toBe("https://threads-studio.com/threads-connect");
    expect(loc.searchParams.get("state")).toBe(`inv.${t}`);

    const r2 = await get(`/threads-connect?code=abc%23_&state=${encodeURIComponent(`inv.${t}`)}`);
    const html = await r2.text();
    expect(html).toContain("連携できました");
    expect(html).toContain("@shop_a");
    expect(calls).toEqual([{ userId: 77, code: "abc" }]);
    // 同じ code の読み直しでは、もう一度連携しない
    expect(await (await get(`/threads-connect?code=abc&state=${encodeURIComponent(`inv.${t}`)}`)).text()).toContain("処理は済んでいます");
    expect(calls.length).toBe(1);
    // ふつうの連携（state なし）は画面へ通す
    expect(await (await get(`/threads-connect?code=zzz`)).text()).toBe("SPA");
    expect(calls.length).toBe(1);
    // 書き換えたリンク・期限切れ・いない会員・許可しなかったとき
    expect((await get(`/c/${t.slice(0, -2)}xx`)).status).toBe(404);
    expect((await get(`/c/${makeInviteToken(77, SECRET, { hours: 1, now: Date.now() - 2 * 3600_000 })}`)).status).toBe(410);
    expect((await get(`/c/${makeInviteToken(78, SECRET)}`)).status).toBe(404);
    expect((await get(`/threads-connect?code=q&state=inv.bad`)).status).toBe(400);
    expect(await (await get(`/threads-connect?error=access_denied&state=${encodeURIComponent(`inv.${t}`)}`)).text()).toContain("連携は行われませんでした");
    expect(calls.length).toBe(1);
    server.close();
  });

  it("連携に失敗したら、その旨の画面を出す（画面に生のエラーや印を出さない）", async () => {
    await start(new Error("Invalid client secret <script>"));
    const t = makeInviteToken(77, SECRET);
    const html = await (await get(`/threads-connect?code=fail1&state=${encodeURIComponent(`inv.${t}`)}`)).text();
    expect(html).toContain("連携できませんでした");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain(t);
    server.close();
  });
});

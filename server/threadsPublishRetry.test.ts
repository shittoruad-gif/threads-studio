import { describe, it, expect, vi, afterEach } from "vitest";
import { createAndPublishPost, isTransientPublishError, PUBLISH_RETRY_BASE_MS } from "./threadsPost";

// 2026-12-14 朝に6アカウントで実際に返ってきた文面（fbtrace_id は伏せた）
const ERR_1 = 'Failed to publish media container: {"error":{"message":"An unknown error has occurred.","type":"OAuthException","code":1,"fbtrace_id":"x"}}';
const ERR_TOKEN = 'Failed to publish media container: {"error":{"message":"Invalid OAuth 2.0 Access Token","code":190,"type":"OAuthException"}}';
const res = (ok: boolean, body: string, status = ok ? 200 : 500) => ({ ok, status, text: async () => body, json: async () => JSON.parse(body) });
const P = { accessToken: "t", threadsUserId: "u", text: "x" } as any;

/** URL ごとに返事を変える fetch。publish の返事だけ順番に変える */
function stubFetch(publishReplies: Array<ReturnType<typeof res>>, containerStatus = "FINISHED") {
  let p = 0;
  const f = vi.fn(async (url: string) => {
    if (url.endsWith("/threads")) return res(true, '{"id":"c1"}');
    if (url.endsWith("/threads_publish")) return publishReplies[Math.min(p++, publishReplies.length - 1)];
    return res(true, JSON.stringify({ status: containerStatus }));
  });
  vi.stubGlobal("fetch", f);
  return { f, publishCalls: () => p };
}

describe("公開の段階の一時的なエラーはやり直す（2026-12-14 朝 6本失敗）", () => {
  const saved = PUBLISH_RETRY_BASE_MS.value;
  afterEach(() => { PUBLISH_RETRY_BASE_MS.value = saved; vi.unstubAllGlobals(); });

  it("見分け：unknown error（code 1）はやり直す／トークン切れはやり直さない", () => {
    expect(isTransientPublishError(ERR_1)).toBe(true);
    expect(isTransientPublishError(ERR_TOKEN)).toBe(false);
    expect(isTransientPublishError('{"error":{"message":"Invalid parameter","code":100}}')).toBe(false);
    expect(isTransientPublishError('{"error":{"message":"x","code":10}}')).toBe(false);
  });

  it("1回目が unknown error でも、2回目で公開できれば成功", async () => {
    PUBLISH_RETRY_BASE_MS.value = 0;
    const s = stubFetch([res(false, ERR_1.replace(/^.*?: /, "")), res(true, '{"id":"m1"}')]);
    await expect(createAndPublishPost(P)).resolves.toEqual({ id: "m1" });
    expect(s.publishCalls()).toBe(2);
  }, 20000);

  it("エラーが返っても Threads 上で公開済みなら、公開し直さない（二重投稿を防ぐ）", async () => {
    PUBLISH_RETRY_BASE_MS.value = 0;
    const s = stubFetch([res(false, ERR_1.replace(/^.*?: /, "")), res(true, '{"id":"m1"}')], "PUBLISHED");
    await expect(createAndPublishPost(P)).rejects.toThrow(/公開済み/);
    expect(s.publishCalls()).toBe(1);
  }, 20000);

  it("トークン切れは1回で失敗", async () => {
    PUBLISH_RETRY_BASE_MS.value = 0;
    const s = stubFetch([res(false, ERR_TOKEN.replace(/^.*?: /, ""), 400)]);
    await expect(createAndPublishPost(P)).rejects.toThrow(/Invalid OAuth/);
    expect(s.publishCalls()).toBe(1);
  }, 20000);
});

/**
 * 「押すだけ連携」のリンクの受け口（shared/connectInvite.ts・2026-12-27）。
 *   GET /c/<token>                         … 確かめて、Threads の許可画面へ送る
 *   GET /threads-connect?code=…&state=inv.… … Threads から戻ってきたら、その方のアカウントとして連携して結果の画面を出す
 * ふつうの連携（ログインして画面から）は今までどおり画面側で処理する。ここは state が inv. で始まるときだけ動く。
 */
import type { Express, Request, Response, NextFunction } from "express";
import { ENV } from "./_core/env";
import * as db from "./db";
import { verifyInviteToken, inviteTokenFromState, INVITE_STATE_PREFIX, INVITE_PATH } from "../shared/connectInvite";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

function page(title: string, lines: string[], ok: boolean): string {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}｜Threads Studio</title>
<style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;background:#f6f7f9;color:#1f2933}main{max-width:480px;margin:0 auto;padding:40px 20px}section{background:#fff;border-radius:14px;padding:28px 22px;box-shadow:0 1px 3px rgba(0,0,0,.08)}h1{font-size:20px;margin:0 0 14px;color:${ok ? "#047857" : "#b45309"}}p{font-size:15px;line-height:1.8;margin:0 0 10px;word-break:break-word}small{color:#6b7280}</style></head>
<body><main><section><h1>${esc(title)}</h1>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}<p><small>この画面は閉じて大丈夫です。</small></p></section></main></body></html>`;
}

const redirectBase = (req: Request) => ENV.threadsRedirectBaseUrl || `${req.headers["x-forwarded-proto"] || req.protocol}://${req.headers["x-forwarded-host"] || req.get("host")}`;

/** 同じ code を2回処理しない（戻るボタン・読み直し）。件数に上限 */
const seenCodes = new Map<string, number>();
function firstTime(code: string): boolean {
  const now = Date.now();
  seenCodes.forEach((t, k) => { if (now - t > 15 * 60_000) seenCodes.delete(k); });
  if (seenCodes.has(code)) return false;
  if (seenCodes.size > 2000) seenCodes.clear();
  seenCodes.set(code, now);
  return true;
}

export function registerConnectInvite(app: Express, handleThreadsCallback: (ctx: any, input: { code: string }) => Promise<any>): void {
  app.get(`${INVITE_PATH}:token`, async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    const v = verifyInviteToken(req.params.token, ENV.cookieSecret);
    if (!v.ok) {
      return res.status(v.reason === "expired" ? 410 : 404).send(page(
        v.reason === "expired" ? "リンクの期限が切れています" : "このリンクは使えません",
        ["お手数ですが、公式LINEのメニュー「アカウント連携」から、新しいリンクを受け取ってください。"], false));
    }
    try {
      const user = await db.getUserById(v.userId);
      if (!user) return res.status(404).send(page("このリンクは使えません", ["公式LINEからお問い合わせください。"], false));
      const { getThreadsAuthUrl } = await import("./threadsAuth");
      const byoa = await db.getUserThreadsAppCreds(v.userId);
      const url = new URL(getThreadsAuthUrl({ redirectUri: `${redirectBase(req)}/threads-connect` }, { userId: v.userId }, byoa));
      url.searchParams.set("state", `${INVITE_STATE_PREFIX}${req.params.token}`);
      console.log(`[ConnectInvite] 許可画面へ user=${v.userId}`);
      return res.redirect(302, url.toString());
    } catch (e) {
      console.error("[ConnectInvite] 開始に失敗:", (e as Error)?.message);
      return res.status(500).send(page("うまく進めませんでした", ["少し時間をおいて、もう一度リンクを開いてください。"], false));
    }
  });

  app.get("/threads-connect", async (req: Request, res: Response, next: NextFunction) => {
    const token = inviteTokenFromState(req.query.state);
    if (!token) return next();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    const v = verifyInviteToken(token, ENV.cookieSecret);
    if (!v.ok) return res.status(400).send(page("リンクの期限が切れています", ["公式LINEのメニュー「アカウント連携」から、新しいリンクを受け取ってください。"], false));
    if (req.query.error) {
      return res.status(200).send(page("連携は行われませんでした", ["Threadsの画面で「許可」が押されなかったため、連携していません。", "連携するときは、もう一度リンクを開いて「許可」を押してください。"], false));
    }
    const code = String(req.query.code ?? "").replace(/#_$/, "");
    if (!code) return res.status(400).send(page("うまく進めませんでした", ["もう一度リンクを開いてください。"], false));
    if (!firstTime(code)) return res.status(200).send(page("処理は済んでいます", ["連携の結果は、公式LINEのメニュー「アカウント連携」で確かめられます。"], true));
    try {
      const r = await handleThreadsCallback({ user: { id: v.userId }, req }, { code });
      const name = r?.profile?.username ?? r?.account?.threadsUsername ?? r?.username ?? null;
      if (r?.needsConfirm) {
        return res.status(200).send(page("確認が必要です", ["いまつながっているアカウントと同じアカウントでした。別のアカウントを追加するときは、Threadsでそのアカウントに切り替えてから、もう一度リンクを開いてください。"], false));
      }
      console.log(`[ConnectInvite] 連携しました user=${v.userId}`);
      return res.status(200).send(page("連携できました", [name ? `@${name} を Threads Studio に連携しました。` : "Threads のアカウントを Threads Studio に連携しました。", "公式LINEのトークに戻って、続きを進めてください。"], true));
    } catch (e) {
      const raw = String((e as any)?.message ?? e ?? "");
      console.warn(`[ConnectInvite] 連携に失敗 user=${v.userId} ${raw.slice(0, 200)}`);
      let lines = ["もう一度リンクを開いてお試しください。続くときは、この画面の写真を公式LINEに送ってください。"];
      try {
        const { explainConnectError } = await import("../shared/connectError");
        const x: any = explainConnectError(raw);
        if (x?.title) lines = [String(x.title), ...lines];
      } catch { /* 案内はそのまま */ }
      return res.status(200).send(page("連携できませんでした", lines, false));
    }
  });
}

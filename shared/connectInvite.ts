/**
 * 「押すだけ連携」のリンク（2026-12-27 三上様「他社のアプリのように簡単に連携できないか」）。
 *   これまでの連携は、Threads Studio にメールアドレスとパスワードでログイン → ボタン → Threadsで許可、の順で、
 *   スマホではログインでつまずく方が多かった。ご本人あてのリンクを開くと、そのまま Threads の許可画面に進み、
 *   許可するだけでその方のアカウントとして連携される（Threads Studio へのログインは要らない）。
 *
 * リンクの中身は「誰の連携か・いつまで有効か」に署名を付けたもの。名前・メールアドレスは入れない。
 *   - 署名が合わない・期限切れのリンクは使えない
 *   - 行き先は Threads の許可画面だけ。連携できる数の上限・契約の確認は、ふつうの連携と同じ処理を通る
 *   - リンクを持っている人は、その方のアカウントとして Threads をつなげられる。ご本人のLINE・メールにだけ送る
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const INVITE_STATE_PREFIX = "inv.";
export const INVITE_PATH = "/c/";
/** 既定の有効期間（時間）と、発行できる上限 */
export const INVITE_DEFAULT_HOURS = 72;
export const INVITE_MAX_HOURS = 24 * 14;

const b64u = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sign = (body: string, secret: string) => b64u(createHmac("sha256", secret).update(`connect-invite:${body}`).digest());

export function makeInviteToken(userId: number, secret: string, opts: { hours?: number; now?: number } = {}): string {
  if (!secret || secret.length < 16) throw new Error("署名の鍵がありません");
  if (!Number.isInteger(userId) || userId <= 0) throw new Error("会員の番号が正しくありません");
  const hours = Math.min(INVITE_MAX_HOURS, Math.max(1, Math.floor(opts.hours ?? INVITE_DEFAULT_HOURS)));
  const exp = Math.floor((opts.now ?? Date.now()) / 1000) + hours * 3600;
  const body = `${userId.toString(36)}.${exp.toString(36)}.${b64u(randomBytes(6))}`;
  return `${body}.${sign(body, secret)}`;
}

/** 正しければ会員の番号、だめなら理由 */
export function verifyInviteToken(token: string | null | undefined, secret: string, now: number = Date.now()): { ok: true; userId: number; exp: number } | { ok: false; reason: "bad" | "expired" } {
  const t = String(token ?? "");
  if (!secret || t.length > 200 || !/^[0-9a-z]+\.[0-9a-z]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(t)) return { ok: false, reason: "bad" };
  const i = t.lastIndexOf(".");
  const body = t.slice(0, i), sig = t.slice(i + 1);
  const want = sign(body, secret);
  const a = Buffer.from(sig), b = Buffer.from(want);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "bad" };
  const [u, e] = body.split(".");
  const userId = parseInt(u!, 36), exp = parseInt(e!, 36);
  if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(exp)) return { ok: false, reason: "bad" };
  if (exp * 1000 < now) return { ok: false, reason: "expired" };
  return { ok: true, userId, exp };
}

export function inviteUrl(base: string, token: string): string {
  return `${base.replace(/\/$/, "")}${INVITE_PATH}${token}`;
}

/** Threads から戻ってきた state が、このリンクのものか（そうならトークン） */
export function inviteTokenFromState(state: unknown): string | null {
  const s = String(state ?? "");
  return s.startsWith(INVITE_STATE_PREFIX) ? s.slice(INVITE_STATE_PREFIX.length).replace(/#_$/, "") : null;
}

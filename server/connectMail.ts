/**
 * Threads連携のリンクを、ご本人のメールに送る（パソコンで開いていただくため・2026-12-04）。
 *
 * ★なぜ要るか：連携のお願いは公式LINEで届くので、ほとんどの方がスマホで「アカウント連携」を押す。
 *   スマホではThreadsアプリが許可の画面を横取りして止まりやすく、連携の画面で「パソコンで」と
 *   出ても、URLをパソコンへ移す手段が無くて止まっていた（12/4 三上様「スマホから開いてしまわない？」）。
 *   登録のメールにリンクを送れば、パソコンでメールを開いて押すだけになる。
 *
 * ご本人がLINEのボタンを押したときだけ送る（自動では送らない）。同じ方へは10分に1回まで。
 */
import * as db from "./db";

export const CONNECT_MAIL_BUTTON = { label: "パソコン用リンクをメールで", data: "m=connectmail" } as const;

/** 画面やLINEに出すときのメールアドレスの伏せ方（例：bo***@gmail.com） */
export function maskEmail(email: string): string {
  const [local, domain] = String(email).split("@");
  if (!domain) return "登録のメールアドレス";
  return `${local.slice(0, 2)}***@${domain}`;
}

export function connectLinkUrl(base: string): string {
  return `${base.replace(/\/$/, "")}/threads-connect?add=1`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

export function connectMailHtml(link: string, guideImageUrls: readonly string[]): string {
  const l = escapeHtml(link);
  const imgs = guideImageUrls.map((u) => `<p><img src="${escapeHtml(u)}" alt="Threads連携の手順" style="max-width:100%;border:1px solid #ddd;border-radius:8px"></p>`).join("");
  return `<div style="font-family:sans-serif;line-height:1.8;color:#2b2622;max-width:640px">
<p>Threads Studioです。公式LINEで「パソコン用リンクをメールで」を押していただいたので、Threadsとの連携のリンクをお送りします。</p>
<p><b>このメールをパソコンで開き</b>、下のボタンを押してください。</p>
<p><a href="${l}" style="display:inline-block;background:#059669;color:#fff;padding:14px 22px;border-radius:10px;text-decoration:none;font-weight:bold">Threads連携の画面を開く</a></p>
<p style="font-size:13px;color:#666">ボタンが押せないときは、このURLをブラウザに貼ってください：<br>${l}</p>
<p>開いたら、いちばん上の緑のボタン「Threadsと連携する」を押し、Threadsの画面で青いボタンを押せば完了です。先にパソコンのブラウザで、お店のアカウントでThreadsにログインしておくと確実です。</p>
${imgs}
<p style="font-size:13px;color:#666">このメールに心当たりがない場合は、そのまま削除してください。</p>
</div>`;
}

const sentAt = new Map<number, number>();

export async function sendConnectLinkMail(userId: number, base: string): Promise<{ ok: true; masked: string } | { ok: false; why: "no_email" | "too_soon" | "send_failed"; masked?: string }> {
  const u: any = await db.getUserById(userId).catch(() => null);
  const email = u?.email ? String(u.email) : "";
  if (!email || !email.includes("@")) return { ok: false, why: "no_email" };
  const masked = maskEmail(email);
  const last = sentAt.get(userId) ?? 0;
  if (Date.now() - last < 10 * 60_000) return { ok: false, why: "too_soon", masked };
  sentAt.set(userId, Date.now());
  const { sendEmail } = await import("./_core/notification");
  const { CONNECT_GUIDE_IMAGE_URLS } = await import("./connectGuide");
  const ok = await sendEmail({ to: email, subject: "【Threads Studio】Threads連携のリンク（パソコンで開いてください）", html: connectMailHtml(connectLinkUrl(base), CONNECT_GUIDE_IMAGE_URLS) });
  if (!ok) { sentAt.delete(userId); return { ok: false, why: "send_failed", masked }; }
  return { ok: true, masked };
}

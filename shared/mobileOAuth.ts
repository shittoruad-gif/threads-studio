/**
 * スマホでThreadsとの連携を押したときに、先に「パソコンでお願いします」を出すかの判定（2026-10-12 三上様「今夜、実装して」）。
 *   スマホにThreadsアプリが入っていると、許可画面（www.threads.com/oauth/authorize）をアプリが横取りして開き、
 *   アプリには許可画面が無いのでホームが開くだけになる（「ただスレッズに飛ぶだけ」「このページは存在しません」）。
 *   Meta側の動きで止められないため、飛ぶ前に案内する。止めはしない（「このまま進める」で従来どおり飛べる）。
 */
export function isPhoneLike(ua: string, maxTouchPoints = 0): boolean {
  const s = String(ua || "");
  if (/iPhone|iPod|Android|Mobile/i.test(s)) return true;
  // iPadOS の Safari は Mac と同じ表記で来る。タッチがあれば iPad とみなす
  if (/iPad/i.test(s)) return true;
  if (/Macintosh/i.test(s) && maxTouchPoints > 1) return true;
  return false;
}

export const CONNECT_PAGE_URL = "https://threads-studio.com/threads-connect";

/**
 * 連携の出発点を、自分のサイトの中のURLにする（2026-12-27 三上様「このアプリのように簡単に連携できないか」）。
 *   同じMetaの許可画面（www.threads.com/oauth/authorize）を使う他社のアプリは、スマホでもそのまま連携できていた。
 *   違いは飛び方：あちらは自分のサイトの /api/… に移ってから、サーバーが許可画面へ送っている（画面のボタンから直接は飛ばない）。
 *   スマホのアプリの横取りは「押したリンクが直接そのアプリのURLのとき」に起きやすいので、同じ形にそろえる。
 *   行き先は Threads の許可画面だけに限る（ほかのURLへは送らない＝踏み台にさせない）。
 */
export const THREADS_OAUTH_HOP_PATH = "/api/threads/oauth/go";

export function isThreadsAuthorizeUrl(u: string | null | undefined): boolean {
  try {
    const x = new URL(String(u ?? ""));
    return x.protocol === "https:" && x.hostname === "www.threads.com" && x.pathname === "/oauth/authorize" && !x.username && !x.password && !x.port;
  } catch { return false; }
}

/** 許可画面のURLを、自分のサイト経由のURLにする（許可画面のURLでなければそのまま返す） */
export function threadsOAuthHop(authUrl: string): string {
  return isThreadsAuthorizeUrl(authUrl) ? `${THREADS_OAUTH_HOP_PATH}?u=${encodeURIComponent(authUrl)}` : authUrl;
}

/**
 * DBの「デッドロック」「ロック待ちの時間切れ」は、同じ文をもう一度流せば通る一時的な失敗。
 * 1文だけの更新（自動コミット）に限って、短く待ってやり直す。
 *
 * 2026-12-18：お客様が公式LINEで◯を押した瞬間に、分ごとの公開の処理と同じ行の取り合いになり
 * 「処理中にエラーが起きました。もう一度お試しください。」が出た（#9146・9秒後の押し直しで承認）。
 * 押し直しをお願いせずに済むよう、ここでやり直す。
 */
export function isTransientLockError(e: unknown): boolean {
  let cur: any = e;
  for (let i = 0; i < 4 && cur; i++) {
    const code = cur.code;
    const errno = cur.errno;
    if (code === 'ER_LOCK_DEADLOCK' || code === 'ER_LOCK_WAIT_TIMEOUT' || errno === 1213 || errno === 1205) return true;
    cur = cur.cause;
  }
  return false;
}

export async function withDeadlockRetry<T>(
  run: () => Promise<T>,
  opts: { retries?: number; baseDelayMs?: number; label?: string } = {},
): Promise<T> {
  const retries = opts.retries ?? 3;
  const base = opts.baseDelayMs ?? 80;
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (e) {
      if (attempt >= retries || !isTransientLockError(e)) throw e;
      console.warn(`[DB] ロックの取り合いのためやり直す（${attempt + 1}/${retries}）${opts.label ? ' ' + opts.label : ''}`);
      await new Promise((r) => setTimeout(r, base * (attempt + 1) + Math.floor(Math.random() * base)));
    }
  }
}

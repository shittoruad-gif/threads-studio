import { describe, it, expect } from 'vitest';
import { isTransientLockError, withDeadlockRetry } from './deadlockRetry';

// 本番ログ（2026-12-18 18:28・#9146 の◯）の形：Drizzle のエラーの cause に MySQL のエラーが入っている
function drizzleDeadlock() {
  const cause: any = new Error('Deadlock found when trying to get lock; try restarting transaction');
  cause.code = 'ER_LOCK_DEADLOCK';
  cause.errno = 1213;
  const e: any = new Error('Failed query: update `scheduledPosts` set `status` = ?, `approvedAt` = ?, `approvedVia` = ? where `scheduledPosts`.`id` = ?');
  e.cause = cause;
  return e;
}

describe('withDeadlockRetry', () => {
  it('cause の中のデッドロックを一時的な失敗と見る', () => {
    expect(isTransientLockError(drizzleDeadlock())).toBe(true);
    expect(isTransientLockError(new Error('Unknown column'))).toBe(false);
    expect(isTransientLockError(undefined)).toBe(false);
  });

  it('デッドロックなら、やり直して通す（お客様に押し直しをお願いしない）', async () => {
    let n = 0;
    const out = await withDeadlockRetry(async () => {
      n++;
      if (n === 1) throw drizzleDeadlock();
      return 'ok';
    }, { baseDelayMs: 1 });
    expect(out).toBe('ok');
    expect(n).toBe(2);
  });

  it('ほかのエラーはやり直さずにそのまま投げる', async () => {
    let n = 0;
    await expect(withDeadlockRetry(async () => { n++; throw new Error('Unknown column'); }, { baseDelayMs: 1 })).rejects.toThrow('Unknown column');
    expect(n).toBe(1);
  });

  it('続けて失敗するなら、決めた回数で諦めて投げる', async () => {
    let n = 0;
    await expect(withDeadlockRetry(async () => { n++; throw drizzleDeadlock(); }, { retries: 2, baseDelayMs: 1 })).rejects.toThrow('Failed query');
    expect(n).toBe(3);
  });
});

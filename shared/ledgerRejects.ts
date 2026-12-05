/**
 * ネタ帳の「今日のネタ」が、その日に何回作り直しになったかを数える（2026-12-05 夜間整備）。
 *
 * きっかけ：使えるネタが1件だけ残ったお店で、その1件が毎回自然さの採点で落ちていた
 * （1行だけの事実で、足さずに書くと「どの店でも言える一文」になる）。投稿が保存されないのでネタは休みに入らず、
 * その朝のすべての枠（3回の作り直し＋保証パス3回）が同じネタを渡されて全部落ち、契約3本のうち1本しか届かない日が2日続いた。
 *
 * 直し方：同じネタで LEDGER_REJECT_LIMIT 回落ちたら、その日はそのネタを渡さない（ほかのネタ、無ければお店の情報から書く）。
 * 検査は緩めない。落ち続ける材料を渡し続けない、という書く前の側の直し。翌日はまた試す（数は日本時間の日ごと）。
 */
export const LEDGER_REJECT_LIMIT = 4;

/** 日本時間の日付（YYYY-MM-DD） */
export function jstDay(now: Date = new Date()): string {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

export class LedgerRejectCounter {
  private day = "";
  private counts = new Map<number, number>();

  private roll(now: Date): void {
    const d = jstDay(now);
    if (d !== this.day) { this.day = d; this.counts.clear(); }
  }

  /** 1回落ちた。数えたあとの回数を返す */
  note(itemId: number, now: Date = new Date()): number {
    this.roll(now);
    const n = (this.counts.get(itemId) ?? 0) + 1;
    this.counts.set(itemId, n);
    return n;
  }

  count(itemId: number, now: Date = new Date()): number {
    this.roll(now);
    return this.counts.get(itemId) ?? 0;
  }

  /** 今日はもう渡さないネタの番号 */
  skipIds(now: Date = new Date()): number[] {
    this.roll(now);
    return Array.from(this.counts.entries()).filter(([, n]) => n >= LEDGER_REJECT_LIMIT).map(([id]) => id);
  }
}

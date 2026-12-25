/**
 * 「今日の主題」（shared/freshTopic.ts）が、その日に何回作り直しになったかを数える（2026-12-25 夜間整備）。
 *
 * きっかけ：acc35 の 12/25 朝は、登録の「徹底サポート」が何度も主題に選ばれ、「同じ話」「同じ言い回し」で
 * 落ちたあとも次の枠・当日補充でまた同じ主題に戻り、1枠が最後まで書けなかった。
 * ネタ帳には「同じネタで4回落ちたら今日は渡さない」（shared/ledgerRejects.ts）があるが、主題には無かった。
 *
 * 検査は緩めない。落ち続ける主題を渡し続けないだけ。翌日はまた試す（数は日本時間の日ごと）。
 */
import { LEDGER_REJECT_LIMIT, jstDay } from "./ledgerRejects";

export const TOPIC_REJECT_LIMIT = LEDGER_REJECT_LIMIT;

export class TopicRejectCounter {
  private day = "";
  private counts = new Map<number, Map<string, number>>();

  private roll(now: Date): void {
    const d = jstDay(now);
    if (d !== this.day) { this.day = d; this.counts.clear(); }
  }

  /** 1回落ちた。数えたあとの回数を返す */
  note(accountId: number, topic: string, now: Date = new Date()): number {
    this.roll(now);
    const byTopic = this.counts.get(accountId) ?? new Map<string, number>();
    const n = (byTopic.get(topic) ?? 0) + 1;
    byTopic.set(topic, n);
    this.counts.set(accountId, byTopic);
    return n;
  }

  /** 今日はもう渡さない主題（planFreshTopic の avoid に足す） */
  skipTopics(accountId: number, now: Date = new Date()): string[] {
    this.roll(now);
    return Array.from(this.counts.get(accountId)?.entries() ?? []).filter(([, n]) => n >= TOPIC_REJECT_LIMIT).map(([t]) => t);
  }
}

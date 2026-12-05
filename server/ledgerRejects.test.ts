import { describe, expect, it } from "vitest";
import { LEDGER_REJECT_LIMIT, LedgerRejectCounter, jstDay } from "../shared/ledgerRejects";
import { pickNextItem } from "../shared/materialLedger";

describe("落ち続けるネタを、その日は渡さない", () => {
  const t = new Date("2026-12-05T21:05:00Z"); // 日本時間 12/6 06:05
  it("上限の回数までは渡す・上限に達したら外す", () => {
    const c = new LedgerRejectCounter();
    for (let i = 1; i < LEDGER_REJECT_LIMIT; i++) c.note(80, t);
    expect(c.skipIds(t)).toEqual([]);
    c.note(80, t);
    expect(c.skipIds(t)).toEqual([80]);
    expect(c.count(80, t)).toBe(LEDGER_REJECT_LIMIT);
  });
  it("日本時間で日が変われば、また試す", () => {
    const c = new LedgerRejectCounter();
    for (let i = 0; i < LEDGER_REJECT_LIMIT; i++) c.note(80, t);
    const next = new Date("2026-12-06T21:05:00Z");
    expect(jstDay(t)).toBe("2026-12-06");
    expect(jstDay(next)).toBe("2026-12-07");
    expect(c.skipIds(next)).toEqual([]);
  });
  it("外したネタは選ばれず、ほかに無ければネタなし（お店の情報から書く）になる", () => {
    const items = [{ id: 80, kind: "faq", content: "機械でケアできる。", source: "edits" }] as any[];
    expect(pickNextItem(items, [], t, [])?.id).toBe(80);
    expect(pickNextItem(items, [], t, [80])).toBeNull();
  });
});

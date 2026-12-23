import { describe, it, expect, beforeEach } from "vitest";
import { isUrgentInbound, allowInboundNotice, _resetInboundNotice } from "./inboundNotice";

describe("お客様からのLINEを運営へ知らせる", () => {
  beforeEach(() => _resetInboundNotice());

  it("解約・返金・返事が来ない、は要対応", () => {
    expect(isUrgentInbound("サービスの解約を希望しております")).toBe(true);
    expect(isUrgentInbound("返金はできますか")).toBe(true);
    expect(isUrgentInbound("ご返信をいただけていないため")).toBe(true);
    expect(isUrgentInbound("今週は秋のメニューを出したいです")).toBe(false);
  });

  it("ふつうの文は1人1日10通まで、要対応は別枠", () => {
    const now = new Date("2026-12-23T03:00:00Z");
    for (let i = 0; i < 10; i++) expect(allowInboundNotice(1, false, now)).toBe(true);
    expect(allowInboundNotice(1, false, now)).toBe(false);
    expect(allowInboundNotice(1, true, now)).toBe(true);
    expect(allowInboundNotice(2, false, now)).toBe(true);
  });

  it("日付が変わると数え直す", () => {
    const d1 = new Date("2026-12-23T03:00:00Z");
    for (let i = 0; i < 10; i++) allowInboundNotice(1, false, d1);
    expect(allowInboundNotice(1, false, new Date("2026-12-24T03:00:00Z"))).toBe(true);
  });
});

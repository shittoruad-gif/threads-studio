import { describe, it, expect } from "vitest";
import { buildCtaText, CTA_TEXT_BY_PROJECT } from "../shared/autoPostCta";

describe("お店ごとの案内の一文（2026-12-05）", () => {
  const line = JSON.stringify([{ id: "x", type: "line", label: "LINE公式", url: "https://line.me/R/ti/p/@example", isDefault: true }]);
  const pid = Object.keys(CTA_TEXT_BY_PROJECT)[0]!;
  it("決めてあるお店は、その言い方（「ご予約」を出さない）", () => {
    const t = buildCtaText({ id: pid, links: line, businessType: "漢方薬店", mode: "store" })!;
    expect(t).toContain("オンライン");
    expect(t).not.toContain("ご予約");
  });
  it("公式LINEが登録されていなければ、決めてあっても付けない（無い窓口へ誘導しない）", () => {
    expect(buildCtaText({ id: pid, links: null, businessType: "漢方薬店" })).toBeNull();
  });
  it("ほかのお店は今までどおり", () => {
    expect(buildCtaText({ id: "other", links: line, businessType: "整骨院", mode: "store" })).toContain("ご相談・ご予約は");
  });
});

import { describe, it, expect } from "vitest";
import { connectGuideImages, CONNECT_GUIDE_IMAGE_URLS } from "./connectGuide";

describe("Threads連携の手順書（画像）", () => {
  it("2枚の画像メッセージで、LINEが受け付ける https の画像URLになっている", () => {
    const msgs = connectGuideImages();
    expect(msgs).toHaveLength(2);
    for (const m of msgs) {
      expect(m.type).toBe("image");
      expect(m.originalContentUrl).toMatch(/^https:\/\/.+\.png$/);
      expect(m.previewImageUrl).toBe(m.originalContentUrl);
    }
  });

  it("1枚目・2枚目の順に並ぶ（手順の順番）", () => {
    expect(CONNECT_GUIDE_IMAGE_URLS[0]).toContain("guide-1");
    expect(CONNECT_GUIDE_IMAGE_URLS[1]).toContain("guide-2");
  });
});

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

import { guideImagesForStep, pinGuideImages, profileGuideImages, PASSWORD_HELP_BUTTON, PASSWORD_HELP_TEXT } from "./connectGuide";
describe("工程ごとの手順書", () => {
  it("連携・ピン留め・自己紹介の工程に合う画像を返し、それ以外は付けない", () => {
    expect(guideImagesForStep("no_account")).toHaveLength(2);
    expect(guideImagesForStep("pin_not_confirmed")).toEqual(pinGuideImages());
    expect(guideImagesForStep("acct_pin:12")).toEqual(pinGuideImages());
    expect(guideImagesForStep("profile_bio:5")).toEqual(profileGuideImages());
    expect(guideImagesForStep("acct_pinned:12")).toEqual([]); // 固定投稿を「作る」工程には付けない
    expect(guideImagesForStep("no_project")).toEqual([]);
  });
  it("パスワードの案内：ボタンは20字以内・作り直しの道筋が入っている", () => {
    expect(PASSWORD_HELP_BUTTON.label.length).toBeLessThanOrEqual(20);
    expect(PASSWORD_HELP_TEXT).toContain("パスワードを忘れた場合");
    expect(PASSWORD_HELP_TEXT).toContain("Instagram");
  });
});

import { passwordGuideImages, PASSWORD_GUIDE_IMAGE_URL } from "./connectGuide";
describe("パスワードの手順書（画像）", () => {
  it("1枚の https 画像で、Threadsのパスワードの手順書を指す", () => {
    const m = passwordGuideImages();
    expect(m).toHaveLength(1);
    expect(m[0].type).toBe("image");
    expect(m[0].originalContentUrl).toBe(PASSWORD_GUIDE_IMAGE_URL);
    expect(PASSWORD_GUIDE_IMAGE_URL).toMatch(/^https:\/\/.+threads-password-guide\.png$/);
  });
});

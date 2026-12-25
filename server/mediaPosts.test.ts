import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { isProOrAbove, mediaPostsEnabledFor, pickMedia, mediaPostNote, MEDIA_POSTS, looksLikePhotoUseRequest, mediaAllowedForAccount, looksLikeScreenshot, DESCRIBE_PROMPT } from "../shared/mediaPosts";

describe("写真・動画の自動投稿（プロ以上のみ）", () => {
  it("プロ・ビジネス（特別価格・モニター価格を含む）だけ", () => {
    for (const p of ["pro", "pro_campaign", "pro_seminar", "business", "business_campaign", "business_seminar"]) expect(isProOrAbove(p)).toBe(true);
    for (const p of ["light", "light_campaign", "light_seminar", "free", "", null]) expect(isProOrAbove(p as any)).toBe(false);
  });
  // 2026-10-28：新しい契約はプロ以上だけ → mode=on（プロ以上の全員）
  it("mode=on：プロ以上なら誰でも・ライトや無料は使えない・運営の会員はプランに関係なく使える", () => {
    expect(MEDIA_POSTS.mode).toBe("on");
    expect(MEDIA_POSTS.trialUserIds).toContain(78);
    expect(mediaPostsEnabledFor(1234, "pro")).toBe(true);
    expect(mediaPostsEnabledFor(1234, "business_campaign")).toBe(true);
    expect(mediaPostsEnabledFor(1234, "light")).toBe(false);
    expect(mediaPostsEnabledFor(1234, null)).toBe(false);
    expect(mediaPostsEnabledFor(78, "pro")).toBe(true);
    expect(mediaPostsEnabledFor(78, null)).toBe(true);
  });
  it("動画を先に・使った回数が少ないもの・2週間あけたものだけ", () => {
    const now = Date.parse("2026-10-26T12:00:00Z");
    const d = (days: number) => new Date(now - days * 86400e3);
    const items = [
      { id: 1, kind: "image", usedCount: 0, lastUsedAt: null, createdAt: d(30), enabled: 1 },
      { id: 2, kind: "video", usedCount: 1, lastUsedAt: d(3), createdAt: d(20), enabled: 1 },
      { id: 3, kind: "video", usedCount: 2, lastUsedAt: d(20), createdAt: d(25), enabled: 1 },
      { id: 4, kind: "image", usedCount: 0, lastUsedAt: null, createdAt: d(1), enabled: 0 },
    ];
    expect(pickMedia(items, now)!.id).toBe(3);
    expect(pickMedia(items.filter((x) => x.kind === "image"), now)!.id).toBe(1);
    expect(pickMedia([items[1]!], now)).toBeNull();
  });
  it("生成の指示：写っていないこと・人のこと・宣伝を書かせない", () => {
    const n = mediaPostNote("image", "店の入口と秋の植木");
    expect(n).toContain("店の入口と秋の植木");
    expect(n).toMatch(/写っていない物・人・数字・効果は書かない/);
    expect(n).toMatch(/宣伝の言葉・予約の案内・URL/);
    expect(mediaPostNote("video", null)).toContain("動画");
  });
});

// 2026-11-02 ご質問 #65：写真を続けて送った途中の一言が自動応答に回り「お店の情報にご登録を」と答えていた
describe("写真の直後の「この辺を使って欲しい」", () => {
  it("写真を使ってほしいという一言は当たる", () => {
    for (const t of ["この辺を使って欲しい", "これ使ってほしい", "これらを載せてください", "この写真で投稿して", "全部使ってね", "これでお願いします"]) {
      expect(looksLikePhotoUseRequest(t), t).toBe(true);
    }
  });
  it("ご質問・使ってほしくない・長い文は当たらない", () => {
    for (const t of ["使ってほしくない言葉がある", "写真は何枚まで使えますか？", "この写真はどうやって使われますか", "この写真は使わないで", "院の紹介として、平日の夜は仕事帰りの方が多く、腰の痛みの相談が増えています。こういう話を使ってほしい"]) {
      expect(looksLikePhotoUseRequest(t), t).toBe(false);
    }
  });
});

describe("アカウントごとに付けない写真（2026-11-30 玉島に施術の写真）", () => {
  // 本番で user 78 が預けている写真の説明（2026-11-30 時点の全24枚）。すべて金光の施術（美容鍼・整体）の写真
  const moveactPhotos = [
      "人が2人写っています。紺色のTシャツの人が、ストライプのシャツを着てうつ伏せの人の背中に手を当てています。背景は窓と白いカーテンです。",
      "人が写っています。仰向けに寝た人の顔に緑色の細い針が多数刺さっており、ベージュのタオルが敷かれた台に横たわっています。",
      "人が2人写っています。一人が横たわり、もう一人がその首元に手を当てています。ベージュのタオルが見えます。",
      "人が写っています。顔や首、頭部に鍼が刺さっており、青い服を着てベージュの布の上に横たわっています。",
      "人が写っており、顔や首元に複数の鍼が刺さっています。別の人の手が鍼を扱っています。",
      "人が写っており、顔や頭部に細い針が複数見られる。施術者の手が針を扱っている。",
      "人が写っている。仰向けに寝た人の顔に鍼が刺さっており、施術者の手が添えられている。ベージュのタオルケットが見える。",
      "人が写っている。横たわる人の顔や首に複数の細い針が刺さっており、別の手が針を扱っている。青い服とベージュのタオルが見える。",
      "人が写っており、顔に緑色の細い棒状のものが複数見えます。枕とタオルケットがあり、ストライプの服を着ています。",
      "人が写っており、顔や首に刺さった針にワニ口クリップとカラフルなコードが接続されている。",
      "人が写っている。顔に緑色の細い棒状のものが刺されており、別の人の手が施術している。ストライプのシャツとタオルが見える。",
      "人が写っており、顔や首に複数の針が刺さっている。その針にはコード付きのクリップが接続されている。",
      "人が写っており、顔の横に数本の緑色の鍼が刺さっています。ストライプのシャツを着て、タオルケットのようなものに横たわっています。",
      "人が写っており、顔や首に鍼が刺さっている。手が鍼を使い施術している様子で、タオルが敷かれている。",
      "人が写っており、複数の緑色の針が見えます。ストライプ柄のシャツとタオルが写っています。",
      "人が写っており、顔や頭部に複数の鍼が刺さっています。",
      "人が写っており、顔に複数の鍼が刺さっている。鍼を支える手と、ストライプの布が見える。",
      "人が写っている。複数の針が皮膚に刺さり、カラフルなコードとクリップが接続されている。ベージュ色のタオル地が見える。",
      "人が写っている。顔や頭部に複数の針が刺さり、ワニ口クリップ付きのコードが接続されている。ベージュの布の上で横たわっている。",
      "人が写っています。青い服を着た人が、横たわる別の人の肩や首に手を当てています。",
      "人が2人写っている。ベッドに横たわる人と、その人に触れる人がいる。白い壁、カーテン、木目調の床が見える。",
      "人が写っている。青い服の人がベージュのタオルが敷かれた台に仰向けに寝ており、別の人の手が頭を支えている。",
      "人が白いタオルに横たわっており、別の人の手がその首元を支えている。",
      "人が写っており、顔に複数の鍼が刺さっている。別の人の手が鍼を施している。",
  ];
  it("玉島（account 10）には施術の写真を付けない・説明の無い写真も付けない", () => {
    for (const d of moveactPhotos) expect(mediaAllowedForAccount(10, d), d).toBe(false);
    expect(mediaAllowedForAccount(10, null)).toBe(false);
    for (const d of moveactPhotos) expect(mediaAllowedForAccount(36, d), d).toBe(false);
    expect(mediaAllowedForAccount(36, "人が写っており、顔や首に刺さった針にワニ口クリップとカラフルなコードが接続されている。")).toBe(false);
    expect(mediaAllowedForAccount(10, "")).toBe(false);
  });
  it("玉島でもピラティスの写真は付ける", () => {
    expect(mediaAllowedForAccount(10, "マットの上で人が脚を上げてピラティスをしています。白い壁と木の床が見えます。")).toBe(true);
    expect(mediaAllowedForAccount(10, "スタジオの入口の写真。看板と植木が見える。")).toBe(true);
  });
  it("しっとる（account 36・Web集客支援）にも金光の施術の写真を付けない（#9539・#9190・#9085）", () => {
    for (const d of moveactPhotos) expect(mediaAllowedForAccount(36, d), d).toBe(false);
    expect(mediaAllowedForAccount(36, "机の上にノートパソコンとコーヒーが置かれている。")).toBe(true);
  });
  it("金光（account 12）やほかのお客様は今までどおり", () => {
    for (const d of moveactPhotos) expect(mediaAllowedForAccount(12, d)).toBe(true);
    expect(mediaAllowedForAccount(25, null)).toBe(true);
    expect(mediaAllowedForAccount(null, "顔に鍼")).toBe(true);
  });
});

// 2026-12-23 夜間整備：困りごとで送られた画面のスクショが、投稿の写真として公開されていた（acc25 #8502・#9449／acc42 #6167）
describe("画面のスクショは投稿に付けない", () => {
  it("本番で預かっていたスクショの説明（2件）と、よくある画面の説明は当たる", () => {
    for (const t of [
      "SNSのプロフィール画面のスクリーンショットです。画面内には人が写っています。",
      "スマートフォンの画面にメッセージアプリが表示されており、日本語入力用のキーボードが見えます。メッセージのやり取りや操作メニューも写っています。",
      "スクリーンショット：Threadsの設定画面です。",
      "スマホのログイン画面が写っています。",
    ]) expect(looksLikeScreenshot(t), t).toBe(true);
  });
  it("お店の写真は当たらない（画面のある店内・パソコン作業も）", () => {
    for (const t of [
      "人が2人写っています。紺色のTシャツの人が、ストライプのシャツを着てうつ伏せの人の背中に手を当てています。背景は窓と白いカーテンです。",
      "受付の机にパソコンと花が置かれています。",
      "壁に大きな画面が掛かった店内です。",
      "スマートフォンを持つ手と着物の袖が写っています。",
      "", null,
    ]) expect(looksLikeScreenshot(t as any), String(t)).toBe(false);
  });
  it("説明の指示にスクショの書き方が入り、選ぶ所と預かる所の両方で外している", () => {
    expect(DESCRIBE_PROMPT).toContain("スクリーンショット：");
    const src = readFileSync("server/mediaItems.ts", "utf8");
    expect(src).toMatch(/x\.kind === "image" && looksLikeScreenshot\(x\.description\)/);
    expect(src).toMatch(/if \(looksLikeScreenshot\(desc\)\)[\s\S]{0,120}enabled=0/);
  });
  it("投稿に使わない画像は、お返しで文章を促し、運営にも知らせる", async () => {
    const { SCREENSHOT_REPLY, NOT_ELIGIBLE_REPLY, imageReplyNeedsNotice } = await import("./mediaItems");
    expect(SCREENSHOT_REPLY).toContain("投稿には使いません");
    // 「スクショを送れば確認してお返しする」という各所のご案内と同じ約束をし、返信待ちの記録と必ず組にする
    expect(SCREENSHOT_REPLY).toContain("運営が確認して");
    expect(readFileSync("server/_core/index.ts", "utf8")).toMatch(/reply === SCREENSHOT_REPLY\) await recordScreenshot\(/);
    expect(imageReplyNeedsNotice(SCREENSHOT_REPLY)).toBe(true);
    expect(imageReplyNeedsNotice(NOT_ELIGIBLE_REPLY)).toBe(true);
    expect(imageReplyNeedsNotice("写真を預かりました。")).toBe(false);
  });
});

describe("写真・動画をアカウントごとに預かる（2026-12-25）", () => {
  it("行き先が決まっている写真は、そのアカウントにだけ付く", async () => {
    const { mediaUsableOnAccount } = await import("../shared/mediaPosts");
    expect(mediaUsableOnAccount(12, 12, [10, 12, 36])).toBe(true);
    expect(mediaUsableOnAccount(12, 10, [10, 12, 36])).toBe(false);
    expect(mediaUsableOnAccount(12, 36, [10, 12, 36])).toBe(false);
  });
  it("行き先が未定の写真は、アカウントが2つ以上の方ではどこにも付かない", async () => {
    const { mediaUsableOnAccount } = await import("../shared/mediaPosts");
    for (const a of [10, 12, 36]) expect(mediaUsableOnAccount(null, a, [10, 12, 36])).toBe(false);
  });
  it("アカウントが1つの方は、未定の写真もこれまでどおり使える", async () => {
    const { mediaUsableOnAccount } = await import("../shared/mediaPosts");
    expect(mediaUsableOnAccount(null, 5, [5])).toBe(true);
    expect(mediaUsableOnAccount(undefined, 5, [5])).toBe(true);
  });
  it("つなぎ直して番号が変わった方（アカウント1つ）は、前の番号の写真も使える。2つ以上なら使わない", async () => {
    const { mediaUsableOnAccount } = await import("../shared/mediaPosts");
    expect(mediaUsableOnAccount(5, 9, [9])).toBe(true);
    expect(mediaUsableOnAccount(5, 9, [9, 11])).toBe(false);
    // 今もある別のアカウント用の写真は、1つだけの判定に関係なく付けない
    expect(mediaUsableOnAccount(11, 9, [9, 11])).toBe(false);
  });
});

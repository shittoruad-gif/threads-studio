/**
 * Threads連携の手順書（画像2枚）を、LINEの画像メッセージとして渡す。
 *
 * ★なぜ画像か（2026-12-04 三上様「Threadsとの連携でつまずく人が多いので、連携の手順を最初に送るようにしてほしい。画像で」）
 *   文字だけの案内では、スマホで始めてアプリに横取りされる・個人のアカウントがつながる・LINEの中で開いて進まない、
 *   の3つで止まる方が多かった。実際の画面に赤い枠を付けた手順書を、連携を頼む最初の場面で一緒に送る。
 *
 * 画像は社外にも出してよい一般の手順だけ（お客様の名前やデータは入っていない）。
 * 置き場所は公開の資料置き場（GitHub Pages）。作り直したときは同じ名前で差し替える。
 * LINEの決まり：https・originalContentUrl は10MBまで・previewImageUrl は1MBまで（いまは各400KB未満）。
 */
export const CONNECT_GUIDE_IMAGE_URLS = [
  "https://shittoruad-gif.github.io/shittoru-service-docs/img/threads-connect-guide-1.png",
  "https://shittoruad-gif.github.io/shittoru-service-docs/img/threads-connect-guide-2.png",
] as const;

/** 手順書の画像メッセージ（2通）。テキストのクイックリプライは最後の1通にしか出ないので、必ずテキストより前に並べる。 */
export function connectGuideImages(): Array<{ type: "image"; originalContentUrl: string; previewImageUrl: string }> {
  return CONNECT_GUIDE_IMAGE_URLS.map((u) => ({ type: "image" as const, originalContentUrl: u, previewImageUrl: u }));
}

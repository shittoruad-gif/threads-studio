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

const IMG_BASE = "https://shittoruad-gif.github.io/shittoru-service-docs/img/";
export const PIN_GUIDE_IMAGE_URL = `${IMG_BASE}threads-pin-guide.png`;
export const PROFILE_GUIDE_IMAGE_URL = `${IMG_BASE}threads-profile-guide.png`;

function img(u: string) {
  return { type: "image" as const, originalContentUrl: u, previewImageUrl: u };
}
/** 固定投稿のピン留めの手順書（実画面・1枚）。ピン留めをお願いする最初の場面で文の前に付ける（2026-12-04） */
export function pinGuideImages() { return [img(PIN_GUIDE_IMAGE_URL)]; }
/** プロフィール文（自己紹介）の入れ方（実画面・1枚）。自己紹介の文を送る場面で文の前に付ける（2026-12-04） */
export function profileGuideImages() { return [img(PROFILE_GUIDE_IMAGE_URL)]; }

/** Threads（＝お店のInstagram）のパスワードが分からないときの作り直し方（実画面・1枚）。
 *  「パスワードが分からない」ボタンの返事で文の前に付ける（2026-12-11 三上様「パスワードが分からないボタンにも画像を付けて」） */
export const PASSWORD_GUIDE_IMAGE_URL = `${IMG_BASE}threads-password-guide.png`;
export function passwordGuideImages() { return [img(PASSWORD_GUIDE_IMAGE_URL)]; }

/** 週ごとのフォローなどで、次の工程に合う手順書（無ければ空） */
export function guideImagesForStep(key: string | null | undefined) {
  const k = String(key ?? "");
  if (k === "no_account") return connectGuideImages();
  if (k === "pin_not_confirmed" || k.startsWith("acct_pin:")) return pinGuideImages();
  if (k.startsWith("profile_bio")) return profileGuideImages();
  return [];
}

/**
 * パスワードが分からない方への案内（2026-12-04 三上様：パスワードを忘れていて、ログインに何回も失敗し、
 * パスワードの間違いだと気づかずに最初の画面に戻ってしまう方が多い。分かったらちゃんとログインできた）。
 * threads.com/login に「パスワードを忘れた場合」があることは実画面で確認済み。
 */
export const PASSWORD_HELP_BUTTON = { label: "パスワードが分からない", data: "m=pwhelp" } as const;
export const PASSWORD_HELP_TEXT =
  "Threadsのパスワードは、お店のInstagramと同じです。\n\n" +
  "【分からないときの作り直し方（パソコンで約3分）】\n" +
  "1. パソコンで threads.com/login を開く\n" +
  "2. 「パスワードを忘れた場合」を押す\n" +
  "3. お店のInstagramのユーザーネーム（またはInstagramに登録したメール・電話番号）を入れる\n" +
  "4. 届いたメールかSMSのリンクから、新しいパスワードを作る\n" +
  "5. 新しいパスワードで threads.com にログインできたら準備完了です\n\n" +
  "※ ログインで「パスワードが違います」と出たまま連携に進むと、最初の画面に戻ってしまいます。先にログインできることを確かめてから「アカウント連携」へお進みください。\n" +
  "※ メールもSMSも届かない（昔のスタッフのメールで登録した等）ときは、このトークでお知らせください。";

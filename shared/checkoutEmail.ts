/**
 * 決済画面（UnivaPay のリンク決済）に、アプリの登録メールアドレスを最初から入れるための部品。
 *
 * ★なぜ要るか（2026-12-29）：
 *   決済画面で登録と違うメールアドレスを入力されると、決済の知らせ（Webhook）で
 *   どなたの支払いか分からず、お支払い済みなのに未払いの表示のままになる。
 *   注意書きは読み飛ばされるので、入力そのものを無くす。
 *
 * ★UnivaPay の仕様（公式ドキュメント「リンクフォーム – パラメータ(基本動作)」）：
 *   `emailAddress` を付けて開くと、メールアドレス欄が入力済みで表示される。
 *   決済画面は読み込み後にこの値をURLから取り除く（2026-12-29 実物で確認）。
 *
 * ★メールアドレスをURLに載せるので、載せてよい先は UnivaPay の決済画面だけに限る
 *   （isUnivapayCheckoutUrl）。ここを通らないURLには絶対に足さない。
 */

/** メールアドレスを足してよい決済画面のホスト（UnivaPay の決済画面）。 */
export const UNIVAPAY_CHECKOUT_HOSTS: readonly string[] = [
  'checkout.gopay.jp',
  'checkout.univapay.com',
];

/** UnivaPay の決済画面（https・決められたホスト・余計な認証情報なし）かどうか。 */
export function isUnivapayCheckoutUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      UNIVAPAY_CHECKOUT_HOSTS.includes(u.hostname) &&
      u.username === '' &&
      u.password === '' &&
      (u.port === '' || u.port === '443')
    );
  } catch {
    return false;
  }
}

/**
 * 決済画面に渡してよい形のメールアドレスかどうか。
 * UnivaPay の仕様は「半角英数（メールアドレスとして有効な記号を含む）」。
 * 変わった形のものは渡さず、利用者ご本人に入力していただく（決済を止めないため）。
 */
export function isPrefillableEmail(email: string | null | undefined): email is string {
  if (!email) return false;
  if (email.length > 254) return false;
  return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(email);
}

/**
 * 決済画面のURLに登録メールアドレスを足す。
 * 足せないとき（UnivaPay の決済画面ではない・メールアドレスの形が合わない）は null。
 * もとのURLのパラメータは変えない。すでに emailAddress があれば置き換える。
 */
export function withPrefilledEmail(checkoutUrl: string, email: string | null | undefined): string | null {
  if (!isUnivapayCheckoutUrl(checkoutUrl)) return null;
  if (!isPrefillableEmail(email)) return null;
  const u = new URL(checkoutUrl);
  u.searchParams.set('emailAddress', email);
  return u.toString();
}

/** 記録（ログ）に出してよい形にする。メールアドレスなどのパラメータは出さない。 */
export function checkoutUrlForLog(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname}${u.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '<id>')}`;
  } catch {
    return '<不正なURL>';
  }
}

/**
 * 料金プランの申し込みで開く決済画面のURLを作る。
 *
 * プランごとの決済リンク（shared/plans.ts の univapayLinkUrl）は短いURLで、
 * 開くと UnivaPay の決済画面へ転送される。短いURLにパラメータを足しても転送で消えるため、
 * 転送先（決済画面そのもののURL）を調べ、そこへ登録メールアドレスを足す。
 *
 * ★決済を止めないことを最優先にする：
 *   転送先を調べられない・UnivaPay の決済画面ではない・メールアドレスの形が合わない、
 *   のどれかなら、今までどおり短いURLをそのまま返す（emailPrefilled=false）。
 *   その場合も、画面側で「このメールアドレスを入力してください」の確認を必ずはさむ。
 * ★記録（ログ）にメールアドレスと決済画面のURLのパラメータを出さない。
 */
import { isUnivapayCheckoutUrl, withPrefilledEmail, checkoutUrlForLog } from '../shared/checkoutEmail';

const RESOLVE_TIMEOUT_MS = 4000;
/** 転送先を覚えておく時間。決済リンクの作り直しに半日以内で追いつく。 */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
/** 調べられなかったときに、次に調べ直すまでの時間（UnivaPay へ問い合わせ続けない）。 */
const FAILURE_BACKOFF_MS = 5 * 60 * 1000;
/** 覚えておく件数の上限（プランの数より十分多い）。 */
const CACHE_MAX = 50;

type CacheEntry = { resolved: string | null; at: number };
const cache = new Map<string, CacheEntry>();

/** テスト用：覚えた転送先を消す。 */
export function __clearCheckoutUrlCache(): void {
  cache.clear();
}

/**
 * 短い決済リンクの転送先（決済画面のURL）を調べる。調べられなければ null。
 * 転送先が UnivaPay の決済画面でなければ使わない（null）。
 */
export async function resolveUnivapayLink(
  linkUrl: string,
  now: number = Date.now(),
): Promise<string | null> {
  // すでに決済画面そのもののURLなら、調べる必要はない
  if (isUnivapayCheckoutUrl(linkUrl)) return linkUrl;

  const hit = cache.get(linkUrl);
  if (hit) {
    const ttl = hit.resolved ? CACHE_TTL_MS : FAILURE_BACKOFF_MS;
    if (now - hit.at < ttl) return hit.resolved;
  }

  let resolved: string | null = null;
  try {
    const res = await fetch(linkUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
      headers: { 'User-Agent': 'ThreadsStudio/1.0 (checkout link resolver)' },
    });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      const abs = new URL(location, linkUrl).toString();
      if (isUnivapayCheckoutUrl(abs)) {
        resolved = abs;
      } else {
        console.warn(`[Checkout] 決済リンクの転送先が UnivaPay の決済画面ではないため使いません: ${checkoutUrlForLog(abs)}`);
      }
    } else {
      console.warn(`[Checkout] 決済リンクの転送先を調べられませんでした（status=${res.status}）`);
    }
  } catch (e) {
    console.warn(`[Checkout] 決済リンクの転送先を調べられませんでした: ${(e as Error)?.name ?? 'error'}`);
  }

  if (cache.size >= CACHE_MAX && !cache.has(linkUrl)) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(linkUrl, { resolved, at: now });
  return resolved;
}

/**
 * 申し込みで開くURLを作る。
 * - emailPrefilled=true：決済画面のメールアドレス欄に登録メールアドレスが入った状態で開く
 * - emailPrefilled=false：今までどおりの決済リンク（利用者が自分で入力する）
 */
export async function buildCheckoutUrl(
  linkUrl: string,
  email: string | null | undefined,
): Promise<{ url: string; emailPrefilled: boolean }> {
  if (!email) return { url: linkUrl, emailPrefilled: false };
  const resolved = await resolveUnivapayLink(linkUrl);
  const prefilled = resolved ? withPrefilledEmail(resolved, email) : null;
  if (!prefilled) return { url: linkUrl, emailPrefilled: false };
  return { url: prefilled, emailPrefilled: true };
}

/**
 * メール・管理画面・お支払いエラーの案内など、申し込みボタン以外の入口で使う。
 * 決済リンクが無ければ null。何があっても止めない（失敗したら、もとのリンクをそのまま返す）。
 */
export async function buildCheckoutUrlSafe(
  linkUrl: string | null | undefined,
  email: string | null | undefined,
): Promise<{ url: string | null; emailPrefilled: boolean }> {
  if (!linkUrl) return { url: null, emailPrefilled: false };
  try {
    return await buildCheckoutUrl(linkUrl, email);
  } catch (e) {
    console.warn(`[Checkout] 事前入力のURLを作れませんでした: ${(e as Error)?.name ?? 'error'}`);
    return { url: linkUrl, emailPrefilled: false };
  }
}

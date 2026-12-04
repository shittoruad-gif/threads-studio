/**
 * Threads連携でつまずいたときの「何が起きたか・どうすればよいか」を、お客様の言葉で返す（2026-12-04）。
 *
 * ★なぜ要るか：これまでは Threads から返ってきた英語のエラー（"Failed to exchange code for token: {...}"）を
 *   そのまま数秒の小さな表示（toast）に出していた。お客様は読めず、消えたあと何もできずに止まる。
 *   運営にも知らせが無く、止まったことに気づけなかった（12/4 三上様「エラーが起きる所は事前に解決」）。
 *
 * kind:
 *   expired      … 連携の受け付け（認可コード）が使い済み・期限切れ。押し直せば通る
 *   denied       … Threads の画面で「キャンセル」した
 *   limit        … ご契約の連携数の上限
 *   our_side     … こちらの設定の不具合（redirect_uri・アプリの資格情報）。お客様の操作では直らない
 *   network      … 通信の一時的な失敗
 *   unknown      … それ以外
 */
export type ConnectErrorKind = 'expired' | 'denied' | 'limit' | 'our_side' | 'network' | 'unknown';

export type ConnectErrorView = {
  kind: ConnectErrorKind;
  /** 見出し（1行） */
  title: string;
  /** 次にしていただくこと */
  action: string;
  /** 運営へ知らせるべきか（お客様の操作だけでは直らない／原因が分からない） */
  notifyOwner: boolean;
};

const VIEWS: Record<ConnectErrorKind, Omit<ConnectErrorView, 'kind'>> = {
  expired: {
    title: '連携の受け付けが切れていました',
    action: 'お手数ですが、もう一度「Threadsと連携する」を押してください。Threadsの画面が出たら、そのまま続けて最後まで進めてください（途中で長く置くと切れます）。',
    notifyOwner: false,
  },
  denied: {
    title: 'Threadsの画面でキャンセルされました',
    action: 'もう一度「Threadsと連携する」を押し、Threadsの画面では青いボタン（「〇〇として続行」）を押してください。ボタンの名前がお店のアカウントになっているかも確かめてください。',
    notifyOwner: false,
  },
  limit: {
    title: 'ご契約でつなげるアカウントの数を超えています',
    action: '使わないアカウントの連携を外すか、運営までご相談ください。',
    notifyOwner: true,
  },
  our_side: {
    title: 'こちら側の不具合で、連携を終えられませんでした',
    action: '申し訳ありません。運営に自動で知らせました。直り次第LINEでお知らせしますので、そのままお待ちください。',
    notifyOwner: true,
  },
  network: {
    title: 'Threadsとの通信がうまくいきませんでした',
    action: '少し時間をおいて、もう一度「Threadsと連携する」を押してください。',
    notifyOwner: false,
  },
  unknown: {
    title: '連携を終えられませんでした',
    action: 'もう一度「Threadsと連携する」を押してください。それでも同じ表示が出るときは、この画面のスクリーンショットをLINEでお送りください。運営にも知らせています。',
    notifyOwner: true,
  },
};

/** 生のエラー文（サーバーの例外・Threadsが戻り先に付けた ?error=）を、お客様向けの案内に直す */
export function explainConnectError(raw: string | null | undefined): ConnectErrorView {
  const s = String(raw ?? '').toLowerCase();
  let kind: ConnectErrorKind = 'unknown';
  if (/access_denied|user_denied|permissions error|canceled|cancelled/.test(s)) kind = 'denied';
  else if (/上限|limit/.test(s) && /連携|account/.test(s)) kind = 'limit';
  else if (/has been used|has expired|expired|code was already|invalid verification code|verification code|authorization code/.test(s)) {
    // redirect_uri の食い違いも "Error validating verification code" で返る。こちらは押し直しても直らない
    kind = /redirect_uri/.test(s) ? 'our_side' : 'expired';
  }
  else if (/redirect_uri|invalid_client|client secret|client_id|app secret|invalid platform app/.test(s)) kind = 'our_side';
  else if (/fetch failed|network|timeout|timed out|econn|socket|503|502|504|temporarily/.test(s)) kind = 'network';
  return { kind, ...VIEWS[kind] };
}

/** 運営への知らせの1行（お客様の名前は呼び出し側で足す。生のエラーは長すぎないように切る） */
export function connectErrorOwnerNote(p: { userId: number; storeName: string | null; kind: ConnectErrorKind; raw: string; device: string }): { title: string; content: string } {
  const raw = p.raw.replace(/\s+/g, ' ').slice(0, 300);
  return {
    title: `Threads連携の失敗：${p.storeName ?? '(店名なし)'}`,
    content: `user ${p.userId}・${p.device}\n種類：${p.kind}\n中身：${raw}\nお客様の画面には「${VIEWS[p.kind].title}」と案内済み。`,
  };
}

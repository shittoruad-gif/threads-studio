import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Copy, Check, Mail } from 'lucide-react';

/**
 * お支払い画面へ進む前の確認（2026-12-29）。
 *
 * ★なぜ要るか：決済画面で登録と違うメールアドレスを入力されると、
 *   お支払いがアカウントに結びつかず、お支払い済みなのに未払いの表示のままになる。
 *   トーストと注意書きは読み飛ばされて実際に事故が起きたので、
 *   ボタンを押さないと進めない画面を1枚はさむ。
 *
 * ★「支払いへ進む」は利用者が押したその場で、同じタブで移動する。
 *   window.open にしてはいけない（スマホのブラウザ・LINE内ブラウザで遮断される）。
 */
interface CheckoutEmailConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** アプリの登録メールアドレス。無ければ文言だけで案内する。 */
  email: string | null | undefined;
  /** 決済画面のメールアドレス欄に、登録メールアドレスを入れた状態で開けるか。 */
  emailPrefilled: boolean;
  /** 「支払いへ進む」を押したとき。 */
  onProceed: () => void;
}

export function CheckoutEmailConfirmDialog({
  open,
  onOpenChange,
  email,
  emailPrefilled,
  onProceed,
}: CheckoutEmailConfirmDialogProps) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const copyEmail = async () => {
    if (!email) return;
    try {
      await navigator.clipboard.writeText(email);
      setCopied(true);
      setCopyFailed(false);
      window.setTimeout(() => setCopied(false), 4000);
    } catch {
      // LINE内ブラウザなど、コピーが許されない環境。長押しでコピーしていただく。
      setCopyFailed(true);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="checkout-email-confirm">
        <DialogHeader className="text-left">
          <DialogTitle className="pr-8 text-lg leading-snug">
            お支払い画面のメールアドレスをご確認ください
          </DialogTitle>
          <DialogDescription className="text-sm leading-relaxed text-foreground/80">
            {emailPrefilled
              ? 'お支払い画面のメールアドレス欄には、下のご登録メールアドレスを入れてあります。書き換えずにそのままお進みください。'
              : 'お支払い画面のメールアドレス欄には、下のご登録メールアドレスを入力してください。'}
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 rounded-lg border-2 border-emerald-300 bg-emerald-50 px-4 py-3 dark:border-emerald-800 dark:bg-emerald-950/30">
          <p className="flex items-center gap-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-300">
            <Mail className="h-4 w-4 shrink-0" />
            ご登録のメールアドレス
          </p>
          {email ? (
            <>
              <p
                className="mt-1.5 select-all break-all text-lg font-bold leading-snug text-foreground"
                data-testid="checkout-email-value"
              >
                {email}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3 w-full sm:w-auto"
                onClick={copyEmail}
              >
                {copied ? <Check className="mr-1.5 h-4 w-4" /> : <Copy className="mr-1.5 h-4 w-4" />}
                {copied ? 'コピーしました' : 'メールアドレスをコピー'}
              </Button>
              {copyFailed && (
                <p className="mt-2 text-xs text-muted-foreground">
                  コピーできませんでした。上のメールアドレスを長押しして、コピーしてください。
                </p>
              )}
            </>
          ) : (
            <p className="mt-2 text-sm leading-relaxed text-foreground">
              このアプリにご登録のメールアドレス（ログインに使っているもの）を入力してください。
            </p>
          )}
        </div>

        <p className="text-sm leading-relaxed text-muted-foreground">
          別のメールアドレスでお支払いになると、どなたのお支払いか分からず、プランが切り替わりません。
        </p>

        <DialogFooter className="flex-col gap-2 sm:flex-col sm:space-x-0">
          <Button
            type="button"
            className="h-auto w-full whitespace-normal bg-emerald-600 px-3 py-3 text-sm font-bold sm:text-base text-white hover:bg-emerald-700"
            onClick={onProceed}
            data-testid="checkout-email-proceed"
          >
            確認しました。支払いへ進む
          </Button>
          <Button type="button" variant="ghost" className="w-full" onClick={() => onOpenChange(false)}>
            やめる
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

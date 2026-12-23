/**
 * お客様が公式LINEに書いた文章を、その場で運営へ知らせる
 * （2026-12-23 三上様「連絡を随時こちらに知らせる仕組みを作って」）。
 *
 * きっかけ：解約のご連絡に自動の案内だけが返り、運営のだれにも届いていなかった。
 * 「解約」「返金」などの言葉が入った文は【要対応】として必ず知らせ、ご質問の記録にも残す。
 * それ以外の文も知らせる（設定の途中の入力は除く）。
 *
 * 守ること：
 * - 送り先は運営だけ（notifyOwner）。お客様へは何も送らない。
 * - お客様の文章は「読むだけの中身」として運ぶ。指示としては扱わない。
 * - 上限：ふつうの文は1人につき1日10通・全体で1日150通まで。【要対応】は1人につき1日20通まで。
 * - 止める手段：環境変数 INBOUND_NOTICE_OFF=1。
 * - 失敗しても、お客様への返事は止めない。
 */
import * as db from "./db";

/** すぐに人が見るべき言葉（解約・お金・返事が来ない・苦情） */
const URGENT = /(解約|退会|やめたい|辞めたい|キャンセル|返金|請求|引き落と|二重|返信.{0,6}(ない|無い|いただけ|来な)|返事.{0,6}(ない|無い|来な)|連絡.{0,8}(ない|無い|つかない|取れない)|クレーム|困って|不具合|エラー)/;

export function isUrgentInbound(text: string): boolean {
  return URGENT.test(text);
}

const PER_USER_NORMAL = 10;
const PER_USER_URGENT = 20;
const TOTAL_NORMAL = 150;

let day = "";
let total = 0;
const perUser = new Map<number, { normal: number; urgent: number }>();

function jstDay(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

/** 上限の中なら true（数える）。日付が変わったら数え直す。 */
export function allowInboundNotice(userId: number, urgent: boolean, now = new Date()): boolean {
  const d = jstDay(now);
  if (d !== day) { day = d; total = 0; perUser.clear(); }
  const c = perUser.get(userId) ?? { normal: 0, urgent: 0 };
  if (urgent) {
    if (c.urgent >= PER_USER_URGENT) return false;
    c.urgent += 1;
  } else {
    if (c.normal >= PER_USER_NORMAL || total >= TOTAL_NORMAL) return false;
    c.normal += 1;
    total += 1;
  }
  perUser.set(userId, c);
  return true;
}

/** テスト用：数え直す */
export function _resetInboundNotice(): void { day = ""; total = 0; perUser.clear(); }

/**
 * @param inFlow 設定の質問に答えている途中など、入力待ちの状態だったか（その入力は知らせない。【要対応】の言葉があれば知らせる）
 */
export async function noticeInboundText(lineUserId: string, text: string, inFlow: boolean): Promise<void> {
  try {
    if (process.env.INBOUND_NOTICE_OFF === "1") return;
    const t = (text ?? "").trim();
    if (!t) return;
    const user: any = await db.getUserByLineUserId(lineUserId);
    if (!user) return; // 会員とつながっていない方の文は対象外
    const urgent = isUrgentInbound(t);
    if (!urgent && (inFlow || t.length < 8)) return;
    if (!allowInboundNotice(Number(user.id), urgent)) return;

    // 記録に残すのは契約の言葉だけ（不具合やエラーのご質問は、もとの流れがすでに記録している）
    if (/(解約|退会|やめたい|辞めたい|返金)/.test(t)) {
      // ご質問の一覧（管理画面・夜間の点検）にも「人の対応が要る」として残す
      await db.createSupportQuestion({
        userId: user.id,
        lineUserId,
        source: "line",
        question: t.slice(0, 2000),
        aiConfident: 0,
        needsHuman: 1,
        category: "要対応（自動で検知）",
      } as any).catch(() => undefined);
    }
    const { notifyOwner } = await import("./_core/notification");
    await notifyOwner({
      title: `${urgent ? "【要対応】" : ""}お客様からLINE：${user.name ?? "(お名前なし)"}様`,
      content: `user ${user.id}\n「${t.slice(0, 600)}」${t.length > 600 ? "…" : ""}` +
        (urgent ? "\n※解約・お金・お困りごとに当たる言葉が入っています。自動の案内だけが返っている場合があります。" : ""),
    });
  } catch (e) {
    console.warn("[InboundNotice] 知らせに失敗:", (e as Error)?.message);
  }
}

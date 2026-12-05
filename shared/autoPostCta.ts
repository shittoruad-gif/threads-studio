/**
 * 自動投稿の末尾に付けるCTA（行動喚起）の組み立て。
 *
 * かつてCTAは
 *   「初回体験のご相談は、プロフィールのリンクからLINEへどうぞ😊」
 * という固定文だった。これは登録内容に関係なく出るため、
 *
 *   - 公式LINEを持っていない店舗が「LINEへどうぞ」と案内してしまう
 *   - 来店型でない事業者（Web制作・広告運用等）が「初回体験」と案内してしまう
 *
 * という、事実と違う誘導が実際に発生した（2026-08-22 検出。
 * 株式会社しっとる＝LINE未開設、たきもと鍼灸整骨院＝リンク未登録の2件）。
 *
 * ここでは**登録されているリンクの種類だけ**を根拠にCTAを決める。
 * 案内できる先が1つも登録されていなければ、CTAは付けない。
 * 誘導先が無いのに誘導するより、CTAが無いほうが害が小さい。
 */

import { parseProjectLinks, getPrimaryLink, type ProjectLink } from './projectLinks';
import { isLocalCatchmentBusiness } from './businessScope';

export interface CtaSourceProject {
  /** projects.id（お店ごとの言い方を決めてあるとき CTA_TEXT_BY_PROJECT を引く） */
  id?: string | null;
  links?: string | null;
  /** 旧形式の単一URL（linksが空のときだけ見る） */
  ctaLink?: string | null;
  businessType?: string | null;
  /** 'personal'=個人ブランディングモード（来店・予約の言葉を使わない） */
  mode?: string | null;
}

/** 相談の呼び方。来店型は「ご相談・ご予約」、それ以外は「ご相談」 */
function consultWord(isLocal: boolean): string {
  return isLocal ? 'ご相談・ご予約' : 'ご相談';
}

/**
 * 投稿末尾のCTA文を作る。案内先が無ければ null（CTAなし）。
 *
 * @param project 店舗のリンク登録状況
 */
/**
 * お店ごとの案内の一文（運営が足す・夜間に反映）。案内先（公式LINE）が登録されているときだけ使う。
 * 2026-12-05：オンラインのカウンセリングを全国へ広げたいお店。体のお店に一律で出る「ご相談・ご予約は」の
 * 「ご予約」（来店の予約に読める）を外し、オンラインで全国から相談できることを伝える。
 */
export const CTA_TEXT_BY_PROJECT: Readonly<Record<string, string>> = {
  line_mx8sd9c6vd0xt6: 'オンラインのご相談は、プロフィールのリンクから公式LINEへどうぞ。\n全国どこからでもご相談いただけます。',
};

export function buildCtaText(project: CtaSourceProject): string | null {
  const links: ProjectLink[] = parseProjectLinks(project.links);
  const custom = project.id ? CTA_TEXT_BY_PROJECT[String(project.id)] : undefined;
  if (custom && links.some((l) => l.type === 'line' && !!l.url)) return custom;
  const personal = project.mode === 'personal';
  const isLocal = !personal && isLocalCatchmentBusiness(project.businessType);
  // ★お客様が「いちばん来てほしい先」を選ばれている場合は、それに従う。
  //   固定投稿と毎日の投稿で誘導先がバラバラになるのを防ぐ。
  const primary = getPrimaryLink(links);
  const has = (t: string) => (primary ? primary.type === t : links.some((l) => l.type === t && !!l.url));

  // 1. 公式LINE がある場合だけ、LINEへ案内する
  if (has('line')) {
    if (personal) {
      // 個人ブランディング: 来店・予約の言葉を使わず、続きを読む導線として案内
      return 'もっと詳しい話は、プロフィールのリンクから公式LINEでお届けしています😊';
    }
    return `${consultWord(isLocal)}は、プロフィールのリンクから公式LINEへどうぞ😊\n無理な勧誘はありません。`;
  }

  // 2. ネット予約がある場合（個人モードでは予約導線を出さない）
  if (!personal && has('reservation')) {
    return 'ご予約は、プロフィールのリンクからどうぞ😊\n空き状況はその場でご確認いただけます。';
  }

  // 3. その他のリンク（HP・Instagram等）、または旧形式の単一URL
  if (links.length > 0 || (project.ctaLink && project.ctaLink.trim())) {
    return '詳しくは、プロフィールのリンクからご覧ください😊';
  }

  // 4. 案内できる先が無い。存在しない窓口へ誘導しないため、CTAは付けない
  return null;
}

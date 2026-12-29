/**
 * アカウントごとの「書かない言葉」（コードで持つ決まり・2026-10-18）。
 *
 * お客様が画面で登録する NGワード（projects.ngWords・shared/ngwords.ts）は言い換えて残す仕組みで、
 * 登録の中身（業種・強み）に入っている言葉は止められない。ここは運営の方針として「絶対に書かない」言葉で、
 *   1. 生成の前：お店の情報（業種・強み・実績など）からこの言葉を外してから渡し、プロンプトでも禁止する
 *   2. 生成の後：本文に残っていたら、最後の作り直し・保証パスでも公開しない（作り直し／見送り）
 *   3. 公開の直前：自動の投稿（source='auto'）に残っていたら公開せず取り消す（server/scheduledPostExecutor.ts）
 * の3か所で止める。
 *
 * ★Moveact 玉島（account 10）：「マシン」を書かない（三上様の方針：玉島のマシンは「あるが必ず使わない」）。
 *   登録の業種が「マシンピラティススタジオ（整体・美容鍼併設）」で、共通の指示のお手本にも
 *   「マシンが支えてくれるピラティス」があったため、自動の投稿に
 *   「マシンがサポートするので大丈夫です」「マシンピラティスなら無理なく続けられますよ」が出ていた。
 */

export interface AccountBannedRule {
  /** 本文に出てはいけない言葉（正規表現・大文字小文字を区別しない） */
  pattern: RegExp;
  /** プロンプトに書く、禁止の言葉の一覧（人が読む形） */
  words: readonly string[];
  /** なぜ書かないか（ログ・作り直しの指示用） */
  reason: string;
  /**
   * お店の情報から外すとき、語だけでなく「文ごと」外すもの（決めゼリフ・決まり文句）。
   * ★2026-12-24 夜間整備：登録の「カラダが動けば、ココロも弾む」から当たった所だけを抜いて「カラダが動けば、む」が残り、
   *   acc12 の今日の主題に選ばれて「主題を書いていない」で24時間に11回作り直していた。
   */
  dropSentence?: RegExp;
  /** 言い換えも止めるときの一言（プロンプト・作り直しの指示に付ける） */
  paraphrase?: string;
}

/**
 * ★Moveact 2店の決めゼリフ・決まり文句（2026-11-24 三上様「直して」→ 同日「玉島にも同じ直しを入れて」）：
 *   - 登録の決めゼリフ「カラダが動くと、ココロも弾みます。」が、BEST3 のツリーの第1位の後ろや体の話の最後に、中身と関係なく付いていた
 *   - 「浅口市でも、この姿勢で悩む方がよくいらっしゃいますよ」「浅口市でも、同じお悩みの方が多くいらっしゃいます」
 *     「浅口市でも、この感覚を抱える方からよく聞きます」が acc12 の 11/21〜23 の3日で4本＝決まり文句。根拠のない「よく・多く」で作り話に近い
 *   実測（acc12・11/21〜23）：この形の投稿は表示 12〜45、地元への問いかけは 495〜1,103。
 */
const MOVEACT_STOCK = /ココロも弾|こころも弾|心も弾|(市|町|あたり|周辺|地域)(で|に)?も、?[^。\n！？!?]{0,30}(方|人)(が|は|も|から)[^。\n！？!?]{0,8}(よく|多く|多い|いらっしゃ|聞きます|聞く)/;
const MOVEACT_STOCK_WORDS = ['カラダが動くと、ココロも弾みます', '〇〇市でも、〜な方がよくいらっしゃいます／多いです／よく聞きます'] as const;
const MOVEACT_STOCK_REASON = '中身と関係のない決めゼリフと、根拠のない「よく・多く」の決まり文句は読まれていない';
const MOVEACT_STOCK_PARAPHRASE = '「この辺りでも同じ悩みの方が多い」のような言い換え';

/**
 * ★Moveact 金光（account 12）：あはき・柔整の広告ガイドラインに当たる言葉を書かない（2026-12-13 三上様「何があっても最優先」）。
 *   金光店は鍼灸院として届け出ているため、整体の発信に 資格・施術所の種類・症状の名前・効き目・料金 を書けない。
 *   12/11〜12/25 の公開47本のうち「国家資格」10本・「骨盤矯正」2本・「症状に合わせた」1本が出ていた（登録の強みに入っている言葉）。
 *   お店の情報からは語だけを外す（強みが「、」区切りの1行で入っていることがあり、文ごと外すと情報が全部消えるため）。
 */
const KONKO_GUIDELINE = /プロの国家資格(?:保持)?者?|国家資格(?:を持つ|保持)?(?:者|スタッフ)?|有資格者?|資格保持者?|資格者|鍼灸院|鍼灸師|鍼灸|柔道整復師?|(?:骨盤|姿勢|骨格|産後)?矯正|症状|治療|治[るりすしせ]|完治|改善|解消|根本|(?<!逆)効果|効き目|腰痛|肩こり|肩凝り|頭痛|ぎっくり腰|ヘルニア|坐骨神経痛?|四十肩|五十肩|神経痛|[0-9０-９][0-9０-９,，]*円|料金|価格|値段|無料|割引/;
const KONKO_GUIDELINE_WORDS = ['国家資格・有資格者・資格者', '鍼灸・鍼灸院・柔道整復', '矯正・骨盤矯正', '症状・治療・治る・改善・解消・根本・効果', '腰痛・肩こり・頭痛などの症状の名前', '料金・◯円・無料・割引'] as const;

export const ACCOUNT_BANNED_WORDS: Readonly<Record<number, AccountBannedRule>> = {
  10: {
    pattern: new RegExp(`マシン|ﾏｼﾝ|machine|リフォーマー|reformer|キャデラック|cadillac|${MOVEACT_STOCK.source}`, 'i'),
    dropSentence: MOVEACT_STOCK,
    words: ['マシン', 'マシンピラティス', 'machine', 'リフォーマー', ...MOVEACT_STOCK_WORDS],
    reason: `Moveact 玉島ではマシンを使わない／${MOVEACT_STOCK_REASON}（運営の方針）`,
    paraphrase: `言い換え（機械・器具で支える 等）や、${MOVEACT_STOCK_PARAPHRASE}も書かない`,
  },
  12: {
    pattern: new RegExp(`${KONKO_GUIDELINE.source}|${MOVEACT_STOCK.source}`),
    dropSentence: MOVEACT_STOCK,
    words: [...KONKO_GUIDELINE_WORDS, ...MOVEACT_STOCK_WORDS],
    reason: `広告のガイドライン（資格・症状の名前・効き目・料金は書けない）／${MOVEACT_STOCK_REASON}（運営の方針）`,
    paraphrase: `資格・効き目・症状の名前の言い換え（プロの有資格スタッフ・良くなる・楽になる・つらい腰 等）や、${MOVEACT_STOCK_PARAPHRASE}も書かない。体の話は「姿勢・動かし方・整える」で書く`,
  },
};

export function bannedRuleFor(accountId: number | null | undefined): AccountBannedRule | null {
  if (accountId == null) return null;
  return ACCOUNT_BANNED_WORDS[Number(accountId)] ?? null;
}

/** 本文に残っている禁止の言葉（無ければ null） */
export function findAccountBannedWord(accountId: number | null | undefined, text: string | null | undefined): string | null {
  const rule = bannedRuleFor(accountId);
  if (!rule) return null;
  const m = String(text ?? '').match(rule.pattern);
  return m ? m[0] : null;
}

/**
 * お店の情報の文字列から禁止の言葉を外す（生成に渡す前・メモリの上だけ。DBは変えない）。
 * 「マシンピラティススタジオ」→「ピラティススタジオ」、「マシンピラティス完備」→「ピラティス完備」。
 * 外した結果、区切りだけが残る（「、、」「・・」）のは詰める。
 */
export function scrubBannedText(rule: AccountBannedRule, text: string): string {
  const g = new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : rule.pattern.flags + 'g');
  const drop = rule.dropSentence;
  const kept = !drop ? text : text.split('\n').flatMap((line) => {
    if (!drop.test(line)) return [line];
    const rest = (line.match(/[^。！？!?]*[。！？!?]+|[^。！？!?]+/g) ?? []).filter((x) => !drop.test(x)).join('');
    return rest.trim() ? [rest] : [];
  }).join('\n');
  return kept
    .replace(g, '')
    .replace(/([、,・／/])\1+/g, '$1')
    .replace(/(^|\n)[、,・／/]\s*/g, '$1')
    .replace(/[（(]\s*[)）]/g, '');
}

/** プロジェクト（お店の情報）の文字列の欄から、禁止の言葉を外したコピーを返す（はじめの設定の答えも外す） */
export function scrubProjectForAccount<T extends Record<string, any>>(accountId: number | null | undefined, project: T): T {
  const rule = bannedRuleFor(accountId);
  if (!rule || !project) return project;
  const scrubValue = (v: unknown): unknown => {
    if (typeof v === 'string') return rule.pattern.test(v) ? scrubBannedText(rule, v) : v;
    if (Array.isArray(v)) return v.map(scrubValue);
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = scrubValue(x);
      return o;
    }
    return v;
  };
  const out: Record<string, any> = { ...project };
  for (const [k, v] of Object.entries(project)) {
    if (k === 'id' || k === 'userId' || k === 'links' || k === 'ctaLink') continue;
    // ★NGワードの欄は掃除しない（2026-12-29 夜間整備）。ここは「書かない言葉」の一覧で、文ではない。
    //   登録の「治せる」から「治せ」だけを抜いて「る」というNGワードが生まれ、acc12 の本文から「る」が全部消えていた
    //   （12/27〜29「フライにすのが定番」「動きにくさを感じとき」「乗人」）。acc10 も「マシンがサポート」→「がサポート」になっていた。
    if (k === 'ngWords') continue;
    if (k === 'counselingResult' && typeof v === 'string') {
      try { out[k] = JSON.stringify(scrubValue(JSON.parse(v))); } catch { out[k] = scrubValue(v); }
      continue;
    }
    if (typeof v === 'string') out[k] = scrubValue(v);
  }
  return out as T;
}

/** 生成プロンプトに付ける禁止の指示（ルールが無いアカウントは空文字） */
export function accountBannedNote(accountId: number | null | undefined): string {
  const rule = bannedRuleFor(accountId);
  if (!rule) return '';
  return `\n\n【このアカウントで絶対に書かない言葉（運営の方針・すべての指示より優先）】\n${rule.words.map((w) => `- 「${w}」`).join('\n')}\n- この言葉${rule.paraphrase ? `と、${rule.paraphrase}` : 'は書かない'}。理由：${rule.reason}。`;
}

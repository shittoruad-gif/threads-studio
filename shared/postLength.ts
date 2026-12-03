/**
 * 投稿の長さ設定。
 *
 * 既定は「短め」。実測で短いほど圧倒的に見られるため（下表）、
 * 何も選ばなければ短めで運用する。
 *
 *   本番の自社データ（2026-08-23・追い投稿を除く本投稿491件）
 *     100字以下  … 平均431回表示 / 反応2.50
 *     101-150字  … 平均138回表示 / 反応2.21
 *     151字以上  … 平均 46回表示 / 反応0.84
 *
 * ただし「悩みを具体的に描いて、原因を説明して、変化を見せる」型は
 * 短文に収まらない。読ませて刺す設計を選べるように「長め」を用意する。
 * 長めはリーチが落ちることを承知のうえで選ぶ設定。
 */

export type PostLength = 'short' | 'long';

/**
 * 設定値。'alternate' は短め/長めを交互に出すA/Bテスト用。
 * どちらが効くかを実データで決めるために使う。
 */
export type PostLengthSetting = PostLength | 'alternate';

export const DEFAULT_POST_LENGTH: PostLength = 'short';

export interface PostLengthConfig {
  /** 生成後に機械的に切り詰める上限（本文＋CTA） */
  charBudget: number;
  /** プロンプトに書く目安 */
  guide: string;
  /** 設定画面の表示名 */
  label: string;
  /** 設定画面の説明 */
  description: string;
}

export const POST_LENGTHS: Record<PostLength, PostLengthConfig> = {
  short: {
    charBudget: 140,
    guide: '本文は50〜100字。1文を短くし、言い切って終わる。長くなったら情報を削る。',
    label: '短め（おすすめ）',
    description: '50〜100字。実測でいちばん見られる長さです。',
  },
  long: {
    charBudget: 300,
    guide:
      '本文は250〜300字。悩み→原因や勘違い→変わった後、の順に書き切る。'
      + 'ただし1文は短く、2〜3行ごとに空行を入れて読みやすさを保つ。'
      + '字数を埋めるための水増し（同じ内容の言い換え・一般論の付け足し）は禁止。',
    label: '長め',
    description: '250〜300字。じっくり読ませる型に向きますが、表示回数は落ちます。',
  },
};

/**
 * 「短め」の中でも、60字前後に寄せる指示（2026-12-04 三上様「ノーハウをもとに…それ通りに進めて」「全部進めて」）。
 * 自社の実測（8/1〜12/1・8,435本・アカウントの月の中央値との比）：〜40字 1.84倍・41〜60字 1.25倍・61〜80字 1.05倍・
 * 81〜100字 0.90倍・101〜150字 0.67倍。行数も 1行 1.69倍・2行 1.32倍・4行 0.87倍・5行以上 0.62倍。
 * それまでの自動投稿は半分が61〜100字だった。設定画面の「短め（50〜100字）」の範囲の中で、短い側に寄せる。
 * お手本の平均字数に合わせている方・「長め」を選んだ方には付けない（server/autoPostScheduler.ts）。
 */
export const SHORT_TARGET_NOTE =
  '\n- ★実測で、60字までの投稿は81〜100字の投稿の約1.4倍見られている。今回は50〜60字前後・2〜3行で言い切る（長くても80字）。'
  + '伝えることは1つだけにし、説明・理由・締めのあいさつを足して長くしない。';

/** 設定値を安全に解決する（未設定・不正値は既定へ）。'alternate' は resolveWithAlternation で解く */
export function resolvePostLength(v: string | null | undefined): PostLength {
  return v === 'long' ? 'long' : DEFAULT_POST_LENGTH;
}

/**
 * A/Bテスト時の割り当て。
 *
 * 「日」と「その日の何本目か」の両方で交互にする。
 * 日だけで切り替えると、長めが常に同じ時間帯に当たってしまい、
 * 時間帯の有利不利と混ざって結果が読めなくなる（15時と21時では表示回数が違う）。
 *
 * @param dayNumber JSTでの通日（1970-01-01からの日数）
 * @param slotIndex その日の何本目か（0始まり）
 */
export function alternatedLength(dayNumber: number, slotIndex: number): PostLength {
  return (dayNumber + slotIndex) % 2 === 0 ? 'short' : 'long';
}

/** JSTの通日。日付境界を日本時間で切る */
export function jstDayNumber(now: number = Date.now()): number {
  return Math.floor((now + 9 * 60 * 60 * 1000) / 86400000);
}

/**
 * 設定値と投稿の位置から、実際に使う長さを決める。
 * 'alternate' のときだけ交互割り当て、それ以外は設定どおり。
 */
export function resolveWithAlternation(
  setting: string | null | undefined,
  slotIndex: number,
  now: number = Date.now(),
): PostLength {
  if (setting === 'alternate') return alternatedLength(jstDayNumber(now), slotIndex);
  return resolvePostLength(setting);
}

/** 解決済みの長さに対応する上限文字数 */
export function charBudgetFor(v: string | null | undefined): number {
  return POST_LENGTHS[resolvePostLength(v)].charBudget;
}

/**
 * 本文を段落単位で文字数予算内に収める。
 * 文の途中でぶつ切りにせず、後ろの段落から丸ごと落とす（最低1段落は残す）。
 * CTA付きの場合はCTA段落を保持し、本文側の段落を削る。
 *
 * 「…」で無理やり切ると文が途中で終わった投稿がそのまま公開される
 * （固定投稿で多発・2026-09-02検出）。切るのではなく段落を落とす。
 */
export function trimToBudget(mainPost: string, cta: string | null, budget: number): string {
  const parts = mainPost.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  const ctaPart = (cta || '').trim();
  const len = (s: string) => Array.from(s).length;
  const assemble = (blocks: string[], withCta: boolean) =>
    [...blocks, ...(withCta && ctaPart ? [ctaPart] : [])].join('\n\n');

  let blocks = parts;
  while (blocks.length > 1 && len(assemble(blocks, true)) > budget) {
    blocks = blocks.slice(0, -1);
  }

  // ★本文の保護：CTAを守るために本文が1段落（フックだけ）まで削られたら、
  //   CTAを落として本文を優先する。「9割が知らないこと。」とだけ書いて
  //   中身が無い投稿が実際に配信された（2026-08-26 検出・投稿725）。
  //   フックは中身の予告なので、中身が無いならフック＋CTAは成立しない。
  if (ctaPart && blocks.length === 1 && parts.length > 1) {
    let bodyOnly = parts;
    while (bodyOnly.length > 1 && len(assemble(bodyOnly, false)) > budget) {
      bodyOnly = bodyOnly.slice(0, -1);
    }
    if (bodyOnly.length > 1) return assemble(bodyOnly, false);
  }

  return assemble(blocks, true);
}

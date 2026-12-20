/**
 * 同じ場面は7日あける（2026-12-21 岩根様 acc25「同じような内容ばかり」の見送りが続いた件）。
 *
 * きっかけ：はじめの設定で答えた「実際にあったお客様の場面」（n1Customer）が11個しかなく、
 * 「講演会で登壇される時のお着物」が6日で6回、「園遊会」が4回出た。
 * 同じ話の検査（R7 samePoint）は60回止めていたが、AIが作り直しても同じ場面に戻り、
 * 枠を空けないための最後の1回でそのまま出ていた。
 *
 * ここでは「登録された場面」の言葉を取り出し、直近の投稿に出た場面を数日書かせない。
 * AIは使わない（言葉の一致だけ）。対象は「同じような内容ばかり」で見送りが続いたお客様だけ
 * （呼び出し側で STRICT_SAME_SKIPS を見る）。業種を問わず、短い場面の行だけを使う。
 */

export const SCENE_COOLDOWN = {
  /** 同じ場面をあける日数 */
  days: 7,
  /** 「同じような内容ばかり」の見送りがこの回数以上（直近 skipDays 日）なら厳しくする */
  strictSameSkips: 2,
  skipDays: 30,
} as const;

const GENERIC = /^(お客様|お客さま|お客さん|方|人|女性|男性|主婦|会社員|学生|子ども|子供|高齢者|ご家族|家族|患者|患者様|ママ|パパ|[0-9０-９〜~-]+代)|代$|^(お店|当店|私|弊社)/;

/** 場面の1行から、本文と照らす言葉を取り出す（「園遊会に招待された方」→「園遊会」「園遊」） */
export function sceneWords(line: string): string[] {
  const s = String(line || '').replace(/[\s　・。、「」]/g, '');
  if (!s || Array.from(s).length > 24) return [];
  const m = s.match(/^(.{2,}?)(?:に|で|へ|の|を|が|から|まで)/);
  const head = (m ? m[1] : s);
  if (Array.from(head).length < 2 || Array.from(head).length > 8) return [];
  // 人の呼び名・年代は場面ではない（これを休ませると何も書けなくなる）
  if (GENERIC.test(head)) return [];
  const out = [head];
  const stem = head.replace(/[会席式]$/, '');
  if (stem !== head && Array.from(stem).length >= 2) out.push(stem);
  return out;
}

export interface Scene { label: string; words: string[] }

/** 登録された場面の一覧（改行・読点区切り）。同じ言葉の重複は除く */
export function registeredScenes(n1Customer: string | null | undefined): Scene[] {
  const seen = new Set<string>();
  const out: Scene[] = [];
  for (const line of String(n1Customer || '').split(/[\n\r、,／/]+/)) {
    const words = sceneWords(line);
    if (!words.length || seen.has(words[0]!)) continue;
    seen.add(words[0]!);
    out.push({ label: words[0]!, words });
  }
  return out;
}

const hit = (text: string, sc: Scene) => sc.words.some((w) => text.includes(w));

/** 直近の投稿に出た場面（＝今は書かせない場面） */
export function cooledScenes(scenes: readonly Scene[], recentTexts: readonly (string | null | undefined)[]): Scene[] {
  const joined = recentTexts.map((t) => String(t ?? '')).join('\n');
  return scenes.filter((sc) => hit(joined, sc));
}

/** 下書きが休ませている場面を書いていれば、その場面の名前 */
export function sceneRepeat(draft: string, cooled: readonly Scene[]): string | null {
  const t = String(draft || '');
  const sc = cooled.find((s) => hit(t, s));
  return sc ? sc.label : null;
}

/** 生成の指示に足す一文（先に避けさせて、作り直しを減らす） */
export function sceneCooldownNote(cooled: readonly Scene[], all: readonly Scene[]): string {
  if (!cooled.length) return '';
  const free = all.filter((s) => !cooled.includes(s)).map((s) => s.label);
  return `\n\n【この${SCENE_COOLDOWN.days}日に書いた場面（今回は書かない）】\n${cooled.map((s) => s.label).join('・')}\n`
    + `お店の方から「同じような内容ばかり」と言われています。上の場面には触れず、`
    + (free.length ? `まだ書いていない場面（${free.join('・')}）か、` : '')
    + `着物の種類の違い・よくいただくご質問・お手入れ・お店のことなど、別の話を書いてください。\n`;
}

export function sceneRetryHint(label: string): string {
  return `- 「${label}」はこの${SCENE_COOLDOWN.days}日に書いた場面。お店の方から「同じような内容ばかり」と言われているので、今回は「${label}」に触れず、まったく別の話を書く。`;
}

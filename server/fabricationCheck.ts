/**
 * 作り話チェックの通信部分（指示文・検証は shared/fabricationCheck.ts）。
 * 確認そのものが失敗したときは null を返す（呼び出し側は既存の機械ガードだけで判断する）。
 */
import { invokeLLM } from './_core/llm';
import {
  buildFabricationPrompt, parseFabricationResult, ruleBasedFabrications, mergeFabrications, FABRICATION_SCHEMA, FACTS_LIMIT, type FabricationItem,
} from '../shared/fabricationCheck';

/** 確認に使うモデル。失敗時は invokeLLM が既定のモデルでやり直す */
export const FABRICATION_CHECK_MODEL = 'gemini-3.8-flash';

export async function checkFabrication(draft: string, facts: string): Promise<FabricationItem[] | null> {
  // 料金・保証の言葉は機械で確実に拾う（AIの確認が失敗しても、これだけは必ず効く）
  const rule = ruleBasedFabrications(draft, facts);
  try {
    const res = await invokeLLM({
      purpose: 'fabrication_check',
      model: FABRICATION_CHECK_MODEL,
      temperature: 0,
      response_format: FABRICATION_SCHEMA,
      messages: [{ role: 'user', content: buildFabricationPrompt(draft, facts) }],
    });
    const ai = parseFabricationResult(String(res.choices[0]?.message?.content ?? ''), draft);
    if (ai === null) return rule.length > 0 ? rule : null;
    return mergeFabrications(ai, rule);
  } catch (e) {
    console.warn(`[fabricationCheck] 確認できませんでした: ${(e as Error)?.message?.slice(0, 200)}`);
    return rule.length > 0 ? rule : null;
  }
}

/**
 * 登録情報を1つの文字列にまとめる（ラベル付き・空は省く）。
 *
 * ★上限（FACTS_LIMIT）を超えるときは、末尾を切らずに「いちばん長い項目」から縮める（2026-12-03）。
 *   それまでは指示文の側で先頭から12,000字で切っていたため、はじめの設定の答えが長いお店
 *   （こうざき接骨院様・約10,700字）では、最後に並ぶ「ネタ帳の話」が丸ごと落ち、
 *   その日のネタ（読んだ方から届いた返信の話）まで「登録に無い出来事」として作り直しになっていた。
 */
export function factsText(parts: Array<[string, unknown]>, limit: number = FACTS_LIMIT): string {
  const items: Array<{ label: string; text: string }> = [];
  for (const [label, v] of parts) {
    if (v == null) continue;
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    const t = String(s).trim();
    if (!t || t === '[]' || t === '{}' || t === 'null') continue;
    items.push({ label, text: t });
  }
  const join = () => items.map((x) => `【${x.label}】\n${x.text}`).join('\n\n');
  // 長い項目から順に、次に長い項目の長さ（最低300字）まで縮める。短い項目（ネタ帳・実績など）は残る
  for (let guard = 0; guard < 50; guard++) {
    const over = join().length - limit;
    if (over <= 0) break;
    const sorted = [...items].sort((a, b) => b.text.length - a.text.length);
    const longest = sorted[0];
    if (!longest || longest.text.length <= 300) break;
    const second = sorted[1]?.text.length ?? 0;
    const need = longest.text.length - over;
    const target = Math.max(300, second < longest.text.length ? Math.max(need, second) : need);
    longest.text = longest.text.slice(0, target);
  }
  return join();
}

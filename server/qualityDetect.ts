/**
 * 出来上がった1本の文を読み、「出してはいけない不自然さ」があればその理由を返す（読み直し・見本集の試験で共通に使う）。
 * 2026-12-03 三上様「こういうのをこちらが提示する前に自動的に修正するようにして」。
 * 生成の途中の検査（server/autoPostScheduler.ts）と同じ部品を、出来上がった文に当てる。
 */
import { reviewCoherence } from "./coherenceReview";
import { findPlaceGreetingOpener, findVagueName } from "../shared/localTalk";

export interface QualityProblem { why: string; line: string; by: "placeGreeting" | "vagueName" | "coherence" }

export async function detectQualityProblem(
  text: string,
  ctx: { angle?: string | null; places?: readonly string[]; businessType?: string | null; votes?: number } = {},
): Promise<QualityProblem | null> {
  if (ctx.angle === "local_talk") {
    const g = findPlaceGreetingOpener(text, ctx.places ?? []);
    if (g) return { why: "地名＋季節のあいさつで始まる", line: g, by: "placeGreeting" };
    const v = findVagueName(text);
    if (v) return { why: "名前を伏せた言い方（あの・アレ）", line: v, by: "vagueName" };
  }
  // AIの判定は同じ文でも揺れる（12/3：同じ文が1回目は止まり2回目は通った）。読み直しでは votes 回読み、1回でも当たれば拾う
  for (let i = 0; i < Math.max(1, ctx.votes ?? 1); i++) {
    const co = await reviewCoherence(text, { businessType: ctx.businessType });
    if (co && !co.ok) return { why: co.problem, line: co.line, by: "coherence" };
  }
  return null;
}

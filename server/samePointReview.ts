/**
 * R7「同じ話の繰り返し」をAIに見させる関門（2026-12-02 三上様「同じような内容ばかりとのクレームが何回も上がっているので、そろそろ改善して」）。
 *
 * きっかけ（12/2 実測・見送りの理由「同じ」：10〜12月で acc25 6回・acc22/33 3回・acc38 1回・acc37 1回）：
 *  - 既存の検査（R2 書き出し・R3 同じ文・言い回しの使い回し）は「文字が同じか」しか見ない。
 *    言い回しを変えた同じコツ（acc38「布団の中で寝返り」5日で3本）・同じ質問（「腰が痛い時どうすれば」2日続けて）・
 *    同じ案内（acc25「お手入れに迷われたら」4本）・同じ問いかけの型（acc33「みなさんは、〜どんな〜が好きですか？」）が通っていた。
 *  - しかも比べる相手は直近10本だけ。1日3本だと約3日分で、4〜5日あけた同じ話は見えていなかった。
 *  - 文字2つ組の似ている度では、同じコツでも0.3〜0.4（ほかの話どうしと同じくらい）になり、数字で線を引けない。
 *
 * ここでは、直近14日（最大30本）の投稿と比べて「伝えていることが同じか」をAIに判定させる。
 * 数字は shared/repetitionRules.ts の samePoint が唯一の正。判定できないとき（API障害）は止めない。
 */
import { invokeLLM } from "./_core/llm";
import { REPETITION_RULES } from "../shared/repetitionRules";

export interface SamePointResult {
  same: boolean;
  /** 同じだった過去の投稿（プロンプトの番号・1始まり）。same=false なら 0 */
  index: number;
  /** 何が同じか（短く・作り直しの指示に使う） */
  point: string;
  /** 同じだった過去の投稿の本文（作り直しの指示に引用する） */
  matched: string | null;
}

const SCHEMA = {
  name: "same_point_review",
  schema: {
    type: "object",
    properties: {
      same: { type: "boolean", description: "新しい下書きが、過去の投稿のどれかと同じ話（同じコツ・同じ質問と答え・同じ主張・同じ案内・同じ問いかけ）なら true" },
      index: { type: "integer", description: "同じだった過去の投稿の番号。same=false なら 0" },
      point: { type: "string", description: "同じだった中身を20字ほどで（例：布団の中で寝返りをするコツ）。same=false なら空" },
    },
    required: ["same", "index", "point"],
    additionalProperties: false,
  },
  strict: true,
} as const;

const clip = (s: string, n: number) => Array.from(String(s || "").replace(/\s+/g, " ").trim()).slice(0, n).join("");

/** 比べる相手：重複を除き、最大 maxPosts 本（新しい順に渡すこと） */
export function samePointCandidates(posts: readonly (string | null | undefined)[], draft: string): string[] {
  const seen = new Set<string>();
  const key = (s: string) => s.replace(/\s+/g, "");
  const d = key(draft);
  const out: string[] = [];
  for (const p of posts) {
    const t = String(p ?? "").trim();
    if (Array.from(key(t)).length < 10) continue;
    if (key(t) === d || seen.has(key(t))) continue;
    seen.add(key(t));
    out.push(t);
    if (out.length >= REPETITION_RULES.samePoint.maxPosts) break;
  }
  return out;
}

export function samePointPrompt(draft: string, past: readonly string[], ctx: { businessType?: string | null; storeName?: string | null } = {}): string {
  const list = past.map((p, i) => `[${i + 1}] ${clip(p, 220)}`).join("\n");
  return `あなたはSNS運用の編集者です。${ctx.businessType || "お店"}${ctx.storeName ? `「${ctx.storeName}」` : ""}のThreadsに出す新しい下書きが、最近の投稿と「同じ話の繰り返し」になっていないかを判定してください。
読む人（お店のお客様・店主本人）が「また同じことを言っている」と感じるかが基準です。

【同じ話とみなすもの（言い回しが違っても同じ）】
- 同じコツ・同じ対処法を教えている（例：「布団の中で寝返り」を言葉を変えて何度も）
- 同じ質問を取り上げ、同じ答えをしている
- 同じ主張・同じ案内をしている（例：「お手入れに迷われたらご相談ください」を何度も）
- 同じ問いかけを、同じ型でしている（例：「〇〇で、どんな〜が好きですか？」と地名だけ変えて何度も）
- 同じ出来事・同じ場面の話をしている
- 下書きも過去の投稿も、実績（「〇〇市で12年」など）と「向き合ってきました」「寄り添っています」のようなあいさつだけでできていて、ほかに具体的な中身（コツ・場面・質問の答え・メニューの説明）が無い

【同じとみなさないもの】
- 店名・地名・業種・実績（創業年・年数）・決まったあいさつや署名が共通なだけ（どちらかに、それとは別の具体的な中身があるとき）
- 「ご相談ください」「プロフィールのリンクから」など、締めの案内が共通なだけ
- 同じ大きなテーマ（例：交通事故・腰痛・冬の寒さ）でも、教えている中身（具体的なコツ・答え・場面・出来事）が違う
- 季節の話題が共通なだけで、聞いていること・言っている中身が違う（例：「冬の飲み物」と「コタツかエアコンか」は別）

【最近の投稿（新しい順）】
${list}

【新しい下書き】
${clip(draft, 600)}

同じと答えるのは、読んだ人が「これ、前にも読んだ」とはっきり思う場合だけです。何が同じかを具体的に言えないとき・迷うときは same=false にしてください。`;
}

export function parseSamePoint(content: unknown, past: readonly string[]): SamePointResult | null {
  if (typeof content !== "string" || !content.trim()) return null;
  try {
    const j = JSON.parse(content);
    const idx = Number(j.index) || 0;
    const same = j.same === true && idx >= 1 && idx <= past.length;
    return { same, index: same ? idx : 0, point: same ? clip(String(j.point || ""), 40) : "", matched: same ? past[idx - 1]! : null };
  } catch {
    return null;
  }
}

/** 作り直しの指示（何がどの投稿と同じだったか） */
export function samePointRetryHint(r: SamePointResult): string {
  return `- 「${r.point || "この話"}」は最近の投稿（「${clip(r.matched || "", 40)}…」）と同じ話。言い回しを変えても同じに見える。今回はこの話・このコツ・この問いかけを書かず、まったく別のこと（別の質問・別の場面・別のお店の事実）を書く。`;
}

export async function reviewSamePoint(
  draft: string,
  recent: readonly (string | null | undefined)[],
  ctx: { businessType?: string | null; storeName?: string | null } = {},
  // 同じ日の投稿だけと比べるとき（shared/sameDayTopic.ts）は1本からでも見る
  minPosts: number = REPETITION_RULES.samePoint.minPosts,
): Promise<SamePointResult | null> {
  // 止める手段：本番の環境変数 SAME_POINT_REVIEW_OFF=1 で判定をやめる（判定の誤りで作り直しが増えたとき）
  if (process.env.SAME_POINT_REVIEW_OFF === "1") return null;
  const past = samePointCandidates(recent, draft);
  if (past.length < minPosts) return { same: false, index: 0, point: "", matched: null };
  try {
    const res: any = await invokeLLM({
      purpose: "same_point_review",
      reasoningEffort: "low",
      temperature: 0,
      messages: [{ role: "user", content: samePointPrompt(draft, past, ctx) }],
      outputSchema: SCHEMA as any,
    });
    return parseSamePoint(res?.choices?.[0]?.message?.content, past);
  } catch (e) {
    console.warn("[SamePointReview] 判定できませんでした（止めずに進めます）:", (e as Error)?.message);
    return null;
  }
}

/**
 * 生成の指示に足す「最近14日に書いた話」の一覧（先に避けさせて、作り直しとAIの呼び出しを減らす）。
 * 1本につき頭40字・最大20本。比べる相手が少ないときは足さない。
 */
export function samePointAvoidNote(posts: readonly (string | null | undefined)[]): string {
  const past = samePointCandidates(posts, "").slice(0, 20);
  if (past.length < REPETITION_RULES.samePoint.minPosts) return "";
  return `\n\n【最近14日に書いた話（同じ話を書かない）】\n以下は最近の投稿の書き出しです。言い回しを変えても、同じコツ・同じ質問・同じ案内・同じ型の問いかけは「また同じ」と読まれます。これらと違う話を書いてください。\n${past.map((p) => `- ${clip(p, 40)}`).join("\n")}\n`;
}

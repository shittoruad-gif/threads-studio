/**
 * 承認が予定時刻に間に合わなかったときの「ずらし方」（2026-09-11 三上様指示）。
 * 現場に出ている先生は予定時刻までに承認できないことが多い。
 *  - 承認待ちのまま時刻を過ぎた投稿は、その日の少し後ろの時間帯へずらす
 *  - 遅れて承認されたときは、7〜21時ならすぐ公開、それ以外は翌朝10時台に公開
 *
 * ★2026-09-21：19時以降に「翌朝10時台」へずらすのをやめた（null を返す＝ずらさない）。
 *   承認待ちのまま日をまたいだ投稿は、翌日 promoteSoftApprovedDuePosts が必ず見送りにする（R2）。
 *   それなのに翌朝へずらしていたため、朝6時の生成が「今日すでに1件ある」と数えて新規を作らず、
 *   その1件も昼に見送りになって、1日の公開が0件になっていた（香取様・実測）。
 *   ずらさずに置けば、日付が変わった時点で見送りになり、朝6時には新しい投稿が作られる。
 *   遅れて承認された場合は lateApprovalTime が別途「翌朝10時ごろ」に回すので、取りこぼさない。
 */
const JST = 9 * 3600 * 1000;

function jstParts(now: number) {
  const d = new Date(now + JST);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}

/** 翌朝10:00〜10:29 JST */
export function nextMorningJst(now: number, rand: () => number = Math.random): Date {
  const p = jstParts(now);
  return new Date(Date.UTC(p.y, p.m, p.day + 1, 10, Math.floor(rand() * 30)) - JST);
}

/**
 * 承認待ちのまま時刻を過ぎた投稿の、新しい予定時刻。
 * 19時以降は null（＝ずらさない。そのまま置いて、日付が変わったら見送りにする）。
 */
export function slideOverdueTime(now: number, rand: () => number = Math.random): { at: Date; label: string } | null {
  const p = jstParts(now);
  if (p.hour < 19) {
    // 2時間後の正時〜29分（21:29まで）
    const hour = Math.min(p.hour + 2, 21);
    const at = new Date(Date.UTC(p.y, p.m, p.day, hour, Math.floor(rand() * 30)) - JST);
    return { at, label: `今日の${hour}時台` };
  }
  return null;
}

/** 遅れて承認されたときの公開時刻 */
export function lateApprovalTime(now: number, rand: () => number = Math.random): { at: Date; label: string } {
  const p = jstParts(now);
  if (p.hour >= 7 && p.hour < 21) return { at: new Date(now), label: "まもなく" };
  return { at: nextMorningJst(now, rand), label: "明日の10時ごろに" };
}

/**
 * ★公開の直前に、同じアカウントの投稿どうしを最低 PUBLISH_MIN_GAP_MINUTES あける（2026-12-02 夜間整備）。
 *
 * 安全運用ルール（docs/safe-operation-rules.md）「投稿どうしは25分以上あける」は、時刻を決める側
 * （buildSameDaySlots・nudgeAwayFromOccupied）でしか守っていなかった。次の経路は間隔を見ずに時刻を置くため、
 * 直近30日で同じアカウントの0〜数分差の連投が約100組あった。
 *  - 自社アカウント（1日8〜10本）：時間帯の数より本数が多いと同じ時間帯に重ねて置く（12/2 acc12 10:28 に2本同時）
 *  - 遅れて承認：LINE・メール・画面のどの承認も「すぐ」か「翌朝10時台」に寄せるだけ
 *    （12/2 acc40 が夜にまとめて承認した2本が、どちらも 12/3 10:07 に入った）
 * 公開の直前に1か所で見れば、どの経路から来た投稿でも守れる。
 *
 * 直前の公開から間隔が足りなければ、ずらした先の時刻を返す（足りていれば null＝そのまま公開）。
 */
export const PUBLISH_MIN_GAP_MINUTES = 25;

export function deferForSpacing(now: Date, lastPublishedAt: Date | null | undefined, gapMinutes: number = PUBLISH_MIN_GAP_MINUTES): Date | null {
  if (!lastPublishedAt) return null;
  const next = lastPublishedAt.getTime() + gapMinutes * 60_000;
  if (now.getTime() >= next) return null;
  return new Date(next);
}

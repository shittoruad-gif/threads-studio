/**
 * 「押すだけ連携」のリンクを1本つくる（送信はしない・表示だけ）。
 *   eval "$(bash scripts/ops/prod-env.sh JWT_SECRET)" && npx tsx scripts/ops/connect-link.mts <userId> [有効時間(時間)]
 */
import { makeInviteToken, inviteUrl, INVITE_DEFAULT_HOURS } from "../../shared/connectInvite";
const userId = Number(process.argv[2]);
const hours = Number(process.argv[3] || INVITE_DEFAULT_HOURS);
const secret = process.env.JWT_SECRET || "";
if (!userId || !secret) { console.error("使い方: connect-link.mts <userId> [時間]（JWT_SECRET が必要）"); process.exit(1); }
console.log(inviteUrl(process.env.APP_BASE_URL || "https://threads-studio.com", makeInviteToken(userId, secret, { hours })));

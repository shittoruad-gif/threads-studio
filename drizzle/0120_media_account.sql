-- 写真・動画を「どのアカウント用か」で分けて預かる（2026-12-25 三上様・shared/mediaPosts.ts mediaUsableOnAccount）。
-- NULL＝行き先が決まっていない（アカウントが1つの方はそのまま使う・2つ以上の方は選ぶまで使わない）
ALTER TABLE `mediaItems` ADD COLUMN `threadsAccountId` int NULL;

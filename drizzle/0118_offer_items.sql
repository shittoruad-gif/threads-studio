-- 募集の投稿（2026-11-29 三上様指示・shared/offerPost.ts）。
-- お店の方がフォーム（/boshu）で入れた メニュー・時間・金額・人数・期限 を1件ずつ持つ。
-- 投稿の文はこの数字だけから作り、どの登録から作った投稿かを scheduledPosts.offerItemId で記録する。
-- status: active＝募集中／stopped＝止めた（お店の方が止めた・入れ直した・運営が止めた）
CREATE TABLE IF NOT EXISTS `offerItems` (
  `id` int AUTO_INCREMENT PRIMARY KEY,
  `userId` int NOT NULL,
  `projectId` varchar(50) NOT NULL,
  `threadsAccountId` int NOT NULL,
  `facts` text NOT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'active',
  `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `stoppedAt` timestamp NULL,
  KEY `idx_oi_project` (`projectId`, `status`)
);
--> statement-breakpoint
ALTER TABLE `scheduledPosts` ADD COLUMN `offerItemId` int NULL;

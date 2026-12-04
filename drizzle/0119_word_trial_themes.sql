-- 言葉の試し（2026-12-04・shared/wordTrial.ts）。お題と言い方3つを残す。投稿は scheduledPosts.experimentKey = word_<id>_<番号>
CREATE TABLE IF NOT EXISTS `wordTrialThemes` (
  `id` int AUTO_INCREMENT PRIMARY KEY,
  `threadsAccountId` int NOT NULL,
  `theme` varchar(120) NOT NULL,
  `wordings` text NOT NULL,
  `failedIndexes` varchar(40) NOT NULL DEFAULT '',
  `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY `word_trial_account_idx` (`threadsAccountId`, `createdAt`)
);

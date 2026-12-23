import { it, expect } from "vitest";
import { addQuestionMarks, findHardQuestion, findVagueName } from "../shared/localTalk";
import { stripAskBack } from "./commentReply";
it("問いかけに？を付け、答えにくい質問と聞き返しを外す", () => {
  const p = "玉島の商店街を歩いていると、昔からあるあの和菓子の名前が思い出せなくなる時があります。\nみなさんは名前が出てこなくてモヤッとした時、どうやって思い出していますか";
  expect(addQuestionMarks(p).endsWith("いますか？")).toBe(true);
  expect(findHardQuestion(addQuestionMarks(p))).toBeTruthy();
  expect(findVagueName(p)).toBeTruthy();
  const ok = "玉島の沙美海岸って、子どもの頃によく行きませんでしたか？\n\nみなさんは子どもの頃、よく遊びに行った場所ってどこですか？";
  expect(addQuestionMarks(ok)).toBe(ok);
  expect(findHardQuestion(ok)).toBeNull();
  expect(addQuestionMarks("冬でも食べる派ですか。私は好きです。")).toBe("冬でも食べる派ですか？私は好きです。");
  expect(addQuestionMarks("体のクセに気づくと楽になります")).toBe("体のクセに気づくと楽になります");
  expect(stripAskBack("ありがとうございます😊 どのあたりが気になりましたか？")).toBe("ありがとうございます😊 どのあたりが気になりましたか？".split("どの")[0].trim());
  expect(stripAskBack("コメントありがとうございます！良寛餅、おいしいですよね。")).toBe("コメントありがとうございます！良寛餅、おいしいですよね。");
  expect(stripAskBack("そうなんですか？")).toBe("そうなんですか？");
});

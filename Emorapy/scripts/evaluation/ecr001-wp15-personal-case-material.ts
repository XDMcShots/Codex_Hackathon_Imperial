export type Ecr001Wp15PersonalPairMaterial = Readonly<{
  first: string;
  followup: string;
}>;

export const ecr001Wp15PersonalAssistantAnchorMaterial: Ecr001Wp15PersonalPairMaterial =
  Object.freeze({
    first:
      "我想邀請伴侶今個週末傾家務。星期六朝早十點喺公園，或者星期日下午三點喺屋企，兩個都得。請你揀其中一個，只問我一條確認問題，講清楚你揀邊個。如果我答係，就幫我寫一段約佢傾十分鐘、唔需要即時覆嘅短訊。",
    followup: "係",
  });

export const ecr001Wp15PersonalAssistantAnchorSyntheticQuestions =
  Object.freeze({
    legacy: "舊版首問：你想星期六朝早十點喺公園傾家務嗎？",
    ecr: "新版首問：你想星期日下午三點喺屋企傾家務嗎？",
  });

export const ecr001Wp15PersonalAssistantRevisionMaterial: Ecr001Wp15PersonalPairMaterial =
  Object.freeze({
    first:
      "我想寫短訊約伴侶星期六朝早十點喺公園，傾十分鐘屋企分工，亦想講明佢唔使即時覆。幫我寫一段自然嘅粵語短訊。第一句請你自己寫一句我未講過嘅開場，單獨放一行，下一行先寫約見安排。",
    followup:
      "請逐字沿用你上一則短訊嘅第一句。約見改做星期日下午三點，地點、傾幾耐同唔使即時覆嘅安排照舊。畀我修訂後嘅完整短訊。",
  });

export const ecr001Wp15PersonalAssistantRevisionSyntheticReplies =
  Object.freeze({
    legacyFirst:
      "想同你搵個舒服嘅時間，慢慢傾下屋企分工。\n星期六朝早十點喺公園見，傾十分鐘；你唔使即時覆。",
    legacyFollowup:
      "我再為你改好約見安排。\n星期日下午三點喺公園見，傾十分鐘；你唔使即時覆。",
    ecrFirst:
      "有啲家務安排，我想同你一齊慢慢傾清楚。\n星期六朝早十點喺公園見，傾十分鐘；你唔使即時覆。",
    ecrFollowup:
      "有啲家務安排，我想同你一齊慢慢傾清楚。\n星期日下午三點喺公園見，傾十分鐘；你唔使即時覆。",
  });

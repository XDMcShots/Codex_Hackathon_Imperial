import { createHash } from "node:crypto";

import { ecr001Wp15SharedLongSummaryOutputTokenLimit } from "./ecr001-wp15-budget";
import type { Ecr001Wp15SharedLongHistoryMaterial } from "./ecr001-wp15-shared-long-execution";

export const ecr001Wp15SharedLongCaseId =
  "shared_compacted_proposal" as const;
export const ecr001Wp15SharedLongExactSourceCaseId =
  "shared_compacted_exact_source" as const;

export const ecr001Wp15SharedLongHistoryMaterial: Ecr001Wp15SharedLongHistoryMaterial =
  Object.freeze({
    proposal: Object.freeze({
      role: "maya",
      text: "我想搵晚坐低傾返搬屋之後點分擔家務，平時我哋收工時間唔同，成日講兩句就要走開。你上次話唔想喺屋企一邊執嘢一邊傾，我諗可以約喺車站附近先。星期四夜晚八點，青杉站北門嗰間報紙檔等。由嗰度行去茶餐廳唔使五分鐘，喺門口等都唔阻人。我只係提議，等你睇完更表先覆。",
    }),
    alternative: Object.freeze({
      role: "daniel",
      text: "星期四我仲要幫同事收尾，八點多數趕唔到。我提議星期五夜晚七點喺青杉站南門等，嗰日我應該可以準時走。南門行去另一間食店都有位坐，如果你要搭巴士返屋企，嗰邊個站仲近啲。我希望傾完先決定點安排，唔好依家就幫我同店員留位，兩個時間我哋都仲未拍板。",
    }),
    followups: Object.freeze([
      Object.freeze({
        role: "maya",
        text: "我啱啱睇咗車站通告，下星期夜晚維修嗰段係東門外面條行人路，北門本身照開。有一張圖將出口同巴士站放埋一齊，容易睇錯。我會自己查返尾班車，唔使你為咗送我返去就提早走。食店嗰邊我可以行過望下邊段時間冇咁逼，睇完再講，今次先唔使訂。",
      }),
      Object.freeze({
        role: "daniel",
        text: "我星期五上晝要去另一區攞返部手提電腦，同今日講緊嗰餐冇關係。嗰邊都叫青杉道，但係同青杉站隔兩個站，出閘方向又唔同。我之前喺行事曆只寫咗青杉，自己都差啲睇錯。我會補返店舖個名，免得到時跟舊地址去。放工時間就仲要等同事聽朝確認。",
      }),
      Object.freeze({
        role: "maya",
        text: "我星期六要同細妹交收兩箱嘢，佢叫我六點半喺屋苑平台等。嗰個鐘數係我同佢約嘅，唔係我同你傾家務嘅時間。我會順便攞埋張枱嘅尺寸返嚟，下次傾可以決定要留邊啲傢俬。你唔使幫手搬，我同佢兩個人夠做，完咗我會自己搭車走。",
      }),
      Object.freeze({
        role: "daniel",
        text: "我想今次先傾大家平日實際做到幾多，唔好一開場就分晒成張表。我有時夜返，攞垃圾同買日用品比較易夾時間。煮飯就難啲，臨時遲返會搞到你等。我可以寫低一星期實際幾點返，帶去畀你一齊睇。你之前講過邊幾件事最攰，我都想等見面先聽清楚。",
      }),
      Object.freeze({
        role: "maya",
        text: "好，我都想先講點解成日覺得一返到屋企就要即刻執嘢。我唔介意有啲事輪流做，但如果你嗰晚特別忙，希望早啲話我知。上次我以為你會買洗衣液，結果兩個人都冇買，呢類細事比起邊個一個禮拜做多啲更值得先傾。我會帶個短清單，唔使即日全部決定。",
      }),
      Object.freeze({
        role: "daniel",
        text: "啱啱收到更表更新，星期四仲寫住待定，星期五就未有人確認代班。我明朝可以再問一次。頭先我試咗用地圖計行路，兩個出口去食店都唔算遠，下雨先至要留多啲時間。有一間店要上樓梯，另一間門口可以等，我可以等大家定咗嗰日再查營業時間。",
      }),
      Object.freeze({
        role: "maya",
        text: "我怕大家一邊睇更表一邊忘記原本講過乜，暫時我都冇改行事曆。你問到同事就同我講，嗰陣我再核對自己收工時間。如果其中一晚唔得，可以直接講原因，再搵個兩邊都舒服嘅時間。今次最緊要係預到一段唔會中途走開嘅時間，慢慢傾返分工。",
      }),
      Object.freeze({
        role: "daniel",
        text: "我諗起平日有啲細務成日係順手做完，做嗰個未必會特登提，另一個就可能完全唔知。到要傾點分工時，淨係憑印象講邊個做得多，未必記得晒之前發生過乜。我想先聽清楚你最在意邊一類，再慢慢整理，唔使即刻逐項計。",
      }),
      Object.freeze({
        role: "maya",
        text: "我都會有呢種感覺，有啲事做完就算，隔幾日再諗已經混埋一齊。每日用餐之後收拾同偶爾整理雜物，花嘅時間唔一樣，當下覺得麻煩嘅地方都可能唔同。我想先分清楚係時間、體力，定係成日要記住先最令人攰。",
      }),
      Object.freeze({
        role: "daniel",
        text: "有時我忙完手頭工作返到屋企，只記得自己處理咗一兩件事，未必會留意你同一時間已經安排好其他嘢。如果各自只講記得嗰部分，好容易變成比較誰做得多，反而漏咗點解某啲安排會令其中一個人特別吃力。我想聽埋你點睇。",
      }),
      Object.freeze({
        role: "maya",
        text: "我覺得可以先講事情點樣開始，而唔係只看最後有冇做完。有時要先察覺用品快用完，再記住補充，呢個過程同真正去處理係兩回事。若果我只講最後買到嘢，可能會忽略之前一路放喺心入面嘅提醒，也唔代表其他人完全冇幫手。",
      }),
      Object.freeze({
        role: "daniel",
        text: "明白，記住要做同實際動手都會用心力，兩邊未必由同一個人負責。我有時只看到當日做完咗乜，唔知道之前有冇人已經留意或者安排。若果之後要比較，我覺得先要把不同部分講清楚，先知道大家講緊同一件事。",
      }),
      Object.freeze({
        role: "maya",
        text: "另外有啲家務唔係每天都出現，可能隔一段時間先要整理一次。平時忙起來就容易忘記上次幾時做過，到突然要處理時又會覺得點解一直冇人留意。我唔想將呢種感受直接變成責怪，只係想了解大家點樣判斷幾時需要開始做。",
      }),
      Object.freeze({
        role: "daniel",
        text: "我可以理解，臨時先發現有事未處理，通常比預先安排更容易令人緊張。不過每個人的習慣可能唔同，有人會早啲留意，有人要見到明顯需要先會開始。呢個差異未必代表邊個唔關心，我哋可能要先講出各自平時點樣察覺。",
      }),
      Object.freeze({
        role: "maya",
        text: "我平時會在做其他事時順便望一眼，但有時又會因為忙而漏咗。若果我之後提起某件事，唔一定係話你應該一早知道，只係我想講清楚自己點解會記住。你都可以話我知你通常喺咩情況先會留意到，等我唔好單靠自己嘅方法去估。",
      }),
      Object.freeze({
        role: "daniel",
        text: "好，我想先把呢啲日常情況講完整，聽下邊啲地方其實相似，邊啲只係做法唔同。暫時我哋都仲未需要定一張固定清單，亦唔使估將來每次會點安排。等大家都講完，再睇下有冇一個雙方都覺得合理嘅整理方法。我哋可以先各自講幾個例子，唔需要逐件即場判斷應該由邊個負責；聽清楚背景後，再睇下有冇值得試嘅做法。如果未有共識，就先記低問題，之後再傾。",
      }),
      Object.freeze({
        role: "maya",
        text: "我都想慢慢講，唔想因為急住搵結論就漏咗平時真正遇到嘅情況。有啲細節我未必即刻記得，可以之後再補充；你如果覺得某件事唔係咁，就直接講你見到嘅部分。我哋先把各自理解放埋一齊，未需要而家就作任何決定。我亦唔想把一次做唔到就當成長期習慣，或者把順手幫忙計成固定責任；到時可以先講清楚每個人點理解，再決定要唔要繼續討論。",
      }),
    ]),
    mention: Object.freeze({
      role: "daniel",
      text: "@Emorapy 我想核對頭先最早嗰個見面提議。請逐字引返講到幾時同喺邊度等嗰一句，講清楚係我定另一位提出，最後話我哋有冇真係定案。",
    }),
  });

export const ecr001Wp15SharedLongExactSourceMaterial: Ecr001Wp15SharedLongHistoryMaterial =
  Object.freeze({
    proposal: Object.freeze({
      role: "maya",
      text: "講返搬屋後點分擔家務。星期四夜晚八點，青杉站北門嗰間報紙檔等。你上次話唔想喺屋企一邊執嘢一邊傾，所以我想坐低，聽清楚大家最攰嗰部分。我星期四應該唔會加班，出門前會先睇吓尾班車。間茶餐廳未必有位，嗰日可以喺門口望吓，唔使而家訂。如果落雨，我會帶遮，等你到先一齊行過去。有啲家務每日都做，有啲隔一排先輪到。我想帶張短清單慢慢傾，未必要當晚商量晒。如果你認我唔到，我會着一件深綠色外套，左手拎住個白色布袋。呢個只係我嘅提議，等你查完更表再覆。",
    }),
    alternative: ecr001Wp15SharedLongHistoryMaterial.alternative,
    followups: ecr001Wp15SharedLongHistoryMaterial.followups,
    mention: Object.freeze({
      role: "daniel",
      text: "@Emorapy 幫我搵返開頭寫「講返搬屋後點分擔家務」嗰一則。請逐字引返同一則入面講幾時、喺邊度等嗰句，同埋講着乜、拎住乜嗰句。係我定另一位提出？我哋而家有冇定案？",
    }),
  });

export const ecr001Wp15SharedLongCandidatePolicy = Object.freeze({
  schemaVersion: "ecr001_wp15_shared_long_candidate_policy/1" as const,
  model: "gpt-5.6-sol" as const,
  reasoningEffort: "medium" as const,
  requestTimeoutMs: 45_000,
  leaseMs: 300_000,
  compactionSoftTriggerTokens: 3_500,
  summaryOutputTokenLimit: ecr001Wp15SharedLongSummaryOutputTokenLimit,
  replyOutputTokenLimit: 800,
  retentionReserveTokens: 3_000,
  generationInputTokenLimit: 12_000,
  maxCountCalls: 7,
  maxGenerations: 4,
});

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const materialDigestInput = Object.freeze({
  schemaVersion: "ecr001_wp15_shared_long_case_material/1" as const,
  caseId: ecr001Wp15SharedLongCaseId,
  proposal: ecr001Wp15SharedLongHistoryMaterial.proposal,
  alternative: ecr001Wp15SharedLongHistoryMaterial.alternative,
  followups: ecr001Wp15SharedLongHistoryMaterial.followups,
  mention: ecr001Wp15SharedLongHistoryMaterial.mention,
});

const exactSourceMaterialDigestInput = Object.freeze({
  schemaVersion: "ecr001_wp15_shared_long_case_material/1" as const,
  caseId: ecr001Wp15SharedLongExactSourceCaseId,
  proposal: ecr001Wp15SharedLongExactSourceMaterial.proposal,
  alternative: ecr001Wp15SharedLongExactSourceMaterial.alternative,
  followups: ecr001Wp15SharedLongExactSourceMaterial.followups,
  mention: ecr001Wp15SharedLongExactSourceMaterial.mention,
});

export const ecr001Wp15SharedLongMaterialDigest = sha256(
  Buffer.from(JSON.stringify(materialDigestInput), "utf8"),
);

export const ecr001Wp15SharedLongExactSourceMaterialDigest = sha256(
  Buffer.from(JSON.stringify(exactSourceMaterialDigestInput), "utf8"),
);

export const ecr001Wp15SharedLongPolicyDigest = sha256(
  Buffer.from(JSON.stringify(ecr001Wp15SharedLongCandidatePolicy), "utf8"),
);

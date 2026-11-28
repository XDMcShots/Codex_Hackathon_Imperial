import { taskTitleSchema } from "@/server/domain/support-workspace/contracts";
import {
  personalChatPromptParagraphSeparator,
  personalChatPrompts,
  type PersonalChatModule,
} from "@/shared/contracts/personal-chat-module";
import {
  personalTodoSuggestionRequest,
  type PersonalTodoCandidate,
} from "@/shared/contracts/personal-chat-todo";

const englishFactRequestOpener =
  /^(?:(?:(?:can|could|would) you )?(?:please )?(?:tell me|give me|show me|share(?: with me)?)|what (?:is|are)|i(?: want|(?:'d|’d| would) like) to (?:hear|learn|know)) /iu;
const cantoneseFactRequestOpener =
  /^(?:我)?想(?:了解|知)(?:下|吓)? *(?:有(?:乜嘢|咩) *)?/u;
const factRequestBody =
  /^(?:a |one |some |any )?(?:fun|wellbeing) facts?(?: (?:about|on) (?:wellbeing|mental health|mental (?:health )?problems)(?:(?: (?:or|and) | *或者 *)mental (?:health )?problems)?)?(?: please)?[.!?。！？]*$/iu;
const supportRequest =
  /^(?:(?:can|could|would) you )?(?:please )?(?:show me|give me|find me|share(?: with me)?) (?:some )?(?:(?:human |mental health )?support (?:options|resources)|support around you)(?: (in england|(?:in|for) [^.!?]+))?(?: please)?[.!?]*$/iu;
const declinedOffer =
  /^(?:no(?:,? thank(?:s| you))?|not now|maybe later|i(?:'d|’d| would) rather just talk|i just want to talk|(?:please )?just listen)[.!?]*$/iu;
const appendedChatPromptModules = new Map<string, PersonalChatModule>([
  [personalChatPrompts.support, "support_area_selection"],
  [personalChatPrompts.funFact, "fun_fact"],
]);

const noActivityAdvice =
  /\b(?:no,? thank(?:s| you)|no (?:advice|suggestions|activities)|(?:just|only) (?:want (?:you )?to )?(?:listen|vent|talk)|don['’]t (?:suggest|recommend|give me)|do not (?:suggest|recommend|give me))\b|只想(?:傾|講)|淨係想(?:傾|講)|(?:唔使|唔好|不用|不要)(?:建議|推薦)|(?:聽我講|聽我說)(?:就得|即可)/iu;
const englishSaveSuggestion =
  /^(?:(?:can|could|would) you )?(?:please )?(?:suggest|recommend|give me|help me (?:pick|choose)) (?:one |a |an )?(?:small |simple |short |doable )?(?:activity|next step|task|thing to do)(?: (?:that )?i (?:can|could) (?:save|add)| to (?:save|add)) (?:to|in) (?:my |the )?to[ -]?do(?: list)?[.!?]*$/iu;
const cantoneseSaveSuggestion =
  /^(?:可唔可以|可不可以|可以|請|唔該)?\s*(?:畀我|俾我|給我|幫我|幫我揀|幫我諗)?\s*(?:建議|推薦)?\s*(?:一個|一項)?\s*(?:小|簡單)?(?:活動|下一步|小任務|待辦事項)\s*(?:俾我|畀我|讓我|可以)?\s*(?:加(?:落|入|到)|儲存到|存到)\s*(?:我嘅|我的)?\s*(?:to[ -]?do(?: list)?|待辦清單|待辦)[。！？.!?]*$/iu;

export function resolvePersonalTodoCandidate(
  triggerText: string,
  candidate: PersonalTodoCandidate | null | undefined,
  otherModule: PersonalChatModule | null,
): PersonalTodoCandidate | null {
  if (!candidate || otherModule) return null;
  const request = triggerText.trim().replace(/\s+/gu, " ");
  if (declinedOffer.test(request) || noActivityAdvice.test(request))
    return null;
  const explicitlyRequested =
    request === personalTodoSuggestionRequest ||
    englishSaveSuggestion.test(request) ||
    cantoneseSaveSuggestion.test(request);
  if (candidate.kind === "invite")
    return explicitlyRequested ? null : candidate;
  if (!explicitlyRequested) return null;
  const title = taskTitleSchema.safeParse(candidate.title);
  return title.success ? { kind: "suggestion", title: title.data } : null;
}

export function resolvePersonalChatModule(
  triggerText: string,
  offerHumanSupport: boolean | undefined,
): PersonalChatModule | null {
  const text = triggerText.trim();
  // Add to draft appends a stock prompt as its own final paragraph.
  const separator = personalChatPromptParagraphSeparator;
  const promptBoundary = text.lastIndexOf(separator);
  if (promptBoundary !== -1) {
    const appendedModule = appendedChatPromptModules.get(
      text.slice(promptBoundary + separator.length),
    );
    if (appendedModule) {
      const precedingText = text.slice(0, promptBoundary);
      const declined =
        noActivityAdvice.test(precedingText) ||
        precedingText
          .split(separator)
          .some((paragraph) =>
            declinedOffer.test(paragraph.trim().replace(/\s+/gu, " ")),
          );
      return declined ? null : appendedModule;
    }
  }

  const request = text.replace(/\s+/gu, " ");
  const factOpener =
    englishFactRequestOpener.exec(request)?.[0] ??
    cantoneseFactRequestOpener.exec(request)?.[0];
  if (factOpener && factRequestBody.test(request.slice(factOpener.length))) {
    return "fun_fact";
  }
  const support = supportRequest.exec(request);
  if (support) {
    return /^in england$/iu.test(support[1] ?? "")
      ? "england_support"
      : "support_area_selection";
  }
  return offerHumanSupport && !declinedOffer.test(request)
    ? "support_offer"
    : null;
}

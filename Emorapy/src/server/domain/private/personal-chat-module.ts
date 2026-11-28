import type { PersonalChatModule } from "@/shared/contracts/personal-chat-module";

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

export function resolvePersonalChatModule(
  triggerText: string,
  offerHumanSupport: boolean | undefined,
): PersonalChatModule | null {
  const request = triggerText.trim().replace(/\s+/gu, " ");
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

const interviewRequest =
  /^(?:(?:can|could|would) you |please )?(?:interview me(?: about (?:my support preferences|how (?:you can|to) support me))?|(?:start|open) (?:a personal|an) interview|get to know (?:me better|my support preferences)|ask me (?:some )?questions about (?:my support preferences|how (?:you can|to) support me))(?: please)?[.!?。！？]*$/iu;
const chineseInterviewRequest =
  /^(?:可唔可以|可不可以|可以|請|唔該)? *(?:訪問我|訪談我|同我做(?:個|一個)?(?:個人)?訪談|(?:開始|開啟)(?:個|一個)?(?:個人)?訪談|(?:問我(?:幾條|一些)?問題[，, ]*)?了解(?:下|吓)?我(?:嘅|的)支援偏好)(?:嗎|吗|呀)?[.!?。！？]*$/u;

export function isPersonalInterviewRequest(source: string): boolean {
  const request = source.trim();
  if (/[\r\n\u2028\u2029]/u.test(request)) return false;
  const normalized = request.replace(/\s+/gu, " ");
  return (
    interviewRequest.test(normalized) ||
    chineseInterviewRequest.test(normalized)
  );
}

const directMentionPattern = /^\s*@emorapy(?=$|[\s,.:;!?，。．：；！？、])/i;

export function hasDirectEmorapyMention(text: string) {
  return directMentionPattern.test(text);
}

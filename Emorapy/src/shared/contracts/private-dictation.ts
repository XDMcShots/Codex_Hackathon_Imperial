export const privateDictationPath = "/api/private/dictation";
export const privateDictationMaxBytes = 2 * 1024 * 1024;
export const privateDictationMaxDurationMs = 60_000;

export const privateDictationFormats = {
  "audio/webm": "webm",
  "audio/mp4": "mp4",
  "audio/ogg": "ogg",
} as const;

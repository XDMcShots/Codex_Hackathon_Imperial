import {
  privateDictationFormats,
  privateDictationMaxBytes,
} from "@/shared/contracts/private-dictation";
import { ApplicationError } from "@/shared/contracts/application-error";
import { getOpenAIEnvironment } from "@/server/config/openai-environment";

const model = "gpt-4o-mini-transcribe";
const endpoint = "https://api.openai.com/v1/audio/transcriptions";
type AudioType = keyof typeof privateDictationFormats;

function hasAudioContainer(bytes: Uint8Array, type: AudioType) {
  switch (type) {
    case "audio/webm":
      return [0x1a, 0x45, 0xdf, 0xa3].every((byte, i) => bytes[i] === byte);
    case "audio/mp4":
      return new TextDecoder().decode(bytes.subarray(4, 8)) === "ftyp";
    case "audio/ogg":
      return new TextDecoder().decode(bytes.subarray(0, 4)) === "OggS";
  }
}

export async function readPrivateDictationAudio(request: Request): Promise<File> {
  const type = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (type !== "audio/webm" && type !== "audio/mp4" && type !== "audio/ogg") {
    throw new ApplicationError("invalid_request");
  }
  const length = request.headers.get("content-length");
  if (length !== null && !/^\d+$/u.test(length)) {
    throw new ApplicationError("invalid_request");
  }
  if (length !== null && Number(length) > privateDictationMaxBytes) {
    throw new ApplicationError("request_too_large");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ApplicationError("invalid_request");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > privateDictationMaxBytes) {
        void reader.cancel().catch(() => undefined);
        throw new ApplicationError("request_too_large");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError("invalid_request");
  } finally {
    reader.releaseLock();
  }
  const file = new File(chunks, `dictation.${privateDictationFormats[type]}`, { type });
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (size < 8 || !hasAudioContainer(header, type)) {
    throw new ApplicationError("invalid_request");
  }
  return file;
}

export async function transcribeLocalPrivateAudio(
  file: File,
  requestId: string,
  signal: AbortSignal,
) {
  const configuration = getOpenAIEnvironment();
  const {
    OPENAI_ATTESTED_ORGANIZATION: organization,
    OPENAI_ATTESTED_PROJECT: project,
  } = configuration;
  const run = (globalThis as typeof globalThis & {
    mentalSupportTranscribeLocalOpenAI?: <T>(work: () => Promise<T>) => Promise<T>;
  }).mentalSupportTranscribeLocalOpenAI;
  if (!run || !organization || !project) {
    throw new ApplicationError("retryable_failure");
  }
  const body = new FormData();
  body.set("file", file);
  body.set("model", model);
  body.set("response_format", "json");
  try {
    const response = await run(() => fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${configuration.OPENAI_API_KEY}`,
        "OpenAI-Organization": organization,
        "OpenAI-Project": project,
        "X-Client-Request-Id": requestId,
      },
      body,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    }));
    if (!response.ok) {
      await response.body?.cancel();
      throw new ApplicationError("retryable_failure");
    }
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || !("text" in data) || typeof data.text !== "string") {
      throw new ApplicationError("retryable_failure");
    }
    return data.text.trim();
  } catch {
    throw new ApplicationError("retryable_failure");
  }
}

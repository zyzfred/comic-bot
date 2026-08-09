import {
  assertNarrationRequest,
  assertNarrationTaskIdentifier,
  NarrationAdapterProblem,
  throwIfNarrationCancelled,
  validateNarrationArtifact,
  validateNarrationStagedArtifact,
  type NarrationAdapter,
  type NarrationAudioMediaType,
  type NarrationDownloadedArtifact,
  type NarrationOperationOptions,
  type NarrationStagedDownloadedArtifact,
  type NarrationSynthesisRequest,
  type NarrationTaskStatus,
  type NarrationTaskSubmission,
  type NarrationVoiceCatalogAdapter,
  type NarrationVoiceCatalogItem
} from "./narration-adapter";
import {
  isNarrationServiceRegion,
  type NarrationServiceRegion,
} from "../shared/settings-contract";

const defaultBaseUrl = "https://api.minimax.io";
const maximumJsonResponseBytes = 1024 * 1024;
const maximumPreviewResponseBytes = 16 * 1024 * 1024;
const maximumApiKeyLength = 32_768;
export const maximumMiniMaxNarrationDownloadBytes = 64 * 1024 * 1024;
const defaultMaximumDownloadBytes = maximumMiniMaxNarrationDownloadBytes;

function miniMaxBaseUrlForRegion(region: NarrationServiceRegion): string {
  return region === "china"
    ? "https://api.minimaxi.com"
    : "https://api.minimax.io";
}

export interface MiniMaxSpeedCalibrationRequest {
  model: string;
  voiceId: string;
  charactersPerMinute: number;
}

export interface MiniMaxDownloadedOutput {
  // Async retrieve_content can return a provider bundle rather than raw
  // audio. Its container manifest is decoded at this explicit boundary.
  bytes: Uint8Array;
  contentType: string | null;
  maximumOutputBytes: number;
}

export interface MiniMaxAsyncNarrationAdapterOptions {
  resolveApiKey(): Promise<string | null>;
  resolveProviderSpeed(
    request: MiniMaxSpeedCalibrationRequest
  ): Promise<number | null>;
  decodeDownloadedOutput(
    output: MiniMaxDownloadedOutput
  ): Promise<NarrationDownloadedArtifact>;
  stageDownloadedOutput?(input: {
    response: Response;
    contentType: string | null;
    maximumOutputBytes: number;
    signal?: AbortSignal;
  }): Promise<NarrationStagedDownloadedArtifact>;
  releaseStagedOutput?(token: string): void | Promise<void>;
  fetch?: typeof globalThis.fetch;
  baseUrl?: string;
  resolveRegion?(): Promise<NarrationServiceRegion>;
  maximumDownloadBytes?: number;
}

export class MiniMaxAsyncNarrationAdapter
  implements NarrationAdapter, NarrationVoiceCatalogAdapter
{
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly baseUrl: string | null;
  private readonly maximumDownloadBytes: number;

  constructor(
    private readonly options: MiniMaxAsyncNarrationAdapterOptions
  ) {
    if (options.baseUrl !== undefined && options.resolveRegion !== undefined) {
      throw new NarrationAdapterProblem(
        "narration.request_invalid",
        false
      );
    }
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.baseUrl =
      options.resolveRegion === undefined
        ? normalizeBaseUrl(options.baseUrl ?? defaultBaseUrl)
        : null;
    this.maximumDownloadBytes =
      options.maximumDownloadBytes ?? defaultMaximumDownloadBytes;
    if (
      !Number.isSafeInteger(this.maximumDownloadBytes) ||
      this.maximumDownloadBytes <= 0 ||
      this.maximumDownloadBytes > defaultMaximumDownloadBytes
    ) {
      throw new NarrationAdapterProblem(
        "narration.request_invalid",
        false
      );
    }
  }

  async listVoices(
    operation: NarrationOperationOptions = {}
  ): Promise<readonly NarrationVoiceCatalogItem[]> {
    throwIfNarrationCancelled(operation.signal);
    const baseUrl = await this.resolveBaseUrl(operation.signal);
    const apiKey = await this.resolveApiKey(operation.signal);
    const response = await this.requestJson(
      baseUrl,
      "/v1/get_voice",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ voice_type: "all" })
      },
      operation.signal
    );
    assertProviderSuccess(response);
    return parseMiniMaxVoiceCatalog(response);
  }

  async preview(
    request: NarrationSynthesisRequest,
    operation: NarrationOperationOptions = {}
  ): Promise<NarrationDownloadedArtifact> {
    throwIfNarrationCancelled(operation.signal);
    assertNarrationRequest(request);
    const excerpt = codePointPrefix(request.text, 200);
    const previewText = applyPauseMarkup({ ...request, text: excerpt });
    const baseUrl = await this.resolveBaseUrl(operation.signal);
    const speed = await this.resolveProviderSpeed(request, operation.signal);
    const apiKey = await this.resolveApiKey(operation.signal);
    const response = await this.requestJson(
      baseUrl,
      "/v1/t2a_v2",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: request.model,
          text: previewText,
          stream: false,
          language_boost: "Chinese",
          output_format: "hex",
          voice_setting: {
            voice_id: request.voiceId,
            speed
          },
          ...pronunciationDictionaryPayload(request),
          audio_setting: {
            sample_rate: request.audio.sampleRateHz,
            bitrate: request.audio.bitrateBitsPerSecond,
            format: request.audio.format,
            channel: request.audio.channels
          },
          subtitle_enable: false
        })
      },
      operation.signal,
      maximumPreviewResponseBytes
    );
    assertProviderSuccess(response);
    const data = response.data;
    const extraInformation = response.extra_info;
    if (
      !isRecord(data) ||
      data.status !== 2 ||
      typeof data.audio !== "string" ||
      !/^(?:[0-9a-f]{2})+$/iu.test(data.audio) ||
      !isRecord(extraInformation) ||
      !Number.isSafeInteger(extraInformation.audio_length) ||
      (extraInformation.audio_length as number) <= 0 ||
      extraInformation.audio_sample_rate !== request.audio.sampleRateHz ||
      extraInformation.audio_channel !== request.audio.channels ||
      extraInformation.audio_format !== request.audio.format
    ) {
      throw new NarrationAdapterProblem(
        "narration.provider_result_invalid",
        false
      );
    }
    const audioBytes = Uint8Array.from(Buffer.from(data.audio, "hex"));
    if (
      !Number.isSafeInteger(extraInformation.audio_size) ||
      extraInformation.audio_size !== audioBytes.byteLength
    ) {
      throw new NarrationAdapterProblem(
        "narration.provider_result_invalid",
        false
      );
    }
    return validateNarrationArtifact(
      {
        audioBytes,
        mediaType: mediaTypeForAudioFormat(request.audio.format),
        durationMilliseconds: extraInformation.audio_length as number,
        sampleRateHz: request.audio.sampleRateHz,
        channels: request.audio.channels,
        sentenceTimings: []
      },
      { requireSentenceTimings: false }
    );
  }

  async submit(
    request: NarrationSynthesisRequest,
    operation: NarrationOperationOptions = {}
  ): Promise<NarrationTaskSubmission> {
    throwIfNarrationCancelled(operation.signal);
    assertNarrationRequest(request);
    const markedText = applyPauseMarkup(request);
    if (markedText.length > 1_000_000) {
      throw new NarrationAdapterProblem(
        "narration.request_invalid",
        false
      );
    }
    const baseUrl = await this.resolveBaseUrl(operation.signal);
    const speed = await this.resolveProviderSpeed(request, operation.signal);
    const apiKey = await this.resolveApiKey(operation.signal);

    const upload = new FormData();
    upload.set("purpose", "t2a_async_input");
    upload.set(
      "file",
      new File([markedText], "narration-input.txt", {
        type: "text/plain;charset=utf-8"
      })
    );
    const uploadResponse = await this.requestJson(
      baseUrl,
      "/v1/files/upload",
      {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}` },
        body: upload
      },
      operation.signal
    );
    assertProviderSuccess(uploadResponse);
    const uploadedFile = uploadResponse.file;
    if (
      !isRecord(uploadedFile) ||
      uploadedFile.purpose !== "t2a_async_input" ||
      !Number.isSafeInteger(uploadedFile.bytes) ||
      (uploadedFile.bytes as number) <= 0
    ) {
      throw new NarrationAdapterProblem(
        "narration.provider_result_invalid",
        false
      );
    }
    const uploadedFileId = providerId(uploadedFile.file_id);
    const uploadedFileNumber = Number(uploadedFileId);
    if (!Number.isSafeInteger(uploadedFileNumber)) {
      throw new NarrationAdapterProblem(
        "narration.provider_result_invalid",
        false
      );
    }

    throwIfNarrationCancelled(operation.signal);
    let taskResponse: Record<string, unknown>;
    try {
      taskResponse = await this.requestJson(
        baseUrl,
        "/v1/t2a_async_v2",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: request.model,
            text_file_id: uploadedFileNumber,
            language_boost: "Chinese",
            voice_setting: {
              voice_id: request.voiceId,
              speed
            },
            ...pronunciationDictionaryPayload(request),
            audio_setting: {
              audio_sample_rate: request.audio.sampleRateHz,
              bitrate: request.audio.bitrateBitsPerSecond,
              format: request.audio.format,
              channel: request.audio.channels
            }
          })
        },
        operation.signal
      );
    } catch (error) {
      if (
        error instanceof NarrationAdapterProblem &&
        (error.code === "narration.credentials_rejected" ||
          error.code === "narration.provider_rejected" ||
          error.code === "narration.request_invalid")
      ) {
        throw error;
      }
      throw new NarrationAdapterProblem(
        "narration.submission_uncertain",
        false
      );
    }
    try {
      assertProviderSuccess(taskResponse);
      const taskId = providerId(taskResponse.task_id);
      providerId(taskResponse.file_id);
      return { taskId };
    } catch (error) {
      if (
        error instanceof NarrationAdapterProblem &&
        (error.code === "narration.credentials_rejected" ||
          error.code === "narration.provider_rejected" ||
          error.code === "narration.provider_unavailable")
      ) {
        throw error;
      }
      throw new NarrationAdapterProblem(
        "narration.submission_uncertain",
        false
      );
    }
  }

  async query(
    taskId: string,
    operation: NarrationOperationOptions = {}
  ): Promise<NarrationTaskStatus> {
    throwIfNarrationCancelled(operation.signal);
    assertNarrationTaskIdentifier(taskId);
    const providerTaskId = providerRequestId(taskId);
    const baseUrl = await this.resolveBaseUrl(operation.signal);
    const apiKey = await this.resolveApiKey(operation.signal);
    const response = await this.requestJson(
      baseUrl,
      `/v1/query/t2a_async_query_v2?task_id=${encodeURIComponent(providerTaskId)}`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${apiKey}` }
      },
      operation.signal
    );
    assertProviderSuccess(response);
    if (providerId(response.task_id) !== taskId) {
      throw new NarrationAdapterProblem(
        "narration.provider_result_invalid",
        false
      );
    }
    if (typeof response.status !== "string") {
      throw new NarrationAdapterProblem(
        "narration.provider_result_invalid",
        false
      );
    }
    const status = response.status.toLowerCase();
    if (status === "processing") {
      return { taskId, status };
    }
    if (status === "success") {
      return {
        taskId,
        status: "succeeded",
        fileId: providerId(response.file_id)
      };
    }
    if (status === "failed" || status === "expired") {
      return { taskId, status, retryable: true };
    }
    throw new NarrationAdapterProblem(
      "narration.provider_result_invalid",
      false
    );
  }

  async download(
    fileId: string,
    operation: NarrationOperationOptions = {}
  ): Promise<NarrationDownloadedArtifact> {
    const response = await this.retrieveDownloadResponse(fileId, operation);
    let bytes: Uint8Array;
    try {
      bytes = await readBoundedResponse(
        response,
        this.maximumDownloadBytes,
        "narration.download_too_large"
      );
    } catch (error) {
      if (error instanceof NarrationAdapterProblem) {
        throw error;
      }
      throw problemForTransportFailure(error, operation.signal);
    }
    if (bytes.byteLength === 0) {
      throw new NarrationAdapterProblem(
        "narration.download_empty",
        true
      );
    }
    let decoded: NarrationDownloadedArtifact;
    try {
      decoded = await this.options.decodeDownloadedOutput({
        bytes,
        contentType: normalizeContentType(
          response.headers.get("content-type")
        ),
        maximumOutputBytes: this.maximumDownloadBytes
      });
    } catch {
      throw new NarrationAdapterProblem(
        "narration.artifact_invalid",
        false
      );
    }
    const artifact = validateNarrationArtifact(decoded);
    if (artifact.audioBytes.byteLength > this.maximumDownloadBytes) {
      throw new NarrationAdapterProblem(
        "narration.download_too_large",
        false
      );
    }
    return artifact;
  }

  async downloadStaged(
    fileId: string,
    operation: NarrationOperationOptions = {}
  ): Promise<NarrationStagedDownloadedArtifact> {
    const response = await this.retrieveDownloadResponse(fileId, operation);
    if (this.options.stageDownloadedOutput === undefined) {
      await response.body?.cancel().catch(() => undefined);
      throw new NarrationAdapterProblem(
        "narration.provider_unavailable",
        true
      );
    }
    try {
      return validateNarrationStagedArtifact(
        await this.options.stageDownloadedOutput({
          response,
          contentType: normalizeContentType(
            response.headers.get("content-type")
          ),
          maximumOutputBytes: this.maximumDownloadBytes,
          ...(operation.signal === undefined
            ? {}
            : { signal: operation.signal })
        })
      );
    } catch (error) {
      if (error instanceof NarrationAdapterProblem) {
        throw error;
      }
      throw problemForTransportFailure(error, operation.signal);
    }
  }

  releaseStagedArtifact(token: string): void | Promise<void> {
    return this.options.releaseStagedOutput?.(token);
  }

  private async retrieveDownloadResponse(
    fileId: string,
    operation: NarrationOperationOptions
  ): Promise<Response> {
    throwIfNarrationCancelled(operation.signal);
    assertNarrationTaskIdentifier(fileId);
    const providerFileId = providerRequestId(fileId);
    const baseUrl = await this.resolveBaseUrl(operation.signal);
    const apiKey = await this.resolveApiKey(operation.signal);
    const requestInit: RequestInit = {
      method: "GET",
      headers: {
        authorization: `Bearer ${apiKey}`,
        range: "bytes=0-"
      },
      redirect: "error"
    };
    if (operation.signal !== undefined) {
      requestInit.signal = operation.signal;
    }
    let response: Response;
    try {
      response = await this.fetchImpl(
        `${baseUrl}/v1/files/retrieve_content?file_id=${encodeURIComponent(providerFileId)}`,
        requestInit
      );
    } catch (error) {
      throw problemForTransportFailure(error, operation.signal);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw problemForHttpStatus(response.status);
    }
    const contentLength = response.headers.get("content-length");
    if (
      contentLength !== null &&
      (!/^\d+$/u.test(contentLength) ||
        Number(contentLength) > this.maximumDownloadBytes)
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new NarrationAdapterProblem(
        "narration.download_too_large",
        false
      );
    }
    return response;
  }

  private async resolveProviderSpeed(
    request: NarrationSynthesisRequest,
    signal?: AbortSignal
  ): Promise<number> {
    let speed: number | null;
    try {
      speed = await this.options.resolveProviderSpeed({
        model: request.model,
        voiceId: request.voiceId,
        charactersPerMinute: request.charactersPerMinute
      });
    } catch {
      throw new NarrationAdapterProblem(
        "narration.calibration_unavailable",
        false
      );
    }
    throwIfNarrationCancelled(signal);
    if (
      speed === null ||
      !Number.isFinite(speed) ||
      speed < 0.5 ||
      speed > 2
    ) {
      throw new NarrationAdapterProblem(
        "narration.calibration_unavailable",
        false
      );
    }
    return speed;
  }

  private async resolveApiKey(signal?: AbortSignal): Promise<string> {
    let apiKey: string | null;
    try {
      apiKey = await this.options.resolveApiKey();
    } catch {
      throw new NarrationAdapterProblem(
        "narration.credentials_unavailable",
        false
      );
    }
    throwIfNarrationCancelled(signal);
    if (
      apiKey === null ||
      apiKey.length === 0 ||
      apiKey.length > maximumApiKeyLength ||
      apiKey !== apiKey.trim() ||
      /[\u0000-\u001f\u007f]/u.test(apiKey)
    ) {
      throw new NarrationAdapterProblem(
        "narration.credentials_unavailable",
        false
      );
    }
    return apiKey;
  }

  private async resolveBaseUrl(signal?: AbortSignal): Promise<string> {
    if (this.baseUrl !== null) {
      return this.baseUrl;
    }
    const resolver = this.options.resolveRegion;
    if (resolver === undefined) {
      throw new NarrationAdapterProblem(
        "narration.configuration_unavailable",
        false
      );
    }
    let region: NarrationServiceRegion;
    try {
      region = await resolver();
    } catch {
      throw new NarrationAdapterProblem(
        "narration.configuration_unavailable",
        false
      );
    }
    throwIfNarrationCancelled(signal);
    if (!isNarrationServiceRegion(region)) {
      throw new NarrationAdapterProblem(
        "narration.configuration_unavailable",
        false
      );
    }
    return miniMaxBaseUrlForRegion(region);
  }

  private async requestJson(
    baseUrl: string,
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
    maximumResponseBytes = maximumJsonResponseBytes
  ): Promise<Record<string, unknown>> {
    const requestInit: RequestInit = { ...init, redirect: "error" };
    if (signal !== undefined) {
      requestInit.signal = signal;
    }
    let response: Response;
    try {
      response = await this.fetchImpl(`${baseUrl}${path}`, requestInit);
    } catch (error) {
      if (signal?.aborted === true || isAbortError(error)) {
        throw new NarrationAdapterProblem(
          "narration.request_cancelled",
          true
        );
      }
      throw new NarrationAdapterProblem(
        "narration.provider_unavailable",
        true
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw problemForHttpStatus(response.status);
    }
    let bytes: Uint8Array;
    try {
      bytes = await readBoundedResponse(
        response,
        maximumResponseBytes,
        "narration.provider_result_invalid"
      );
    } catch (error) {
      if (error instanceof NarrationAdapterProblem) {
        throw error;
      }
      throw problemForTransportFailure(error, signal);
    }
    try {
      const value: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      );
      if (!isRecord(value)) {
        throw new Error("invalid");
      }
      return value;
    } catch {
      throw new NarrationAdapterProblem(
        "narration.provider_result_invalid",
        false
      );
    }
  }
}

function parseMiniMaxVoiceCatalog(
  response: Record<string, unknown>
): NarrationVoiceCatalogItem[] {
  if (
    !Array.isArray(response.system_voice) ||
    !Array.isArray(response.voice_cloning) ||
    response.system_voice.length > 1_000 ||
    response.voice_cloning.length > 1_000
  ) {
    throw new NarrationAdapterProblem(
      "narration.provider_result_invalid",
      false
    );
  }
  const voices: NarrationVoiceCatalogItem[] = [];
  const ids = new Set<string>();
  for (const value of response.system_voice) {
    const voice = parseMiniMaxVoice(value, { normalizePaddedId: true });
    if (!isMandarinSystemVoice(voice)) {
      continue;
    }
    appendVoice(voices, ids, {
      id: voice.id,
      name: voice.name,
      gender: inferVoiceGender(voice),
      origin: "system"
    });
  }
  for (const value of response.voice_cloning) {
    const voice = parseMiniMaxVoice(value, { allowEmptyName: true });
    appendVoice(voices, ids, {
      id: voice.id,
      name: voice.name,
      gender: null,
      origin: "cloned"
    });
  }
  return voices;
}

interface MiniMaxVoiceMetadata {
  id: string;
  name: string;
  descriptions: string[];
}

function parseMiniMaxVoice(
  value: unknown,
  options: { allowEmptyName?: boolean; normalizePaddedId?: boolean } = {}
): MiniMaxVoiceMetadata {
  if (!isRecord(value)) {
    throw invalidVoiceCatalog();
  }
  const id = normalizeMiniMaxVoiceId(value.voice_id, options);
  const description = value.description;
  if (
    !Array.isArray(description) ||
    description.length > 16 ||
    !description.every((entry) => isProviderVoiceText(entry, 512))
  ) {
    throw invalidVoiceCatalog();
  }
  const name =
    value.voice_name === undefined ||
    (options.allowEmptyName === true && value.voice_name === "")
      ? id
      : isProviderVoiceText(value.voice_name, 160)
        ? value.voice_name
        : null;
  if (name === null) {
    throw invalidVoiceCatalog();
  }
  return {
    id,
    name,
    descriptions: [...description]
  };
}

function normalizeMiniMaxVoiceId(
  value: unknown,
  options: { normalizePaddedId?: boolean }
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 256 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw invalidVoiceCatalog();
  }
  const normalized =
    options.normalizePaddedId === true ? value.trim() : value;
  if (!isProviderVoiceText(normalized, 256)) {
    throw invalidVoiceCatalog();
  }
  return normalized;
}

function isMandarinSystemVoice(voice: MiniMaxVoiceMetadata): boolean {
  if (voice.id.startsWith("Chinese (Mandarin)_")) {
    return true;
  }
  return voice.descriptions.some(
    (description) =>
      (/\bMandarin\b/iu.test(description) ||
        /(?:普通话|国语|中文|汉语)/u.test(description)) &&
      !(
        /\bCantonese\b/iu.test(description) ||
        /(?:粤语|广东话)/u.test(description)
      )
  );
}

function inferVoiceGender(
  voice: MiniMaxVoiceMetadata
): NarrationVoiceCatalogItem["gender"] {
  const searchable = [voice.id, voice.name, ...voice.descriptions].join(" ");
  if (
    /\b(?:female|woman|women|girl|lady|miss|aunt|auntie|queen|princess|sister|mother|wife)\b/iu.test(
      searchable
    ) ||
    /(?:女声|女性|少女|女孩|女士|小姐|姐姐|母亲|妈妈|女王|王后|公主)/u.test(
      searchable
    )
  ) {
    return "female";
  }
  if (
    /\b(?:male|man|men|boy|gentleman|elder|uncle|king|prince|brother|father|husband)\b/iu.test(
      searchable
    ) ||
    /(?:男声|男性|少年|男孩|男士|先生|哥哥|父亲|爸爸|国王|王子)/u.test(
      searchable
    )
  ) {
    return "male";
  }
  return null;
}

function appendVoice(
  voices: NarrationVoiceCatalogItem[],
  ids: Set<string>,
  voice: NarrationVoiceCatalogItem
): void {
  if (ids.has(voice.id)) {
    throw invalidVoiceCatalog();
  }
  ids.add(voice.id);
  voices.push(voice);
}

function isProviderVoiceText(
  value: unknown,
  maximumLength: number
): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximumLength &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function invalidVoiceCatalog(): NarrationAdapterProblem {
  return new NarrationAdapterProblem(
    "narration.provider_result_invalid",
    false
  );
}

function pronunciationDictionaryPayload(
  request: NarrationSynthesisRequest,
): { pronunciation_dict?: { tone: string[] } } {
  const entries = request.pronunciationDictionary ?? [];
  if (entries.length === 0) {
    return {};
  }
  return {
    pronunciation_dict: {
      tone: entries.map(
        ({ term, pronunciation }) => `${term}/${pronunciation}`,
      ),
    },
  };
}

function applyPauseMarkup(request: NarrationSynthesisRequest): string {
  if (
    !isProviderPauseSupported(request.pausesSeconds.intraSentence) ||
    !isProviderPauseSupported(request.pausesSeconds.interSentence) ||
    !isProviderPauseSupported(request.pausesSeconds.paragraph)
  ) {
    throw new NarrationAdapterProblem(
      "narration.provider_rejected",
      false
    );
  }
  const text = request.text.replace(/\r\n?/gu, "\n");
  const { hasSpeakableAtOrAfter, firstSpeakableIndex } =
    indexSpeakableSuffixes(text);
  const outputChunks: string[] = [];
  let segmentStart = 0;
  let outputHasSpeakable = false;
  let outputEndsWithPauseMarker = false;
  const flushThrough = (exclusiveEnd: number): void => {
    if (exclusiveEnd <= segmentStart) {
      return;
    }
    outputChunks.push(text.slice(segmentStart, exclusiveEnd));
    segmentStart = exclusiveEnd;
    outputEndsWithPauseMarker = false;
  };
  const appendPause = (seconds: number): void => {
    if (seconds === 0 || outputEndsWithPauseMarker) {
      return;
    }
    outputChunks.push(`<#${formatPause(seconds)}#>`);
    outputEndsWithPauseMarker = true;
  };
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    outputHasSpeakable ||= index === firstSpeakableIndex;
    if (character === "\n") {
      flushThrough(index);
      let nextIndex = index + 1;
      while (/\s/u.test(text[nextIndex] ?? "")) {
        nextIndex += 1;
      }
      if (
        outputHasSpeakable &&
        hasSpeakableAtOrAfter[nextIndex] === 1
      ) {
        appendPause(request.pausesSeconds.paragraph);
      }
      segmentStart = nextIndex;
      index = nextIndex - 1;
      continue;
    }

    const pauseKind = punctuationPauseKind(character);
    if (pauseKind === null) {
      continue;
    }
    let nextIndex = index + 1;
    let crossesParagraph = false;
    while (/\s/u.test(text[nextIndex] ?? "")) {
      crossesParagraph ||= text[nextIndex] === "\n";
      nextIndex += 1;
    }
    const nextCharacter = text[nextIndex];
    if (
      crossesParagraph ||
      nextCharacter === undefined ||
      punctuationPauseKind(nextCharacter) !== null ||
      hasSpeakableAtOrAfter[nextIndex] !== 1
    ) {
      continue;
    }
    flushThrough(index + 1);
    appendPause(request.pausesSeconds[pauseKind]);
  }
  flushThrough(text.length);
  return outputChunks.join("").trim();
}

const speakableCharacterPattern = /[\p{L}\p{N}]/u;

function indexSpeakableSuffixes(text: string): {
  hasSpeakableAtOrAfter: Uint8Array;
  firstSpeakableIndex: number;
} {
  const hasSpeakableAtOrAfter = new Uint8Array(text.length + 1);
  let firstSpeakableIndex = -1;
  let offset = 0;
  for (const character of text) {
    if (speakableCharacterPattern.test(character)) {
      hasSpeakableAtOrAfter[offset] = 1;
      if (firstSpeakableIndex === -1) {
        firstSpeakableIndex = offset;
      }
    }
    offset += character.length;
  }
  let suffixHasSpeakable = 0;
  for (let index = text.length - 1; index >= 0; index -= 1) {
    suffixHasSpeakable ||= hasSpeakableAtOrAfter[index]!;
    hasSpeakableAtOrAfter[index] = suffixHasSpeakable;
  }
  return { hasSpeakableAtOrAfter, firstSpeakableIndex };
}

function codePointPrefix(value: string, maximumCodePoints: number): string {
  let codePointCount = 0;
  let exclusiveEnd = 0;
  for (const character of value) {
    if (codePointCount === maximumCodePoints) {
      break;
    }
    exclusiveEnd += character.length;
    codePointCount += 1;
  }
  return exclusiveEnd === value.length ? value : value.slice(0, exclusiveEnd);
}

function punctuationPauseKind(
  character: string
): "intraSentence" | "interSentence" | null {
  if (/[，、,：:；;]/u.test(character)) {
    return "intraSentence";
  }
  if (/[。！？.!?]/u.test(character)) {
    return "interSentence";
  }
  return null;
}

function formatPause(seconds: number): string {
  return seconds.toFixed(2).replace(/0+$/u, "").replace(/\.$/u, "");
}

function isProviderPauseSupported(seconds: number): boolean {
  return Math.abs(seconds * 100 - Math.round(seconds * 100)) < 1e-8;
}

function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new NarrationAdapterProblem(
      "narration.request_invalid",
      false
    );
  }
  if (
    url.protocol !== "https:" ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0 ||
    (url.pathname !== "/" && url.pathname !== "")
  ) {
    throw new NarrationAdapterProblem(
      "narration.request_invalid",
      false
    );
  }
  return url.origin;
}

function providerId(value: unknown): string {
  if (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  ) {
    return String(value);
  }
  if (
    typeof value === "string" &&
    /^(?:0|[1-9]\d{0,19})$/u.test(value)
  ) {
    return value;
  }
  throw new NarrationAdapterProblem(
    "narration.provider_result_invalid",
    false
  );
}

function providerRequestId(value: string): string {
  if (!/^(?:0|[1-9]\d{0,19})$/u.test(value)) {
    throw new NarrationAdapterProblem(
      "narration.request_invalid",
      false
    );
  }
  return value;
}

function assertProviderSuccess(value: Record<string, unknown>): void {
  const baseResponse = value.base_resp;
  if (
    !isRecord(baseResponse) ||
    !Number.isSafeInteger(baseResponse.status_code)
  ) {
    throw new NarrationAdapterProblem(
      "narration.provider_result_invalid",
      false
    );
  }
  const statusCode = baseResponse.status_code as number;
  if (statusCode === 0) {
    return;
  }
  if (statusCode === 1004 || statusCode === 2049) {
    throw new NarrationAdapterProblem(
      "narration.credentials_rejected",
      false
    );
  }
  const retryable = new Set([
    1000, 1001, 1002, 1024, 1033, 1039, 1041, 2045, 2056
  ]).has(statusCode);
  throw new NarrationAdapterProblem(
    retryable
      ? "narration.provider_unavailable"
      : "narration.provider_rejected",
    retryable
  );
}

function problemForHttpStatus(status: number): NarrationAdapterProblem {
  if (status === 401 || status === 403) {
    return new NarrationAdapterProblem(
      "narration.credentials_rejected",
      false
    );
  }
  const retryable =
    status === 408 || status === 425 || status === 429 || status >= 500;
  return new NarrationAdapterProblem(
    retryable
      ? "narration.provider_unavailable"
      : "narration.provider_rejected",
    retryable
  );
}

function problemForTransportFailure(
  error: unknown,
  signal?: AbortSignal
): NarrationAdapterProblem {
  return signal?.aborted === true || isAbortError(error)
    ? new NarrationAdapterProblem("narration.request_cancelled", true)
    : new NarrationAdapterProblem("narration.provider_unavailable", true);
}

function normalizeContentType(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const normalized = value.split(";", 1)[0]?.trim().toLowerCase();
  if (
    normalized === undefined ||
    normalized.length === 0 ||
    normalized.length > 128 ||
    !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(normalized)
  ) {
    throw new NarrationAdapterProblem(
      "narration.artifact_invalid",
      false
    );
  }
  return normalized;
}

function mediaTypeForAudioFormat(
  format: NarrationSynthesisRequest["audio"]["format"]
): NarrationAudioMediaType {
  return format === "mp3"
    ? "audio/mpeg"
    : format === "wav"
      ? "audio/wav"
      : "audio/flac";
}

async function readBoundedResponse(
  response: Response,
  maximumBytes: number,
  tooLargeCode: "narration.provider_result_invalid" | "narration.download_too_large"
): Promise<Uint8Array> {
  const contentLength = response.headers.get("content-length");
  if (
    contentLength !== null &&
    (!/^\d+$/u.test(contentLength) || Number(contentLength) > maximumBytes)
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw new NarrationAdapterProblem(tooLargeCode, false);
  }
  if (response.body === null) {
    return new Uint8Array();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) {
        break;
      }
      totalBytes += result.value.byteLength;
      if (totalBytes > maximumBytes) {
        await reader.cancel();
        throw new NarrationAdapterProblem(tooLargeCode, false);
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

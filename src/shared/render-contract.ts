import Ajv2020 from "ajv/dist/2020.js";

import finalTimelineSchema from "../../docs/schemas/final-timeline.schema.json";
import renderManifestSchema from "../../docs/schemas/render-manifest.schema.json";
import {
  candidateImageExtension,
  type CandidateImageArtifact,
  type CandidateManifestDocument,
} from "./candidate-image-contract";
import type { SelectionManifestDocument } from "./candidate-selection-contract";
import type { EpisodeTimelineDocument } from "./episode-timeline-contract";
import type { StoryboardDocument } from "./storyboard-contract";
import {
  storyboardCropMatchesPrimaryAspectRatio,
  storyboardMotionHasCoherentGeometry,
  storyboardRectFitsCanvas,
  type StoryboardMotion,
  type StoryboardPrimaryAspectRatio,
  type StoryboardSourceRatio,
} from "./storyboard-geometry";

export const FINAL_TIMELINE_SCHEMA_ID = "final-timeline/v1";
export const RENDER_MANIFEST_SCHEMA_ID = "render-manifest/v1";

export const RENDER_CONTRACT_LIMITS = {
  durationFrames: 30 * 60 * 60 * 12,
  shots: 4_096,
  selectedImageBytes: 32 * 1024 * 1024,
  aggregateSelectedImageBytes: 64 * 1024 * 1024 * 1024,
  intermediateBytes: 4 * 1024 * 1024 * 1024,
  outputBytes: 64 * 1024 * 1024 * 1024,
  aggregateRenderArtifactBytes: 128 * 1024 * 1024 * 1024,
  outputs: 2,
  valueDepth: 16,
  valueNodes: 250_000,
  aggregateStringCharacters: 8_000_000,
} as const;

export interface FinalTimelineRevisionBinding {
  revision: number;
  sha256: string;
}

export interface FinalTimelineSrtBinding {
  relativePath: string;
  sha256: string;
}

export interface FinalTimelineRoughMixBinding {
  relativePath: string;
  sha256: string;
  durationFrames: number;
  sampleRateHz: 48_000;
  channels: 2;
}

/** The locked narration is the render audio authority when no BGM was chosen. */
export interface FinalTimelineNarrationMasterBinding {
  kind: "narration_master";
  relativePath: string;
  sha256: string;
  durationFrames: number;
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
}

export type FinalTimelineAudioBinding =
  | FinalTimelineRoughMixBinding
  | FinalTimelineNarrationMasterBinding;

export function isNarrationMasterAudioBinding(
  binding: FinalTimelineAudioBinding,
): binding is FinalTimelineNarrationMasterBinding {
  return "kind" in binding && binding.kind === "narration_master";
}

export interface FinalTimelineSelectedImage
  extends Omit<CandidateImageArtifact, "downloadedAt"> {
  candidateId: string;
  ordinal: 1 | 2 | 3 | 4;
  generationInputSha256: string;
}

export interface FinalTimelineShot {
  shotId: string;
  startFrame: number;
  endFrame: number;
  sourceRatio: StoryboardSourceRatio;
  selectedImage: FinalTimelineSelectedImage;
  motion: StoryboardMotion;
}

export interface FinalTimelineDocument {
  schemaVersion: 1;
  projectId: string;
  sourceId: string;
  episodeId: string;
  revision: number;
  inputSha256: string;
  fps: 30;
  primaryAspectRatio: StoryboardPrimaryAspectRatio;
  width: 1_440 | 2_560;
  height: 1_440 | 2_560;
  durationFrames: number;
  manualPaddingFrames: number;
  bindings: {
    baseTimeline: FinalTimelineRevisionBinding;
    srt: FinalTimelineSrtBinding;
    roughMix: FinalTimelineAudioBinding;
    storyboard: FinalTimelineRevisionBinding;
    candidateManifest: FinalTimelineRevisionBinding;
    selectionManifest: FinalTimelineRevisionBinding;
  };
  shots: FinalTimelineShot[];
}

export interface BuildFinalTimelineDocumentInput {
  revision: number;
  baseTimeline: {
    document: EpisodeTimelineDocument;
    sha256: string;
  };
  srt: FinalTimelineSrtBinding;
  roughMix: FinalTimelineAudioBinding;
  storyboard: {
    document: StoryboardDocument;
    sha256: string;
  };
  candidateManifest: {
    document: CandidateManifestDocument;
    sha256: string;
  };
  selectionManifest: {
    document: SelectionManifestDocument;
    sha256: string;
  };
}

export interface RenderIntermediateMetadata {
  shotId: string;
  sha256: string;
  bytes: number;
  frameCount: number;
  fps: 30;
  width: 1_440 | 2_560;
  height: 1_440 | 2_560;
  videoCodec: "h264";
}

export interface RenderIntermediateArtifact extends RenderIntermediateMetadata {
  inputSha256: string;
  relativePath: string;
}

export interface RenderOutputMetadata {
  kind: "preview" | "final";
  sha256: string;
  bytes: number;
  frameCount: number;
  fps: 30;
  width: 1_440 | 2_560;
  height: 1_440 | 2_560;
  videoCodec: "h264";
  audio: {
    present: true;
    codec: "aac";
    sampleRateHz: 48_000;
    channels: 2;
  };
  subtitles: {
    present: true;
    codec: "mov_text";
  };
}

export interface RenderOutputArtifact extends RenderOutputMetadata {
  relativePath: string;
}

export interface RenderManifestDocument {
  schemaVersion: 1;
  projectId: string;
  sourceId: string;
  episodeId: string;
  revision: number;
  finalTimelineRevision: number;
  finalTimelineSha256: string;
  renderInputSha256: string;
  adapter: {
    fingerprintSha256: string;
    configurationSha256: string;
  };
  intermediates: RenderIntermediateArtifact[];
  outputs: RenderOutputArtifact[];
}

export interface BuildRenderManifestDocumentInput {
  revision: number;
  finalTimeline: {
    document: FinalTimelineDocument;
    sha256: string;
  };
  adapterFingerprintSha256: string;
  renderConfigurationSha256: string;
  intermediates: RenderIntermediateMetadata[];
  outputs: RenderOutputMetadata[];
}

export interface RenderInputHashInput {
  finalTimelineSha256: string;
  adapterFingerprintSha256: string;
  renderConfigurationSha256: string;
}

export interface RenderShotInputHashInput
  extends Omit<RenderInputHashInput, "finalTimelineSha256"> {
  shot: FinalTimelineShot;
  fps: 30;
  width: 1_440 | 2_560;
  height: 1_440 | 2_560;
}

export class RenderContractProblem extends Error {
  constructor(
    readonly code:
      | "final_timeline.resource_limit"
      | "final_timeline.schema_invalid"
      | "final_timeline.semantic_invalid"
      | "render_manifest.resource_limit"
      | "render_manifest.schema_invalid"
      | "render_manifest.semantic_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "RenderContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateFinalTimeline =
  ajv.compile<FinalTimelineDocument>(finalTimelineSchema);
const validateRenderManifest =
  ajv.compile<RenderManifestDocument>(renderManifestSchema);

export async function finalTimelineInputSha256(
  input: Readonly<BuildFinalTimelineDocumentInput>,
): Promise<string> {
  const timeline = input.baseTimeline.document;
  return canonicalSha256({
    schemaId: FINAL_TIMELINE_SCHEMA_ID,
    projectId: timeline.projectId,
    sourceId: timeline.sourceId,
    episodeId: timeline.episodeId,
    baseTimeline: {
      revision: timeline.revision,
      sha256: input.baseTimeline.sha256,
    },
    srt: input.srt,
    roughMix: input.roughMix,
    storyboard: {
      revision: input.storyboard.document.revision,
      sha256: input.storyboard.sha256,
    },
    candidateManifest: {
      revision: input.candidateManifest.document.revision,
      sha256: input.candidateManifest.sha256,
    },
    selectionManifest: {
      revision: input.selectionManifest.document.revision,
      sha256: input.selectionManifest.sha256,
    },
  });
}

export async function buildFinalTimelineDocument(
  input: Readonly<BuildFinalTimelineDocumentInput>,
): Promise<FinalTimelineDocument> {
  assertFinalTimelineInputResourceBudget(input);
  const timeline = input.baseTimeline.document;
  const storyboard = input.storyboard.document;
  const candidates = input.candidateManifest.document;
  const selections = input.selectionManifest.document;
  const candidateShotById = new Map(
    candidates.shots.map((shot) => [shot.shotId, shot]),
  );
  const selectionByShotId = new Map(
    selections.selections.map((selection) => [selection.shotId, selection]),
  );
  if (
    candidateShotById.size !== candidates.shots.length ||
    selectionByShotId.size !== selections.selections.length
  ) {
    throw semanticProblem("shots.identity");
  }
  const shots = storyboard.shots.map((shot): FinalTimelineShot => {
    const candidateShot = candidateShotById.get(shot.id);
    const selection = selectionByShotId.get(shot.id);
    const selected = candidateShot?.candidates.find(
      (candidate) =>
        selection !== undefined &&
        candidate.id === selection.candidateId &&
        candidate.ordinal === selection.candidateOrdinal &&
        candidate.artifact.sha256 === selection.candidateArtifactSha256,
    );
    if (
      candidateShot === undefined ||
      selection === undefined ||
      selected === undefined ||
      selection.generationInputSha256 !==
        candidateShot.generationInputSha256
    ) {
      throw semanticProblem("shots.selectedImage");
    }
    return {
      shotId: shot.id,
      startFrame: shot.startFrame,
      endFrame: shot.endFrame,
      sourceRatio: shot.sourceRatio,
      selectedImage: {
        candidateId: selected.id,
        ordinal: selected.ordinal,
        generationInputSha256: candidateShot.generationInputSha256,
        artifactId: selected.artifact.artifactId,
        relativePath: selected.artifact.relativePath,
        sha256: selected.artifact.sha256,
        mediaType: selected.artifact.mediaType,
        bytes: selected.artifact.bytes,
        width: selected.artifact.width,
        height: selected.artifact.height,
      },
      motion: structuredClone(shot.motion),
    };
  });
  const dimensions = dimensionsFor(timeline.primaryAspectRatio);
  const document: FinalTimelineDocument = {
    schemaVersion: 1,
    projectId: timeline.projectId,
    sourceId: timeline.sourceId,
    episodeId: timeline.episodeId,
    revision: input.revision,
    inputSha256: await finalTimelineInputSha256(input),
    fps: 30,
    primaryAspectRatio: timeline.primaryAspectRatio,
    ...dimensions,
    durationFrames: timeline.durationFrames,
    manualPaddingFrames: timeline.manualPaddingFrames,
    bindings: {
      baseTimeline: {
        revision: timeline.revision,
        sha256: input.baseTimeline.sha256,
      },
      srt: { ...input.srt },
      roughMix: { ...input.roughMix },
      storyboard: {
        revision: storyboard.revision,
        sha256: input.storyboard.sha256,
      },
      candidateManifest: {
        revision: candidates.revision,
        sha256: input.candidateManifest.sha256,
      },
      selectionManifest: {
        revision: selections.revision,
        sha256: input.selectionManifest.sha256,
      },
    },
    shots,
  };
  return assertValidFinalTimelineDocument(document, input);
}

export async function renderInputSha256(
  input: Readonly<RenderInputHashInput>,
): Promise<string> {
  assertRenderHashAuthority(input);
  return canonicalSha256({
    schemaId: RENDER_MANIFEST_SCHEMA_ID,
    finalTimelineSha256: input.finalTimelineSha256,
    adapterFingerprintSha256: input.adapterFingerprintSha256,
    renderConfigurationSha256: input.renderConfigurationSha256,
  });
}

export async function renderShotInputSha256(
  input: Readonly<RenderShotInputHashInput>,
): Promise<string> {
  assertRenderHashAuthority(input);
  if (
    input.fps !== 30 ||
    !isRenderDimension(input.width) ||
    !isRenderDimension(input.height)
  ) {
    throw new RenderContractProblem("render_manifest.schema_invalid", [
      "shotInput.output",
    ]);
  }
  return canonicalSha256({
    schemaId: "render-shot-input/v1",
    adapterFingerprintSha256: input.adapterFingerprintSha256,
    renderConfigurationSha256: input.renderConfigurationSha256,
    fps: input.fps,
    width: input.width,
    height: input.height,
    shot: input.shot,
  });
}

export async function buildRenderManifestDocument(
  input: Readonly<BuildRenderManifestDocumentInput>,
): Promise<RenderManifestDocument> {
  assertRenderManifestInputResourceBudget(input);
  const finalTimeline = input.finalTimeline.document;
  const intermediateByShotId = new Map(
    input.intermediates.map((intermediate) => [
      intermediate.shotId,
      intermediate,
    ]),
  );
  if (
    intermediateByShotId.size !== input.intermediates.length ||
    input.intermediates.length !== finalTimeline.shots.length
  ) {
    throw renderSemanticProblem("intermediates.shots");
  }
  const intermediates = await Promise.all(
    finalTimeline.shots.map(async (shot): Promise<RenderIntermediateArtifact> => {
      const metadata = intermediateByShotId.get(shot.shotId);
      if (metadata === undefined) {
        throw renderSemanticProblem("intermediates.shots");
      }
      const inputSha256 = await renderShotInputSha256({
        shot,
        fps: finalTimeline.fps,
        width: finalTimeline.width,
        height: finalTimeline.height,
        adapterFingerprintSha256: input.adapterFingerprintSha256,
        renderConfigurationSha256: input.renderConfigurationSha256,
      });
      return {
        ...metadata,
        inputSha256,
        relativePath:
          `episodes/${finalTimeline.episodeId}/renders/intermediates/` +
          `${shot.shotId}.${inputSha256}.mp4`,
      };
    }),
  );
  const document: RenderManifestDocument = {
    schemaVersion: 1,
    projectId: finalTimeline.projectId,
    sourceId: finalTimeline.sourceId,
    episodeId: finalTimeline.episodeId,
    revision: input.revision,
    finalTimelineRevision: finalTimeline.revision,
    finalTimelineSha256: input.finalTimeline.sha256,
    renderInputSha256: await renderInputSha256({
      finalTimelineSha256: input.finalTimeline.sha256,
      adapterFingerprintSha256: input.adapterFingerprintSha256,
      renderConfigurationSha256: input.renderConfigurationSha256,
    }),
    adapter: {
      fingerprintSha256: input.adapterFingerprintSha256,
      configurationSha256: input.renderConfigurationSha256,
    },
    intermediates,
    outputs: input.outputs.map((output) => ({
      ...output,
      relativePath:
        `episodes/${finalTimeline.episodeId}/renders/${output.kind}.mp4`,
    })),
  };
  return assertValidRenderManifestDocument(document, input);
}

export async function assertValidRenderManifestDocument(
  value: unknown,
  expectations?: Readonly<BuildRenderManifestDocumentInput>,
): Promise<RenderManifestDocument> {
  assertRenderManifestDocumentResourceBudget(value);
  if (!validateRenderManifest(value)) {
    throw new RenderContractProblem(
      "render_manifest.schema_invalid",
      schemaIssues(validateRenderManifest.errors),
    );
  }
  const issues = renderManifestSemanticIssues(value, expectations);
  if (expectations !== undefined) {
    const expectedRenderInputSha256 = await renderInputSha256({
      finalTimelineSha256: expectations.finalTimeline.sha256,
      adapterFingerprintSha256: expectations.adapterFingerprintSha256,
      renderConfigurationSha256: expectations.renderConfigurationSha256,
    });
    if (value.renderInputSha256 !== expectedRenderInputSha256) {
      issues.push("renderInputSha256");
    }
    for (const [index, shot] of expectations.finalTimeline.document.shots.entries()) {
      const expectedShotInputSha256 = await renderShotInputSha256({
        shot,
        fps: expectations.finalTimeline.document.fps,
        width: expectations.finalTimeline.document.width,
        height: expectations.finalTimeline.document.height,
        adapterFingerprintSha256: expectations.adapterFingerprintSha256,
        renderConfigurationSha256: expectations.renderConfigurationSha256,
      });
      if (value.intermediates[index]?.inputSha256 !== expectedShotInputSha256) {
        issues.push("intermediates.inputSha256");
        break;
      }
    }
  }
  if (issues.length > 0) {
    throw new RenderContractProblem(
      "render_manifest.semantic_invalid",
      [...new Set(issues)],
    );
  }
  return value;
}

function renderManifestSemanticIssues(
  document: RenderManifestDocument,
  expectations?: Readonly<BuildRenderManifestDocumentInput>,
): string[] {
  const issues: string[] = [];
  const intermediateShotIds = new Set<string>();
  for (const intermediate of document.intermediates) {
    if (
      intermediateShotIds.has(intermediate.shotId) ||
      intermediate.relativePath !==
        `episodes/${document.episodeId}/renders/intermediates/` +
          `${intermediate.shotId}.${intermediate.inputSha256}.mp4`
    ) {
      issues.push("intermediates.identity");
      break;
    }
    intermediateShotIds.add(intermediate.shotId);
  }
  const outputKinds = new Set<RenderOutputArtifact["kind"]>();
  for (const output of document.outputs) {
    if (
      outputKinds.has(output.kind) ||
      output.relativePath !==
        `episodes/${document.episodeId}/renders/${output.kind}.mp4`
    ) {
      issues.push("outputs.identity");
      break;
    }
    outputKinds.add(output.kind);
  }
  if (expectations !== undefined) {
    const finalTimeline = expectations.finalTimeline.document;
    if (
      document.revision !== expectations.revision ||
      document.projectId !== finalTimeline.projectId ||
      document.sourceId !== finalTimeline.sourceId ||
      document.episodeId !== finalTimeline.episodeId ||
      document.finalTimelineRevision !== finalTimeline.revision ||
      document.finalTimelineSha256 !== expectations.finalTimeline.sha256 ||
      document.adapter.fingerprintSha256 !==
        expectations.adapterFingerprintSha256 ||
      document.adapter.configurationSha256 !==
        expectations.renderConfigurationSha256
    ) {
      issues.push("authority");
    }
    const expectedIntermediateByShotId = new Map(
      expectations.intermediates.map((intermediate) => [
        intermediate.shotId,
        intermediate,
      ]),
    );
    const expectedOutputByKind = new Map(
      expectations.outputs.map((output) => [output.kind, output]),
    );
    if (
      expectedIntermediateByShotId.size !== expectations.intermediates.length ||
      expectedOutputByKind.size !== expectations.outputs.length ||
      document.intermediates.some((intermediate) => {
        const expected = expectedIntermediateByShotId.get(intermediate.shotId);
        const { inputSha256: _input, relativePath: _path, ...metadata } =
          intermediate;
        return (
          expected === undefined ||
          canonicalJson(metadata) !== canonicalJson(expected)
        );
      }) ||
      document.outputs.some((output) => {
        const expected = expectedOutputByKind.get(output.kind);
        const { relativePath: _path, ...metadata } = output;
        return (
          expected === undefined ||
          canonicalJson(metadata) !== canonicalJson(expected)
        );
      })
    ) {
      issues.push("authority.artifacts");
    }
    if (document.intermediates.length !== finalTimeline.shots.length) {
      issues.push("intermediates.shots");
    } else {
      for (const [index, intermediate] of document.intermediates.entries()) {
        const shot = finalTimeline.shots[index]!;
        if (
          intermediate.shotId !== shot.shotId ||
          intermediate.frameCount !== shot.endFrame - shot.startFrame ||
          !renderVideoMetadataMatchesFinalTimeline(intermediate, finalTimeline)
        ) {
          issues.push("intermediates.metadata");
          break;
        }
      }
    }
    if (
      document.outputs.some(
        (output) =>
          output.frameCount !== finalTimeline.durationFrames ||
          !renderVideoMetadataMatchesFinalTimeline(output, finalTimeline) ||
          output.audio.present !== true ||
          output.audio.codec !== "aac" ||
          output.audio.sampleRateHz !== 48_000 ||
          output.audio.channels !== 2 ||
          output.subtitles.present !== true ||
          output.subtitles.codec !== "mov_text",
      )
    ) {
      issues.push("outputs.metadata");
    }
  }
  return issues;
}

function renderVideoMetadataMatchesFinalTimeline(
  metadata: Pick<
    RenderIntermediateMetadata,
    "fps" | "width" | "height" | "videoCodec"
  >,
  finalTimeline: FinalTimelineDocument,
): boolean {
  return (
    metadata.fps === 30 &&
    metadata.width === finalTimeline.width &&
    metadata.height === finalTimeline.height &&
    metadata.videoCodec === "h264"
  );
}

function assertRenderManifestInputResourceBudget(
  input: Readonly<BuildRenderManifestDocumentInput>,
): void {
  if (
    input.intermediates.length > RENDER_CONTRACT_LIMITS.shots ||
    input.outputs.length > RENDER_CONTRACT_LIMITS.outputs
  ) {
    throw renderResourceProblem("artifacts");
  }
  let aggregateBytes = 0;
  for (const intermediate of input.intermediates) {
    if (intermediate.bytes > RENDER_CONTRACT_LIMITS.intermediateBytes) {
      throw renderResourceProblem("intermediates.bytes");
    }
    aggregateBytes += intermediate.bytes;
  }
  for (const output of input.outputs) {
    if (output.bytes > RENDER_CONTRACT_LIMITS.outputBytes) {
      throw renderResourceProblem("outputs.bytes");
    }
    aggregateBytes += output.bytes;
  }
  if (aggregateBytes > RENDER_CONTRACT_LIMITS.aggregateRenderArtifactBytes) {
    throw renderResourceProblem("artifacts.aggregateBytes");
  }
}

function assertRenderManifestDocumentResourceBudget(value: unknown): void {
  if (isRecord(value)) {
    if (
      Array.isArray(value.intermediates) &&
      value.intermediates.length > RENDER_CONTRACT_LIMITS.shots
    ) {
      throw renderResourceProblem("intermediates");
    }
    if (
      Array.isArray(value.outputs) &&
      value.outputs.length > RENDER_CONTRACT_LIMITS.outputs
    ) {
      throw renderResourceProblem("outputs");
    }
    let aggregateBytes = 0;
    for (const [collection, maximum] of [
      [value.intermediates, RENDER_CONTRACT_LIMITS.intermediateBytes],
      [value.outputs, RENDER_CONTRACT_LIMITS.outputBytes],
    ] as const) {
      if (!Array.isArray(collection)) continue;
      for (const artifact of collection) {
        if (!isRecord(artifact) || !Number.isSafeInteger(artifact.bytes)) {
          continue;
        }
        if (Number(artifact.bytes) > maximum) {
          throw renderResourceProblem("artifacts.bytes");
        }
        aggregateBytes += Number(artifact.bytes);
        if (
          aggregateBytes > RENDER_CONTRACT_LIMITS.aggregateRenderArtifactBytes
        ) {
          throw renderResourceProblem("artifacts.aggregateBytes");
        }
      }
    }
  }
  assertValueBudget(value, "render_manifest");
}

export async function assertValidFinalTimelineDocument(
  value: unknown,
  expectations?: Readonly<BuildFinalTimelineDocumentInput>,
): Promise<FinalTimelineDocument> {
  assertFinalTimelineDocumentResourceBudget(value);
  if (!validateFinalTimeline(value)) {
    throw new RenderContractProblem(
      "final_timeline.schema_invalid",
      schemaIssues(validateFinalTimeline.errors),
    );
  }
  const issues = finalTimelineSemanticIssues(value, expectations);
  if (
    expectations !== undefined &&
    value.inputSha256 !== (await finalTimelineInputSha256(expectations))
  ) {
    issues.push("inputSha256");
  }
  if (issues.length > 0) {
    throw new RenderContractProblem(
      "final_timeline.semantic_invalid",
      issues,
    );
  }
  return value;
}

function finalTimelineSemanticIssues(
  document: FinalTimelineDocument,
  expectations?: Readonly<BuildFinalTimelineDocumentInput>,
): string[] {
  const issues: string[] = [];
  const dimensions = dimensionsFor(document.primaryAspectRatio);
  if (document.width !== dimensions.width || document.height !== dimensions.height) {
    issues.push("output.dimensions");
  }
  if (
    document.bindings.roughMix.durationFrames !== document.durationFrames ||
    !srtPathIsExact(document.episodeId, document.bindings.srt) ||
    !audioBindingPathIsExact(document.episodeId, document.bindings.roughMix)
  ) {
    issues.push("bindings.media");
  }
  let expectedStart = 0;
  const shotIds = new Set<string>();
  for (const shot of document.shots) {
    if (
      shotIds.has(shot.shotId) ||
      shot.startFrame !== expectedStart ||
      shot.endFrame <= shot.startFrame ||
      shot.endFrame > document.durationFrames
    ) {
      issues.push("shots.coverage");
      break;
    }
    shotIds.add(shot.shotId);
    expectedStart = shot.endFrame;
    if (
      !storyboardRectFitsCanvas(shot.motion.startCrop) ||
      !storyboardRectFitsCanvas(shot.motion.endCrop) ||
      !storyboardCropMatchesPrimaryAspectRatio(
        shot.motion.startCrop,
        shot.sourceRatio,
        document.primaryAspectRatio,
      ) ||
      !storyboardCropMatchesPrimaryAspectRatio(
        shot.motion.endCrop,
        shot.sourceRatio,
        document.primaryAspectRatio,
      ) ||
      !storyboardMotionHasCoherentGeometry(shot.motion)
    ) {
      issues.push("shots.motion");
      break;
    }
    if (!selectedImagePathIsExact(document.episodeId, shot)) {
      issues.push("shots.selectedImage.path");
      break;
    }
  }
  if (expectedStart !== document.durationFrames) {
    issues.push("shots.coverage");
  }
  if (expectations !== undefined) {
    issues.push(...finalTimelineAuthorityIssues(document, expectations));
  }
  return [...new Set(issues)];
}

function finalTimelineAuthorityIssues(
  document: FinalTimelineDocument,
  input: Readonly<BuildFinalTimelineDocumentInput>,
): string[] {
  const timeline = input.baseTimeline.document;
  const storyboard = input.storyboard.document;
  const candidates = input.candidateManifest.document;
  const selections = input.selectionManifest.document;
  const issues: string[] = [];
  if (
    [storyboard, candidates, selections].some(
      (authority) =>
        authority.projectId !== timeline.projectId ||
        authority.sourceId !== timeline.sourceId ||
        authority.episodeId !== timeline.episodeId,
    ) ||
    document.projectId !== timeline.projectId ||
    document.sourceId !== timeline.sourceId ||
    document.episodeId !== timeline.episodeId
  ) {
    issues.push("authority.identity");
  }
  if (
    storyboard.timelineSha256 !== input.baseTimeline.sha256 ||
    selections.candidateManifestRevision !== candidates.revision ||
    selections.candidateManifestSha256 !== input.candidateManifest.sha256
  ) {
    issues.push("authority.lineage");
  }
  if (
    storyboard.fps !== timeline.fps ||
    storyboard.durationFrames !== timeline.durationFrames ||
    storyboard.primaryAspectRatio !== timeline.primaryAspectRatio ||
    storyboard.shots.length !== candidates.shots.length ||
    storyboard.shots.length !== selections.selections.length
  ) {
    issues.push("authority.composition");
  }
  const expectedBindings = {
    baseTimeline: {
      revision: timeline.revision,
      sha256: input.baseTimeline.sha256,
    },
    srt: input.srt,
    roughMix: input.roughMix,
    storyboard: {
      revision: storyboard.revision,
      sha256: input.storyboard.sha256,
    },
    candidateManifest: {
      revision: candidates.revision,
      sha256: input.candidateManifest.sha256,
    },
    selectionManifest: {
      revision: selections.revision,
      sha256: input.selectionManifest.sha256,
    },
  };
  if (canonicalJson(document.bindings) !== canonicalJson(expectedBindings)) {
    issues.push("authority.bindings");
  }
  const candidateByShotId = new Map(
    candidates.shots.map((shot) => [shot.shotId, shot]),
  );
  const selectionByShotId = new Map(
    selections.selections.map((selection) => [selection.shotId, selection]),
  );
  if (
    document.shots.length !== storyboard.shots.length ||
    candidateByShotId.size !== candidates.shots.length ||
    selectionByShotId.size !== selections.selections.length
  ) {
    issues.push("authority.shots");
    return issues;
  }
  for (const [index, documentShot] of document.shots.entries()) {
    const storyboardShot = storyboard.shots[index]!;
    const candidateShot = candidateByShotId.get(storyboardShot.id);
    const selection = selectionByShotId.get(storyboardShot.id);
    const candidate = candidateShot?.candidates.find(
      (item) =>
        selection !== undefined &&
        item.id === selection.candidateId &&
        item.ordinal === selection.candidateOrdinal &&
        item.artifact.sha256 === selection.candidateArtifactSha256,
    );
    const expectedSelectedImage =
      candidate === undefined || candidateShot === undefined
        ? undefined
        : {
            candidateId: candidate.id,
            ordinal: candidate.ordinal,
            generationInputSha256: candidateShot.generationInputSha256,
            artifactId: candidate.artifact.artifactId,
            relativePath: candidate.artifact.relativePath,
            sha256: candidate.artifact.sha256,
            mediaType: candidate.artifact.mediaType,
            bytes: candidate.artifact.bytes,
            width: candidate.artifact.width,
            height: candidate.artifact.height,
          };
    if (
      candidateShot === undefined ||
      selection === undefined ||
      candidate === undefined ||
      selection.generationInputSha256 !==
        candidateShot.generationInputSha256 ||
      documentShot.shotId !== storyboardShot.id ||
      documentShot.startFrame !== storyboardShot.startFrame ||
      documentShot.endFrame !== storyboardShot.endFrame ||
      documentShot.sourceRatio !== storyboardShot.sourceRatio ||
      canonicalJson(documentShot.motion) !==
        canonicalJson(storyboardShot.motion) ||
      canonicalJson(documentShot.selectedImage) !==
        canonicalJson(expectedSelectedImage)
    ) {
      issues.push("authority.shots");
      break;
    }
  }
  return issues;
}

function assertFinalTimelineInputResourceBudget(
  input: Readonly<BuildFinalTimelineDocumentInput>,
): void {
  const shots = input.storyboard.document.shots;
  if (
    input.baseTimeline.document.durationFrames >
      RENDER_CONTRACT_LIMITS.durationFrames ||
    shots.length > RENDER_CONTRACT_LIMITS.shots ||
    input.candidateManifest.document.shots.length >
      RENDER_CONTRACT_LIMITS.shots ||
    input.selectionManifest.document.selections.length >
      RENDER_CONTRACT_LIMITS.shots
  ) {
    throw resourceProblem("shots.frames");
  }
  let bytes = 0;
  for (const shot of input.candidateManifest.document.shots) {
    for (const candidate of shot.candidates) {
      if (candidate.artifact.bytes > RENDER_CONTRACT_LIMITS.selectedImageBytes) {
        throw resourceProblem("selectedImage.bytes");
      }
      bytes += candidate.artifact.bytes;
      if (bytes > RENDER_CONTRACT_LIMITS.aggregateSelectedImageBytes) {
        throw resourceProblem("selectedImage.aggregateBytes");
      }
    }
  }
}

function assertFinalTimelineDocumentResourceBudget(value: unknown): void {
  if (isRecord(value)) {
    if (
      typeof value.durationFrames === "number" &&
      value.durationFrames > RENDER_CONTRACT_LIMITS.durationFrames
    ) {
      throw resourceProblem("durationFrames");
    }
    if (
      Array.isArray(value.shots) &&
      value.shots.length > RENDER_CONTRACT_LIMITS.shots
    ) {
      throw resourceProblem("shots");
    }
  }
  assertValueBudget(value, "final_timeline");
}

function assertValueBudget(
  value: unknown,
  kind: "final_timeline" | "render_manifest",
): void {
  let nodes = 0;
  let stringCharacters = 0;
  const active = new WeakSet<object>();
  const visit = (current: unknown, depth: number): void => {
    nodes += 1;
    if (
      depth > RENDER_CONTRACT_LIMITS.valueDepth ||
      nodes > RENDER_CONTRACT_LIMITS.valueNodes
    ) {
      throw new RenderContractProblem(`${kind}.resource_limit`, [
        "value.structure",
      ]);
    }
    if (typeof current === "string") {
      stringCharacters += current.length;
      if (
        stringCharacters > RENDER_CONTRACT_LIMITS.aggregateStringCharacters
      ) {
        throw new RenderContractProblem(`${kind}.resource_limit`, [
          "value.strings",
        ]);
      }
      return;
    }
    if (current === null || typeof current !== "object") return;
    if (active.has(current)) {
      throw new RenderContractProblem(`${kind}.resource_limit`, [
        "value.cycle",
      ]);
    }
    active.add(current);
    for (const child of Array.isArray(current)
      ? current
      : Object.values(current)) {
      visit(child, depth + 1);
    }
    active.delete(current);
  };
  visit(value, 0);
}

function dimensionsFor(primaryAspectRatio: StoryboardPrimaryAspectRatio): {
  width: 1_440 | 2_560;
  height: 1_440 | 2_560;
} {
  return primaryAspectRatio === "16:9"
    ? { width: 2_560, height: 1_440 }
    : { width: 1_440, height: 2_560 };
}

function srtPathIsExact(
  episodeId: string,
  binding: FinalTimelineSrtBinding,
): boolean {
  const escapedEpisodeId = escapeRegExp(episodeId);
  return new RegExp(
    `^episodes/${escapedEpisodeId}/subtitles\\.${binding.sha256}` +
      `(?:\\.recovery-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?\\.srt$`,
    "u",
  ).test(binding.relativePath);
}

function audioBindingPathIsExact(
  episodeId: string,
  binding: FinalTimelineAudioBinding,
): boolean {
  if (isNarrationMasterAudioBinding(binding)) {
    const extensionByMediaType = {
      "audio/mpeg": "mp3",
      "audio/wav": "wav",
      "audio/flac": "flac",
    } as const;
    return (
      binding.relativePath.startsWith("sources/narration/") &&
      binding.relativePath.endsWith(
        `.audio.${extensionByMediaType[binding.mediaType]}`,
      )
    );
  }
  const escapedEpisodeId = escapeRegExp(episodeId);
  return new RegExp(
    `^episodes/${escapedEpisodeId}/bgm/rough-mix\\.${binding.sha256}` +
      `(?:\\.recovery-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?\\.wav$`,
    "u",
  ).test(binding.relativePath);
}

function selectedImagePathIsExact(
  episodeId: string,
  shot: FinalTimelineShot,
): boolean {
  const extension = candidateImageExtension(shot.selectedImage.mediaType);
  return (
    shot.selectedImage.relativePath ===
    `episodes/${episodeId}/images/${shot.shotId}/candidate_0${shot.selectedImage.ordinal}.${shot.selectedImage.sha256}.${extension}`
  );
}

function resourceProblem(issue: string): RenderContractProblem {
  return new RenderContractProblem("final_timeline.resource_limit", [issue]);
}

function semanticProblem(issue: string): RenderContractProblem {
  return new RenderContractProblem("final_timeline.semantic_invalid", [issue]);
}

function renderResourceProblem(issue: string): RenderContractProblem {
  return new RenderContractProblem("render_manifest.resource_limit", [issue]);
}

function renderSemanticProblem(issue: string): RenderContractProblem {
  return new RenderContractProblem("render_manifest.semantic_invalid", [issue]);
}

function assertRenderHashAuthority(
  input: Readonly<{
    adapterFingerprintSha256: string;
    renderConfigurationSha256: string;
    finalTimelineSha256?: string;
  }>,
): void {
  if (
    !isSha256(input.adapterFingerprintSha256) ||
    !isSha256(input.renderConfigurationSha256) ||
    (input.finalTimelineSha256 !== undefined &&
      !isSha256(input.finalTimelineSha256))
  ) {
    throw new RenderContractProblem("render_manifest.schema_invalid", [
      "input.sha256",
    ]);
  }
}

function isRenderDimension(value: unknown): value is 1_440 | 2_560 {
  return value === 1_440 || value === 2_560;
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

async function canonicalSha256(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, child]) => [key, canonicalValue(child)]),
    );
  }
  return value;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function schemaIssues(
  errors: null | undefined | readonly {
    instancePath: string;
    keyword: string;
  }[],
): string[] {
  return (errors ?? []).map(
    ({ instancePath, keyword }) => `${instancePath || "/"}:${keyword}`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

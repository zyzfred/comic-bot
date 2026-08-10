import { inspectCandidateImage } from "../images/candidate-image-file";
import {
  CANDIDATE_IMAGE_CONTRACT_LIMITS,
  type CandidateImageMediaType,
} from "../shared/candidate-image-contract";

export const candidateImagePreviewMaximumLongEdge = 512;

export interface CandidateImagePreviewSource {
  bytes: Buffer;
  mediaType: CandidateImageMediaType;
  width: number;
  height: number;
}

export interface CandidateImagePreviewTarget {
  width: number;
  height: number;
}

export interface CandidateImagePreviewEncoder {
  encode(input: {
    source: CandidateImagePreviewSource;
    target: CandidateImagePreviewTarget;
  }): Promise<{ bytes: Buffer; mediaType: CandidateImageMediaType }>;
}

export interface CandidateImagePreview {
  bytes: Buffer;
  mediaType: CandidateImageMediaType;
  width: number;
  height: number;
}

interface NativeImagePreviewBitmap {
  isEmpty(): boolean;
  resize(options: { width: number; height: number; quality: "good" }): {
    toPNG(): Buffer;
  };
}

interface NativeImagePreviewFactory {
  createFromBuffer(bytes: Buffer): NativeImagePreviewBitmap;
}

export function candidateImagePreviewTargetFor(
  width: number,
  height: number,
): CandidateImagePreviewTarget {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new Error("Candidate Image preview dimensions are invalid.");
  }
  const longestEdge = Math.max(width, height);
  if (longestEdge <= candidateImagePreviewMaximumLongEdge) {
    return { width, height };
  }
  const scale = candidateImagePreviewMaximumLongEdge / longestEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function createNativeImageCandidateImagePreviewEncoder(
  nativeImage: NativeImagePreviewFactory,
): CandidateImagePreviewEncoder {
  return {
    async encode({ source, target }) {
      const decoded = nativeImage.createFromBuffer(source.bytes);
      if (decoded.isEmpty()) {
        throw new Error("Candidate Image preview source could not be decoded.");
      }
      return {
        bytes: decoded.resize({ ...target, quality: "good" }).toPNG(),
        mediaType: "image/png",
      };
    },
  };
}

export async function createCandidateImagePreview({
  source,
  encoder,
}: {
  source: CandidateImagePreviewSource;
  encoder: CandidateImagePreviewEncoder | undefined;
}): Promise<CandidateImagePreview> {
  const inspectedSource = inspectCandidateImage(source.bytes);
  if (
    inspectedSource === null ||
    inspectedSource.mediaType !== source.mediaType ||
    inspectedSource.width !== source.width ||
    inspectedSource.height !== source.height
  ) {
    throw new Error("Candidate Image preview source is invalid.");
  }
  const target = candidateImagePreviewTargetFor(source.width, source.height);
  if (target.width === source.width && target.height === source.height) {
    return { ...source };
  }
  if (encoder === undefined) {
    throw new Error("Candidate Image preview encoder is unavailable.");
  }
  const encoded = await encoder.encode({ source, target });
  const inspectedPreview = inspectCandidateImage(encoded.bytes);
  if (
    encoded.bytes.byteLength <= 0 ||
    encoded.bytes.byteLength > CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes ||
    inspectedPreview === null ||
    inspectedPreview.mediaType !== encoded.mediaType ||
    inspectedPreview.width !== target.width ||
    inspectedPreview.height !== target.height
  ) {
    throw new Error(
      "Candidate Image preview encoder returned an invalid image.",
    );
  }
  return {
    bytes: encoded.bytes,
    mediaType: encoded.mediaType,
    width: inspectedPreview.width,
    height: inspectedPreview.height,
  };
}

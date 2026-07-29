import { MAXIMUM_DELIVERY_MANIFEST_FILES } from "./delivery-contract";

export const maximumDeliverySecretScanFiles =
  MAXIMUM_DELIVERY_MANIFEST_FILES + 1;

export interface DeliverySecretScanFileDescriptor {
  relativePath: string;
  bytes: number;
  sha256: string;
}

export interface DeliverySecretScanner {
  scan(
    files: readonly Readonly<DeliverySecretScanFileDescriptor>[],
  ): Promise<void>;
}

export interface MainDeliverySecretScannerAuthority {
  scan(
    packagePath: string,
    files: readonly Readonly<DeliverySecretScanFileDescriptor>[],
    signal?: AbortSignal,
  ): Promise<void>;
}

export type DeliverySecretScanProblemCode =
  | "delivery.secret_detected"
  | "delivery.secret_scan_failed";

export class DeliverySecretScanProblem extends Error {
  constructor(
    readonly code: DeliverySecretScanProblemCode,
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "DeliverySecretScanProblem";
  }
}

export function assertValidDeliverySecretScanFiles(
  value: unknown,
): readonly DeliverySecretScanFileDescriptor[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > maximumDeliverySecretScanFiles
  ) {
    throw new DeliverySecretScanProblem(
      "delivery.secret_scan_failed",
      true,
    );
  }
  const paths = new Set<string>();
  for (const file of value) {
    if (
      !isRecord(file) ||
      Object.keys(file).sort().join(",") !== "bytes,relativePath,sha256" ||
      !isCanonicalProjectRelativePath(file.relativePath) ||
      !Number.isSafeInteger(file.bytes) ||
      (file.bytes as number) < 1 ||
      typeof file.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(file.sha256) ||
      paths.has(file.relativePath)
    ) {
      throw new DeliverySecretScanProblem(
        "delivery.secret_scan_failed",
        true,
      );
    }
    paths.add(file.relativePath);
  }
  return value as DeliverySecretScanFileDescriptor[];
}

function isCanonicalProjectRelativePath(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 1_024 ||
    value.startsWith("/") ||
    value.includes("\\") ||
    value.includes("\0") ||
    value !== value.normalize("NFC")
  ) {
    return false;
  }
  const segments = value.split("/");
  return segments.every(
    (segment) =>
      segment.length > 0 &&
      segment !== "." &&
      segment !== ".." &&
      Buffer.byteLength(segment, "utf8") <= 255,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

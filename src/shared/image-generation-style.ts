export const DEFAULT_IMAGE_STYLE_PREFIX = "二次元仙侠世界";
export const IMAGE_STYLE_PREFIX_MAX_LENGTH = 200;

export function effectiveImageStylePrefix(value: string | undefined): string {
  const normalized = value?.trim();
  return normalized === undefined || normalized.length === 0
    ? DEFAULT_IMAGE_STYLE_PREFIX
    : normalized;
}

export function isImageStylePrefix(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= IMAGE_STYLE_PREFIX_MAX_LENGTH &&
    value.trim() === value &&
    !value.includes("\u0000")
  );
}

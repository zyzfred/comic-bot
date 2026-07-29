export const maximumProjectIdLength = 160;

const projectIdPattern = /^project_[A-Za-z0-9_-]+$/u;

export function isProjectId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= maximumProjectIdLength &&
    projectIdPattern.test(value)
  );
}

const defaultFlushIntervalMs = 32;
const defaultMaximumPendingCharacters = 16 * 1024;

interface TerminalOutputBatcherOptions {
  flushIntervalMs?: number;
  maximumPendingCharacters?: number;
  truncationNotice: string;
}

export class TerminalOutputBatcher {
  readonly #emit: (data: string) => void;
  readonly #flushIntervalMs: number;
  readonly #maximumPendingCharacters: number;
  readonly #truncationNotice: string;
  #pending = "";
  #truncated = false;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    emit: (data: string) => void,
    options: TerminalOutputBatcherOptions
  ) {
    this.#emit = emit;
    this.#flushIntervalMs =
      options.flushIntervalMs ?? defaultFlushIntervalMs;
    this.#maximumPendingCharacters =
      options.maximumPendingCharacters ?? defaultMaximumPendingCharacters;
    this.#truncationNotice = options.truncationNotice.slice(
      0,
      this.#maximumPendingCharacters
    );
  }

  push(data: string): void {
    if (data.length === 0) {
      return;
    }
    this.#pending += data;
    const tailCapacity = Math.max(
      0,
      this.#maximumPendingCharacters - this.#truncationNotice.length
    );
    if (this.#pending.length > tailCapacity) {
      this.#truncated = true;
      this.#pending = safeTail(this.#pending, tailCapacity);
    }
    if (this.#timer === null) {
      this.#timer = setTimeout(() => this.flush(), this.#flushIntervalMs);
    }
  }

  flush(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#pending.length === 0 && !this.#truncated) {
      return;
    }
    const data = `${this.#truncated ? this.#truncationNotice : ""}${
      this.#pending
    }`;
    this.#pending = "";
    this.#truncated = false;
    this.#emit(data);
  }
}

function safeTail(value: string, maximumCharacters: number): string {
  if (maximumCharacters === 0) {
    return "";
  }
  let tail = value.slice(-maximumCharacters);
  const firstCharacter = tail.charCodeAt(0);
  if (firstCharacter >= 0xdc00 && firstCharacter <= 0xdfff) {
    tail = tail.slice(1);
  }
  return tail;
}

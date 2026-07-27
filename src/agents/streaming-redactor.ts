const hiddenValue = "[已隐藏]";

export class StreamingRedactor {
  private readonly secrets: string[];
  private pending = "";

  constructor(values: readonly string[]) {
    this.secrets = [...new Set(values.filter((value) => value.length > 0))].sort(
      (left, right) => right.length - left.length
    );
  }

  push(chunk: string): string {
    if (this.secrets.length === 0) {
      return chunk;
    }
    this.pending += chunk;
    return this.drain(false);
  }

  flush(): string {
    if (this.secrets.length === 0) {
      return "";
    }
    return this.drain(true);
  }

  private drain(flushAll: boolean): string {
    let cursor = 0;
    let visible = "";

    while (cursor < this.pending.length) {
      const secret = this.secrets.find((value) =>
        this.pending.startsWith(value, cursor)
      );
      if (secret !== undefined) {
        visible += hiddenValue;
        cursor += secret.length;
        continue;
      }
      const unconsumed = this.pending.slice(cursor);
      if (
        !flushAll &&
        this.secrets.some((value) => value.startsWith(unconsumed))
      ) {
        break;
      }
      visible += this.pending[cursor];
      cursor += 1;
    }

    this.pending = this.pending.slice(cursor);
    return visible;
  }
}

import { expect, test, vi } from "vitest";

import { RefreshableNarrationRetimeAdapter } from "../../src/narration/refreshable-narration-retime-adapter";
import {
  NarrationRetimeAdapterProblem,
  type NarrationRetimeAdapter,
} from "../../src/narration/narration-retime-adapter";

test("a later retime retries tool discovery after tools become available", async () => {
  const artifact = {
    audioBytes: Uint8Array.from([1, 2, 3]),
    mediaType: "audio/mpeg" as const,
    durationMilliseconds: 1_000,
    sampleRateHz: 32_000,
    channels: 1 as const,
  };
  const retime = vi.fn().mockResolvedValue(artifact);
  const available: NarrationRetimeAdapter = { retime };
  const discover = vi
    .fn()
    .mockRejectedValueOnce(
      new NarrationRetimeAdapterProblem(
        "narration.retime_tools_missing",
        false,
      ),
    )
    .mockResolvedValueOnce(available);
  const adapter = new RefreshableNarrationRetimeAdapter(discover);
  const request = {
    audioBytes: Uint8Array.from([4, 5, 6]),
    mediaType: "audio/mpeg" as const,
    format: "mp3" as const,
    sampleRateHz: 32_000,
    channels: 1 as const,
    bitrateBitsPerSecond: 128_000,
    speedRatio: 1.1,
  };

  await expect(
    adapter.retime(request, { signal: new AbortController().signal }),
  ).rejects.toMatchObject({ code: "narration.retime_tools_missing" });
  await expect(
    adapter.retime(request, { signal: new AbortController().signal }),
  ).resolves.toBe(artifact);

  expect(discover).toHaveBeenCalledTimes(2);
  expect(retime).toHaveBeenCalledOnce();
});

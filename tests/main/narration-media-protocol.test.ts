import { expect, test, vi } from "vitest";

const electron = vi.hoisted(() => ({
  handle: vi.fn(),
  registerSchemesAsPrivileged: vi.fn(),
}));

vi.mock("electron", () => ({
  protocol: electron,
}));

import {
  installNarrationMediaProtocol,
  registerNarrationMediaScheme,
} from "../../src/main/narration-media-protocol";

test("the opaque narration scheme is privileged before use and delegates requests to the capability store", async () => {
  registerNarrationMediaScheme();
  expect(electron.registerSchemesAsPrivileged).toHaveBeenCalledWith([
    {
      scheme: "static-comic-media",
      privileges: {
        corsEnabled: true,
        secure: true,
        standard: true,
        stream: true,
        supportFetchAPI: true,
      },
    },
  ]);

  const response = new Response(null, { status: 404 });
  const store = { handle: vi.fn().mockResolvedValue(response) };
  installNarrationMediaProtocol(store as never);
  const handler = electron.handle.mock.calls.at(-1)?.[1] as
    | ((request: Request) => Promise<Response>)
    | undefined;
  const request = new Request(
    "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  );
  await expect(handler?.(request)).resolves.toBe(response);
  expect(electron.handle).toHaveBeenCalledWith(
    "static-comic-media",
    expect.any(Function),
  );
});

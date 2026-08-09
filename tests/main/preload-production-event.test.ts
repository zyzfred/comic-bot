import { expect, test, vi } from "vitest";

import type {
  DesktopProductionEvent,
  StaticComicDesktopApi
} from "../../src/shared/desktop-api";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(),
  on: vi.fn(),
  off: vi.fn()
}));

vi.mock("electron", () => ({
  contextBridge: {
    exposeInMainWorld: electronBoundary.exposeInMainWorld
  },
  ipcRenderer: {
    invoke: electronBoundary.invoke,
    on: electronBoundary.on,
    off: electronBoundary.off
  }
}));

await import("../../src/preload");

test("the preload Production Event listener forwards typed events and cleans up once", () => {
  expect(electronBoundary.exposeInMainWorld).toHaveBeenCalledWith(
    "staticComic",
    expect.any(Object)
  );
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();

  const listener = vi.fn();
  const dispose = api!.onProductionEvent(listener);
  const registration = electronBoundary.on.mock.calls.find(
    ([channel]) => channel === desktopChannels.productionEvent
  );
  expect(registration).toBeDefined();
  const handler = registration?.[1] as
    | ((event: unknown, productionEvent: DesktopProductionEvent) => void)
    | undefined;
  const productionEvent: DesktopProductionEvent = {
    cursor: 9,
    type: "episode.render.progress",
    projectId: "project_fixture",
    sourceId: "source_fixture",
    runId: "agent_run_fixture",
    episodeId: "episode_fixture",
    occurredAt: "2026-07-28T00:00:00.000Z"
  };

  handler?.({}, productionEvent);
  expect(listener).toHaveBeenCalledWith(productionEvent);

  dispose();
  dispose();

  expect(electronBoundary.off).toHaveBeenCalledOnce();
  expect(electronBoundary.off).toHaveBeenCalledWith(
    desktopChannels.productionEvent,
    handler
  );
});

test("the preload forwards narration saves through the narrow project channel", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  const request = {
    sourceId: "source_fixture",
    narrationText: "人工确认的旁白。",
    expectedProjectRevision: "a".repeat(64),
    expectedSourceSha256: "b".repeat(64)
  };

  await api!.saveSourceNarration(request);

  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.sourceNarrationSave,
    request
  );
});

test("the preload forwards provider-neutral narration controls through narrow channels", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  const sourceRequest = { sourceId: "source_fixture" };
  const generationRequest = {
    ...sourceRequest,
    expectedSourceSha256: "a".repeat(64),
    voice: {
      id: "Chinese (Mandarin)_Gentleman",
      gender: "male" as const
    },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1
    }
  };
  const lockRequest = {
    ...sourceRequest,
    expectedGenerationId: "narration_generation_fixture"
  };

  await api!.getSourceNarration(sourceRequest);
  await api!.getNarrationPreviewAudio(sourceRequest);
  await api!.previewNarration(generationRequest);
  await api!.generateNarration({
    ...generationRequest,
    confirmLockedMasterInvalidation: true,
    confirmedUncertainGenerationId:
      "narration_generation_uncertain_fixture"
  });
  await api!.cancelNarration(sourceRequest);
  const invalidateRequest = {
    ...sourceRequest,
    expectedProjectRevision: "b".repeat(64)
  };
  await api!.invalidateNarrationMaster(invalidateRequest);
  await api!.lockNarration(lockRequest);

  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.sourceNarration,
    sourceRequest
  );
  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.sourceNarrationPreviewAudio,
    sourceRequest
  );
  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.sourceNarrationPreview,
    generationRequest
  );
  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.sourceNarrationGenerate,
    {
      ...generationRequest,
      confirmLockedMasterInvalidation: true,
      confirmedUncertainGenerationId:
        "narration_generation_uncertain_fixture"
    }
  );
  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.sourceNarrationCancel,
    sourceRequest
  );
  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.sourceNarrationMasterInvalidate,
    invalidateRequest
  );
  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.sourceNarrationLock,
    lockRequest
  );
});

test("the preload forwards narration review audio and the portable pronunciation lexicon", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  const draftAudioRequest = {
    sourceId: "source_fixture",
    generationId: "narration_generation_fixture"
  };
  const saveRequest = {
    expectedProjectRevision: "a".repeat(64),
    entries: [{ term: "韩立", pronunciation: "han2 li4" }]
  };
  const voicePreviewRequest = {
    voiceId: "Chinese (Mandarin)_Gentleman",
  };

  await api!.getNarrationVoicePreview(voicePreviewRequest);
  await api!.getNarrationDraftAudio(draftAudioRequest);
  await api!.releaseNarrationAudio({
    playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  });
  await api!.getPronunciationLexicon();
  await api!.savePronunciationLexicon(saveRequest);

  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.projectNarrationVoicePreview,
    voicePreviewRequest,
  );
  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.sourceNarrationDraftAudio,
    draftAudioRequest
  );
  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.sourceNarrationAudioRelease,
    {
      playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  );
  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.projectPronunciationLexicon
  );
  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.projectPronunciationLexiconSave,
    saveRequest
  );
});

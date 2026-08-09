import { expect, test, vi } from "vitest";

import { MiniMaxAsyncNarrationAdapter } from "../../src/narration/minimax-narration-adapter";
import {
  NarrationAdapterProblem,
  type NarrationSynthesisRequest
} from "../../src/narration/narration-adapter";

test("MiniMax exposes only Mandarin system voices and activated cloned voices through the voice catalog", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init ?? {} });
      return jsonResponse({
        system_voice: [
          {
            voice_id: "Chinese (Mandarin)_Reliable_Executive",
            voice_name: "Steady Executive",
            description: [
              "A steady and reliable male executive voice in standard Mandarin."
            ],
            created_time: "1970-01-01"
          },
          {
            voice_id: "Chinese (Mandarin)_News_Anchor",
            voice_name: "News Anchor (Female)",
            description: [
              "A professional middle-aged female news anchor voice in standard Mandarin."
            ],
            created_time: "1970-01-01"
          },
          {
            voice_id: "Arrogant_Miss",
            voice_name: "傲娇千金",
            description: ["骄傲而自信的普通话女声。"],
            created_time: "1970-01-01"
          },
          {
            voice_id: "English_expressive_narrator",
            voice_name: "Expressive Narrator",
            description: ["An expressive English narrator."],
            created_time: "1970-01-01"
          }
        ],
        voice_cloning: [
          {
            voice_id: "my_clone_001",
            voice_name: "",
            description: [],
            created_time: "2026-08-01"
          }
        ],
        voice_generation: [
          {
            voice_id: "ttv-voice-not-requested",
            description: [],
            created_time: "2026-08-01"
          }
        ],
        base_resp: { status_code: 0, status_msg: "success" }
      });
    },
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    }
  });

  await expect(adapter.listVoices()).resolves.toEqual([
    {
      id: "Chinese (Mandarin)_Reliable_Executive",
      name: "Steady Executive",
      gender: "male",
      origin: "system"
    },
    {
      id: "Chinese (Mandarin)_News_Anchor",
      name: "News Anchor (Female)",
      gender: "female",
      origin: "system"
    },
    {
      id: "Arrogant_Miss",
      name: "傲娇千金",
      gender: "female",
      origin: "system"
    },
    {
      id: "my_clone_001",
      name: "my_clone_001",
      gender: null,
      origin: "cloned"
    }
  ]);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe("https://api.minimax.io/v1/get_voice");
  expect(requests[0]?.init.method).toBe("POST");
  expect(new Headers(requests[0]?.init.headers).get("authorization")).toBe(
    "Bearer credential"
  );
  expect(JSON.parse(String(requests[0]?.init.body))).toEqual({
    voice_type: "all"
  });
});

test("an excluded non-Mandarin voice with provider padding cannot suppress eligible catalog voices", async () => {
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async () =>
      jsonResponse({
        system_voice: [
          {
            voice_id: "Chinese (Mandarin)_Reliable_Executive",
            voice_name: "Steady Executive",
            description: ["标准普通话男声。"],
            created_time: "1970-01-01",
          },
          {
            voice_id: "English_excluded_fixture ",
            voice_name: "Excluded English Fixture",
            description: ["An English fixture voice."],
            created_time: "1970-01-01",
          },
        ],
        voice_cloning: [
          {
            voice_id: "my_clone_001",
            voice_name: "",
            description: [],
            created_time: "2026-08-01",
          },
        ],
        voice_generation: [],
        base_resp: { status_code: 0, status_msg: "success" },
      }),
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    },
  });

  await expect(adapter.listVoices()).resolves.toEqual([
    {
      id: "Chinese (Mandarin)_Reliable_Executive",
      name: "Steady Executive",
      gender: "male",
      origin: "system",
    },
    {
      id: "my_clone_001",
      name: "my_clone_001",
      gender: null,
      origin: "cloned",
    },
  ]);
});

test("MiniMax rejects an unnamed system voice instead of masking malformed catalog data", async () => {
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async () =>
      jsonResponse({
        system_voice: [
          {
            voice_id: "Chinese (Mandarin)_Unnamed_System_Voice",
            voice_name: "",
            description: ["标准普通话男声。"],
            created_time: "1970-01-01"
          }
        ],
        voice_cloning: [],
        voice_generation: [],
        base_resp: { status_code: 0, status_msg: "success" }
      }),
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    }
  });

  await expect(adapter.listVoices()).rejects.toEqual(
    new NarrationAdapterProblem("narration.provider_result_invalid", false)
  );
});

test("MiniMax narration uploads deterministic pause-marked text before submitting an asynchronous task", async () => {
  const credential = "credential";
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => credential,
    resolveProviderSpeed: async (request) => {
      expect(request).toEqual({
        model: "speech-2.8-hd",
        voiceId: "male-fantasy-fixture",
        charactersPerMinute: 300
      });
      return 0.88;
    },
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init ?? {} });
      if (String(url).endsWith("/v1/files/upload")) {
        return jsonResponse({
          file: {
            file_id: "95157322514444",
            bytes: 128,
            created_at: 1_700_469_398,
            filename: "narration-input.txt",
            purpose: "t2a_async_input"
          },
          base_resp: { status_code: 0, status_msg: "success" }
        });
      }
      return jsonResponse({
        task_id: 95157322514445,
        task_token: "opaque-fixture-value",
        file_id: 95157322514446,
        usage_characters: 19,
        base_resp: { status_code: 0, status_msg: "success" }
      });
    },
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    }
  });

  await expect(
    adapter.submit({
      ...narrationRequest(),
      pronunciationDictionary: [
        { term: "韩立", pronunciation: "han2 li4" },
        { term: "掌天瓶", pronunciation: "zhang3 tian1 ping2" }
      ]
    })
  ).resolves.toEqual({ taskId: "95157322514445" });

  expect(requests).toHaveLength(2);
  expect(requests[0]?.url).toBe(
    "https://api.minimax.io/v1/files/upload"
  );
  expect(requests[0]?.init.method).toBe("POST");
  expect(requests[0]?.init.redirect).toBe("error");
  expect(new Headers(requests[0]?.init.headers).get("authorization")).toBe(
    `Bearer ${credential}`
  );
  expect(new Headers(requests[0]?.init.headers).has("content-type")).toBe(
    false
  );
  const uploadForm = requests[0]?.init.body;
  expect(uploadForm).toBeInstanceOf(FormData);
  expect((uploadForm as FormData).get("purpose")).toBe("t2a_async_input");
  const uploadedFile = (uploadForm as FormData).get("file");
  expect(uploadedFile).toBeInstanceOf(File);
  expect((uploadedFile as File).name).toBe("narration-input.txt");
  await expect((uploadedFile as File).text()).resolves.toBe(
    "山门夜雨，<#0.1#>少年归来。<#0.3#>灵灯亮起！"
  );

  expect(requests[1]?.url).toBe(
    "https://api.minimax.io/v1/t2a_async_v2"
  );
  expect(requests[1]?.init.method).toBe("POST");
  expect(requests[1]?.init.redirect).toBe("error");
  expect(new Headers(requests[1]?.init.headers)).toEqual(
    new Headers({
      authorization: `Bearer ${credential}`,
      "content-type": "application/json"
    })
  );
  expect(JSON.parse(String(requests[1]?.init.body))).toEqual({
    model: "speech-2.8-hd",
    text_file_id: 95157322514444,
    language_boost: "Chinese",
    voice_setting: {
      voice_id: "male-fantasy-fixture",
      speed: 0.88
    },
    pronunciation_dict: {
      tone: ["韩立/han2 li4", "掌天瓶/zhang3 tian1 ping2"]
    },
    audio_setting: {
      audio_sample_rate: 32_000,
      bitrate: 128_000,
      format: "mp3",
      channel: 1
    }
  });
});

test("MiniMax uses the selected China endpoint for every narration request", async () => {
  const requests: string[] = [];
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    resolveRegion: async () => "china",
    fetch: async (url) => {
      requests.push(String(url));
      return String(url).endsWith("/v1/files/upload")
        ? jsonResponse({
            file: {
              file_id: "95157322514444",
              bytes: 128,
              purpose: "t2a_async_input"
            },
            base_resp: { status_code: 0, status_msg: "success" }
          })
        : jsonResponse({
            task_id: "95157322514445",
            file_id: "95157322514446",
            base_resp: { status_code: 0, status_msg: "success" }
          });
    },
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    }
  });

  await expect(adapter.submit(narrationRequest())).resolves.toEqual({
    taskId: "95157322514445"
  });

  expect(requests).toEqual(expect.arrayContaining([
    "https://api.minimaxi.com/v1/files/upload",
    "https://api.minimaxi.com/v1/t2a_async_v2",
  ]));
  expect(requests.every((url) => url.startsWith("https://api.minimaxi.com/"))).toBe(
    true,
  );
});

test("MiniMax resolves the local service region before reading a key or sending a request", async () => {
  const resolveApiKey = vi.fn(async () => {
    throw new Error("key resolver must not run");
  });
  const fetch = vi.fn();
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey,
    resolveRegion: async () => {
      throw new Error("region resolver failed");
    },
    resolveProviderSpeed: async () => 1,
    fetch,
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    },
  });

  await expect(adapter.preview(narrationRequest())).rejects.toEqual(
    new NarrationAdapterProblem("narration.configuration_unavailable", false),
  );
  expect(resolveApiKey).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test("a lost task-creation response is classified as an uncertain paid submission", async () => {
  let requestCount = 0;
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async () => {
      requestCount += 1;
      if (requestCount === 1) {
        return jsonResponse({
          file: {
            file_id: "95157322514444",
            bytes: 128,
            purpose: "t2a_async_input",
          },
          base_resp: { status_code: 0, status_msg: "success" },
        });
      }
      throw new TypeError("the task response was lost");
    },
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    },
  });

  await expect(adapter.submit(narrationRequest())).rejects.toEqual(
    new NarrationAdapterProblem("narration.submission_uncertain", false),
  );
  expect(requestCount).toBe(2);
});

test("pathological near-limit punctuation is pause-marked in linear space before upload", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init ?? {} });
      return requests.length === 1
        ? jsonResponse({
            file: {
              file_id: "95157322514444",
              bytes: 999_001,
              purpose: "t2a_async_input",
            },
            base_resp: { status_code: 0, status_msg: "success" },
          })
        : jsonResponse({
            task_id: "95157322514445",
            file_id: "95157322514446",
            base_resp: { status_code: 0, status_msg: "success" },
          });
    },
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    },
  });
  const request = narrationRequest();
  request.text = `${"。😀".repeat(333_000)}A`;
  request.pausesSeconds = {
    intraSentence: 0,
    interSentence: 0,
    paragraph: 0,
  };

  await expect(adapter.submit(request)).resolves.toEqual({
    taskId: "95157322514445",
  });

  expect(request.text).toHaveLength(999_001);
  expect(requests).toHaveLength(2);
  const upload = requests[0]!.init.body as FormData;
  const uploadedFile = upload.get("file") as File;
  expect(uploadedFile.size).toBe(Buffer.byteLength(request.text, "utf8"));
  await expect(uploadedFile.text()).resolves.toBe(request.text);
});

test("MiniMax task polling normalizes processing and successful states", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const responses = [
    {
      task_id: 95157322514445,
      status: "Processing",
      file_id: 95157322514446,
      base_resp: { status_code: 0, status_msg: "success" }
    },
    {
      task_id: "95157322514445",
      status: "Success",
      file_id: "95157322514446",
      base_resp: { status_code: 0, status_msg: "success" }
    }
  ];
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init ?? {} });
      return jsonResponse(responses.shift());
    },
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    }
  });

  await expect(adapter.query("95157322514445")).resolves.toEqual({
    taskId: "95157322514445",
    status: "processing"
  });
  await expect(adapter.query("95157322514445")).resolves.toEqual({
    taskId: "95157322514445",
    status: "succeeded",
    fileId: "95157322514446"
  });

  expect(requests.map(({ url }) => url)).toEqual([
    "https://api.minimax.io/v1/query/t2a_async_query_v2?task_id=95157322514445",
    "https://api.minimax.io/v1/query/t2a_async_query_v2?task_id=95157322514445"
  ]);
  for (const { init } of requests) {
    expect(init.method).toBe("GET");
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer credential"
    );
    expect(init.body).toBeUndefined();
  }
});

test("MiniMax output download is bounded and decoded into authoritative audio metadata", async () => {
  const providerBundle = Uint8Array.from([0x50, 0x4b, 0x03, 0x04]);
  const decodedInputs: unknown[] = [];
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    maximumDownloadBytes: 64,
    fetch: async (url, init) => {
      expect(String(url)).toBe(
        "https://api.minimax.io/v1/files/retrieve_content?file_id=95157322514446"
      );
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer credential"
      );
      expect(new Headers(init?.headers).get("range")).toBe("bytes=0-");
      return new Response(providerBundle, {
        status: 200,
        headers: {
          "content-length": String(providerBundle.byteLength),
          "content-type": "application/zip; charset=binary"
        }
      });
    },
    decodeDownloadedOutput: async (input) => {
      decodedInputs.push(input);
      return {
        audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
        mediaType: "audio/mpeg",
        durationMilliseconds: 2_800,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          {
            id: "sentence_001",
            text: "山门夜雨。",
            startMilliseconds: 0,
            endMilliseconds: 1_100
          },
          {
            id: "sentence_002",
            text: "少年归来。",
            startMilliseconds: 1_300,
            endMilliseconds: 2_600
          }
        ]
      };
    }
  });

  await expect(adapter.download("95157322514446")).resolves.toEqual({
    audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
    mediaType: "audio/mpeg",
    durationMilliseconds: 2_800,
    sampleRateHz: 32_000,
    channels: 1,
    sentenceTimings: [
      {
        id: "sentence_001",
        text: "山门夜雨。",
        startMilliseconds: 0,
        endMilliseconds: 1_100
      },
      {
        id: "sentence_002",
        text: "少年归来。",
        startMilliseconds: 1_300,
        endMilliseconds: 2_600
      }
    ]
  });
  expect(decodedInputs).toEqual([
    {
      bytes: providerBundle,
      contentType: "application/zip",
      maximumOutputBytes: 64
    }
  ]);
});

test("the production formal download streams into an app-owned staging seam without decoding bytes on Main", async () => {
  const providerBundle = Uint8Array.from([0x50, 0x4b, 0x03, 0x04]);
  let decodedOnMain = false;
  const stageDownloadedOutput = vi.fn(async (input: {
    response: Response;
    contentType: string | null;
    maximumOutputBytes: number;
  }) => {
    expect(input.contentType).toBe("application/zip");
    expect(input.maximumOutputBytes).toBe(64 * 1024 * 1024);
    await expect(input.response.bytes()).resolves.toEqual(providerBundle);
    return {
      audioFile: {
        token: "narration_staging_fixture",
        path: "/private/tmp/static-comic-fixture/narration.audio.mp3",
        sha256: "a".repeat(64),
        byteLength: 4
      },
      mediaType: "audio/mpeg" as const,
      durationMilliseconds: 1_000,
      sampleRateHz: 32_000,
      channels: 1 as const,
      sentenceTimings: [
        {
          id: "sentence_1",
          text: "正文。",
          startMilliseconds: 0,
          endMilliseconds: 1_000
        }
      ]
    };
  });
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async () =>
      new Response(providerBundle, {
        status: 200,
        headers: {
          "content-length": String(providerBundle.byteLength),
          "content-type": "application/zip"
        }
      }),
    decodeDownloadedOutput: async () => {
      decodedOnMain = true;
      throw new Error("the production staging path must not decode on Main");
    },
    stageDownloadedOutput
  });

  await expect(adapter.downloadStaged("95157322514446")).resolves.toMatchObject({
    audioFile: { token: "narration_staging_fixture", byteLength: 4 },
    mediaType: "audio/mpeg"
  });
  expect(stageDownloadedOutput).toHaveBeenCalledTimes(1);
  expect(decodedOnMain).toBe(false);
});

test("MiniMax preview returns bounded non-authoritative audio without creating task state", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 0.92,
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init ?? {} });
      return jsonResponse({
        data: { audio: "49443304", status: 2 },
        extra_info: {
          audio_length: 2_800,
          audio_sample_rate: 32_000,
          audio_size: 4,
          bitrate: 128_000,
          word_count: 200,
          invisible_character_ratio: 0,
          usage_characters: 200,
          audio_format: "mp3",
          audio_channel: 1
        },
        trace_id: "trace-fixture",
        base_resp: { status_code: 0, status_msg: "success" }
      });
    },
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    }
  });
  const request = narrationRequest();
  request.text = "玄".repeat(250);

  await expect(adapter.preview(request)).resolves.toEqual({
    audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
    mediaType: "audio/mpeg",
    durationMilliseconds: 2_800,
    sampleRateHz: 32_000,
    channels: 1,
    sentenceTimings: []
  });

  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe("https://api.minimax.io/v1/t2a_v2");
  expect(JSON.parse(String(requests[0]?.init.body))).toEqual({
    model: "speech-2.8-hd",
    text: "玄".repeat(200),
    stream: false,
    language_boost: "Chinese",
    output_format: "hex",
    voice_setting: {
      voice_id: "male-fantasy-fixture",
      speed: 0.92
    },
    audio_setting: {
      sample_rate: 32_000,
      bitrate: 128_000,
      format: "mp3",
      channel: 1
    },
    subtitle_enable: false
  });
});

test("MiniMax preview takes only the first 200 Unicode code points from a near-limit text", async () => {
  let previewText: string | null = null;
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async (_url, init) => {
      previewText = (JSON.parse(String(init?.body)) as { text: string }).text;
      return jsonResponse({
        data: { audio: "49443304", status: 2 },
        extra_info: {
          audio_length: 2_800,
          audio_sample_rate: 32_000,
          audio_size: 4,
          audio_format: "mp3",
          audio_channel: 1,
        },
        base_resp: { status_code: 0, status_msg: "success" },
      });
    },
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    },
  });
  const request = narrationRequest();
  request.text = `${"😀".repeat(499_999)}A`;

  await adapter.preview(request);

  expect(previewText).toBe("😀".repeat(200));
});

test("a malformed downloaded output becomes a sanitized adapter problem", async () => {
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async () =>
      new Response(Uint8Array.from([0x50, 0x4b, 0x03, 0x04]), {
        status: 200,
        headers: { "content-type": "application/zip" }
      }),
    decodeDownloadedOutput: async () => undefined as never
  });

  await expect(adapter.download("95157322514446")).rejects.toEqual(
    new NarrationAdapterProblem("narration.artifact_invalid", false)
  );
});

test("a response stream failure is retryable without exposing provider details", async () => {
  const providerDetail = "fixture-provider-detail";
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error(providerDetail));
          }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      ),
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    }
  });

  let problem: unknown;
  try {
    await adapter.query("95157322514445");
  } catch (error) {
    problem = error;
  }
  expect(problem).toEqual(
    new NarrationAdapterProblem("narration.provider_unavailable", true)
  );
  expect(String(problem)).not.toContain(providerDetail);
});

test("an upload response for the wrong provider purpose is rejected before task creation", async () => {
  let requests = 0;
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async () => {
      requests += 1;
      return jsonResponse({
        file: {
          file_id: "95157322514444",
          bytes: 128,
          purpose: "voice_clone"
        },
        base_resp: { status_code: 0, status_msg: "success" }
      });
    },
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    }
  });

  await expect(adapter.submit(narrationRequest())).rejects.toEqual(
    new NarrationAdapterProblem(
      "narration.provider_result_invalid",
      false
    )
  );
  expect(requests).toBe(1);
});

test("an oversized provider download is rejected before decoding", async () => {
  let decoded = false;
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    maximumDownloadBytes: 4,
    fetch: async () =>
      new Response(Uint8Array.from([1, 2, 3, 4, 5]), {
        status: 200,
        headers: {
          "content-length": "5",
          "content-type": "application/zip"
        }
      }),
    decodeDownloadedOutput: async () => {
      decoded = true;
      throw new Error("must not decode an oversized response");
    }
  });

  await expect(adapter.download("95157322514446")).rejects.toEqual(
    new NarrationAdapterProblem("narration.download_too_large", false)
  );
  expect(decoded).toBe(false);
});

test("the production download ceiling rejects a formal artifact larger than 64 MiB before reading its body", async () => {
  let decoded = false;
  let bodyCancelled = false;
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(Uint8Array.of(0x50, 0x4b, 0x03, 0x04));
            controller.close();
          },
          cancel() {
            bodyCancelled = true;
          }
        }),
        {
          status: 200,
          headers: {
            "content-length": String(64 * 1024 * 1024 + 1),
            "content-type": "application/zip"
          }
        }
      ),
    decodeDownloadedOutput: async () => {
      decoded = true;
      throw new Error("must not decode an oversized response");
    }
  });

  await expect(adapter.download("95157322514446")).rejects.toEqual(
    new NarrationAdapterProblem("narration.download_too_large", false)
  );
  expect(decoded).toBe(false);
  expect(bodyCancelled).toBe(true);
});

test.each(["model", "voiceId"] as const)(
  "MiniMax never infers a missing %s",
  async (field) => {
    let requests = 0;
    const adapter = new MiniMaxAsyncNarrationAdapter({
      resolveApiKey: async () => "credential",
      resolveProviderSpeed: async () => 1,
      fetch: async () => {
        requests += 1;
        throw new Error("must not call MiniMax");
      },
      decodeDownloadedOutput: async () => {
        throw new Error("download is not part of this test");
      }
    });
    const request = narrationRequest();
    request[field] = "";

    await expect(adapter.submit(request)).rejects.toEqual(
      new NarrationAdapterProblem("narration.request_invalid", false)
    );
    expect(requests).toBe(0);
  }
);

test("unsupported rate calibration fails before credentials or network are used", async () => {
  let resolvedCredential = false;
  let requests = 0;
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => {
      resolvedCredential = true;
      return "credential";
    },
    resolveProviderSpeed: async () => null,
    fetch: async () => {
      requests += 1;
      throw new Error("must not call MiniMax");
    },
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    }
  });

  await expect(adapter.submit(narrationRequest())).rejects.toEqual(
    new NarrationAdapterProblem(
      "narration.calibration_unavailable",
      false
    )
  );
  expect(resolvedCredential).toBe(false);
  expect(requests).toBe(0);
});

test("task creation treats a success response without its output identity as uncertain", async () => {
  const responses = [
    {
      file: {
        file_id: "95157322514444",
        bytes: 128,
        purpose: "t2a_async_input"
      },
      base_resp: { status_code: 0, status_msg: "success" }
    },
    {
      task_id: "95157322514445",
      base_resp: { status_code: 0, status_msg: "success" }
    }
  ];
  const adapter = new MiniMaxAsyncNarrationAdapter({
    resolveApiKey: async () => "credential",
    resolveProviderSpeed: async () => 1,
    fetch: async () => jsonResponse(responses.shift()),
    decodeDownloadedOutput: async () => {
      throw new Error("download is not part of this test");
    }
  });

  await expect(adapter.submit(narrationRequest())).rejects.toEqual(
    new NarrationAdapterProblem(
      "narration.submission_uncertain",
      false
    )
  );
});

function narrationRequest(): NarrationSynthesisRequest {
  return {
    text: "山门夜雨，少年归来。\n\n灵灯亮起！",
    model: "speech-2.8-hd",
    voiceId: "male-fantasy-fixture",
    language: "zh-CN",
    charactersPerMinute: 300,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.2,
      paragraph: 0.3
    },
    audio: {
      format: "mp3",
      sampleRateHz: 32_000,
      bitrateBitsPerSecond: 128_000,
      channels: 1
    }
  };
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

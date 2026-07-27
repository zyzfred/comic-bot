import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  truncate,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import type { AgentProfile } from "../../src/engine/production-engine";

describe("portable Agent Profiles", () => {
  const temporaryRoots: string[] = [];

  afterEach(async () => {
    await Promise.all(
      temporaryRoots.splice(0).map((path) =>
        rm(path, { recursive: true, force: true })
      )
    );
  });

  test("a new Project exposes five schema-backed default Agent Profiles after reopening", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 默认配置.staticcomic");
    const firstEngine = createProductionEngine();

    await firstEngine.execute({
      type: "project.create",
      commandId: "command_create_default_agent_profiles",
      input: {
        packagePath,
        title: "Agent 默认配置",
        primaryAspectRatio: "9:16"
      }
    });

    const created = await firstEngine.inspect({ type: "agent.profiles" });
    expect(created.revision).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      created.profiles.map((profile) => ({
        id: profile.id,
        installationId: profile.runner.installationId,
        modelStrategy: profile.model.strategy,
        outputSchemaPath: profile.outputSchemaPath
      }))
    ).toEqual([
      {
        id: "agent_profile_script_editor",
        installationId: "cli_installation_codex_default",
        modelStrategy: "provider_default",
        outputSchemaPath: "agents/schemas/script-analysis.schema.json"
      },
      {
        id: "agent_profile_character_designer",
        installationId: "cli_installation_codex_default",
        modelStrategy: "provider_default",
        outputSchemaPath: "agents/schemas/character-designs.schema.json"
      },
      {
        id: "agent_profile_storyboard_director",
        installationId: "cli_installation_codex_default",
        modelStrategy: "provider_default",
        outputSchemaPath: "agents/schemas/timeline.schema.json"
      },
      {
        id: "agent_profile_prompt_writer",
        installationId: "cli_installation_codex_default",
        modelStrategy: "provider_default",
        outputSchemaPath: "agents/schemas/timeline.schema.json"
      },
      {
        id: "agent_profile_timeline_reviewer",
        installationId: "cli_installation_codex_default",
        modelStrategy: "provider_default",
        outputSchemaPath: "agents/schemas/timeline.schema.json"
      }
    ]);

    await readFile(join(packagePath, "agents/profiles.json"), "utf8");
    const discoveredSkillHashes = new Map(
      (await firstEngine.inspect({ type: "agent.skills" })).map((skill) => [
        skill.id,
        skill.sha256
      ])
    );
    for (const profile of created.profiles) {
      await access(join(packagePath, profile.outputSchemaPath));
      expect(profile.skills).toHaveLength(1);
      expect(profile.skills[0]?.sha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(discoveredSkillHashes.get(profile.skills[0]?.id ?? "")).toBe(
        profile.skills[0]?.sha256
      );
    }

    await firstEngine.execute({
      type: "project.close",
      commandId: "command_close_default_agent_profiles"
    });

    const reopenedEngine = createProductionEngine();
    await reopenedEngine.execute({
      type: "project.open",
      commandId: "command_reopen_default_agent_profiles",
      input: { packagePath }
    });
    await expect(
      reopenedEngine.inspect({ type: "agent.profiles" })
    ).resolves.toEqual(created);
    await reopenedEngine.execute({
      type: "project.close",
      commandId: "command_close_reopened_default_agent_profiles"
    });
  });

  test("an Agent Profile update persists a symbolic CLI binding and pinned model", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 自定义配置.staticcomic");
    const firstEngine = createProductionEngine();

    await firstEngine.execute({
      type: "project.create",
      commandId: "command_create_custom_agent_profile",
      input: {
        packagePath,
        title: "Agent 自定义配置",
        primaryAspectRatio: "16:9"
      }
    });

    const before = await firstEngine.inspect({ type: "agent.profiles" });
    const original = before.profiles.find(
      (profile) => profile.id === "agent_profile_script_editor"
    );
    if (original === undefined) {
      throw new Error("Expected the default Script Editor Agent Profile.");
    }
    const updated = {
      ...original,
      label: "Kimi 剧本整理",
      runner: {
        ...original.runner,
        kind: "kimi",
        installationId: "cli_installation_kimi_default",
        structuredOutput: "stream_json"
      },
      model: {
        strategy: "pinned",
        model: "kimi-k2.5"
      }
    } satisfies AgentProfile;

    await firstEngine.execute({
      type: "agent.profile.update",
      commandId: "command_update_custom_agent_profile",
      input: {
        expectedRevision: before.revision,
        profile: updated
      }
    });

    const after = await firstEngine.inspect({ type: "agent.profiles" });
    expect(after.revision).not.toBe(before.revision);
    expect(after.profiles).toHaveLength(before.profiles.length);
    expect(
      after.profiles.find(
        (profile) => profile.id === "agent_profile_script_editor"
      )
    ).toEqual(updated);
    await expect(
      firstEngine.execute({
        type: "agent.profile.update",
        commandId: "command_reject_stale_agent_profile",
        input: {
          expectedRevision: before.revision,
          profile: { ...updated, label: "过期的修改" }
        }
      })
    ).rejects.toMatchObject({ code: "agent.profiles_stale" });
    await expect(
      firstEngine.inspect({ type: "agent.profiles" })
    ).resolves.toEqual(after);

    await firstEngine.execute({
      type: "project.close",
      commandId: "command_close_custom_agent_profile"
    });
    const reopenedEngine = createProductionEngine();
    await reopenedEngine.execute({
      type: "project.open",
      commandId: "command_reopen_custom_agent_profile",
      input: { packagePath }
    });
    await expect(
      reopenedEngine.inspect({ type: "agent.profiles" })
    ).resolves.toEqual(after);
    await reopenedEngine.execute({
      type: "project.close",
      commandId: "command_close_reopened_custom_agent_profile"
    });
  });

  test("an Agent Profile update never writes a document over the read limit", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 写入容量.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_agent_profile_write_limit_project",
      input: {
        packagePath,
        title: "Agent 写入容量",
        primaryAspectRatio: "9:16"
      }
    });
    const profilesPath = join(packagePath, "agents/profiles.json");
    const originalDocument = JSON.parse(
      await readFile(profilesPath, "utf8")
    ) as { schemaVersion: 1; profiles: AgentProfile[] };
    const template = originalDocument.profiles[0]!;
    const profiles = [
      template,
      ...Array.from({ length: 63 }, (_, profileIndex): AgentProfile => ({
        ...structuredClone(template),
        id: `agent_profile_bulk_${profileIndex}`,
        skills: Array.from({ length: 32 }, (_, skillIndex) => ({
          id: `skill-${profileIndex}-${skillIndex}`,
          sha256: "a".repeat(64),
          invocation: "explicit" as const
        })),
        promptTemplate: "p".repeat(9_500),
        secretSlotIds: Array.from(
          { length: 32 },
          (_, slotIndex) => `secret_slot_${profileIndex}_${slotIndex}`
        )
      }))
    ];
    const compactDocument = JSON.stringify({ schemaVersion: 1, profiles });
    const formattedDocument = `${JSON.stringify(
      { schemaVersion: 1, profiles },
      null,
      2
    )}\n`;
    expect(Buffer.byteLength(compactDocument, "utf8")).toBeLessThanOrEqual(
      1024 * 1024
    );
    expect(Buffer.byteLength(formattedDocument, "utf8")).toBeGreaterThan(
      1024 * 1024
    );
    await writeFile(profilesPath, compactDocument);
    const before = await engine.inspect({ type: "agent.profiles" });

    try {
      await expect(
        engine.execute({
          type: "agent.profile.update",
          commandId: "command_reject_oversized_agent_profile_write",
          input: {
            expectedRevision: before.revision,
            profile: before.profiles[0]!
          }
        })
      ).rejects.toMatchObject({ code: "agent.profiles_invalid" });
      await expect(readFile(profilesPath, "utf8")).resolves.toBe(
        compactDocument
      );
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_agent_profile_write_limit_project"
      });
    }
  });

  test("an invalid Agent Profile is rejected without changing profiles.json", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 校验.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_agent_validation_project",
      input: {
        packagePath,
        title: "Agent 校验",
        primaryAspectRatio: "9:16"
      }
    });

    const before = await engine.inspect({ type: "agent.profiles" });
    const serializedBefore = await readFile(
      join(packagePath, "agents/profiles.json"),
      "utf8"
    );
    const original = before.profiles[0];
    if (original === undefined) {
      throw new Error("Expected a default Agent Profile.");
    }

    await expect(
      engine.execute({
        type: "agent.profile.update",
        commandId: "command_reject_invalid_agent_profile",
        input: {
          expectedRevision: before.revision,
          profile: {
            ...original,
            outputSchemaPath: "/tmp/host-only.schema.json"
          }
        }
      })
    ).rejects.toMatchObject({ code: "agent.profiles_invalid" });
    await expect(
      readFile(join(packagePath, "agents/profiles.json"), "utf8")
    ).resolves.toBe(serializedBefore);
    await expect(engine.inspect({ type: "agent.profiles" })).resolves.toEqual(
      before
    );
    await engine.execute({
      type: "project.close",
      commandId: "command_close_agent_validation_project"
    });
  });

  test("Profile inspection rejects duplicate Profile IDs in profiles.json", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 重复配置.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_duplicate_agent_profile_project",
      input: {
        packagePath,
        title: "Agent 重复配置",
        primaryAspectRatio: "9:16"
      }
    });
    const profilesPath = join(packagePath, "agents/profiles.json");
    const document = JSON.parse(
      await readFile(profilesPath, "utf8")
    ) as { profiles: unknown[] };
    document.profiles.push(structuredClone(document.profiles[0]));
    await writeFile(profilesPath, JSON.stringify(document));

    try {
      await expect(
        engine.inspect({ type: "agent.profiles" })
      ).rejects.toMatchObject({ code: "agent.profiles_invalid" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_duplicate_agent_profile_project"
      });
    }
  });

  test("Profile inspection rejects duplicate raw Skill IDs in one Profile", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 重复技能.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_duplicate_agent_skill_project",
      input: {
        packagePath,
        title: "Agent 重复技能",
        primaryAspectRatio: "9:16"
      }
    });
    const profilesPath = join(packagePath, "agents/profiles.json");
    const document = JSON.parse(
      await readFile(profilesPath, "utf8")
    ) as {
      profiles: Array<{
        skills: Array<{ id: string; sha256: string; invocation: string }>;
      }>;
    };
    const skill = document.profiles[0]!.skills[0]!;
    document.profiles[0]!.skills.push({
      ...skill,
      sha256: "a".repeat(64),
      invocation: "implicit"
    });
    await writeFile(profilesPath, JSON.stringify(document));

    try {
      await expect(
        engine.inspect({ type: "agent.profiles" })
      ).rejects.toMatchObject({ code: "agent.profiles_invalid" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_duplicate_agent_skill_project"
      });
    }
  });

  test("Profile inspection maps malformed profiles.json to one invalid code", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 损坏配置.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_malformed_agent_profile_project",
      input: {
        packagePath,
        title: "Agent 损坏配置",
        primaryAspectRatio: "9:16"
      }
    });
    await writeFile(
      join(packagePath, "agents/profiles.json"),
      '{"schemaVersion":1,"profiles":['
    );

    try {
      await expect(
        engine.inspect({ type: "agent.profiles" })
      ).rejects.toMatchObject({ code: "agent.profiles_invalid" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_malformed_agent_profile_project"
      });
    }
  });

  test("opening maps malformed profiles.json to the same invalid code", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 打开损坏配置.staticcomic");
    const creator = createProductionEngine();
    await creator.execute({
      type: "project.create",
      commandId: "command_create_malformed_profile_open_project",
      input: {
        packagePath,
        title: "Agent 打开损坏配置",
        primaryAspectRatio: "9:16"
      }
    });
    await creator.execute({
      type: "project.close",
      commandId: "command_close_malformed_profile_open_project"
    });
    await writeFile(
      join(packagePath, "agents/profiles.json"),
      '{"schemaVersion":1,"profiles":['
    );

    const opener = createProductionEngine();
    try {
      await expect(
        opener.execute({
          type: "project.open",
          commandId: "command_reject_malformed_profile_open_project",
          input: { packagePath }
        })
      ).rejects.toMatchObject({ code: "agent.profiles_invalid" });
    } finally {
      await opener.execute({
        type: "project.close",
        commandId: "command_cleanup_malformed_profile_open_project"
      });
    }
  });

  test("Profile inspection rejects profiles.json over the byte limit", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 配置容量.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_oversized_agent_profile_project",
      input: {
        packagePath,
        title: "Agent 配置容量",
        primaryAspectRatio: "9:16"
      }
    });
    const profilesPath = join(packagePath, "agents/profiles.json");
    const serialized = await readFile(profilesPath, "utf8");
    await writeFile(profilesPath, `${serialized}${" ".repeat(1024 * 1024)}`);

    try {
      await expect(
        engine.inspect({ type: "agent.profiles" })
      ).rejects.toMatchObject({ code: "agent.profiles_invalid" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_oversized_agent_profile_project"
      });
    }
  });

  test("Profile inspection maps a non-file profiles.json to invalid", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 配置类型.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_non_file_agent_profile_project",
      input: {
        packagePath,
        title: "Agent 配置类型",
        primaryAspectRatio: "9:16"
      }
    });
    const profilesPath = join(packagePath, "agents/profiles.json");
    await rm(profilesPath);
    await mkdir(profilesPath);

    try {
      await expect(
        engine.inspect({ type: "agent.profiles" })
      ).rejects.toMatchObject({ code: "agent.profiles_invalid" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_non_file_agent_profile_project"
      });
    }
  });

  test("Profile inspection never follows a profiles.json symbolic link", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 配置链接.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_live_profile_symlink_project",
      input: {
        packagePath,
        title: "Agent 配置链接",
        primaryAspectRatio: "9:16"
      }
    });
    const profilesPath = join(packagePath, "agents/profiles.json");
    const outsidePath = join(rootPath, "outside-profiles.json");
    const outsideContents = await readFile(profilesPath, "utf8");
    await writeFile(outsidePath, outsideContents);
    await rm(profilesPath);
    await symlink(outsidePath, profilesPath, "file");

    try {
      await expect(
        engine.inspect({ type: "agent.profiles" })
      ).rejects.toMatchObject({ code: "agent.project_symlink_forbidden" });
      await expect(readFile(outsidePath, "utf8")).resolves.toBe(
        outsideContents
      );
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_live_profile_symlink_project"
      });
    }
  });

  test("an Agent Profile cannot bind an undiscovered Skill ID and hash", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 绑定.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_agent_skill_binding_project",
      input: {
        packagePath,
        title: "Agent Skill 绑定",
        primaryAspectRatio: "9:16"
      }
    });
    const before = await engine.inspect({ type: "agent.profiles" });
    const original = before.profiles[0];
    if (original === undefined) {
      throw new Error("Expected a default Agent Profile.");
    }

    await expect(
      engine.execute({
        type: "agent.profile.update",
        commandId: "command_reject_undiscovered_agent_skill",
        input: {
          expectedRevision: before.revision,
          profile: {
            ...original,
            skills: [
              {
                id: "not-discovered",
                sha256: "a".repeat(64),
                invocation: "explicit"
              }
            ]
          }
        }
      })
    ).rejects.toMatchObject({ code: "agent.skill_unavailable" });
    await expect(engine.inspect({ type: "agent.profiles" })).resolves.toEqual(
      before
    );
    await engine.execute({
      type: "project.close",
      commandId: "command_close_agent_skill_binding_project"
    });
  });

  test("an Agent Profile update rejects changed nested Skill content", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 变更.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_changed_agent_skill_project",
      input: {
        packagePath,
        title: "Agent Skill 变更",
        primaryAspectRatio: "9:16"
      }
    });
    const before = await engine.inspect({ type: "agent.profiles" });
    const profile = before.profiles[0];
    const skill = profile?.skills[0];
    if (profile === undefined || skill === undefined) {
      throw new Error("Expected a default Agent Profile and Skill.");
    }
    const nestedAssetPath = join(
      packagePath,
      "agents/skills",
      skill.id,
      "assets/changed.txt"
    );
    await mkdir(dirname(nestedAssetPath), { recursive: true });
    await writeFile(nestedAssetPath, "changed");

    await expect(
      engine.execute({
        type: "agent.profile.update",
        commandId: "command_reject_changed_agent_skill",
        input: {
          expectedRevision: before.revision,
          profile
        }
      })
    ).rejects.toMatchObject({ code: "agent.skill_unavailable" });
    await expect(engine.inspect({ type: "agent.profiles" })).resolves.toEqual(
      before
    );
    await engine.execute({
      type: "project.close",
      commandId: "command_close_changed_agent_skill_project"
    });
  });

  test("project-local Skills are discovered by stable ID and content hash", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_agent_skill_project",
      input: {
        packagePath,
        title: "Agent Skill",
        primaryAspectRatio: "9:16"
      }
    });

    const skillDirectory = join(packagePath, "agents/skills/local-review");
    await mkdir(skillDirectory);
    await writeFile(
      join(skillDirectory, "SKILL.md"),
      "---\nname: local-review\ndescription: Local project review\n---\n\n# Local Review\n",
      "utf8"
    );

    const skills = await engine.inspect({ type: "agent.skills" });
    expect(skills).toEqual(
      [...skills].sort((left, right) => left.id.localeCompare(right.id))
    );
    expect(skills).toContainEqual({
      id: "local-review",
      sha256: "d4061f06ee018017c1f3e5ac4cedb3b37ed1fbe6cf9d60e858e1549a5eb7ac23"
    });

    const profiles = await engine.inspect({ type: "agent.profiles" });
    const original = profiles.profiles[0];
    const localSkill = skills.find((skill) => skill.id === "local-review");
    if (original === undefined || localSkill === undefined) {
      throw new Error("Expected a default Agent Profile and local Skill.");
    }
    await engine.execute({
      type: "agent.profile.update",
      commandId: "command_bind_local_agent_skill",
      input: {
        expectedRevision: profiles.revision,
        profile: {
          ...original,
          skills: [
            ...original.skills,
            { ...localSkill, invocation: "explicit" }
          ]
        }
      }
    });
    const updated = await engine.inspect({ type: "agent.profiles" });
    expect(updated.profiles[0]?.skills).toContainEqual({
      id: "local-review",
      sha256: "d4061f06ee018017c1f3e5ac4cedb3b37ed1fbe6cf9d60e858e1549a5eb7ac23",
      invocation: "explicit"
    });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_agent_skill_project"
    });
  });

  test.each([
    "scripts/normalize.mjs",
    "references/style.md",
    "assets/palette.bin"
  ])(
    "changing Skill package file %s changes its discovered hash",
    async (relativeFilePath) => {
      const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
      temporaryRoots.push(rootPath);
      const packagePath = join(rootPath, "Agent Skill 包哈希.staticcomic");
      const engine = createProductionEngine();
      const commandSuffix = relativeFilePath.replaceAll("/", "_");
      await engine.execute({
        type: "project.create",
        commandId: `command_create_skill_package_hash_project_${commandSuffix}`,
        input: {
          packagePath,
          title: "Agent Skill 包哈希",
          primaryAspectRatio: "9:16"
        }
      });
      const skillDirectory = join(packagePath, "agents/skills/package-hash");
      const nestedFilePath = join(skillDirectory, relativeFilePath);
      await mkdir(dirname(nestedFilePath), { recursive: true });
      await writeFile(
        join(skillDirectory, "SKILL.md"),
        "---\nname: package-hash\ndescription: Package hash\n---\n"
      );
      await writeFile(nestedFilePath, "first");

      const before = await engine.inspect({ type: "agent.skills" });
      const beforeHash = before.find((skill) => skill.id === "package-hash")
        ?.sha256;
      await writeFile(nestedFilePath, "other");
      const after = await engine.inspect({ type: "agent.skills" });
      const afterHash = after.find((skill) => skill.id === "package-hash")
        ?.sha256;

      await engine.execute({
        type: "project.close",
        commandId: `command_close_skill_package_hash_project_${commandSuffix}`
      });
      expect(beforeHash).toMatch(/^[a-f0-9]{64}$/u);
      expect(afterHash).not.toBe(beforeHash);
    }
  );

  test("Skill package hashing is independent of file creation order", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 排序.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_skill_package_order_project",
      input: {
        packagePath,
        title: "Agent Skill 排序",
        primaryAspectRatio: "9:16"
      }
    });
    const skillDirectory = join(packagePath, "agents/skills/stable-order");
    const skillContents = "---\nname: stable-order\ndescription: Stable order\n---\n";
    await mkdir(join(skillDirectory, "scripts"), { recursive: true });
    await mkdir(join(skillDirectory, "references"));
    await writeFile(join(skillDirectory, "SKILL.md"), skillContents);
    await writeFile(join(skillDirectory, "scripts/z.txt"), "script");
    await writeFile(join(skillDirectory, "references/a.txt"), "reference");
    const first = await engine.inspect({ type: "agent.skills" });
    const firstHash = first.find((skill) => skill.id === "stable-order")
      ?.sha256;

    await rm(skillDirectory, { recursive: true, force: true });
    await mkdir(join(skillDirectory, "references"), { recursive: true });
    await writeFile(join(skillDirectory, "references/a.txt"), "reference");
    await mkdir(join(skillDirectory, "scripts"));
    await writeFile(join(skillDirectory, "scripts/z.txt"), "script");
    await writeFile(join(skillDirectory, "SKILL.md"), skillContents);
    const second = await engine.inspect({ type: "agent.skills" });
    const secondHash = second.find((skill) => skill.id === "stable-order")
      ?.sha256;

    await engine.execute({
      type: "project.close",
      commandId: "command_close_skill_package_order_project"
    });
    expect(firstHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(secondHash).toBe(firstHash);
  });

  test("opening a Ticket 01 Project safely migrates missing Agent Profile defaults once", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Ticket 01 项目.staticcomic");
    const creator = createProductionEngine();
    await creator.execute({
      type: "project.create",
      commandId: "command_create_ticket_01_project",
      input: {
        packagePath,
        title: "Ticket 01 项目",
        primaryAspectRatio: "9:16"
      }
    });
    await creator.execute({
      type: "project.close",
      commandId: "command_close_ticket_01_project"
    });
    await rm(join(packagePath, "agents"), { recursive: true, force: true });
    await mkdir(join(packagePath, "agents/runs"), { recursive: true });
    const preservedSkillDirectory = join(
      packagePath,
      "agents/skills/staticcomic-script-editor"
    );
    const preservedSkill =
      "---\nname: staticcomic-script-editor\ndescription: Preserved local edit\n---\n\n# Custom Script Editor\n";
    await mkdir(preservedSkillDirectory, { recursive: true });
    await writeFile(join(preservedSkillDirectory, "SKILL.md"), preservedSkill);

    const firstOpen = createProductionEngine();
    await firstOpen.execute({
      type: "project.open",
      commandId: "command_migrate_ticket_01_project",
      input: { packagePath }
    });
    const migrated = await firstOpen.inspect({ type: "agent.profiles" });
    expect(migrated.profiles).toHaveLength(5);
    expect(migrated.profiles[0]?.skills[0]?.sha256).toBe(
      "bb0a67fc0b36e3261e59726f116df61d90f32cae96afcc6445bd0b64af6fb30d"
    );
    await expect(
      readFile(join(preservedSkillDirectory, "SKILL.md"), "utf8")
    ).resolves.toBe(preservedSkill);
    const serializedAfterMigration = await readFile(
      join(packagePath, "agents/profiles.json"),
      "utf8"
    );
    await firstOpen.execute({
      type: "project.close",
      commandId: "command_close_migrated_ticket_01_project"
    });

    const secondOpen = createProductionEngine();
    await secondOpen.execute({
      type: "project.open",
      commandId: "command_reopen_migrated_ticket_01_project",
      input: { packagePath }
    });
    await expect(
      secondOpen.inspect({ type: "agent.profiles" })
    ).resolves.toEqual(migrated);
    await expect(
      readFile(join(packagePath, "agents/profiles.json"), "utf8")
    ).resolves.toBe(serializedAfterMigration);
    await secondOpen.execute({
      type: "project.close",
      commandId: "command_close_remigrated_ticket_01_project"
    });
  });

  test.each([
    ["agents directory", "agents", "directory"],
    ["schemas directory", "agents/schemas", "directory"],
    ["skills directory", "agents/skills", "directory"],
    [
      "Skill directory",
      "agents/skills/staticcomic-script-editor",
      "directory"
    ],
    [
      "SKILL.md",
      "agents/skills/staticcomic-script-editor/SKILL.md",
      "file"
    ],
    ["profiles.json", "agents/profiles.json", "file"]
  ] as const)(
    "opening rejects a symbolic link at the %s boundary",
    async (_label, relativeTarget, targetKind) => {
      const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
      temporaryRoots.push(rootPath);
      const packagePath = join(rootPath, "Agent 符号链接.staticcomic");
      const creator = createProductionEngine();
      await creator.execute({
        type: "project.create",
        commandId: `command_create_symlink_project_${targetKind}`,
        input: {
          packagePath,
          title: "Agent 符号链接",
          primaryAspectRatio: "9:16"
        }
      });
      await creator.execute({
        type: "project.close",
        commandId: `command_close_symlink_project_${targetKind}`
      });

      const targetPath = join(packagePath, relativeTarget);
      const outsidePath = join(
        rootPath,
        `outside-${relativeTarget.replaceAll("/", "-")}`
      );
      const sentinel = "outside-project-must-stay-untouched";
      await rm(targetPath, { recursive: true, force: true });
      if (targetKind === "directory") {
        await mkdir(outsidePath);
        await writeFile(join(outsidePath, "sentinel.txt"), sentinel);
        await symlink(outsidePath, targetPath, "dir");
      } else {
        await writeFile(outsidePath, sentinel);
        await symlink(outsidePath, targetPath, "file");
      }

      const opener = createProductionEngine();
      try {
        await expect(
          opener.execute({
            type: "project.open",
            commandId: `command_reject_symlink_project_${targetKind}`,
            input: { packagePath }
          })
        ).rejects.toMatchObject({ code: "agent.project_symlink_forbidden" });
      } finally {
        await opener.execute({
          type: "project.close",
          commandId: `command_cleanup_symlink_project_${targetKind}`
        });
      }
      await expect(
        readFile(
          targetKind === "directory"
            ? join(outsidePath, "sentinel.txt")
            : outsidePath,
          "utf8"
        )
      ).resolves.toBe(sentinel);
      if (targetKind === "directory") {
        await expect(readdir(outsidePath)).resolves.toEqual(["sentinel.txt"]);
      }
    }
  );

  test("Skill discovery rejects a SKILL.md symbolic link introduced after opening", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 符号链接.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_live_symlink_project",
      input: {
        packagePath,
        title: "Agent Skill 符号链接",
        primaryAspectRatio: "9:16"
      }
    });
    const skillPath = join(
      packagePath,
      "agents/skills/staticcomic-script-editor/SKILL.md"
    );
    const outsidePath = join(rootPath, "outside-live-skill.md");
    await writeFile(outsidePath, "outside-project-skill");
    await rm(skillPath);
    await symlink(outsidePath, skillPath, "file");

    await expect(
      engine.inspect({ type: "agent.skills" })
    ).rejects.toMatchObject({ code: "agent.project_symlink_forbidden" });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_live_symlink_project"
    });
  });

  test("Skill discovery rejects a symbolic link nested inside a package", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 嵌套符号链接.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_nested_symlink_project",
      input: {
        packagePath,
        title: "Agent Skill 嵌套符号链接",
        primaryAspectRatio: "9:16"
      }
    });
    const scriptsDirectory = join(
      packagePath,
      "agents/skills/staticcomic-script-editor/scripts/nested"
    );
    const outsidePath = join(rootPath, "outside-nested-script.mjs");
    await mkdir(scriptsDirectory, { recursive: true });
    await writeFile(outsidePath, "outside-project-script");
    await symlink(outsidePath, join(scriptsDirectory, "normalize.mjs"), "file");

    await expect(
      engine.inspect({ type: "agent.skills" })
    ).rejects.toMatchObject({ code: "agent.project_symlink_forbidden" });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_nested_symlink_project"
    });
  });

  test("Skill discovery limits top-level entries before package inspection", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 顶层条目上限.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_skill_top_level_entry_limit_project",
      input: {
        packagePath,
        title: "Agent Skill 顶层条目上限",
        primaryAspectRatio: "9:16"
      }
    });
    const skillsDirectory = join(packagePath, "agents/skills");
    for (let index = 0; index < 1_020; index += 1) {
      await writeFile(join(skillsDirectory, `.ignored-${index}.txt`), "");
    }

    try {
      await expect(
        engine.inspect({ type: "agent.skills" })
      ).rejects.toMatchObject({ code: "agent.skill_package_limit_exceeded" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_skill_top_level_entry_limit_project"
      });
    }
  });

  test("Skill discovery limits top-level Skill candidates", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 候选上限.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_skill_candidate_limit_project",
      input: {
        packagePath,
        title: "Agent Skill 候选上限",
        primaryAspectRatio: "9:16"
      }
    });
    const skillsDirectory = join(packagePath, "agents/skills");
    for (let index = 0; index < 252; index += 1) {
      await mkdir(join(skillsDirectory, `candidate-${index}`));
    }

    try {
      await expect(
        engine.inspect({ type: "agent.skills" })
      ).rejects.toMatchObject({ code: "agent.skill_package_limit_exceeded" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_skill_candidate_limit_project"
      });
    }
  });

  test("Skill discovery rejects a package over the file-count limit", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 文件上限.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_skill_file_limit_project",
      input: {
        packagePath,
        title: "Agent Skill 文件上限",
        primaryAspectRatio: "9:16"
      }
    });
    const skillDirectory = join(packagePath, "agents/skills/too-many-files");
    const assetsDirectory = join(skillDirectory, "assets");
    await mkdir(assetsDirectory, { recursive: true });
    await writeFile(
      join(skillDirectory, "SKILL.md"),
      "---\nname: too-many-files\ndescription: Too many files\n---\n"
    );
    for (let index = 0; index < 512; index += 1) {
      await writeFile(join(assetsDirectory, `asset-${index}.txt`), "");
    }

    try {
      await expect(
        engine.inspect({ type: "agent.skills" })
      ).rejects.toMatchObject({ code: "agent.skill_package_limit_exceeded" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_skill_file_limit_project"
      });
    }
  });

  test("Skill discovery rejects too many empty package directories", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 目录上限.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_skill_directory_limit_project",
      input: {
        packagePath,
        title: "Agent Skill 目录上限",
        primaryAspectRatio: "9:16"
      }
    });
    const skillDirectory = join(packagePath, "agents/skills/too-many-dirs");
    const assetsDirectory = join(skillDirectory, "assets");
    await mkdir(assetsDirectory, { recursive: true });
    await writeFile(
      join(skillDirectory, "SKILL.md"),
      "---\nname: too-many-dirs\ndescription: Too many directories\n---\n"
    );
    for (let index = 0; index < 1_024; index += 1) {
      await mkdir(join(assetsDirectory, `directory-${index}`));
    }

    try {
      await expect(
        engine.inspect({ type: "agent.skills" })
      ).rejects.toMatchObject({ code: "agent.skill_package_limit_exceeded" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_skill_directory_limit_project"
      });
    }
  });

  test("Skill discovery rejects excessive package directory depth", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 目录深度.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_skill_directory_depth_project",
      input: {
        packagePath,
        title: "Agent Skill 目录深度",
        primaryAspectRatio: "9:16"
      }
    });
    const skillDirectory = join(packagePath, "agents/skills/too-deep");
    await mkdir(skillDirectory);
    await writeFile(
      join(skillDirectory, "SKILL.md"),
      "---\nname: too-deep\ndescription: Too deep\n---\n"
    );
    let nestedDirectory = skillDirectory;
    for (let depth = 0; depth < 33; depth += 1) {
      nestedDirectory = join(nestedDirectory, "nested");
      await mkdir(nestedDirectory);
    }

    try {
      await expect(
        engine.inspect({ type: "agent.skills" })
      ).rejects.toMatchObject({ code: "agent.skill_package_limit_exceeded" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_skill_directory_depth_project"
      });
    }
  });

  test("Skill discovery rejects a package with an oversized file", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 容量上限.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_skill_byte_limit_project",
      input: {
        packagePath,
        title: "Agent Skill 容量上限",
        primaryAspectRatio: "9:16"
      }
    });
    const skillDirectory = join(packagePath, "agents/skills/too-many-bytes");
    const oversizedAssetPath = join(skillDirectory, "assets/archive.bin");
    await mkdir(dirname(oversizedAssetPath), { recursive: true });
    await writeFile(
      join(skillDirectory, "SKILL.md"),
      "---\nname: too-many-bytes\ndescription: Too many bytes\n---\n"
    );
    await writeFile(oversizedAssetPath, "");
    await truncate(oversizedAssetPath, 16 * 1024 * 1024 + 1);

    try {
      await expect(
        engine.inspect({ type: "agent.skills" })
      ).rejects.toMatchObject({ code: "agent.skill_package_limit_exceeded" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_skill_byte_limit_project"
      });
    }
  });

  test("Skill discovery rejects a package over the total-byte limit", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agents-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent Skill 总容量上限.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_skill_total_byte_limit_project",
      input: {
        packagePath,
        title: "Agent Skill 总容量上限",
        primaryAspectRatio: "9:16"
      }
    });
    const skillDirectory = join(packagePath, "agents/skills/large-package");
    const assetsDirectory = join(skillDirectory, "assets");
    await mkdir(assetsDirectory, { recursive: true });
    await writeFile(
      join(skillDirectory, "SKILL.md"),
      "---\nname: large-package\ndescription: Large package\n---\n"
    );
    for (let index = 0; index < 4; index += 1) {
      const assetPath = join(assetsDirectory, `asset-${index}.bin`);
      await writeFile(assetPath, "");
      await truncate(assetPath, 16 * 1024 * 1024);
    }

    try {
      await expect(
        engine.inspect({ type: "agent.skills" })
      ).rejects.toMatchObject({ code: "agent.skill_package_limit_exceeded" });
    } finally {
      await engine.execute({
        type: "project.close",
        commandId: "command_close_skill_total_byte_limit_project"
      });
    }
  });
});

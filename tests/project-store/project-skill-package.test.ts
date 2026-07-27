import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  hashProjectSkillPackage,
  isValidAgentSkillName,
} from "../../src/project-store/project-skill-package";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test.each(["s".repeat(129), "-leading"])(
  "a Project Skill rejects an ID outside the safe Profile v1 contract: %s",
  async (skillId) => {
    const fixture = await createSkillPackage(
      skillId,
      `---\nname: ${skillId}\ndescription: Invalid fixture.\n---\n\n# Fixture\n`,
    );

    await expect(hashProjectSkillPackage(fixture)).rejects.toMatchObject({
      code: "agent.skill_package_invalid",
    });
  },
);

test.each(["", "../skill", "skill/name", "skill.name", "s".repeat(129)])(
  "Project Skill validation rejects an empty, path-like, or oversized ID: %s",
  (skillId) => {
    expect(isValidAgentSkillName(skillId)).toBe(false);
  },
);

test.each(["Legacy_Skill", "trailing-", "double--hyphen", "s".repeat(128)])(
  "a Project Skill accepts a safe legacy Profile v1 ID: %s",
  async (skillId) => {
    const fixture = await createSkillPackage(
      skillId,
      `---\nname: ${skillId}\ndescription: Legacy fixture.\n---\n\n# Fixture\n`,
    );

    await expect(hashProjectSkillPackage(fixture)).resolves.toMatch(
      /^[a-f0-9]{64}$/u,
    );
  },
);

test("a Project Skill reads a nonempty Ticket 02 SKILL.md without frontmatter", async () => {
  const fixture = await createSkillPackage(
    "fixture-skill",
    "# Ticket 02 legacy skill\n\n旧版技能内容。\n",
  );

  await expect(hashProjectSkillPackage(fixture)).resolves.toMatch(
    /^[a-f0-9]{64}$/u,
  );
});

test.each([
  ["empty legacy content", " \n\t\n"],
  [
    "unterminated frontmatter",
    "---\nname: fixture-skill\ndescription: Missing delimiter.\n",
  ],
])("a Project Skill rejects %s", async (_label, skillMarkdown) => {
  const fixture = await createSkillPackage("fixture-skill", skillMarkdown);

  await expect(hashProjectSkillPackage(fixture)).rejects.toMatchObject({
    code: "agent.skill_package_invalid",
  });
});

test("a Project Skill requires its frontmatter name to match its directory", async () => {
  const fixture = await createSkillPackage(
    "fixture-skill",
    "---\nname: other-skill\ndescription: Valid fixture description.\n---\n\n# Fixture\n",
  );

  await expect(hashProjectSkillPackage(fixture)).rejects.toMatchObject({
    code: "agent.skill_package_invalid",
  });
});

test("a legacy Project Skill requires a case-exact frontmatter name", async () => {
  const fixture = await createSkillPackage(
    "Legacy_Skill",
    "---\nname: legacy_skill\ndescription: Wrong case.\n---\n\n# Fixture\n",
  );

  await expect(hashProjectSkillPackage(fixture)).rejects.toMatchObject({
    code: "agent.skill_package_invalid",
  });
});

test.each([
  ["missing", "---\nname: fixture-skill\n---\n\n# Fixture\n"],
  ["blank", '---\nname: fixture-skill\ndescription: "   "\n---\n\n# Fixture\n'],
])(
  "a Project Skill rejects a %s frontmatter description",
  async (_label, skillMarkdown) => {
    const fixture = await createSkillPackage("fixture-skill", skillMarkdown);

    await expect(hashProjectSkillPackage(fixture)).rejects.toMatchObject({
      code: "agent.skill_package_invalid",
    });
  },
);

test("a Project Skill accepts a 64-character ID and YAML description", async () => {
  const skillId = "s".repeat(64);
  const fixture = await createSkillPackage(
    skillId,
    `---\nname: ${skillId}\ndescription: >\n  Valid multiline fixture description.\n---\n\n# Fixture\n`,
  );

  await expect(hashProjectSkillPackage(fixture)).resolves.toMatch(
    /^[a-f0-9]{64}$/u,
  );
});

async function createSkillPackage(skillId: string, skillMarkdown: string) {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-skill-package-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "story.staticcomic");
  const agentsDirectory = join(packagePath, "agents");
  const skillsDirectory = join(agentsDirectory, "skills");
  const skillDirectory = join(skillsDirectory, skillId);
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(join(skillDirectory, "SKILL.md"), skillMarkdown, "utf8");
  return {
    packagePath,
    agentsDirectory,
    skillsDirectory,
    skillDirectory,
  };
}

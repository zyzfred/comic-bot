import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import ts from "typescript";
import { expect, test } from "vitest";

const visibleAttributes = new Set([
  "alt",
  "aria-description",
  "aria-label",
  "placeholder",
  "title"
]);

test("the Renderer has no user-visible literal words outside the Chinese copy catalog", async () => {
  const filenames = await rendererSourceFiles("src/renderer");
  const violations: string[] = [];

  for (const filename of filenames) {
    const source = await readFile(filename, "utf8");
    const sourceFile = ts.createSourceFile(
      filename,
      source,
      ts.ScriptTarget.Latest,
      true,
      filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    collectVisibleLiteralWords(sourceFile, violations);
  }

  expect(violations).toEqual([]);
});

function collectVisibleLiteralWords(
  sourceFile: ts.SourceFile,
  violations: string[]
): void {
  const record = (node: ts.Node, value: string) => {
    const normalized = value.replace(/\s+/gu, " ").trim();
    if (!/\p{L}/u.test(normalized)) {
      return;
    }
    const position = sourceFile.getLineAndCharacterOfPosition(node.getStart());
    violations.push(
      `${sourceFile.fileName}:${position.line + 1}:${position.character + 1} ${JSON.stringify(normalized)}`
    );
  };

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      record(node, node.getText(sourceFile));
    } else if (
      ts.isJsxExpression(node) &&
      node.expression !== undefined &&
      (ts.isStringLiteral(node.expression) ||
        ts.isNoSubstitutionTemplateLiteral(node.expression))
    ) {
      record(node, node.expression.text);
    } else if (
      ts.isJsxAttribute(node) &&
      visibleAttributes.has(node.name.getText(sourceFile)) &&
      node.initializer !== undefined &&
      ts.isStringLiteral(node.initializer)
    ) {
      record(node, node.initializer.text);
    } else if (
      ts.isNewExpression(node) &&
      node.expression.getText(sourceFile) === "Error" &&
      node.arguments?.[0] !== undefined &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      record(node, node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
}

async function rendererSourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        return rendererSourceFiles(path);
      }
      return /\.(?:ts|tsx)$/u.test(entry.name) ? [path] : [];
    })
  );
  return nested.flat().sort();
}

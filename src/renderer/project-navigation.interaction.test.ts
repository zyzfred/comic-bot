import {
  createElement,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { expect, test, vi } from "vitest";

import { ProjectNavigation } from "./app";

test("点击当前项目会从辅助工作区返回制作阶段", () => {
  const onSelectCurrentProject = vi.fn();
  const tree = resolveNode(
    createElement(ProjectNavigation, {
      projectTitle: "静态漫测试",
      ratioLabel: "横屏 16:9",
      workspaceView: "settings",
      consoleOpen: false,
      onSelectCurrentProject,
      onSelectEpisodes: vi.fn(),
      onSelectCharacters: vi.fn(),
      onSelectSettings: vi.fn(),
      onToggleAgentConsole: vi.fn(),
    }),
  );

  const button = buttonByLabel(tree, "当前项目");
  expect(button.props["aria-current"]).toBeUndefined();
  (button.props.onClick as () => void)();

  expect(onSelectCurrentProject).toHaveBeenCalledOnce();
  const currentButton = buttonByLabel(
    resolveNode(
      createElement(ProjectNavigation, {
        projectTitle: "静态漫测试",
        ratioLabel: "横屏 16:9",
        workspaceView: "stage",
        consoleOpen: false,
        onSelectCurrentProject,
        onSelectEpisodes: vi.fn(),
        onSelectCharacters: vi.fn(),
        onSelectSettings: vi.fn(),
        onToggleAgentConsole: vi.fn(),
      }),
    ),
    "当前项目",
  );
  expect(currentButton.props["aria-current"]).toBe("page");
});

test("点击 Agent 会切换底部控制台", () => {
  const onToggleAgentConsole = vi.fn();
  const props = {
    projectTitle: "静态漫测试",
    ratioLabel: "横屏 16:9",
    workspaceView: "stage",
    onSelectCurrentProject: vi.fn(),
    onSelectEpisodes: vi.fn(),
    onSelectCharacters: vi.fn(),
    onSelectSettings: vi.fn(),
    consoleOpen: false,
    onToggleAgentConsole,
  } satisfies ComponentProps<typeof ProjectNavigation>;
  const tree = resolveNode(createElement(ProjectNavigation, props));

  const button = buttonByLabel(tree, "Agent");
  expect(button.props["aria-expanded"]).toBe(false);
  expect(button.props["aria-controls"]).toBe("agent-console");
  (button.props.onClick as () => void)();

  expect(onToggleAgentConsole).toHaveBeenCalledOnce();
  const openButton = buttonByLabel(
    resolveNode(
      createElement(ProjectNavigation, { ...props, consoleOpen: true }),
    ),
    "Agent",
  );
  expect(openButton.props["aria-expanded"]).toBe(true);
});

interface TestNode {
  type: string;
  props: Record<string, unknown>;
  children: TestNode[];
}

function resolveNode(node: ReactNode): TestNode[] {
  if (Array.isArray(node)) {
    return node.flatMap(resolveNode);
  }
  if (
    node === null ||
    node === undefined ||
    typeof node === "boolean" ||
    typeof node === "string" ||
    typeof node === "number"
  ) {
    return [];
  }
  const element = node as ReactElement<Record<string, unknown>>;
  if (typeof element.type === "function") {
    const component = element.type as (
      props: Record<string, unknown>,
    ) => ReactNode;
    return resolveNode(component(element.props));
  }
  if (typeof element.type !== "string") {
    return resolveNode(element.props.children as ReactNode);
  }
  return [
    {
      type: element.type,
      props: element.props,
      children: resolveNode(element.props.children as ReactNode),
    },
  ];
}

function allNodes(nodes: readonly TestNode[]): TestNode[] {
  return nodes.flatMap((node) => [node, ...allNodes(node.children)]);
}

function textContent(node: TestNode): string {
  const children = node.props.children;
  if (typeof children === "string" || typeof children === "number") {
    return String(children);
  }
  return node.children.map(textContent).join("");
}

function buttonByLabel(nodes: readonly TestNode[], label: string): TestNode {
  const button = allNodes(nodes).find(
    (node) => node.type === "button" && textContent(node).trim() === label,
  );
  expect(button, `missing button ${label}`).toBeDefined();
  return button!;
}

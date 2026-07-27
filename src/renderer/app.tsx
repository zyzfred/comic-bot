import { useEffect, useRef, useState } from "react";

import copy from "../../docs/copy.zh-CN.json";
import type {
  PrimaryAspectRatio,
  ProjectSnapshot
} from "../shared/production-contract";
import {
  problemCopyFor,
  type ProblemContext
} from "./problem-copy";

const stages = [
  "stage.script",
  "stage.voice",
  "stage.rhythm",
  "stage.storyboard",
  "stage.images",
  "stage.final"
] as const;

type CopyKey = keyof typeof copy;
type StageKey = (typeof stages)[number];
type StageState = "notStarted" | "ready";

const inspectorWidths = {
  minimum: 280,
  initial: 304,
  maximum: 420,
  step: 24
} as const;

function text(key: CopyKey): string {
  return copy[key];
}

export function App() {
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [project, setProject] = useState<ProjectSnapshot | null>(null);
  const [operation, setOperation] = useState<"idle" | "opening">("idle");
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const [engineProblemCode, setEngineProblemCode] = useState<string | null>(
    null
  );
  const [recoveringEngine, setRecoveringEngine] = useState(false);

  const openProject = async () => {
    setOperation("opening");
    setProblemCode(null);
    try {
      const result = await window.staticComic.chooseAndOpenProject();
      if (!result.ok) {
        setProblemCode(result.problem.code);
        return;
      }
      if (result.value !== null) {
        setProject(result.value);
      }
    } catch {
      setProblemCode("project.open_failed");
    } finally {
      setOperation("idle");
    }
  };

  const retryEngineRecovery = async () => {
    setRecoveringEngine(true);
    try {
      const result = await window.staticComic.retryEngineRecovery();
      if (!result.ok) {
        setEngineProblemCode(result.problem.code);
        return;
      }
      if (result.value !== null) {
        setProject(result.value);
      }
      setEngineProblemCode(null);
    } catch {
      setEngineProblemCode("engine.recovery_failed");
    } finally {
      setRecoveringEngine(false);
    }
  };

  useEffect(
    () =>
      window.staticComic.onEngineProblem((problem) => {
        setEngineProblemCode(problem.code);
      }),
    []
  );

  useEffect(() => {
    document.title = text("app.name");
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !event.metaKey ||
        project !== null ||
        createDialogOpen ||
        operation === "opening"
      ) {
        return;
      }
      switch (event.key.toLowerCase()) {
        case "n":
          event.preventDefault();
          setCreateDialogOpen(true);
          break;
        case "o":
          event.preventDefault();
          void openProject();
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createDialogOpen, operation, project]);

  if (project !== null) {
    return (
      <ProjectWorkspace
        snapshot={project}
        engineProblemCode={engineProblemCode}
        recoveringEngine={recoveringEngine}
        onRetryEngine={() => void retryEngineRecovery()}
      />
    );
  }

  return (
    <div className="app-shell" data-view="welcome">
      <header className="titlebar">
        <div className="brand" aria-label={text("app.name")}>
          <span className="brand-mark" aria-hidden="true">
            {text("app.mark")}
          </span>
          <span>
            <strong>{text("app.name")}</strong>
            <small>{text("app.local")}</small>
          </span>
        </div>
        <div className="window-context" aria-hidden="true">
          {text("app.local")}
        </div>
      </header>

      <main className="welcome-layout">
        <section className="welcome-primary" aria-labelledby="welcome-title">
          <StageRail />
          <div className="welcome-copy">
            <p className="eyebrow">{text("app.local")}</p>
            <h1 id="welcome-title">{text("welcome.title")}</h1>
            <p className="welcome-body">{text("welcome.body")}</p>
            <div className="welcome-actions">
              <button
                className="button button-primary"
                type="button"
                onClick={() => setCreateDialogOpen(true)}
              >
                {text("project.new")}
              </button>
              <button
                className="button button-secondary"
                type="button"
                disabled={operation === "opening"}
                onClick={() => void openProject()}
              >
                {operation === "opening"
                  ? text("project.opening")
                  : text("project.open")}
              </button>
            </div>
            {operation === "opening" ? (
              <p className="operation-status" role="status">
                {text("project.opening")}
              </p>
            ) : null}
            {problemCode !== null ? (
              <ProblemAlert
                code={problemCode}
                context="open"
                action={{
                  label: text("action.tryAgain"),
                  onClick: () => void openProject()
                }}
              />
            ) : null}
            {engineProblemCode !== null ? (
              <EngineProblemAlert
                code={engineProblemCode}
                recovering={recoveringEngine}
                onRetry={() => void retryEngineRecovery()}
              />
            ) : null}
          </div>
          <p className="workspace-hint">{text("project.workspaceHint")}</p>
        </section>

        <section className="recent-panel" aria-labelledby="recent-title">
          <div className="section-heading">
            <h2 id="recent-title">{text("project.recent")}</h2>
            <span className="section-rule" aria-hidden="true" />
          </div>
          <div className="empty-projects">
            <span className="empty-glyph" aria-hidden="true">
              ＋
            </span>
            <p>{text("project.empty")}</p>
          </div>
        </section>
      </main>

      {createDialogOpen ? (
        <CreateProjectDialog
          onClose={() => setCreateDialogOpen(false)}
          onCreated={(snapshot) => {
            setCreateDialogOpen(false);
            setProject(snapshot);
          }}
        />
      ) : null}
    </div>
  );
}

interface StageRailProps {
  selectedStage?: StageKey;
  onSelectStage?: (stage: StageKey) => void;
}

function StageRail({ selectedStage, onSelectStage }: StageRailProps = {}) {
  return (
    <nav className="stage-rail" aria-label={text("stage.railLabel")}>
      <span className="stage-track" aria-hidden="true" />
      {stages.map((key) => {
        const state: StageState =
          onSelectStage !== undefined && key === "stage.script"
            ? "ready"
            : "notStarted";
        const contents = (
          <>
            <span className="stage-node" aria-hidden="true">
              {state === "ready" ? "○" : "•"}
            </span>
            <span className="stage-name">{text(key)}</span>
            <small className="stage-status">{text(`status.${state}`)}</small>
          </>
        );

        return onSelectStage === undefined ? (
          <div className="stage" data-state={state} key={key}>
            {contents}
          </div>
        ) : (
          <button
            className="stage"
            data-state={state}
            aria-current={selectedStage === key ? "step" : undefined}
            key={key}
            type="button"
            onClick={() => onSelectStage(key)}
          >
            {contents}
          </button>
        );
      })}
    </nav>
  );
}

interface CreateProjectDialogProps {
  onClose: () => void;
  onCreated: (snapshot: ProjectSnapshot) => void;
}

function CreateProjectDialog({ onClose, onCreated }: CreateProjectDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [directoryPath, setDirectoryPath] = useState<string | null>(null);
  const [ratio, setRatio] = useState<PrimaryAspectRatio | null>(null);
  const [choosingDirectory, setChoosingDirectory] = useState(false);
  const [creating, setCreating] = useState(false);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const [problemContext, setProblemContext] = useState<"create" | "location">(
    "create"
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  const chooseDirectory = async () => {
    setChoosingDirectory(true);
    setProblemCode(null);
    setProblemContext("location");
    try {
      const result = await window.staticComic.chooseCreateDirectory();
      if (!result.ok) {
        setProblemCode(result.problem.code);
        return;
      }
      if (result.value !== null) {
        setDirectoryPath(result.value);
      }
    } catch {
      setProblemCode("project.location_failed");
    } finally {
      setChoosingDirectory(false);
    }
  };

  const createProject = async () => {
    if (ratio === null || directoryPath === null || title.trim().length === 0) {
      return;
    }
    setCreating(true);
    setProblemCode(null);
    setProblemContext("create");
    try {
      const result = await window.staticComic.createProject({
        title,
        primaryAspectRatio: ratio
      });
      if (!result.ok) {
        setProblemCode(result.problem.code);
        return;
      }
      onCreated(result.value);
    } catch {
      setProblemCode("project.create_failed");
    } finally {
      setCreating(false);
    }
  };

  const canCreate =
    !creating &&
    !choosingDirectory &&
    title.trim().length > 0 &&
    directoryPath !== null &&
    ratio !== null;

  return (
    <dialog
      ref={dialogRef}
      className="project-dialog"
      aria-labelledby="create-project-title"
      aria-describedby="create-project-description"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <form
        className="project-form"
        aria-busy={creating}
        onSubmit={(event) => {
          event.preventDefault();
          void createProject();
        }}
      >
        <header className="dialog-heading">
          <span className="dialog-index" aria-hidden="true">
            ＋
          </span>
          <div>
            <h2 id="create-project-title">{text("project.new")}</h2>
            <p id="create-project-description">{text("project.workspaceHint")}</p>
          </div>
        </header>

        <label className="field">
          <span>{text("project.name")}</span>
          <input
            ref={titleInputRef}
            autoFocus
            name="title"
            type="text"
            maxLength={200}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>

        <div className="field">
          <span>{text("project.location")}</span>
          <div className="location-row">
            <output>{directoryPath ?? text("project.locationEmpty")}</output>
            <button
              className="button button-secondary"
              type="button"
              disabled={creating || choosingDirectory}
              onClick={() => void chooseDirectory()}
            >
              {text("project.chooseLocation")}
            </button>
          </div>
        </div>

        <fieldset className="ratio-fieldset">
          <legend>{text("project.ratio")}</legend>
          <div className="ratio-options">
            <label className="ratio-option">
              <input
                name="ratio"
                type="radio"
                value="9:16"
                checked={ratio === "9:16"}
                disabled={creating}
                onChange={() => setRatio("9:16")}
              />
              <span>{text("project.ratio.vertical")}</span>
            </label>
            <label className="ratio-option">
              <input
                name="ratio"
                type="radio"
                value="16:9"
                checked={ratio === "16:9"}
                disabled={creating}
                onChange={() => setRatio("16:9")}
              />
              <span>{text("project.ratio.horizontal")}</span>
            </label>
          </div>
          <p className="field-hint">{text("project.ratio.lockedHint")}</p>
        </fieldset>

        {creating ? (
          <p className="operation-status" role="status">
            {text("project.creating")}
          </p>
        ) : null}
        {problemCode !== null ? (
          <ProblemAlert
            code={problemCode}
            context={problemContext}
            action={{
              label: text(
                problemContext === "location"
                  ? "action.chooseAgain"
                  : "action.editName"
              ),
              onClick:
                problemContext === "location"
                  ? () => void chooseDirectory()
                  : () => {
                      setProblemCode(null);
                      titleInputRef.current?.focus();
                    }
            }}
          />
        ) : null}

        <footer className="dialog-actions">
          <button
            className="button button-secondary"
            type="button"
            disabled={creating}
            onClick={onClose}
          >
            {text("action.cancel")}
          </button>
          <button className="button button-primary" type="submit" disabled={!canCreate}>
            {creating ? text("project.creating") : text("project.create")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

interface ProjectWorkspaceProps {
  snapshot: ProjectSnapshot;
  engineProblemCode: string | null;
  recoveringEngine: boolean;
  onRetryEngine: () => void;
}

function ProjectWorkspace({
  snapshot,
  engineProblemCode,
  recoveringEngine,
  onRetryEngine
}: ProjectWorkspaceProps) {
  const [selectedStage, setSelectedStage] = useState<StageKey>("stage.script");
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [inspectorWidth, setInspectorWidth] = useState<number>(
    inspectorWidths.initial
  );
  const ratioLabel =
    snapshot.project.primaryAspectRatio === "9:16"
      ? text("project.ratio.vertical")
      : text("project.ratio.horizontal");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.metaKey) {
        return;
      }
      const stageIndex = Number(event.key) - 1;
      const stage = Number.isInteger(stageIndex) ? stages[stageIndex] : undefined;
      if (stage !== undefined) {
        event.preventDefault();
        setSelectedStage(stage);
        return;
      }
      if (event.key.toLowerCase() === "j") {
        event.preventDefault();
        setConsoleOpen((open) => !open);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="app-shell" data-view="project">
      <header className="titlebar">
        <div className="brand" aria-label={text("app.name")}>
          <span className="brand-mark" aria-hidden="true">
            {text("app.mark")}
          </span>
          <span>
            <strong>{text("app.name")}</strong>
            <small>{text("app.local")}</small>
          </span>
        </div>
        <div className="window-context">{snapshot.project.title}</div>
      </header>
      <main className="project-layout" aria-label={text("project.workspaceLabel")}>
        <aside
          className="project-sidebar"
          role="navigation"
          aria-label={text("project.navigation")}
        >
          <p className="eyebrow">{text("project.overview")}</p>
          <h1>{snapshot.project.title}</h1>
          <ul className="project-navigation-list">
            <li className="is-current">{text("project.current")}</li>
            <li>{text("project.episodes")}</li>
            <li>{text("project.assets")}</li>
            <li>{text("settings.agents")}</li>
            <li>{text("project.settings")}</li>
          </ul>
        </aside>
        <section className="project-main">
          <StageRail
            selectedStage={selectedStage}
            onSelectStage={setSelectedStage}
          />
          <div className="engine-notice-slot">
            {engineProblemCode !== null ? (
              <EngineProblemAlert
                code={engineProblemCode}
                recovering={recoveringEngine}
                onRetry={onRetryEngine}
              />
            ) : null}
          </div>
          <section className="project-stage" aria-labelledby="project-stage-title">
            <div className="stage-workspace-copy">
              <p className="eyebrow">
                {text(
                  selectedStage === "stage.script"
                    ? "status.ready"
                    : "status.notStarted"
                )}
              </p>
              <h2 id="project-stage-title">{text(selectedStage)}</h2>
              <p>
                {text(
                  selectedStage === "stage.script"
                    ? "project.readyDescription"
                    : "project.stageUnavailable"
                )}
              </p>
            </div>
          </section>
          <section
            className={`agent-console${consoleOpen ? " is-open" : ""}`}
            aria-label={text("agent.console")}
          >
            <button
              className="agent-console-toggle"
              type="button"
              aria-expanded={consoleOpen}
              onClick={() => setConsoleOpen((open) => !open)}
            >
              <span>{text("agent.console")}</span>
              <span aria-hidden="true">{consoleOpen ? "−" : "+"}</span>
            </button>
            {consoleOpen ? (
              <div className="agent-console-body">
                <p>{text("agent.rawOutput")}</p>
                <output>{text("agent.empty")}</output>
              </div>
            ) : null}
          </section>
        </section>
        <aside
          className="project-inspector"
          aria-label={text("project.inspector")}
          style={{ width: inspectorWidth, flexBasis: inspectorWidth }}
        >
          <header className="inspector-heading">
            <div>
              <p className="eyebrow">{text("project.inspector")}</p>
              <h2>{text("project.current")}</h2>
            </div>
            <div
              className="inspector-controls"
              role="group"
              aria-label={text("project.inspectorControls")}
            >
              <button
                type="button"
                aria-label={text("project.inspectorNarrow")}
                disabled={inspectorWidth <= inspectorWidths.minimum}
                onClick={() =>
                  setInspectorWidth((width) =>
                    Math.max(
                      inspectorWidths.minimum,
                      width - inspectorWidths.step
                    )
                  )
                }
              >
                <span aria-hidden="true">−</span>
              </button>
              <button
                type="button"
                aria-label={text("project.inspectorWiden")}
                disabled={inspectorWidth >= inspectorWidths.maximum}
                onClick={() =>
                  setInspectorWidth((width) =>
                    Math.min(
                      inspectorWidths.maximum,
                      width + inspectorWidths.step
                    )
                  )
                }
              >
                <span aria-hidden="true">+</span>
              </button>
            </div>
          </header>
          <dl className="project-facts">
            <div>
              <dt>{text("project.ratio")}</dt>
              <dd>{ratioLabel}</dd>
            </div>
            <div>
              <dt>{text("project.output")}</dt>
              <dd>
                {snapshot.project.output.width} × {snapshot.project.output.height} ·{" "}
                {snapshot.project.output.fps} {text("project.framesPerSecond")}
              </dd>
            </div>
            <div>
              <dt>{text("project.id")}</dt>
              <dd>{snapshot.project.id}</dd>
            </div>
            <div>
              <dt>{text("project.revision")}</dt>
              <dd>{snapshot.revision.slice(0, 12)}</dd>
            </div>
            <div>
              <dt>{text("project.path")}</dt>
              <dd>{snapshot.project.packagePath}</dd>
            </div>
          </dl>
        </aside>
      </main>
    </div>
  );
}

interface ProblemAlertProps {
  code: string;
  context: ProblemContext;
  action: {
    disabled?: boolean;
    label: string;
    onClick: () => void;
  };
}

function EngineProblemAlert({
  code,
  recovering,
  onRetry
}: {
  code: string;
  recovering: boolean;
  onRetry: () => void;
}) {
  return (
    <ProblemAlert
      code={code}
      context="engine"
      action={{
        disabled: recovering,
        label: text(recovering ? "engine.recovering" : "action.tryAgain"),
        onClick: onRetry
      }}
    />
  );
}

function ProblemAlert({ code, context, action }: ProblemAlertProps) {
  const problemCopy = problemCopyFor(code, context);

  return (
    <div className="problem-alert" role="alert" aria-busy={action.disabled}>
      <h2>{text(problemCopy.title)}</h2>
      <span>{text(problemCopy.body)}</span>
      <button
        className="button button-secondary problem-action"
        type="button"
        disabled={action.disabled}
        onClick={action.onClick}
      >
        {action.label}
      </button>
    </div>
  );
}

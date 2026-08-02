import { useEffect, useState, type FormEvent } from "react";

import copy from "../../docs/copy.zh-CN.json";
import type {
  CharacterDesignCatalogDocument,
  CharacterDesignsSnapshot,
} from "../shared/character-design-contract";
import { defaultCharacterLibraryEntryName } from "../shared/character-library-naming";
import type {
  CharacterLibraryEntryProjection,
  CharacterLibrarySnapshot,
} from "../shared/character-library-contract";

import "./character-library-workspace.css";

type CopyKey = keyof typeof copy;

function text(key: CopyKey): string {
  return copy[key];
}

function formatText(
  key: CopyKey,
  values: Readonly<Record<string, string | number>>,
): string {
  return Object.entries(values).reduce(
    (result, [name, value]) => result.replaceAll(`{${name}}`, String(value)),
    text(key),
  );
}

export interface CharacterLibraryProjectRole {
  characterDesignId: string;
  characterName: string;
  stateLabel: string;
  referenceCount: number;
}

export function characterLibraryProjectRoles(
  catalog: CharacterDesignCatalogDocument | null | undefined,
): CharacterLibraryProjectRole[] {
  if (catalog === null || catalog === undefined) {
    return [];
  }
  return catalog.protagonists.flatMap((protagonist) =>
    protagonist.states.flatMap((state) => {
      const design = catalog.characterDesigns.find(
        ({ id }) => id === state.characterDesignId,
      );
      return design?.approvalStatus === "approved"
        ? [
            {
              characterDesignId: design.id,
              characterName: protagonist.name,
              stateLabel: state.label,
              referenceCount: design.localReferences.length,
            },
          ]
        : [];
    }),
  );
}

export interface CharacterLibraryWorkspaceProps {
  sourceOptions: readonly { id: string; label: string }[];
  selectedSourceId: string | null;
  characterDesigns: CharacterDesignsSnapshot | null;
  snapshot: CharacterLibrarySnapshot | null;
  loading: boolean;
  operation: "choose" | "open" | "publish" | "rename" | "import" | null;
  problemCode: string | null;
  onSelectSource(sourceId: string): void;
  onChooseDirectory(): void;
  onOpenDirectory(): void;
  onReload(): void;
  onPublish(characterDesignId: string, name: string | undefined): void;
  onRename(entryId: string, name: string): void;
  onImport(entryId: string): void;
}

export function CharacterLibraryWorkspace({
  sourceOptions,
  selectedSourceId,
  characterDesigns,
  snapshot,
  loading,
  operation,
  problemCode,
  onSelectSource,
  onChooseDirectory,
  onOpenDirectory,
  onReload,
  onPublish,
  onRename,
  onImport,
}: CharacterLibraryWorkspaceProps) {
  const configured = snapshot?.configured === true;
  const busy = operation !== null;
  const projectRoles = characterLibraryProjectRoles(characterDesigns?.catalog);
  const problemBody =
    problemCode === "character_library.approval_required"
      ? "characterLibrary.problem.approval"
      : problemCode === "character_library.unavailable" ||
          problemCode === "character_library.load_failed"
        ? "characterLibrary.problem.unavailable"
      : "characterLibrary.problem.body";

  return (
    <section
      className="character-library-workspace"
      aria-label={text("characterLibrary.workspace")}
    >
      <header className="character-library-header">
        <div>
          <p className="eyebrow">{text("characterLibrary.eyebrow")}</p>
          <h2>{text("characterLibrary.title")}</h2>
          <p>{text("characterLibrary.description")}</p>
        </div>
        <div className="character-library-header-actions">
          <label className="character-library-source-picker">
            <span>{text("characterLibrary.project.source")}</span>
            <select
              value={selectedSourceId ?? ""}
              disabled={busy || sourceOptions.length === 0}
              onChange={(event) => onSelectSource(event.target.value)}
            >
              <option value="" disabled>
                {text("characterLibrary.project.selectSource")}
              </option>
              {sourceOptions.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.label}
                </option>
              ))}
            </select>
          </label>
          {configured ? (
            <>
              <button
                className="button secondary"
                type="button"
                disabled={busy}
                onClick={onOpenDirectory}
              >
                {text("characterLibrary.open")}
              </button>
              <button
                className="button secondary"
                type="button"
                disabled={busy}
                onClick={onChooseDirectory}
              >
                {text("characterLibrary.chooseAgain")}
              </button>
            </>
          ) : (
            <button
              className="button primary"
              type="button"
              disabled={busy}
              onClick={onChooseDirectory}
            >
              {text("characterLibrary.choose")}
            </button>
          )}
          <button
            className="button secondary"
            type="button"
            disabled={busy}
            onClick={onReload}
          >
            {text("characterLibrary.reload")}
          </button>
        </div>
      </header>
      <div className="character-library-scroll">
        {loading && snapshot === null ? (
          <p className="character-library-loading">{text("characterLibrary.loading")}</p>
        ) : !configured ? (
          <>
            {problemCode === null ? null : (
              <section className="character-library-problem" role="alert">
                <strong>{text("characterLibrary.problem.title")}</strong>
                <span>{text(problemBody)}</span>
              </section>
            )}
            <section className="character-library-empty-state">
              <p className="eyebrow">{text("characterLibrary.unconfigured.eyebrow")}</p>
              <h3>{text("characterLibrary.unconfigured.title")}</h3>
              <p>{text("characterLibrary.unconfigured.body")}</p>
              <button
                className="button primary"
                type="button"
                disabled={busy}
                onClick={onChooseDirectory}
              >
                {text("characterLibrary.choose")}
              </button>
            </section>
          </>
        ) : (
          <div className="character-library-content">
            {problemCode === null ? null : (
              <section className="character-library-problem" role="alert">
                <strong>{text("characterLibrary.problem.title")}</strong>
                <span>{text(problemBody)}</span>
              </section>
            )}
            <p className="character-library-location">
              {text("characterLibrary.location")} · {snapshot.libraryName}
            </p>
            <section className="character-library-section">
              <div className="character-library-section-heading">
                <div>
                  <p className="eyebrow">{text("characterLibrary.entries.eyebrow")}</p>
                  <h3>{text("characterLibrary.entries.title")}</h3>
                </div>
              </div>
              {snapshot.entries.length === 0 ? (
                <p className="character-library-section-empty">
                  {text("characterLibrary.entries.empty")}
                </p>
              ) : (
                <div className="character-library-entry-list">
                  {snapshot.entries.map((entry) => (
                    <CharacterLibraryEntryCard
                      key={entry.id}
                      entry={entry}
                      disabled={busy || selectedSourceId === null}
                      importing={operation === "import"}
                      renaming={operation === "rename"}
                      onImport={onImport}
                      onRename={onRename}
                    />
                  ))}
                </div>
              )}
              {selectedSourceId === null ? (
                <p className="character-library-hint">
                  {text("characterLibrary.project.selectSource")}
                </p>
              ) : null}
            </section>
            <section className="character-library-section">
              <div className="character-library-section-heading">
                <div>
                  <p className="eyebrow">{text("characterLibrary.project.eyebrow")}</p>
                  <h3>{text("characterLibrary.project.title")}</h3>
                </div>
              </div>
              {projectRoles.length === 0 ? (
                <p className="character-library-section-empty">
                  {text("characterLibrary.project.empty")}
                </p>
              ) : (
                <div className="character-library-project-role-list">
                  {projectRoles.map((role) => (
                    <CharacterLibraryPublishCard
                      key={role.characterDesignId}
                      role={role}
                      disabled={busy}
                      publishing={operation === "publish"}
                      onPublish={onPublish}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </section>
  );
}

function CharacterLibraryEntryCard({
  entry,
  disabled,
  importing,
  renaming,
  onImport,
  onRename,
}: {
  entry: CharacterLibraryEntryProjection;
  disabled: boolean;
  importing: boolean;
  renaming: boolean;
  onImport(entryId: string): void;
  onRename(entryId: string, name: string): void;
}) {
  const [name, setName] = useState(entry.name);
  useEffect(() => setName(entry.name), [entry.id, entry.name]);
  const submitRename = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = name.trim();
    if (normalized.length > 0) {
      onRename(entry.id, normalized);
    }
  };
  return (
    <article className="character-library-entry">
      <div>
        <strong>{entry.characterName}</strong>
        <span>{entry.stateLabel}</span>
        <small>
          {formatText("characterLibrary.entry.references", {
            count: entry.referenceCount,
          })}
        </small>
      </div>
      <form onSubmit={submitRename}>
        <label>
          <span>{text("characterLibrary.entry.name")}</span>
          <input
            value={name}
            disabled={disabled}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <button className="button secondary" type="submit" disabled={disabled}>
          {renaming ? text("characterLibrary.loading") : text("characterLibrary.entry.rename")}
        </button>
      </form>
      <div className="character-library-entry-actions">
        <p>{text("characterLibrary.entry.importHint")}</p>
        <button
          className="button primary"
          type="button"
          disabled={disabled}
          onClick={() => onImport(entry.id)}
        >
          {importing ? text("characterLibrary.loading") : text("characterLibrary.entry.import")}
        </button>
      </div>
    </article>
  );
}

function CharacterLibraryPublishCard({
  role,
  disabled,
  publishing,
  onPublish,
}: {
  role: CharacterLibraryProjectRole;
  disabled: boolean;
  publishing: boolean;
  onPublish(characterDesignId: string, name: string | undefined): void;
}) {
  const defaultName = defaultCharacterLibraryEntryName(
    role.characterName,
    role.stateLabel,
  );
  const [name, setName] = useState(defaultName);
  useEffect(() => setName(defaultName), [defaultName]);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = name.trim();
    onPublish(role.characterDesignId, normalized === defaultName ? undefined : normalized);
  };
  return (
    <article className="character-library-project-role">
      <div>
        <strong>{role.characterName}</strong>
        <span>{role.stateLabel}</span>
        <small>
          {role.referenceCount === 0
            ? text("characterLibrary.publish.noReferences")
            : formatText("characterLibrary.publish.references", {
                count: role.referenceCount,
              })}
        </small>
      </div>
      <form onSubmit={submit}>
        <label>
          <span>{text("characterLibrary.publish.name")}</span>
          <input
            value={name}
            disabled={disabled}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <button className="button secondary" type="submit" disabled={disabled}>
          {publishing ? text("characterLibrary.loading") : text("characterLibrary.publish")}
        </button>
      </form>
    </article>
  );
}

export function CharacterLibraryInspector({
  snapshot,
}: {
  snapshot: CharacterLibrarySnapshot | null;
}) {
  if (snapshot?.configured !== true) {
    return <p className="character-library-inspector-empty">{text("characterLibrary.inspector.empty")}</p>;
  }
  return (
    <dl className="character-library-inspector-facts">
      <div>
        <dt>{text("characterLibrary.inspector.location")}</dt>
        <dd>{snapshot.libraryName}</dd>
      </div>
      <div>
        <dt>{text("characterLibrary.inspector.entries")}</dt>
        <dd>{snapshot.entries.length}</dd>
      </div>
    </dl>
  );
}

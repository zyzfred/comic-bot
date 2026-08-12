import copy from "../../docs/copy.zh-CN.json";
import type { ProjectCatalogEntry } from "../shared/project-catalog-contract";
import "./project-library.css";

export interface ProjectLibraryProps {
  projects: readonly ProjectCatalogEntry[];
  loading: boolean;
  busy?: boolean;
  problemCode: string | null;
  onOpenProject(projectId: string): void;
  onCreateProject(): void;
  onBrowseProject(): void;
  onRetry(): void;
}

export function ProjectLibrary({
  projects,
  loading,
  busy = false,
  problemCode,
  onOpenProject,
  onCreateProject,
  onBrowseProject,
  onRetry,
}: ProjectLibraryProps) {
  const invalidCatalog = problemCode === "project.catalog_invalid";

  return (
    <section
      className="recent-panel project-library"
      aria-labelledby="project-library-title"
    >
      <header className="project-library-heading">
        <div>
          <p className="eyebrow">{copy["project.library.eyebrow"]}</p>
          <h2 id="project-library-title">{copy["project.library"]}</h2>
          <p>{copy["project.library.body"]}</p>
        </div>
        <div className="project-library-actions">
          <button
            className="button button-primary"
            type="button"
            disabled={busy}
            onClick={onCreateProject}
          >
            {copy["project.new"]}
          </button>
          <button
            className="button button-secondary"
            type="button"
            disabled={busy}
            onClick={onBrowseProject}
          >
            {copy["project.open"]}
          </button>
        </div>
      </header>

      {problemCode !== null ? (
        <div className="problem-alert project-library-problem" role="alert">
          <h3>
            {copy[
              invalidCatalog
                ? "project.library.invalid.title"
                : "project.library.unavailable.title"
            ]}
          </h3>
          <p>
            {copy[
              invalidCatalog
                ? "project.library.invalid.body"
                : "project.library.unavailable.body"
            ]}
          </p>
          <div className="project-library-actions">
            <button
              className="button button-secondary"
              type="button"
              disabled={busy}
              onClick={onRetry}
            >
              {copy["action.tryAgain"]}
            </button>
            <button
              className="button button-secondary"
              type="button"
              disabled={busy}
              onClick={onBrowseProject}
            >
              {copy["project.open"]}
            </button>
          </div>
        </div>
      ) : loading ? (
        <p className="project-library-status" role="status">
          {copy["project.library.loading"]}
        </p>
      ) : projects.length === 0 ? (
        <div className="empty-projects">
          <span className="empty-glyph" aria-hidden="true">
            ＋
          </span>
          <div>
            <strong>{copy["project.empty"]}</strong>
            <p>{copy["project.library.empty.body"]}</p>
          </div>
        </div>
      ) : (
        <ul className="project-library-list">
          {projects.map((project) => (
            <li key={project.projectId}>
              <button
                type="button"
                aria-label={copy["project.library.openLabel"].replace(
                  "{title}",
                  project.title,
                )}
                disabled={busy}
                onClick={() => onOpenProject(project.projectId)}
              >
                <span>
                  <strong>{project.title}</strong>
                  <small>
                    {project.primaryAspectRatio === "9:16"
                      ? copy["project.ratio.vertical"]
                      : project.primaryAspectRatio === "16:9"
                        ? copy["project.ratio.horizontal"]
                        : copy["project.library.ratioUnknown"]}
                  </small>
                  <span className="project-library-path">
                    {project.packagePath}
                  </span>
                </span>
                <span>{copy["project.library.continue"]}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

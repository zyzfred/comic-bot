# Expose Production Engine through command, query, and event interfaces

Three independent interface designs converged on the same deep-module shape: the UI executes typed commands, reads serializable projections, and observes ordered events with resumable cursors. We choose this over stage-specific methods or a public plugin graph because it hides DAG ordering, provider details, recovery, and human interaction while remaining testable through the same seam used by Electron.

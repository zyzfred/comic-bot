# Use stable Codex batch execution and a separate interactive PTY

Automated Agent stages require machine-readable progress and validated results, while users also need live CLI conversation. We choose stable `codex exec --json --output-schema` for batch roles and a PTY-backed interactive CLI console for free-form interaction; the product does not depend on the experimental Codex app server, and secrets are scoped only to the subprocess that needs them.

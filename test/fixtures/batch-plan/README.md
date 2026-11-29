# Batch-plan fixture

This fixture is used by the offline contract tests for `npm-passkey batch plan`.

The manifest is intentionally local and contains no credentials or secret values. The test reads it, validates the schema, calculates a canonical manifest hash, classifies operation risk, and renders a dry-run plan.

The fixture does not authorize an operation. It does not start a child process, contact npm or a Registry, read KeePassXC, launch a browser, or perform a write.

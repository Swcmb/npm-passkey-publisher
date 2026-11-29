# Scan-sample fixture

This minimal package is a local input for the read-only scan and preflight contract tests.

It has no dependencies, credentials, or publishable secrets. Tests inspect its package metadata and exercise the dry-run/preflight result model. The fixture is never published and does not contact a Registry.

# batch plan fixture

Offline read-only contract fixture for `batch plan <manifest>`. It contains no
secret values and authorizes no remote operation: the manifest is read locally,
validated, hashed canonically and reported as a dry run. No npm pack, child
process, registry call or write is performed.

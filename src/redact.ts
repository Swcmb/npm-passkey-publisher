// SPDX-License-Identifier: GPL-3.0-or-later

const REDACTION = '[REDACTED]';

const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_-]*/g,
  /ghp_[A-Za-z0-9]*/g,
  /github_pat_[A-Za-z0-9_]*/g,
  /AIza[A-Za-z0-9_-]*/g,
  /AKIA[A-Za-z0-9]*/g,
  /xox[baprs]-[A-Za-z0-9-]*/g,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g
];

function testPattern(pattern: RegExp, value: string): boolean {
  pattern.lastIndex = 0;
  return pattern.test(value);
}

export function containsSecret(value: string): boolean {
  return SECRET_PATTERNS.some((pattern) => testPattern(pattern, value));
}

export function redact(value: string): string {
  return SECRET_PATTERNS.reduce(
    (current, pattern) => current.replace(pattern, REDACTION),
    value
  );
}

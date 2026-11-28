export function assertAppName(app: string): void {
  if (typeof app !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(app)) {
    throw new Error("Invalid app name: expected 1-128 letters, digits, dots, hyphens or underscores, starting with a letter or digit");
  }
}

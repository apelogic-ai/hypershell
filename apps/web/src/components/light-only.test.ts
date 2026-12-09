import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

// The app is light-only for now. Dark-mode styling must not appear in application source: a Tailwind `dark:`
// variant, a `prefers-color-scheme` query or a `color-scheme` rule would restyle parts of it on a dark system.
// Tests run from the web app directory.
const root = process.cwd();
const FORBIDDEN: Array<[string, RegExp]> = [
  ["a Tailwind dark: variant", /(?<![\w-])dark:/u],
  ["a prefers-color-scheme query", /prefers-color-scheme/u],
  ["a color-scheme rule", /(?<![\w-])color-scheme\s*:/u],
];

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:tsx?|css)$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name) ? [path] : [];
  });
}

function darkModeStyling(source: string): string[] {
  return FORBIDDEN.filter(([, pattern]) => pattern.test(source)).map(([name]) => name);
}

describe("light-only styling", () => {
  it("recognizes each kind of dark-mode styling and leaves similar text alone", () => {
    // Every sample is assembled at run time. Tailwind scans source files for class and variable names, test
    // files included, so a literal sample here would put a rule into the built stylesheet.
    const join = (separator: string, ...parts: string[]) => parts.join(separator);
    const variant = join(":", "dark", join("-", "bg", "card"));
    const query = join("-", "prefers", "color", "scheme");
    const property = join("-", "color", "scheme");
    expect(darkModeStyling(`className="${variant}"`)).toEqual(["a Tailwind dark: variant"]);
    expect(darkModeStyling(`flex ${join(":", "dark", "focus", "flex")}`)).toEqual(["a Tailwind dark: variant"]);
    expect(darkModeStyling(`@media (${query}: dark) { body { color: white } }`)).toEqual(["a prefers-color-scheme query"]);
    expect(darkModeStyling(`:root { ${property}: light dark; }`)).toEqual(["a color-scheme rule"]);
    // A name that only contains the word, such as a brand color token or a component option, is not styling.
    expect(darkModeStyling(`${join("-", "--brand", "hunter", "dark")}: #203119;`)).toEqual([]);
    expect(darkModeStyling(`${join("", "force", "Color", "Mode")}="light"`)).toEqual([]);
  });

  it("has no dark-mode styling anywhere in application source", () => {
    const files = [...sourceFiles(join(root, "app")), ...sourceFiles(join(root, "src"))];
    expect(files.length).toBeGreaterThan(20);
    const found = files.flatMap((file) =>
      darkModeStyling(readFileSync(file, "utf8")).map((kind) => `${relative(root, file)}: ${kind}`));
    expect(found).toEqual([]);
  });
});

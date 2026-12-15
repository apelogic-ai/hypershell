import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const received = vi.hoisted(() => [] as unknown[]);
vi.mock("next/link", () => ({
  default: ({ prefetch, href, ...props }: { prefetch?: unknown; href: string } & Record<string, unknown>) => {
    received.push(prefetch);
    return <a href={href} {...props} />;
  },
}));

import Link from "./link.tsx";

const root = join(import.meta.dirname, "..", "..");

function sources(directory: string): string[] {
  return readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/u.test(file))
    .map((file) => join(directory, file));
}

describe("links", () => {
  it("prefetch nothing unless a link asks to", () => {
    received.length = 0;
    render(<><Link href="/runs">Runs</Link><Link href="/agents" prefetch={true}>Agents</Link></>);
    expect(received).toEqual([false, true]);
  });

  it("all go through this component, so a page loads only its own data", () => {
    const direct = [...sources("src"), ...sources("app")]
      .filter((file) => !file.endsWith("components/link.tsx") && !file.endsWith("components/link.test.tsx"))
      .filter((file) => readFileSync(join(root, file), "utf8").includes('from "next/link"'));
    expect(direct).toEqual([]);
  });
});

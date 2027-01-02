import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { ownerWarning, type Project, parseArgs, rename } from "./init-project";

const project: Project = {
  name: "Città Viva",
  slug: "citta-viva",
  owner: "@GELLIFY/citta",
  description: "Costs $1 & helps cities.",
};

describe("parseArgs", () => {
  it("derives the slug from the name", () => {
    expect(
      parseArgs(["Città Viva", "@GELLIFY/citta", project.description]),
    ).toEqual(project);
  });

  it("refuses names that would break the code, and bad owners", () => {
    const refused = [
      ['My "Product"', "@me", "Text."],
      ["My Product", "me", "Text."],
      ["My Product", "@me", ""],
      ["a".repeat(31), "@me", "Text."],
      [],
    ];
    for (const args of refused) expect(parseArgs(args)).toBeString();
  });
});

describe("ownerWarning", () => {
  const fail = (message: string) => () => {
    throw new Error(message);
  };

  it("says nothing when the owner can write to the repo", () => {
    const calls: string[] = [];
    const gh = (args: string[]) => {
      calls.push(args.join(" "));
      return "true\n";
    };
    expect(ownerWarning("@me", gh)).toBeUndefined();
    expect(ownerWarning("@GELLIFY/citta", gh)).toBeUndefined();
    expect(calls[0]).toContain("repos/{owner}/{repo}/collaborators/me/");
    expect(calls[1]).toContain("orgs/GELLIFY/teams/citta/repos/{owner}/{repo}");
  });

  it("tells an owner that can't write from one that it couldn't check", () => {
    const warning = (gh: () => string) => ownerWarning("@GELLIFY/citta", gh);
    expect(warning(() => "false\n")).toContain("can't write");
    expect(warning(fail("gh: Not Found (HTTP 404)"))).toContain("finds no");
    expect(warning(fail("spawn gh ENOENT"))).toContain("Couldn't check");
  });
});

describe("rename", () => {
  it("renames the product, also across a line break", () => {
    expect(rename("a.tsx", "your Acme\n   App account", project)).toBe(
      "your Città Viva account",
    );
    expect(rename("a.ts", '"Acme <noreply@acme.gellify.dev>"', project)).toBe(
      '"Città Viva <noreply@citta-viva.gellify.dev>"',
    );
    expect(rename("a.ts", "`acme-${branch}` GELLIFY/acme-app", project)).toBe(
      "`citta-viva-${branch}` GELLIFY/citta-viva",
    );
  });

  it("handles a name and a description that contain Acme", () => {
    const acme = {
      ...project,
      name: "Acme Bank",
      slug: "acme-bank",
      description: "Replaces Acme App.",
    };
    expect(rename("a.ts", "Acme App, Acme, acme-app, acme-x", acme)).toBe(
      "Acme Bank, Acme Bank, acme-bank, acme-bank-x",
    );
    expect(
      rename(
        "README.md",
        "# Acme App\n\nGELLIFY's starting point\n\n## Getting started",
        acme,
      ),
    ).toBe("# Acme Bank\n\nReplaces Acme App.\n\n## Getting started");
  });

  it("replaces every code owner of the template", () => {
    expect(
      rename(
        ".github/CODEOWNERS",
        "# @a\n# for @a\n/src/  @a @b\n*.json* @a\nnode_modules  @a\n",
        project,
      ),
    ).toBe(
      "# @a\n# for @a\n/src/  @GELLIFY/citta\n*.json* @GELLIFY/citta\nnode_modules  @GELLIFY/citta\n",
    );
  });

  it("leaves no owner of the template in the real file", () => {
    const real = readFileSync(".github/CODEOWNERS", "utf8");
    const lines = rename(".github/CODEOWNERS", real, project)
      .split("\n")
      .filter((line) => line && !line.startsWith("#"));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/^\S+\s+@GELLIFY\/citta$/);
  });

  it("takes both commands of the template out of the real package.json", () => {
    const real = readFileSync("package.json", "utf8");
    const scripts = (json: string) =>
      Object.keys((JSON.parse(json) as { scripts: object }).scripts);
    const both = ["new:project", "init:project"];
    expect(scripts(real)).toEqual(expect.arrayContaining(both));
    expect(scripts(rename("package.json", real, project))).toEqual(
      scripts(real).filter((name) => !both.includes(name)),
    );
  });

  it("keeps sample text and table names", () => {
    const text = "Acme Inc. acme-inc acme_todo";
    expect(rename("en.ts", text, project)).toBe(text);
  });
});

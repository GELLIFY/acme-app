import { describe, expect, it } from "bun:test";

import { type Project, parseArgs, rename } from "./init-project";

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
      rename(".github/CODEOWNERS", "# @a\n/src/  @a @b\n/x @a\n", project),
    ).toBe("# @a\n/src/  @GELLIFY/citta\n/x @GELLIFY/citta\n");
  });

  it("keeps sample text and table names", () => {
    const text = "Acme Inc. acme-inc acme_todo";
    expect(rename("en.ts", text, project)).toBe(text);
  });
});

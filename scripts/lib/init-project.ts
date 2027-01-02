export type Project = {
  name: string;
  slug: string;
  owner: string;
  description: string;
};

/** Returns the project, or what is wrong with the arguments. */
export function parseArgs(args: string[]): Project | string {
  const [name = "", owner = "", description = ""] = args.map((a) => a.trim());

  // The name ends up inside code, so quotes and brackets would break it
  if (!/^[\p{L}\p{N}]+([ -][\p{L}\p{N}]+)*$/u.test(name)) {
    return "First argument: the product name, with only letters, numbers, spaces and dashes.";
  }
  const slug = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug || slug.length > 30) {
    return "The name must contain Latin letters or numbers, and be at most 30 characters.";
  }
  if (!/^@[\w-]+(\/[\w.-]+)?$/.test(owner)) {
    return "Second argument: the code owner, such as @user or @org/team.";
  }
  if (!description || /[\r\n]/.test(description)) {
    return "Third argument: one sentence on what the product does and who uses it.";
  }
  return { name, slug, owner, description };
}

/**
 * What to tell the person when GitHub doesn't confirm that the code owner can write to the repo.
 * GitHub ignores an owner that can't, without an error. `gh` fills in {owner} and {repo}.
 */
export function ownerWarning(
  owner: string,
  gh: (args: string[]) => string,
): string | undefined {
  const [account, team] = owner.slice(1).split("/");
  const question = team
    ? [
        "-H",
        // Without it GitHub only says that the team has some access
        "Accept: application/vnd.github.v3.repository+json",
        `orgs/${account}/teams/${team}/repos/{owner}/{repo}`,
        "--jq",
        ".permissions.push",
      ]
    : [
        `repos/{owner}/{repo}/collaborators/${account}/permission`,
        "--jq",
        ".user.permissions.push",
      ];
  try {
    if (gh(["api", ...question]).trim() === "true") return undefined;
    return `${owner} can't write to this repo. Give it write access, or GitHub ignores it as code owner.`;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return reason.includes("HTTP 404")
      ? `GitHub finds no ${owner} with access to this repo. Create it or give it write access, or GitHub ignores it as code owner. You also see this if you can't see the team yourself.`
      : `Couldn't check that ${owner} exists and can write to this repo. ${reason.trim()}`;
  }
}

/** Puts the project's details in one file. "Acme Inc." is sample text and stays. */
export function rename(file: string, text: string, project: Project): string {
  const { name, slug, owner, description } = project;

  // One pass, so a name that itself contains "Acme" is not replaced again
  let result = text.replace(
    /\bAcme\s+App\b|\bAcme\b(?! Inc)|\bacme-app\b|\bacme(?=-(?!inc\b)|\.gellify\.dev)/g,
    (match) => (match.startsWith("A") ? name : slug),
  );

  if (file === "README.md") {
    result = result.replace(
      /^GELLIFY's starting point[\s\S]*?(?=## Getting started)/m,
      () => `${description}\n\n`,
    );
  }
  if (file === "AGENTS.md") {
    result = result.replace(
      /^Starting point for GELLIFY products\.[\s\S]*?(?=\n\n)/m,
      () => description,
    );
  }
  if (file === "package.json") {
    result = result.replace(/^.*"(init|new):project".*\n/gm, "");
  }
  if (file === ".github/CODEOWNERS") {
    result = result
      .replace(/^# Created a repo from this template\?.*\n/m, "")
      .replace(/^([^#\s]\S*\s+)@.*$/gm, (_, path: string) => path + owner);
  }

  return result;
}

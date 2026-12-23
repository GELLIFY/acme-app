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
    result = result.replace(/^.*"init:project".*\n/m, "");
  }
  if (file === ".github/CODEOWNERS") {
    result = result
      .replace(/^# Created a repo from this template\?.*\n/m, "")
      .replace(/^(\/\S+\s+)@.*$/gm, (_, path: string) => path + owner);
  }

  return result;
}

// What `pnpm new:project` decides, apart from doing it. See scripts/new-project.ts
import { type Project, parseArgs } from "./init-project";

export type Request = Project & {
  /** `owner/name` of the repository on GitHub. */
  repo: string;
  folder?: string;
  isPublic: boolean;
  aws: boolean;
  yes: boolean;
};

export const usage = `Usage: pnpm new:project <owner/name> "My Product" @owner/my-team "What it does and who uses it."
  --public         make the repository public. Without it, it is private
  --aws            also create the stage "staging" on AWS. Needs AWS_PROFILE and AWS_ACCOUNT_ID
  --folder <path>  where to clone it. Without it, next to this folder
  --yes            don't ask`;

/** Returns what to make, or what is wrong with the arguments. */
export function parseRequest(args: string[]): Request | string {
  const words: string[] = [];
  const flags = new Set<string>();
  let folder: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!;
    if (word === "--folder") {
      folder = args[++i];
      if (!folder || folder.startsWith("--")) {
        return "--folder needs a path.";
      }
    } else if (["--public", "--aws", "--yes"].includes(word)) {
      flags.add(word);
    } else if (word.startsWith("--")) {
      return `There is no option ${word}.`;
    } else {
      words.push(word);
    }
  }

  const [repo = "", ...rest] = words;
  if (!/^[\w-]+\/[\w.-]+$/.test(repo)) {
    return "Give the repository to create as owner/name.";
  }
  if (rest.length > 3) return "Too many arguments. Put each one in quotes.";
  const project = parseArgs(rest);
  // It counts its own arguments, which here come after the repository
  if (typeof project === "string") {
    return project.replace(/^\w+ argument: /, "Give ");
  }
  return {
    ...project,
    repo,
    folder,
    isPublic: flags.has("--public"),
    aws: flags.has("--aws"),
    yes: flags.has("--yes"),
  };
}

/**
 * Why a product can't have this name, or undefined. Otherwise the checks or `pnpm aws` refuse it, when
 * the repository is there already.
 */
export function nameRefusal(slug: string) {
  if (!/^[a-z]/.test(slug)) {
    return "The product name must start with a letter, because names on AWS do.";
  }
  if (/^(aws|ssm)/.test(slug)) {
    return "The product name can't start with AWS or SSM: AWS keeps those names for itself.";
  }
  return undefined;
}

/** What GitHub has under the name of the repository. */
export type Found = {
  /** The template it was created from. */
  template?: string;
  /** The name in the package.json on its main branch. Nothing while GitHub still fills it. */
  packageName?: string;
};

/**
 * Whether the repository has to be created, is there without its name, or has it already. It can't tell
 * who made it: a copy of this template that still has the template's name counts as unnamed, also one
 * made by hand. Returns a sentence for a repository of another origin, or with another product's name.
 */
export function repositoryState(
  found: Found | undefined,
  { repo, slug }: { repo: string; slug: string },
  template: { repo: string; packageName: string },
): "missing" | "unnamed" | "named" | { stop: string } {
  if (!found) return "missing";
  if (found.template?.toLowerCase() !== template.repo.toLowerCase()) {
    return {
      stop: `${repo} already exists and wasn't made from this template. Choose another name.`,
    };
  }
  if (found.packageName === slug) return "named";
  if (!found.packageName || found.packageName === template.packageName) {
    return "unnamed";
  }
  return {
    stop: `${repo} already exists and is the project "${found.packageName}", not "${slug}". Choose another name, or give the product name it has.`,
  };
}

/** Whether a git address is the one of a repository on GitHub. */
export const isAddressOf = (address: string, repo: string) =>
  address
    .trim()
    .toLowerCase()
    .replace(/\.git$/, "")
    .split(/[:/]/)
    .slice(-2)
    .join("/") === repo.toLowerCase();

/** Whether the text of a CODEOWNERS file gives something to this owner. */
export const ownsCode = (codeOwners: string, owner: string) =>
  codeOwners
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .flatMap((line) => line.toLowerCase().split(/\s+/).slice(1))
    .includes(owner.toLowerCase());

/**
 * What main doesn't have of the request, when it already has the product's name. Nobody changes it here: a
 * person may have put something else there since.
 */
export function differences(
  main: { codeOwners?: string; agents?: string },
  { owner, description }: Request,
) {
  return [
    ...(main.codeOwners !== undefined && !ownsCode(main.codeOwners, owner)
      ? [`the code owner ${owner}`]
      : []),
    ...(main.agents !== undefined && !main.agents.includes(description)
      ? ["this sentence about it"]
      : []),
  ];
}

export type Workflow = { path: string; state: string };

const previews = "deploy-preview.yml";
/** They start by themselves. One that only a person starts does nothing until then. */
const needAws = [previews, "preview-pool.yml"];
const fileOf = ({ path }: Workflow) => path.split("/").at(-1)!;

/**
 * The workflows to turn off, because they need AWS and start by themselves. None once the project has its name: this command
 * turned them off before that, so a person turned on again what is on now.
 */
export const workflowsToTurnOff = (
  workflows: Workflow[],
  { named, connected }: { named: boolean; connected: boolean },
) =>
  named || connected
    ? []
    : workflows
        .filter((w) => needAws.includes(fileOf(w)) && w.state === "active")
        .map(fileOf);

/** Whether GitHub already knows all the workflows that need AWS. In a new repository it takes a moment. */
export const knowsWorkflows = (workflows: Workflow[]) =>
  needAws.every((file) => workflows.some((w) => fileOf(w) === file));

export const hasPreviews = (workflows: Workflow[]) =>
  workflows.some((w) => fileOf(w) === previews && w.state === "active");

export type Run = {
  status: string;
  conclusion: string | null;
  html_url: string;
};

/** What the newest run of CI says. GitHub gives the newest first. */
export function ciState([run]: Run[]): "none" | "running" | "green" | "red" {
  if (!run) return "none";
  if (run.status !== "completed") return "running";
  return run.conclusion === "success" ? "green" : "red";
}

export const labels = {
  preview: "Deploy a preview of this pull request on AWS",
  "ready-for-dev": "Read by a person: an agent can take it",
};

/** The labels that are missing. GitHub doesn't tell `Preview` from `preview`. */
export const labelsToCreate = (existing: string[]) => {
  const names = existing.map((name) => name.toLowerCase());
  return Object.entries(labels).filter(([name]) => !names.includes(name));
};

type Rule = {
  type: string;
  parameters?: { required_status_checks?: { context: string }[] };
};
export type Ruleset = { name: string; enforcement: string; rules: Rule[] };

/**
 * The rules this repository can have. A workflow that is off never reports, and a required check that
 * never reports blocks every pull request.
 */
export function adaptRules<T extends Ruleset>(
  ruleset: T,
  has: { previews: boolean; queue: boolean },
): T {
  const rules = ruleset.rules
    .filter(({ type }) => has.queue || type !== "merge_queue")
    .map((rule) => {
      const checks = rule.parameters?.required_status_checks;
      if (!checks || has.previews) return rule;
      const required_status_checks = checks.filter(
        ({ context }) =>
          !["Preview needed", "Deploy preview"].includes(context),
      );
      return {
        ...rule,
        parameters: { ...rule.parameters, required_status_checks },
      };
    });
  return { ...ruleset, rules };
}

/** What a ruleset on GitHub lacks of the one this repository can have. Nobody changes it here. */
export function missingRules(there: Ruleset, wanted: Ruleset) {
  const parts = ({ rules }: Ruleset) =>
    rules.flatMap(({ type, parameters }) => [
      type,
      ...(parameters?.required_status_checks ?? []).map((c) => c.context),
    ]);
  const has = parts(there);
  return [
    ...(there.enforcement === "active" ? [] : ["it is not active"]),
    ...parts(wanted).filter((part) => !has.includes(part)),
  ];
}

/**
 * What GitHub says when the plan doesn't include something, or undefined when it failed for another
 * reason.
 */
export const planRefusal = (error: unknown) =>
  /^gh: (Upgrade to .*?)\s*\(HTTP 403\)/m.exec(
    error instanceof Error ? error.message : String(error),
  )?.[1];

const gateGuard = ".github/workflows/gate-guard.yml";

/** Lets `Gate guard` run in a public repository, where GitHub blocks `pull_request_target`. */
export const gatePolicy = {
  name: "Gate guard may run on pull_request_target",
  enforcement: "active",
  conditions: { workflow_path: { include: [gateGuard], exclude: [] } },
  rules: [
    {
      type: "restrict_action_events",
      parameters: { allowed_events: ["pull_request_target", "merge_group"] },
    },
  ],
};

/** Whether an Actions policy already lets `Gate guard` run, whoever made it. */
export const allowsGateGuard = (policy: {
  enforcement: string;
  conditions?: { workflow_path?: { include?: string[] } };
  rules?: { type: string; parameters?: { allowed_events?: string[] } }[];
}) =>
  policy.enforcement === "active" &&
  policy.conditions?.workflow_path?.include?.includes(gateGuard) === true &&
  policy.rules?.some(({ parameters }) =>
    gatePolicy.rules[0]!.parameters.allowed_events.every((event) =>
      parameters?.allowed_events?.includes(event),
    ),
  ) === true;

/** Whether an environment lets in only main and has the account, which `pnpm aws github` does last. */
export const isStageConnected = (
  rules: { name: string; type: string }[],
  secrets: string[],
) =>
  rules.length === 1 &&
  rules[0]!.name === "main" &&
  rules[0]!.type === "branch" &&
  secrets.includes("AWS_ACCOUNT_ID");

/** Whether `pnpm aws up` says that a person didn't say yes. On the same line as its question. */
export const saidNo = (text: string) => /Nothing changed\.$/m.test(text);

/**
 * Why the staging that AWS has isn't this repository's, or undefined when it is. AWS knows a stage by the
 * product's name alone, which two repositories can share.
 */
export function otherStaging(trusted: string | undefined, repo: string) {
  if (!trusted) {
    return "AWS has a staging with this product's name that GitHub can't release to. If it is yours, run `git pull` and `pnpm aws up staging --github` in the clone first. If not, choose another product name.";
  }
  // GitHub adds ids to the names of newer repositories
  const job = trusted.replace(/@\d+/g, "").toLowerCase();
  return job === `repo:${repo}:environment:staging`.toLowerCase()
    ? undefined
    : `AWS has a staging with this product's name that belongs to ${trusted}. Choose another product name.`;
}

/**
 * Why nothing can go on with the stack of the staging, or undefined when it is whole. `pnpm aws up` refuses
 * the same states.
 */
export function brokenStaging(stack: string, status: string) {
  if (/^(CREATE|UPDATE.*)_COMPLETE$/.test(status)) return undefined;
  const is = `The staging on AWS is ${status}.`;
  if (status.endsWith("_IN_PROGRESS")) {
    return `${is} Wait until AWS has finished, then run this again.`;
  }
  const events = `See why in CloudFormation, in the events of the stack ${stack}`;
  // Its creation failed, so nobody has used it. Not `pnpm aws down`: in a clone from before the project
  // had its name, that deletes the staging of the template
  if (/^(CREATE|ROLLBACK)_/.test(status)) {
    return `${is} It was never whole. ${events}. If it is yours, delete it, then run this again: aws cloudformation delete-stack --region eu-central-1 --stack-name ${stack}`;
  }
  if (status.startsWith("DELETE_")) {
    return `${is} Somebody was deleting it, and its database may still be there with its data. ${events}. AWS keeps a database until its deletion protection is off. Finish it there, then run this again.`;
  }
  return `${is} It may have data, so don't delete it. ${events}, and repair it there. Then run this again.`;
}

/** The tag that says which repository a registry is for. `pnpm aws` gives it none of its own. */
export const registryTag = "repository";

/**
 * Why the registry that AWS has under this product's name may not be this repository's, or undefined when
 * it is, or there is none. The newest image in it becomes the first one of the stage.
 */
export function otherRegistry(
  there: {
    /** The tags of its stack. Nothing without a stack. */
    tags?: { Key?: string; Value?: string }[];
    exists: boolean;
  },
  repo: string,
) {
  if (!there.exists) return undefined;
  const owner = there.tags?.find(({ Key }) => Key === registryTag)?.Value;
  if (owner?.toLowerCase() === repo.toLowerCase()) return undefined;
  return owner
    ? `AWS has a registry with this product's name that belongs to ${owner}. Choose another product name.`
    : "AWS has a registry with this product's name that doesn't say whose it is. If it is yours, run `git pull` in the clone and create the stage there: `pnpm aws up staging --github --cloudfront`. If not, choose another product name.";
}

const quote = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
/** A command that a person can copy. */
export const command = (...words: string[]) => words.map(quote).join(" ");

const plugin = "mattpocock-skills@claude-plugins-official";

/** What is left to a person, each with its command or its page. */
export function whatIsLeft(
  request: Request,
  facts: {
    folder: string;
    /** The clone of the template. */
    template: string;
    ownerWarning?: string;
    gatePolicyMissing: boolean;
    pluginMissing: boolean;
    packagesMissing: boolean;
    envMissing: boolean;
    senderUnchanged: boolean;
    guideThere: boolean;
    staging: "none" | "empty" | "released";
    /** Only --aws can tell. */
    emailKeyThere: boolean;
  },
): { what: string; how: string }[] {
  const { repo, slug } = request;
  const inFolder = `cd ${quote(facts.folder)}`;
  const left: ({ what: string; how: string } | false)[] = [
    facts.ownerWarning !== undefined && {
      what: facts.ownerWarning,
      how: `https://github.com/${repo}/settings/access`,
    },
    facts.gatePolicyMissing && {
      what: "Allow `Gate guard`, or no pull request can pass it. Settings > Actions > Policies, see docs/new-project.md",
      how: `https://github.com/${repo}/settings/actions`,
    },
    facts.packagesMissing && {
      what: "Install the packages in your clone. An install there didn't finish, or never ran",
      how: `${inFolder} && pnpm install`,
    },
    facts.pluginMissing && {
      what: "Install the Claude plugin, once per clone",
      how: `${inFolder} && claude plugin install ${plugin} --scope project`,
    },
    facts.envMissing && {
      what: "Make your .env, then put your own BETTER_AUTH_SECRET and RESEND_API_KEY in it",
      how: `${inFolder} && cp .env.example .env`,
    },
    facts.senderUnchanged && {
      what: `Emails leave from noreply@${slug}.gellify.dev. Verify that domain in Resend, or change the address in src/server/services/email-service.ts`,
      how: "https://resend.com/domains",
    },
    facts.staging === "none" && {
      what: "For a staging on AWS, whenever you want it: the same command with --aws",
      how: `cd ${quote(facts.template)} && ${command(
        "pnpm",
        "new:project",
        repo,
        request.name,
        request.owner,
        request.description,
        // Whole, because a short one depends on where the person is
        ...(request.folder ? ["--folder", facts.folder] : []),
        "--aws",
      )}`,
    },
    facts.staging === "empty" && {
      what: "Staging has no release yet. The next merge makes one, or start it now",
      how: command(
        "gh",
        "workflow",
        "run",
        "deploy-staging.yml",
        "--repo",
        repo,
        "--ref",
        "main",
      ),
    },
    facts.staging !== "none" &&
      !facts.emailKeyThere && {
        what: "Emails from staging need a key of Resend, unless you gave it one",
        how: `aws ssm put-parameter --region eu-central-1 --type SecureString --overwrite --name /${slug}-stage-staging/RESEND_API_KEY --value <key>`,
      },
    facts.guideThere && {
      what: "Open a first small pull request, such as this one, for when you don't need the guide any more. Every check must be green or skipped",
      how: `${inFolder} && git switch --no-track -c docs/remove-guide origin/main && git rm docs/new-project.md && git commit -m "docs: remove the guide of the template" && git push -u origin HEAD && gh pr create --fill`,
    },
  ];
  return left.filter((item) => item !== false);
}

/** Whether `claude plugin list --json` shows the plugin for everywhere, or for this folder. */
export const hasPlugin = (
  installed: { id: string; scope: string; projectPath?: string }[],
  folder: string,
) =>
  installed.some(
    ({ id, scope, projectPath }) =>
      id === plugin &&
      (["user", "managed"].includes(scope) || projectPath === folder),
  );

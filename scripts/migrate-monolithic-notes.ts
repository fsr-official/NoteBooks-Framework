import { access, lstat, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { dirname, basename, resolve } from "node:path";
import { migrateMonolithicNotes } from "../src/lib/monolithic-notes/migrate";

type CliPaths = {
  notes: string;
  cnotes: string;
  glossary: string;
  output: string;
  report: string;
};

const USAGE = [
  "Usage:",
  "  pnpm exec tsx scripts/migrate-monolithic-notes.ts",
  "    --notes <path> --cnotes <path> --glossary <path>",
  "    --output <new-path> --report <new-path>",
].join("\n");

function parseArguments(args: string[]): CliPaths | null {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(USAGE);
    return null;
  }

  const options = new Map<string, string>();
  const allowed = new Set(["--notes", "--cnotes", "--glossary", "--output", "--report"]);
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (!allowed.has(option)) {
      throw new Error(`Unknown option "${option}".\n${USAGE}`);
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing path after ${option}.\n${USAGE}`);
    }
    if (options.has(option)) {
      throw new Error(`Option ${option} may be provided only once.`);
    }
    options.set(option, value);
    index += 1;
  }

  const required = ["--notes", "--cnotes", "--glossary", "--output", "--report"] as const;
  const missing = required.filter((option) => !options.has(option));
  if (missing.length > 0) {
    throw new Error(`Missing required option${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}.\n${USAGE}`);
  }

  return {
    notes: options.get("--notes")!,
    cnotes: options.get("--cnotes")!,
    glossary: options.get("--glossary")!,
    output: options.get("--output")!,
    report: options.get("--report")!,
  };
}

async function validateInputPath(label: string, path: string): Promise<{ path: string; realPath: string }> {
  const absolutePath = resolve(path);
  let details: Awaited<ReturnType<typeof lstat>>;
  try {
    details = await lstat(absolutePath);
  } catch {
    throw new Error(`${label} input does not exist: ${absolutePath}`);
  }
  if (!details.isFile()) {
    throw new Error(`${label} input is not a regular file: ${absolutePath}`);
  }
  return { path: absolutePath, realPath: await realpath(absolutePath) };
}

async function validateOutputPath(
  label: string,
  path: string,
  inputRealPaths: Set<string>,
): Promise<string> {
  const absolutePath = resolve(path);
  let existing = false;
  try {
    await access(absolutePath);
    existing = true;
  } catch {
    // A missing destination is required: the CLI never silently overwrites.
  }
  if (existing) {
    let existingRealPath = absolutePath;
    try {
      existingRealPath = await realpath(absolutePath);
    } catch {
      // The path can still exist but be an inaccessible symlink.
    }
    if (inputRealPaths.has(existingRealPath)) {
      throw new Error(`${label} output resolves to an input file; refusing to overwrite it: ${absolutePath}`);
    }
    throw new Error(`${label} output already exists; choose a new path: ${absolutePath}`);
  }

  const parentPath = dirname(absolutePath);
  let parentRealPath: string;
  try {
    parentRealPath = await realpath(parentPath);
  } catch {
    throw new Error(`${label} output directory does not exist: ${parentPath}`);
  }
  const canonicalDestination = resolve(parentRealPath, basename(absolutePath));
  if (inputRealPaths.has(canonicalDestination)) {
    throw new Error(`${label} output resolves to an input file; refusing to overwrite it: ${absolutePath}`);
  }
  return absolutePath;
}

async function main(args: string[]): Promise<void> {
  const paths = parseArguments(args);
  if (!paths) return;

  const inputs = await Promise.all([
    validateInputPath("NOTES", paths.notes),
    validateInputPath("CNOTES", paths.cnotes),
    validateInputPath("GLOSSARY", paths.glossary),
  ]);
  const inputRealPaths = new Set(inputs.map(({ realPath }) => realPath));
  if (inputRealPaths.size !== inputs.length) {
    throw new Error("NOTES, CNOTES, and GLOSSARY must refer to three distinct files.");
  }

  const [outputPath, reportPath] = await Promise.all([
    validateOutputPath("Markdown", paths.output, inputRealPaths),
    validateOutputPath("Report", paths.report, inputRealPaths),
  ]);
  if (outputPath === reportPath) {
    throw new Error("Markdown and report outputs must be different paths.");
  }

  const [notes, cnotes, glossary] = await Promise.all(
    inputs.map(({ path }) => readFile(path, "utf8")),
  );
  const result = migrateMonolithicNotes({
    notes,
    cnotes,
    glossary,
    identifiers: {
      notes: inputs[0].path,
      cnotes: inputs[1].path,
      glossary: inputs[2].path,
    },
  });
  const reportJson = `${JSON.stringify(result.report, null, 2)}\n`;
  let outputCreated = false;

  try {
    await writeFile(outputPath, result.markdown, { encoding: "utf8", flag: "wx" });
    outputCreated = true;
    await writeFile(reportPath, reportJson, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (outputCreated) await unlink(outputPath).catch(() => undefined);
    const detail = error instanceof Error ? error.message : "unknown filesystem error";
    throw new Error(`Could not write migration output safely: ${detail}`);
  }

  console.log(`Migrated NOTES to ${outputPath}`);
  console.log(`Wrote migration report to ${reportPath}`);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Monolithic notes migration failed");
  process.exitCode = 1;
});

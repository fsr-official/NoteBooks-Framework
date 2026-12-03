import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

interface CliConfig {
  apiKey?: string;
  baseUrl?: string;
}

interface RepositoryIndexRecord {
  classOrStream: string;
  name: string;
  owner: string;
  repoName: string;
}

interface FileIndexRecord {
  filePath: string;
  repository: string;
}

interface PublicIndex<T> {
  schemaVersion: 1;
  entries: Record<string, T>;
}

const CONFIG_DIRECTORY = path.join(homedir(), ".config", "notebooks-framework");
const CONFIG_PATH = path.join(CONFIG_DIRECTORY, "config.json");
const API_KEY_PATTERN = /^nbv2_[A-Za-z0-9_-]{43}$/;
const TREE_GROUPS = new Set(["commerce", "developer", "humanities", "lowersecondary", "science"]);

function usage() {
  console.log(`NoteBooks CLI

Commands:
  notebooks login --url <https://site> --api-key-stdin
  notebooks logout
  notebooks repos
  notebooks ls <owner/repository> [path-prefix]
  notebooks get <owner/repository> <path> [output-file]

Set NOTEBOOKS_URL to override the saved site. You can also set NOTEBOOKS_API_KEY
instead of saving a key with login. Public repository and file browsing does not
require an API key; Markdown downloads do.`);
}

function parseBaseUrl(value: string): string {
  const parsed = new URL(value);
  const isLocalHttp = parsed.protocol === "http:"
    && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  if ((parsed.protocol !== "https:" && !isLocalHttp)
      || parsed.username || parsed.password || parsed.search || parsed.hash
      || (parsed.pathname !== "/" && parsed.pathname !== "")) {
    throw new Error("The site URL must be an HTTPS origin (HTTP is allowed only for localhost).");
  }
  return parsed.origin;
}

async function readConfig(): Promise<CliConfig> {
  try {
    const raw = await readFile(CONFIG_PATH, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("CLI configuration is malformed.");
    }
    return parsed as CliConfig;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
}

async function writeConfig(config: CliConfig) {
  await mkdir(CONFIG_DIRECTORY, { recursive: true, mode: 0o700 });
  await chmod(CONFIG_DIRECTORY, 0o700);
  await writeFile(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(CONFIG_PATH, 0o600);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function readApiKey(): Promise<string> {
  const key = process.env.NOTEBOOKS_API_KEY ?? (await readConfig()).apiKey;
  if (!key || !API_KEY_PATTERN.test(key)) {
    throw new Error("No valid API key found. Set NOTEBOOKS_API_KEY or run login.");
  }
  return key;
}

async function getBaseUrl(): Promise<string> {
  const configured = process.env.NOTEBOOKS_URL ?? (await readConfig()).baseUrl;
  if (!configured) throw new Error("Set NOTEBOOKS_URL or save the site URL with notebooks login.");
  return parseBaseUrl(configured);
}

async function fetchIndex<T>(baseUrl: string, filename: string): Promise<PublicIndex<T>> {
  const response = await fetch(`${baseUrl}/api/public/json/${encodeURIComponent(filename)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Unable to retrieve ${filename} (HTTP ${response.status}).`);
  const value: unknown = await response.json();
  if (!value || typeof value !== "object" || Array.isArray(value)
      || (value as Record<string, unknown>).schemaVersion !== 1
      || !(value as Record<string, unknown>).entries
      || typeof (value as Record<string, unknown>).entries !== "object") {
    throw new Error(`The public index ${filename} has an unsupported format.`);
  }
  return value as PublicIndex<T>;
}

async function listRepositories(baseUrl: string) {
  const index = await fetchIndex<RepositoryIndexRecord>(baseUrl, "github_repositories.json");
  for (const repo of Object.values(index.entries).sort((a, b) =>
    `${a.owner}/${a.repoName}`.localeCompare(`${b.owner}/${b.repoName}`))) {
    console.log(`${repo.owner}/${repo.repoName}\t${repo.classOrStream}`);
  }
}

async function listFiles(baseUrl: string, repository: string, prefix: string) {
  const repositories = await fetchIndex<RepositoryIndexRecord>(baseUrl, "github_repositories.json");
  const repo = Object.values(repositories.entries).find((candidate) =>
    `${candidate.owner}/${candidate.repoName}`.toLowerCase() === repository.toLowerCase());
  if (!repo) throw new Error(`Repository ${repository} is not in the public catalog.`);
  if (!TREE_GROUPS.has(repo.classOrStream)) throw new Error("Repository index has an unsupported section.");

  const tree = await fetchIndex<FileIndexRecord>(baseUrl, `${repo.classOrStream}-tree.json`);
  const normalizedPrefix = prefix.replace(/^\/+/, "");
  const files = Object.values(tree.entries)
    .filter((file) => file.repository.toLowerCase() === repository.toLowerCase()
      && file.filePath.startsWith(normalizedPrefix))
    .map((file) => file.filePath)
    .sort((a, b) => a.localeCompare(b));
  for (const file of files) console.log(file);
}

async function downloadFile(baseUrl: string, repository: string, filePath: string, output?: string) {
  const [owner, repoName, ...extra] = repository.split("/");
  if (!owner || !repoName || extra.length > 0) throw new Error("Repository must use owner/repository format.");
  const isPdf = /\.pdf$/i.test(filePath);
  const endpoint = isPdf ? "/api/media" : "/api/v1/files";
  const headers = new Headers();
  if (!isPdf) headers.set("authorization", `Bearer ${await readApiKey()}`);
  const url = new URL(endpoint, baseUrl);
  url.searchParams.set("owner", owner);
  url.searchParams.set("repo", repoName);
  url.searchParams.set("path", filePath);
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Download failed (HTTP ${response.status}): ${errorText.slice(0, 500)}`);
  }
  const destination = path.resolve(process.cwd(), output ?? path.basename(filePath));
  const content = Buffer.from(await response.arrayBuffer());
  await writeFile(destination, content, { flag: "wx" });
  console.log(`Saved ${destination} (${content.byteLength} bytes).`);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "help" || command === "--help") {
    usage();
    return;
  }

  if (command === "login") {
    const urlIndex = args.indexOf("--url");
    const stdinKey = args.includes("--api-key-stdin");
    if (urlIndex < 0 || !args[urlIndex + 1] || !stdinKey) {
      throw new Error("Usage: notebooks login --url <https://site> --api-key-stdin");
    }
    const apiKey = await readStdin();
    if (!API_KEY_PATTERN.test(apiKey)) throw new Error("The provided value is not a valid NoteBooks API key.");
    const config = await readConfig();
    await writeConfig({ ...config, apiKey, baseUrl: parseBaseUrl(args[urlIndex + 1]) });
    console.log(`Saved credentials to ${CONFIG_PATH} with owner-only permissions.`);
    return;
  }

  if (command === "logout") {
    await rm(CONFIG_PATH, { force: true });
    console.log("Removed saved NoteBooks credentials.");
    return;
  }

  const baseUrl = await getBaseUrl();
  if (command === "repos") {
    await listRepositories(baseUrl);
    return;
  }
  if (command === "ls") {
    const [repository, prefix = ""] = args;
    if (!repository) throw new Error("Usage: notebooks ls <owner/repository> [path-prefix]");
    await listFiles(baseUrl, repository, prefix);
    return;
  }
  if (command === "get") {
    const [repository, filePath, output] = args;
    if (!repository || !filePath) throw new Error("Usage: notebooks get <owner/repository> <path> [output-file]");
    await downloadFile(baseUrl, repository, filePath, output);
    return;
  }

  usage();
  throw new Error(`Unknown command: ${command}`);
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "The CLI command failed.");
  process.exitCode = 1;
});

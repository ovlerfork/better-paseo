import { constants } from "node:fs";
import { lstat, open, readlink, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** One read's size; a longer file is read in several. */
export const TASK_OUTPUT_CHUNK_BYTES = 256 * 1024;
const PROJECT = /^[a-zA-Z0-9-]+$/;
const SESSION = /^(?:[a-f0-9]{8}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;
const OUTPUT = /^([a-z0-9]+)\.output$/i;

export interface TaskOutputChunk {
  text: string;
  /** Where the next read starts; null at the end of the file. */
  next: number | null;
  /** The whole file's size in bytes. */
  size: number;
}

/** Only Claude task output under the daemon user's temporary directory. */
export async function readTaskOutput(
  input: { path: string; offset?: number },
  temp = tmpdir(),
  config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
): Promise<TaskOutputChunk> {
  const uid = process.getuid?.();
  if (uid === undefined || !isAbsolute(input.path)) {
    throw new Error("Task output preview is unavailable for this path.");
  }
  const app = `claude-${uid}`;
  const path = resolve(input.path);
  const realRoot = join(await realpath(temp), app);
  const root = path.startsWith(`${join(temp, app)}${sep}`) ? join(temp, app) : realRoot;
  const [project, session, tasks, output, ...extra] = relative(root, path).split(sep);
  const id = output ? OUTPUT.exec(output)?.[1] : undefined;
  if (!project || !PROJECT.test(project) || !session || !SESSION.test(session) || tasks !== "tasks" || !output || !id || extra.length) {
    throw new Error("Task output preview is unavailable for this path.");
  }

  // The enclosing directories must be owned by the daemon user and must not
  // allow other users to replace a file or substitute a symlink.
  const folder = join(realRoot, project, session, tasks);
  for (const dir of [realRoot, join(realRoot, project), join(realRoot, project, session), folder]) {
    const info = await lstat(dir);
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o022) !== 0) {
      throw new Error("Task output directory is not trusted.");
    }
  }
  let target = join(folder, output);
  if ((await lstat(target)).isSymbolicLink()) {
    // A subagent's output is a link to its own transcript; no other link is followed.
    const transcript = join(config, "projects", project, session, "subagents", `agent-${id}.jsonl`);
    if ((await readlink(target)) !== transcript) throw new Error("Task output is not a regular file.");
    target = transcript;
  }
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const entry = await handle.stat();
    if (!entry.isFile() || entry.uid !== uid || entry.nlink !== 1) {
      throw new Error("Task output is not a regular file.");
    }
    const offset = input.offset ?? 0;
    // One byte more than a chunk tells whether the cut falls inside a character.
    const buffer = Buffer.alloc(TASK_OUTPUT_CHUNK_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    let end = Math.min(bytesRead, TASK_OUTPUT_CHUNK_BYTES);
    const more = bytesRead > end;
    if (more) while (end > TASK_OUTPUT_CHUNK_BYTES - 3 && (buffer[end]! & 0xc0) === 0x80) end--;
    return { text: buffer.toString("utf8", 0, end), next: more ? offset + end : null, size: entry.size };
  } finally {
    await handle.close();
  }
}

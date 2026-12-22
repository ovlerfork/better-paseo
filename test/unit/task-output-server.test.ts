import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readTaskOutput, TASK_OUTPUT_CHUNK_BYTES } from "../../server/task-output";

const session = "426d817b-2408-4960-af78-db66f2082985";
let temp: string;
let config: string;
let tasks: string;

beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), "bp-task-output-")));
  config = join(temp, "config");
  tasks = join(temp, `claude-${process.getuid!()}`, "-workspace-rune", session, "tasks");
  await mkdir(tasks, { recursive: true, mode: 0o700 });
});
afterEach(() => rm(temp, { recursive: true, force: true }));

describe("reading a task's output file", () => {
  it("reads a long file to its end without splitting a character", async () => {
    const text = `x${"文".repeat(TASK_OUTPUT_CHUNK_BYTES / 2)}\nend\n`;
    const path = join(tasks, "bmyhv7nzh.output");
    await writeFile(path, text);
    let read = "";
    let offset: number | null = 0;
    while (offset !== null) {
      const chunk = await readTaskOutput({ path, offset }, temp, config);
      read += chunk.text;
      expect(chunk.size).toBe(Buffer.byteLength(text));
      offset = chunk.next;
    }
    expect(read).toBe(text);
  });

  it("follows a subagent's link to its own transcript and no other link", async () => {
    const transcript = join(config, "projects", "-workspace-rune", session, "subagents", "agent-a20e.jsonl");
    await mkdir(dirname(transcript), { recursive: true });
    await writeFile(transcript, "{}\n");
    await symlink(transcript, join(tasks, "a20e.output"));
    expect((await readTaskOutput({ path: join(tasks, "a20e.output") }, temp, config)).text).toBe("{}\n");
    await symlink(transcript, join(tasks, "b1.output"));
    await expect(readTaskOutput({ path: join(tasks, "b1.output") }, temp, config)).rejects.toThrow("not a regular file");
  });

  it("refuses paths that are not task output, and reports a missing file as missing", async () => {
    await writeFile(join(temp, "secret.output"), "no");
    for (const path of [join(temp, "secret.output"), join(tasks, "../../../../secret.output"), "/etc/passwd"]) {
      await expect(readTaskOutput({ path }, temp, config)).rejects.toThrow("unavailable for this path");
    }
    await expect(readTaskOutput({ path: join(tasks, "gone.output") }, temp, config)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

import { readdir, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { createConcurrencyLimiter } from "./async-pool.js";

export type AudioFile = {
  filePath: string;
  fileSize: number;
  modifiedMs: number;
  filesystemCreatedMs: number;
};

const AUDIO_EXTENSIONS = new Set([".flac", ".wav", ".wave", ".mp3", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".aif", ".aiff", ".alac"]);
const DEFAULT_SCAN_CONCURRENCY = 8;

export async function findAudioFiles(folder: string, concurrency = DEFAULT_SCAN_CONCURRENCY): Promise<AudioFile[]> {
  const result: AudioFile[] = [];
  const runIo = createConcurrencyLimiter(concurrency);

  const visit = async (currentFolder: string): Promise<void> => {
    const entries = await runIo(() => readdir(currentFolder, { withFileTypes: true }));
    await Promise.all(entries.map(async (entry) => {
      const filePath = join(currentFolder, entry.name);
      if (entry.isDirectory()) {
        await visit(filePath);
        return;
      }
      if (!entry.isFile() || !AUDIO_EXTENSIONS.has(extname(entry.name).toLowerCase())) return;
      const details = await runIo(() => stat(filePath));
      const filesystemCreatedMs = validFileTimestamp(details.birthtimeMs)
        ?? validFileTimestamp(details.ctimeMs)
        ?? details.mtimeMs;
      result.push({ filePath, fileSize: details.size, modifiedMs: details.mtimeMs, filesystemCreatedMs });
    }));
  };

  await visit(folder);
  return result;
}

function validFileTimestamp(value: number): number | undefined {
  return Number.isFinite(value) && value > 0 && value <= Date.now() + 86_400_000 ? value : undefined;
}

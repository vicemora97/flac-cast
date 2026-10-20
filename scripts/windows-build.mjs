import { packager } from "@electron/packager";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

export function packageWindows() {
  return packager({
    dir: projectRoot,
    out: join(projectRoot, "out"),
    overwrite: true,
    platform: "win32",
    arch: "x64",
    name: "Flac Cast",
    executableName: "Flac Cast",
    icon: join(projectRoot, "assets", "icon.ico"),
    asar: { unpack: "**/node_modules/ffmpeg-static/**" },
    prune: true,
    ignore: [
      /^\/(?:src|src-tauri|docs|scripts|out)(?:\/|$)/,
      /^\/(?:README\.md|tsconfig\.json)$/
    ],
    win32metadata: {
      CompanyName: "Flac Cast contributors",
      FileDescription: "Local hi-res FLAC player with Google Cast support",
      ProductName: "Flac Cast"
    }
  });
}

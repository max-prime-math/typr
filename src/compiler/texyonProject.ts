import type { ProjectFiles } from "@texyon/wasm";
import type { TyprProjectRepository } from "../project/projectState";
import { createLatexCompilePlan, getLatexProjectFileContents } from "./latexCompiler";
import { normalizeCompilerPath } from "./sourceFileTypes";
import type { CompileAssetFile } from "./types";

export interface TexyonProject {
  key: string;
  primary: string;
  files: ProjectFiles;
}

export function createTexyonProject(
  project: TyprProjectRepository,
  targetPath: string,
  draftPath: string,
  draft: string,
  assets: CompileAssetFile[]
): TexyonProject {
  const files = getLatexProjectFileContents(project, normalizeCompilerPath(draftPath), draft, assets);
  files.delete("");
  const normalizedTarget = normalizeCompilerPath(targetPath);
  // Give the engine the entire project VFS. TeX can compute filenames that
  // Typr's static dependency scanner cannot discover.
  const primary = createLatexCompilePlan(
    Array.from(files, ([path, content]) => ({ path, content })),
    normalizedTarget,
    "full"
  ).mainFilePath;
  return { primary, key: JSON.stringify([project.id, primary]), files: Object.fromEntries(files) };
}

import type { ProjectFiles } from "@texyon/wasm";
import type { TyprProjectRepository } from "../project/projectState";
import { getRelativePathParent, joinRelativePaths } from "../utils/relativePath";
import { createLatexCompilePlan, getLatexProjectFileContents } from "./latexCompiler";
import { isLatexMainSourceFile, normalizeCompilerPath } from "./sourceFileTypes";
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
  const primary = resolveSubfilesRoot(normalizedTarget, files) ?? createLatexCompilePlan(
    Array.from(files, ([path, content]) => ({ path, content })),
    normalizedTarget,
    "full"
  ).mainFilePath;
  addDottedTexAliases(files);
  addStandaloneResourcePaths(files, primary);
  return {
    primary,
    key: JSON.stringify([project.id, primary]),
    files: Object.fromEntries(files)
  };
}

/** Use the main document consistently for subfiles. For nested chapters
 * Texyon's project-root working directory cannot resolve ../main.tex directly. */
function resolveSubfilesRoot(
  target: string,
  files: ReadonlyMap<string, string | Uint8Array>
): string | undefined {
  let current = target;
  const visited = new Set<string>();
  while (!visited.has(current)) {
    visited.add(current);
    const source = files.get(current);
    if (typeof source !== "string") return undefined;
    const parentReference = getSubfilesParentReference(source);
    if (!parentReference) return current === target ? undefined : current;
    const parent = joinRelativePaths(getRelativePathParent(current), parentReference);
    const parentPath = files.has(parent) ? parent : `${parent}.tex`;
    if (!isLatexMainSourceFile(parentPath) || typeof files.get(parentPath) !== "string") return undefined;
    current = parentPath;
  }
  return undefined;
}

function getSubfilesParentReference(source: string): string | null {
  const declaration = source.replace(/(^|[^\\])%.*$/gm, "$1")
    .match(/\\documentclass(?:\s*\[([^\]]*)\])?\s*\{([^{}]+)\}/);
  const reference = declaration?.[1]?.trim();
  return declaration?.[2]?.trim() === "subfiles" && reference && !/[{}\\#$]/.test(reference)
    ? reference
    : null;
}

/** Texyon treats a dotted stem as an explicit extension. A forwarding input
 * preserves the canonical source path while accepting native XeTeX's lookup. */
function addDottedTexAliases(files: Map<string, string | Uint8Array>): void {
  for (const [path, content] of [...files]) {
    if (!/^(?:[\w.-]+\/)*[\w.-]+\.[\w-]+\.tex$/i.test(path)) continue;
    if (typeof content !== "string" || !getSubfilesParentReference(content)) continue;
    const alias = path.slice(0, -4);
    if (!files.has(alias)) files.set(alias, `\\input{${path}}\n`);
  }
}

/** Texyon reads from the project root. Also make binary assets available
 * relative to the standalone document, where XeTeX would look first. */
function addStandaloneResourcePaths(files: Map<string, string | Uint8Array>, primary: string): void {
  const directory = getRelativePathParent(primary);
  if (!directory) return;
  const prefix = `${directory}/`;
  for (const [path, content] of [...files]) {
    if (path.startsWith(prefix) && content instanceof Uint8Array) {
      const relativePath = path.slice(prefix.length);
      if (typeof files.get(relativePath) !== "string") files.set(relativePath, content);
    }
  }
}

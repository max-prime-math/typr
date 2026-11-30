import type { ProjectFiles } from "@texyon/wasm";

const sources = import.meta.glob<string>([
  "../../vendor/texyon-packages/*.{cls,sty}",
  "../../vendor/texyon-packages/texlive-required/*.{cls,clo,def,sty}"
], { eager: true, import: "default", query: "?raw" });

const encoder = new TextEncoder();
// These are support resources, so the worker keeps them outside its editable
// source snapshots. Stable byte arrays let the worker skip unchanged uploads.
const packages = Object.fromEntries(
  Object.entries(sources).map(([path, source]) => [path.split("/").at(-1)!, encoder.encode(source)])
);

export function withTexyonSupplementalPackages(files: ProjectFiles): ProjectFiles {
  return { ...packages, ...files };
}

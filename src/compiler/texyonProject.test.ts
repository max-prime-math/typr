import { expect, it } from "vitest";
import {
  createEmptyProjectRepository,
  GENERATED_LATEX_PDF_SOURCE_ID,
  writeProjectFile
} from "../project/projectState";
import { createTexyonProject } from "./texyonProject";
import { withTexyonSupplementalPackages } from "./texyonSupplementalPackages";
import requiredPackages from "../../vendor/texyon-packages/texlive-required.json";

function packageText(file: string | Uint8Array): string {
  return typeof file === "string" ? file : new TextDecoder().decode(file);
}

it("includes the supplemental class options and required packages as stable resources", () => {
  const packages = withTexyonSupplementalPackages({});
  for (const file of Object.keys(requiredPackages.files)) {
    expect(packages[file]).toBeInstanceOf(Uint8Array);
  }
  expect(packageText(packages["fleqn.clo"])).toContain("\\ProvidesFile{fleqn.clo}");
  expect(withTexyonSupplementalPackages({})["fleqn.clo"]).toBe(packages["fleqn.clo"]);
});

it("opens the included file's root with the live draft and all project-local resources", () => {
  const image = new Uint8Array([1, 2, 3]);
  let project = createEmptyProjectRepository({ displayName: "Texyon", defaultFileName: null });
  project = writeProjectFile(project, "book.tex", String.raw`\documentclass{book}
\begin{document}\include{chapters/intro}\end{document}`);
  project = writeProjectFile(project, "chapters/intro.tex", "Persisted chapter");
  project = writeProjectFile(project, "figures/teapot.png", image);
  project = writeProjectFile(project, "local.sty", "\\ProvidesPackage{local}");
  project = writeProjectFile(project, "book.pdf", new Uint8Array([4]), {
    kind: "virtual", id: GENERATED_LATEX_PDF_SOURCE_ID
  });

  const input = createTexyonProject(project, "chapters/intro.tex", "chapters/intro.tex", "Editor draft", []);
  expect(input.primary).toBe("book.tex");
  expect(input.files["chapters/intro.tex"]).toBe("Editor draft");
  expect(input.files["figures/teapot.png"]).toBe(image);
  expect(input.files["local.sty"]).toBe("\\ProvidesPackage{local}");
  expect(input.files["book.pdf"]).toBeUndefined();
});

it("selects the declared parent of a nested subfile and supplies offline packages", () => {
  let project = createEmptyProjectRepository({ displayName: "Subfiles", defaultFileName: null });
  const parent = String.raw`\documentclass{article}
\usepackage{subfiles}
\begin{document}
\subfile{unit-03/3.0.intro}
\end{document}`;
  const draft = String.raw`\documentclass[../course.tex]{subfiles}
\begin{document}Live draft\end{document}`;
  project = writeProjectFile(project, "course.tex", parent);
  project = writeProjectFile(project, "main.tex", "\\documentclass{book}\\begin{document}Another root\\end{document}");
  project = writeProjectFile(project, "unit-03/3.0.intro.tex", draft.replace("Live draft", "Saved"));

  const input = createTexyonProject(project, "unit-03/3.0.intro.tex", "unit-03/3.0.intro.tex", draft, []);
  expect(input.primary).toBe("course.tex");
  expect(input.key).toBe(createTexyonProject(project, "course.tex", "course.tex", parent, []).key);
  expect(input.files["unit-03/3.0.intro.tex"]).toBe(draft);
  expect(input.files["unit-03/3.0.intro"]).toBe("\\input{unit-03/3.0.intro.tex}\n");
  const files = withTexyonSupplementalPackages(input.files);
  expect(packageText(files["subfiles.cls"])).toContain("\\ProvidesClass{subfiles}");
  expect(packageText(files["subfiles.sty"])).toContain("\\ProvidesPackage{subfiles}");
  expect(packageText(files["import.sty"])).toContain("\\ProvidesPackage{import}");
});

it("lets project-local packages override the bundled versions", () => {
  const project = writeProjectFile(
    createEmptyProjectRepository({ displayName: "Local package", defaultFileName: null }),
    "subfiles.sty",
    "Project-provided version"
  );
  const input = createTexyonProject(project, "main.tex", "main.tex", "\\documentclass{article}", []);
  expect(withTexyonSupplementalPackages(input.files)["subfiles.sty"]).toBe("Project-provided version");
});

it("resolves a standalone exam's graphics relative to its directory", () => {
  const diagram = new Uint8Array([1, 2, 3]);
  let project = createEmptyProjectRepository({ displayName: "Exam", defaultFileName: null });
  project = writeProjectFile(project, "review/figures/diagram.png", diagram);
  project = writeProjectFile(project, "figures/diagram.png", new Uint8Array([4]));
  const path = "review/review.tex";
  const source = String.raw`\documentclass{exam}
\usepackage{graphicx}
\begin{document}\includegraphics{figures/diagram.png}\end{document}`;
  const input = createTexyonProject(project, path, path, source, []);
  expect(input.primary).toBe(path);
  expect(input.files["figures/diagram.png"]).toBe(diagram);
  expect(input.files["review/figures/diagram.png"]).toBe(diagram);
  const files = withTexyonSupplementalPackages(input.files);
  expect(packageText(files["exam.cls"])).toContain("\\ProvidesClass{exam}");
  expect(packageText(files["ifthen.sty"])).toContain("\\ProvidesPackage{ifthen}");
});

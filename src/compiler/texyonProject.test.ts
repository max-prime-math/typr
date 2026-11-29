import { expect, it } from "vitest";
import {
  createEmptyProjectRepository,
  GENERATED_LATEX_PDF_SOURCE_ID,
  writeProjectFile
} from "../project/projectState";
import { createTexyonProject } from "./texyonProject";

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

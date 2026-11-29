import type { ProjectFiles } from "@texyon/wasm";
import examClass from "../../vendor/texyon-packages/exam.cls?raw";
import expl3Package from "../../vendor/texyon-packages/expl3.sty?raw";
import ifthenPackage from "../../vendor/texyon-packages/ifthen.sty?raw";
import importPackage from "../../vendor/texyon-packages/import.sty?raw";
import subfilesClass from "../../vendor/texyon-packages/subfiles.cls?raw";
import subfilesPackage from "../../vendor/texyon-packages/subfiles.sty?raw";
import tasksPackage from "../../vendor/texyon-packages/tasks.sty?raw";
import xparsePackage from "../../vendor/texyon-packages/xparse.sty?raw";
import xtemplatePackage from "../../vendor/texyon-packages/xtemplate.sty?raw";

export function withTexyonSupplementalPackages(files: ProjectFiles): ProjectFiles {
  return {
    "exam.cls": examClass,
    "expl3.sty": expl3Package,
    "ifthen.sty": ifthenPackage,
    "import.sty": importPackage,
    "subfiles.cls": subfilesClass,
    "subfiles.sty": subfilesPackage,
    "tasks.sty": tasksPackage,
    "xparse.sty": xparsePackage,
    "xtemplate.sty": xtemplatePackage,
    ...files
  };
}

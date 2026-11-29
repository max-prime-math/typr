// Run against a local Vite development server with BusyTeX assets installed.
import { chromium, firefox } from "@playwright/test";

const browserName = process.env.TYPR_BENCHMARK_BROWSER ?? "chromium";
const baseUrl = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:5174/";
const browser = await (browserName === "firefox" ? firefox : chromium).launch();
const article = (body, packages = "") => String.raw`\documentclass{article}
${packages}
\begin{document}
${body}
\end{document}`;
const equations = String.raw`\begin{align}
\sum_{n=1}^{\infty} \frac{1}{n^2} &= \frac{\pi^2}{6}, &
\int_0^1 x^k\,dx &= \frac{1}{k+1}.
\end{align}
This exercise asks for a proof using integration and a convergent series.`;
const ams = String.raw`\usepackage{amsmath,amssymb,amsthm}`;
const documents = {
  article: { "main.tex": article(String.raw`\section{Introduction}
This article describes a small experiment and its INITIAL finding.`) },
  ams: { "main.tex": article(String.raw`\section{Exercises}
${equations.repeat(24)}
\section{INITIAL solutions}`, ams) },
  tikz: { "main.tex": article(String.raw`\begin{tikzpicture}
\draw[->] (-2,0) -- (2,0) node[right] {$x$};
\draw[blue,thick,domain=-1.5:1.5,smooth] plot (\x,{\x*\x});
\node[draw, circle, fill=blue!15] at (0,2) {INITIAL};
\end{tikzpicture}`, String.raw`\usepackage{tikz}`) },
  beamer: { "main.tex": String.raw`\documentclass{beamer}
\begin{document}
\begin{frame}{INITIAL results}
\begin{itemize}
\item A hypothesis.
\item Evidence and a conclusion.
\end{itemize}
\end{frame}
\end{document}` },
  booklet: {
    "main.tex": article(Array.from({ length: 60 }, (_, index) =>
      String.raw`\section{Problem set ${index + 1}${index === 50 ? " INITIAL" : ""}}
${equations.repeat(5)}
${index === 59 ? "" : "\\clearpage"}
`).join("\n"), ams)
  },
  multifile: {
    "main.tex": article(String.raw`\input{chapter}
\newpage
\section{Discussion} See Equation~\ref{eq:one}.`, String.raw`${ams}
\usepackage{methods}`),
    "chapter.tex": String.raw`\section{INITIAL method}
\begin{equation}\label{eq:one} \expectation{X}=2 \end{equation}`,
    "methods.sty": String.raw`\ProvidesPackage{methods}\newcommand{\expectation}[1]{\mathbb{E}[#1]}`
  }
};

try {
  const page = await browser.newPage();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  for (const [fixture, files] of Object.entries(documents)) {
    const result = await page.evaluate(async ({ fixture, input }) => {
      const { TexyonEngine } = await import("/node_modules/@texyon/wasm/dist/index.js");
      const { compileLatexDocument, releaseLatexCompilerMemory } = await import("/src/compiler/latexCompiler.ts");
      const { createEmptyProjectRepository, writeProjectFile } = await import("/src/project/projectState.ts");
      const timed = async (operation) => {
        const started = performance.now();
        const value = await operation();
        return { value, ms: performance.now() - started };
      };
      const texyon = {};
      const target = Object.hasOwn(input, "chapter.tex") ? "chapter.tex" : "main.tex";
      const edits = Object.fromEntries([1, 2, 3].map((index) =>
        [index, { ...input, [target]: input[target].replace("INITIAL", `EDITED ${index}`) }]));
      const { value: engine, ms: initMs } = await timed(() => TexyonEngine.create());
      try {
        const start = await timed(() => engine.compile(input, [0, 2]));
        texyon.initMs = initMs;
        texyon.initial = { roundTripMs: start.ms, ...start.value.stats };
        texyon.error = start.value.diagnostics.find(({ severity }) => severity === "error")?.message ??
          start.value.aborted;
        if (!texyon.error) {
          let current = start.value;
          while (current?.tailPending) current = await engine.continueTail();
          texyon.pages = current?.pageCount ?? start.value.pageCount;
          texyon.warm = [];
          for (const files of Object.values(edits)) {
            const viewport = fixture === "booklet" ? [49, 52] : [0, 2];
            const warm = await timed(() => engine.compile(files, viewport));
            texyon.warm.push({ roundTripMs: warm.ms, ...warm.value.stats });
            current = warm.value;
            while (current?.tailPending) current = await engine.continueTail();
          }
          const pdf = await timed(() => engine.exportPdf());
          texyon.export = { ms: pdf.ms, passes: pdf.value.tail.length, bytes: pdf.value.pdf.byteLength };
        }
      } finally {
        await engine.close();
      }

      let project = createEmptyProjectRepository({ displayName: "Benchmark", defaultFileName: null });
      const compileBusy = async (files) => {
        for (const [path, content] of Object.entries(files)) project = writeProjectFile(project, path, content);
        const { ms, value } = await timed(() => compileLatexDocument({
          mainFilePath: "main.tex", source: files["main.tex"], project
        }));
        return { ms, ok: value.ok, error: value.ok ? undefined : value.errors[0]?.message };
      };
      const busytex = { initial: await compileBusy(input), warm: [] };
      try {
        if (busytex.initial.ok) {
          for (const files of Object.values(edits)) busytex.warm.push(await compileBusy(files));
        }
      } finally {
        releaseLatexCompilerMemory();
      }
      return { texyon, busytex };
    }, { fixture, input: files });
    console.log(JSON.stringify({ browser: browserName, fixture, ...result }));
  }
} finally {
  await browser.close();
}

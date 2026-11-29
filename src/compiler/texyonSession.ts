import type {
  CompileResult, EngineCommand, EngineOptions, ExportResult, Located,
  ProjectFiles, RenderedPage, SourceSpot, TexyonEngine
} from "@texyon/wasm";
import { getEditorInputWaitMs } from "../editor/inputPriority";
import { areBytesEqual } from "../utils/bytes";
import type { CompileDiagnostic } from "./types";

export interface TexyonPage {
  width: number;
  height: number;
  image?: RenderedPage;
}

export interface TexyonPreviewState {
  pages: readonly TexyonPage[];
  commands: readonly EngineCommand[];
  diagnostics: CompileDiagnostic[];
  revision: number;
  status: string;
  error?: string;
}

export const EMPTY_TEXYON_PREVIEW: TexyonPreviewState = {
  pages: [], commands: [], diagnostics: [], revision: 0, status: "Starting Texyon…"
};

type Engine = Pick<TexyonEngine, "continueTail" | "exportPdf" | "commands" |
  "forwardSearch" | "backwardSearch" | "close"> & {
  compile(files: ProjectFiles, viewport: Viewport): Promise<CompileResult>;
};
type EngineFactory = (options: EngineOptions) => Promise<Engine>;
type Viewport = [number, number];
interface Revision {
  files: ProjectFiles;
  number: number;
  requestedAt: number;
}

async function startEngine(options: EngineOptions): Promise<Engine> {
  const [{ TexyonEngine }, { withTexyonSupplementalPackages }] = await Promise.all([
    import("@texyon/wasm"),
    import("./texyonSupplementalPackages")
  ]);
  // Omitting bundleUrl disables on-demand network lookups in the worker.
  const engine = await TexyonEngine.create(options);
  return {
    compile: (files, viewport) => engine.compile(withTexyonSupplementalPackages(files), viewport),
    continueTail: () => engine.continueTail(),
    exportPdf: (onStep) => engine.exportPdf(onStep),
    commands: () => engine.commands(),
    forwardSearch: (path, line) => engine.forwardSearch(path, line),
    backwardSearch: (page, x, y) => engine.backwardSearch(page, x, y),
    close: () => engine.close()
  };
}

export function texyonMetricsEnabled(): boolean {
  try {
    return localStorage.getItem("typr:texyon:metrics") === "1";
  } catch {
    return false;
  }
}

function recordTexyonTiming(label: string, details: object): void {
  if (texyonMetricsEnabled()) console.debug(`[Texyon] ${label}`, details);
}

function texyonError(result: CompileResult): string | undefined {
  const diagnostics = result.diagnostics.filter(({ severity }) => severity === "error");
  if (!result.aborted && result.outcome !== "errors" && diagnostics.length === 0) {
    return undefined;
  }
  const diagnostic = diagnostics[0];
  const location = diagnostic?.path
    ? [diagnostic.path, diagnostic.line].filter(Boolean).join(":") + " — "
    : "";
  const message = diagnostic?.message || result.aborted ||
    result.messages[0] || "LaTeX compilation failed.";
  const missingFile = /not found|cannot find|can't find|no such file|could not (?:open|find)/i.test(message);
  return location + message + (missingFile ? " Add missing TeX files to the project." : "");
}

function reuseProjectFiles(before: ProjectFiles, after: ProjectFiles): ProjectFiles {
  let changed = Object.keys(before).length !== Object.keys(after).length;
  const entries = Object.entries(after).map(([path, content]) => {
    const previous = before[path];
    if (content === previous || (
      previous instanceof Uint8Array && content instanceof Uint8Array && areBytesEqual(previous, content)
    )) {
      return [path, previous] as const;
    }
    changed = true;
    return [path, content] as const;
  });
  return changed ? Object.fromEntries(entries) : before;
}

export class TexyonSession {
  private state = EMPTY_TEXYON_PREVIEW;
  private engine?: Promise<Engine>;
  private target?: Revision;
  private compiled?: Revision;
  private pages: TexyonPage[] = [];
  private tailPending = false;
  private commandsPending = false;
  private inFlight?: Promise<void>;
  private exportInFlight?: Promise<ExportResult>;
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private viewport: Viewport = [0, 1];
  private revision = 0;
  private measuredRevision = 0;

  constructor(
    private readonly primary: string,
    private readonly onChange: (state: TexyonPreviewState) => void,
    private readonly createEngine: EngineFactory = startEngine
  ) {}

  request(files: ProjectFiles, force = false): void {
    if (this.disposed) return;
    if (this.target) {
      files = reuseProjectFiles(this.target.files, files);
      if (!force && files === this.target.files) return;
    }
    const requestedAt = performance.now();
    this.target = { files, number: ++this.revision, requestedAt };
    if (!this.exportInFlight) this.schedule(0);
  }

  retry(): void {
    if (this.target) this.request(this.target.files, true);
  }

  edit(path: string, value: string): void {
    if (this.target && Object.hasOwn(this.target.files, path)) {
      this.request({ ...this.target.files, [path]: value });
    }
  }

  recordPreviewPaint(revision: number): void {
    if (this.target?.number === revision && revision !== this.measuredRevision) {
      this.measuredRevision = revision;
      recordTexyonTiming("request to preview frame", {
        revision,
        elapsedMs: performance.now() - this.target.requestedAt
      });
    }
  }

  setViewport(first: number, last: number): void {
    this.viewport = [Math.max(0, first - 1), last + 1];
  }

  async forwardSearch(path: string, line: number, revision: number): Promise<Located | null> {
    await this.inFlight;
    if (!this.canSearch(revision)) return null;
    const match = await (await this.engine!).forwardSearch(path, line);
    return this.hasVisibleRevision(revision) ? match : null;
  }

  async backwardSearch(page: number, x: number, y: number, revision: number): Promise<SourceSpot | null> {
    await this.inFlight;
    if (!this.canSearch(revision)) return null;
    const match = await (await this.engine!).backwardSearch(page, x, y);
    return this.hasVisibleRevision(revision) ? match : null;
  }

  exportPdf(): Promise<ExportResult> {
    if (this.exportInFlight) return this.exportInFlight;
    this.exportInFlight = this.runExport().catch((error: unknown) => {
      if (!this.disposed) {
        // An export can fail after the worker has advanced its patch baseline.
        // Reopen on the next operation and keep the last displayed preview.
        this.resetEngine();
        this.compiled = this.target;
        this.publish({ status: "Texyon export failed", error: errorMessage(error) });
      }
      throw error;
    }).finally(() => {
      this.exportInFlight = undefined;
      this.schedule(0);
    });
    return this.exportInFlight;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.resetEngine();
  }

  private canSearch(revision: number): boolean {
    return Boolean(this.engine && !this.inFlight && !this.exportInFlight &&
      this.target === this.compiled && this.hasVisibleRevision(revision));
  }

  private hasVisibleRevision(revision: number): boolean {
    return !this.disposed && !this.state.error && revision === this.state.revision;
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    if (this.disposed || this.inFlight || this.exportInFlight || !this.target) return;
    this.timer = setTimeout(() => {
      const target = this.target!;
      if (target === this.compiled) {
        if (!this.tailPending && !this.commandsPending) return;
        const wait = getEditorInputWaitMs();
        if (wait > 0) {
          this.schedule(wait);
          return;
        }
      }
      this.inFlight = this.advance(target).catch((error: unknown) => {
        this.resetEngine();
        if (target === this.target) this.publish({ status: "Texyon failed", error: errorMessage(error) });
      }).finally(() => {
        this.inFlight = undefined;
        if (this.target !== this.compiled) this.schedule(0);
        else if (this.tailPending || this.commandsPending) this.schedule(80);
      });
    }, delay);
  }

  private async advance(target: Revision): Promise<void> {
    if (this.disposed) return;
    if (target !== this.compiled) {
      const initial = !this.compiled || !this.engine;
      this.compiled = target;
      this.tailPending = false;
      this.commandsPending = false;
      this.publish({ status: "Typesetting with Texyon…", error: undefined });
      const engine = await this.getEngine();
      if (this.disposed || target !== this.target) return;
      const result = await engine.compile(target.files, this.viewport);
      this.accept(result, target, initial ? "initial compile" : "warm compile");
    } else if (this.tailPending) {
      const result = await (await this.engine!).continueTail();
      this.tailPending = false;
      if (result) this.accept(result, target, "continue tail");
    } else if (this.commandsPending) {
      this.commandsPending = false;
      try {
        const commands = await (await this.engine!).commands();
        if (target === this.target) this.publish({ commands });
      } catch {
        // Completion is optional. Keep the resident engine and the prior list.
      }
    }
  }

  private accept(result: CompileResult, target: Revision, operation: string): void {
    if (this.disposed) return;
    this.applyPatch(result);
    const error = texyonError(result);
    this.tailPending = result.tailPending && !error;
    this.commandsPending = !this.tailPending && !error;
    recordTexyonTiming(operation, {
      ...result.stats,
      requestToPatchMs: performance.now() - target.requestedAt,
      revision: target.number
    });
    // Even a stale result is relative to the worker's previous frame. Fold it
    // into the private baseline so the next (possibly empty) patch is complete.
    if (target !== this.target) return;
    const diagnostics: CompileDiagnostic[] = result.diagnostics.flatMap((item) =>
      item.severity === "info" ? [] : [{
        severity: item.severity,
        message: item.message,
        path: item.path?.replace(/^\/doc\//, ""),
        line: item.line ?? undefined
      }]
    );
    if (error) {
      this.publish({ status: "Texyon compile failed", error, diagnostics });
    } else {
      this.publish({
        pages: this.pages, revision: target.number, error: undefined, diagnostics,
        status: this.tailPending ? "Typesetting remaining pages…" : "Texyon ready"
      });
    }
  }

  private applyPatch(result: CompileResult): void {
    if (!result.published || this.disposed) return;
    const images = new Map(result.pages.map((page) => [page.index, page]));
    const removed = new Set(result.removed);
    this.pages = result.pageSizes.map(([width, height], index) => {
      const previous = this.pages[index];
      const rendered = images.get(index);
      const visible = this.state.pages[index];
      // A reopened upstream session can return byte-identical SVG for all pages.
      const reusable = rendered && rendered.svg === visible?.image?.svg ? visible.image : rendered;
      const image = reusable ?? (removed.has(index) ? undefined : previous?.image);
      return visible && visible.width === width && visible.height === height && visible.image === image
        ? visible
        : previous && previous.width === width && previous.height === height && previous.image === image
          ? previous
        : { width, height, image };
    });
  }

  private async runExport(): Promise<ExportResult> {
    clearTimeout(this.timer);
    await this.inFlight;
    for (;;) {
      const target = this.target;
      if (this.disposed || !target) throw new Error("The Texyon project is no longer open.");
      const startedAt = performance.now();
      this.publish({ status: "Preparing Texyon PDF…" });
      const engine = await this.getEngine();
      if (this.disposed) throw new Error("The Texyon project is no longer open.");
      if (target !== this.target) continue;
      if (target !== this.compiled || !this.state.pages.length || this.state.error) {
        const result = await engine.compile(target.files, this.viewport);
        this.compiled = target;
        this.accept(result, target, "export preparation");
        if (target !== this.target) continue;
        // Full passes can resolve missing auxiliary files and references.
      }
      let result: ExportResult;
      try {
        result = await engine.exportPdf((step) => {
          this.publish({ status: step.phase === "pass"
            ? `Typesetting PDF (pass ${step.pass})…`
            : "Writing Texyon PDF…" });
        });
      } catch (error) {
        if (target !== this.target && !this.disposed) {
          this.resetEngine();
          continue;
        }
        throw error;
      }
      for (const frame of result.tail) this.applyPatch(frame);
      if (this.disposed) throw new Error("The Texyon project is no longer open.");
      if (target !== this.target) continue;
      const error = result.tail.map(texyonError).at(-1);
      if (error) throw new Error(error);
      this.tailPending = false;
      this.commandsPending = true;
      recordTexyonTiming("PDF export", {
        elapsedMs: performance.now() - startedAt,
        writeMs: result.elapsedMs,
        passes: result.tail.length,
        pdfBytes: result.pdf.byteLength
      });
      this.publish({
        pages: this.pages, revision: target.number, status: "Texyon ready", error: undefined, diagnostics: []
      });
      return result;
    }
  }

  private getEngine(): Promise<Engine> {
    if (!this.engine) {
      const startedAt = performance.now();
      this.engine = this.createEngine({
        primary: this.primary,
        onProgress: ({ phase, loaded, total }) => {
          if (phase === "fetching-pack" && total && loaded !== undefined) {
            this.publish({ status: `Loading Texyon packages… ${Math.round(100 * loaded / total)}%` });
          } else if (phase !== "ready") {
            this.publish({ status: "Loading Texyon engine and packages…" });
          }
        }
      }).then((engine) => {
        recordTexyonTiming("engine initialization", { elapsedMs: performance.now() - startedAt });
        return engine;
      });
    }
    return this.engine;
  }

  private resetEngine(): void {
    void this.engine?.then((engine) => engine.close()).catch(() => {});
    this.engine = undefined;
    this.pages = [];
    this.tailPending = false;
    this.commandsPending = false;
  }

  private publish(update: Partial<TexyonPreviewState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...update };
    this.onChange(this.state);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

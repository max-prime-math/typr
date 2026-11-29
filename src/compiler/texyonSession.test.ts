import type { CompileResult, ExportResult, RenderedPage } from "@texyon/wasm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TexyonSession, type TexyonPreviewState } from "./texyonSession";

const image = (index: number, label: string): RenderedPage => ({ index, svg: `<svg>${label}</svg>` });

function frame(pages: RenderedPage[], overrides: Partial<CompileResult> = {}): CompileResult {
  return {
    published: true, pages, rasters: [], changed: pages.map(({ index }) => index), removed: [],
    pageSizes: [[612, 792], [612, 792]], pageOverlays: [], pageCount: 2, log: "",
    outcome: "spotless", provisional: false, tailPending: false, messages: [], diagnostics: [],
    stats: {
      elapsedMs: 0, texMs: 0, analyzeMs: 0, renderMs: 0, checkpointBytes: 0, checkpointRungs: 0,
      replayRung: 0, replayCommands: 0, reusedPrefix: false, shipouts: 0, pagesFingerprinted: 0,
      pagesRendered: 0, unsupportedPages: 0, supportFiles: 0, supportBytes: 0
    },
    ...overrides
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const states: TexyonPreviewState[] = [];
  const engine = {
    compile: vi.fn<(files: Record<string, string | Uint8Array>, viewport?: [number, number]) => Promise<CompileResult>>(),
    continueTail: vi.fn<() => Promise<CompileResult | null>>(),
    commands: vi.fn(async () => []),
    forwardSearch: vi.fn(async () => null),
    backwardSearch: vi.fn(async () => null),
    exportPdf: vi.fn<() => Promise<ExportResult>>(),
    close: vi.fn(async () => {})
  };
  const create = vi.fn(async () => engine);
  const session = new TexyonSession("main.tex", (state) => states.push(state), create);
  return { session, states, engine, create };
}

describe("Texyon resident session", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("coalesces newer edits and folds stale patches without displaying them", async () => {
    const { session, engine, states, create } = fixture();
    const file = new Uint8Array([1, 2]);
    const first = deferred<CompileResult>();
    const firstImage = image(0, "initial");
    const secondImage = image(1, "newest");
    engine.compile.mockReturnValueOnce(first.promise).mockResolvedValueOnce(frame([secondImage]));
    session.request({ "main.tex": "old", "figure.png": file });
    await vi.advanceTimersByTimeAsync(0);
    session.edit("main.tex", "intermediate");
    session.request({ "main.tex": "newest", "figure.png": file.slice() });
    first.resolve(frame([firstImage], { tailPending: true }));
    await vi.runAllTimersAsync();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(expect.not.objectContaining({ bundleUrl: expect.anything() }));
    expect(engine.compile.mock.calls).toEqual([
      [{ "main.tex": "old", "figure.png": file }, [0, 1]],
      [{ "main.tex": "newest", "figure.png": file }, [0, 1]]
    ]);
    expect(engine.compile.mock.calls[1]?.[0]["figure.png"]).toBe(file);
    expect(engine.continueTail).not.toHaveBeenCalled();
    expect(states.filter(({ revision }) => revision > 0).map(({ revision }) => revision)).toEqual([3, 3]);
    expect(states.at(-1)?.pages.map(({ image }) => image)).toEqual([firstImage, secondImage]);
    session.dispose();
    await vi.runAllTimersAsync();
    expect(engine.close).toHaveBeenCalledTimes(1);
  });

  it("continues a bounded revision, preserves unchanged pages and retains successful output on an error", async () => {
    const { session, engine, states } = fixture();
    engine.compile.mockResolvedValueOnce(frame([image(0, "first")], { tailPending: true }));
    engine.continueTail.mockResolvedValueOnce(frame([image(1, "tail")]));
    session.setViewport(4, 5);
    session.request({ "main.tex": "text" });
    await vi.runAllTimersAsync();
    expect(engine.compile).toHaveBeenCalledWith({ "main.tex": "text" }, [3, 6]);
    expect(engine.continueTail).toHaveBeenCalledOnce();
    const [first, second] = states.at(-1)!.pages;
    engine.compile.mockResolvedValueOnce(frame([image(1, "changed")]));
    session.edit("main.tex", "changed");
    await vi.runAllTimersAsync();
    expect(states.at(-1)!.pages[0]).toBe(first);
    expect(states.at(-1)!.pages[1]).not.toBe(second);
    const success = states.at(-1)!.pages;
    engine.compile.mockResolvedValueOnce(frame([image(1, "bad")], {
      outcome: "errors",
      diagnostics: [{ severity: "error", message: "File not found", path: "main.tex", line: 3, help: [], source: null }]
    }));
    session.edit("main.tex", "broken");
    await vi.runAllTimersAsync();
    expect(states.at(-1)?.error).toContain("Add missing TeX files to the project.");
    expect(states.at(-1)?.pages).toBe(success);
    session.dispose();
  });

  it("exports again when the editor changes during a multipass export", async () => {
    const { session, engine } = fixture();
    const oldExport = deferred<ExportResult>();
    const oldPdf = new Uint8Array([0]);
    const newPdf = new Uint8Array([1, 2]);
    engine.compile.mockResolvedValue(frame([image(0, "ok")]));
    engine.exportPdf.mockReturnValueOnce(oldExport.promise)
      .mockResolvedValueOnce({ pdf: newPdf, tail: [], elapsedMs: 0, unsettled: false });
    session.request({ "main.tex": "old" });
    await vi.runAllTimersAsync();
    const exporting = session.exportPdf();
    await vi.advanceTimersByTimeAsync(0);
    session.edit("main.tex", "new");
    oldExport.resolve({ pdf: oldPdf, tail: [], elapsedMs: 0, unsettled: false });
    await expect(exporting).resolves.toMatchObject({ pdf: newPdf });
    expect(engine.compile).toHaveBeenLastCalledWith({ "main.tex": "new" }, [0, 1]);
    expect(engine.exportPdf).toHaveBeenCalledTimes(2);
    session.dispose();
  });
});

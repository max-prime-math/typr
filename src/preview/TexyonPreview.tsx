import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent, RefObject } from "react";
import type { SyncRect } from "@texyon/wasm";
import { texyonMetricsEnabled, type TexyonPage, type TexyonPreviewState, type TexyonSession } from "../compiler/texyonSession";
import { usePersistentScrollPosition } from "../utils/scrollPersistence";
import { useCursorAnchoredZoom, type PreviewZoomState } from "./PreviewPane";
import { createSourceRange, type PreviewSourceLink, type SourcePosition } from "./sourceLinks";

interface TexyonPreviewProps {
  state: TexyonPreviewState;
  session: RefObject<TexyonSession | null>;
  zoom: PreviewZoomState;
  paperView: boolean;
  scrollPersistenceKey?: string;
  forwardSearchSource: SourcePosition | null;
  onSourceJump: (link: PreviewSourceLink) => void;
}

export function TexyonPreview({
  state, session, zoom, paperView, scrollPersistenceKey, forwardSearchSource, onSourceJump
}: TexyonPreviewProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [highlight, setHighlight] = useState<SyncRect | null>(null);
  const handledSearch = useRef<SourcePosition | null>(null);
  const viewportWidth = Math.max(1, viewport.width - 24);
  const viewportHeight = Math.max(1, viewport.height - 24);
  const pageScale = (page: TexyonPage) => {
    const fitWidth = viewportWidth / page.width;
    const fitHeight = viewportHeight / page.height;
    if (zoom.mode === "fit-height") return fitHeight;
    if (zoom.mode === "fit-page") return Math.min(fitWidth, fitHeight);
    return zoom.mode === "percent" ? fitWidth * zoom.percent / 100 : fitWidth;
  };
  useCursorAnchoredZoom(viewportRef, pagesRef, state.pages[0] ? pageScale(state.pages[0]) : 1);
  usePersistentScrollPosition(viewportRef, scrollPersistenceKey);

  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const measure = () => setViewport({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const updateViewport = useCallback(() => {
    const element = viewportRef.current;
    if (!element?.clientHeight) return;
    const bounds = element.getBoundingClientRect();
    const pages = element.querySelectorAll<HTMLElement>("[data-texyon-page]");
    let first: number | undefined;
    let last: number | undefined;
    for (const page of pages) {
      const rect = page.getBoundingClientRect();
      if (rect.top >= bounds.bottom) break;
      if (rect.bottom > bounds.top) {
        const index = Number(page.dataset.texyonPage);
        first ??= index;
        last = index;
      }
    }
    if (first !== undefined && last !== undefined) session.current?.setViewport(first, last);
  }, [session]);

  useLayoutEffect(updateViewport, [state.pages, updateViewport, viewport, zoom]);
  useEffect(() => {
    const element = viewportRef.current;
    if (!texyonMetricsEnabled() || !state.revision || !element?.clientHeight) return;
    const bounds = element.getBoundingClientRect();
    const visible = Array.from(element.querySelectorAll<HTMLImageElement>("[data-texyon-page] img")).filter((image) => {
      const rect = image.getBoundingClientRect();
      return rect.top < bounds.bottom && rect.bottom > bounds.top;
    });
    if (!visible.length) return;
    // The engine's render timing ends in the worker. Measure the visible
    // image decode and the next browser paint separately.
    let cancelled = false;
    void Promise.all(visible.map((image) => image.decode())).then(() => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!cancelled) session.current?.recordPreviewPaint(state.revision);
        });
      });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [session, state.revision]);

  useEffect(() => {
    if (!forwardSearchSource || !state.revision || handledSearch.current === forwardSearchSource) return;
    const { path, line } = forwardSearchSource;
    if (!path) return;
    let cancelled = false;
    const current = session.current;
    void current?.forwardSearch(path, line, state.revision).then((match) => {
      if (!match || cancelled || session.current !== current) return;
      const { rect } = match;
      const page = viewportRef.current?.querySelector<HTMLElement>(`[data-texyon-page="${rect.pageIndex}"]`);
      if (!page) return;
      handledSearch.current = forwardSearchSource;
      const viewportElement = viewportRef.current!;
      const pageBounds = page.getBoundingClientRect();
      viewportElement.scrollTop += pageBounds.top - viewportElement.getBoundingClientRect().top +
        rect.vBp * pageBounds.height / state.pages[rect.pageIndex]!.height - viewportElement.clientHeight / 3;
      setHighlight(rect);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [forwardSearchSource, session, state]);

  useEffect(() => {
    if (!highlight) return;
    const timer = setTimeout(() => setHighlight(null), 1400);
    return () => clearTimeout(timer);
  }, [highlight]);

  const searchPage = useCallback((event: MouseEvent<HTMLElement>) => {
    const pageElement = (event.target as Element).closest<HTMLElement>("[data-texyon-page]");
    if (!pageElement) return;
    const index = Number(pageElement.dataset.texyonPage);
    const page = state.pages[index];
    if (!page?.image) return;
    const bounds = pageElement.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * page.width / bounds.width;
    const y = (event.clientY - bounds.top) * page.height / bounds.height;
    const current = session.current;
    void current?.backwardSearch(index, x, y, state.revision).then((source) => {
      if (source && session.current === current) onSourceJump({ source: createSourceRange(source) });
    }).catch(() => {});
  }, [onSourceJump, session, state.pages, state.revision]);

  return (
    <div className={`preview-layout preview-layout--edge-to-edge ${paperView ? "preview-layout--paper" : ""}`}>
      <div className={`preview-surface ${paperView ? "preview-surface--paper" : ""}`}>
        <div aria-label="Texyon live preview" className="preview-document texyon-preview"
          ref={viewportRef} onScroll={updateViewport} onDoubleClick={searchPage}>
          <div className="texyon-preview__pages" ref={pagesRef}>
            {state.pages.map((page, index) => (
              <TexyonPageView key={index} page={page} index={index} scale={pageScale(page)}
                highlight={highlight?.pageIndex === index ? highlight : null} />
            ))}
          </div>
          {state.error || !state.pages.length ? (
            <div className="texyon-preview__status" role={state.error ? "alert" : "status"}>
              {state.error ?? state.status}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

const TexyonPageView = memo(function TexyonPageView({
  page, index, scale, highlight
}: {
  page: TexyonPage;
  index: number;
  scale: number;
  highlight: SyncRect | null;
}) {
  // Render as an isolated image. SVG scripts and external resources are
  // disabled in image mode, including for user-provided project graphics.
  const [src, setSrc] = useState<string>();
  useLayoutEffect(() => {
    if (!page.image) {
      setSrc(undefined);
      return;
    }
    const url = URL.createObjectURL(new Blob([page.image.svg], { type: "image/svg+xml" }));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [page.image]);
  return (
    <div className="texyon-preview__page" data-texyon-page={index}
      style={{ width: page.width * scale, height: page.height * scale }}>
      {src ? <img alt={`Page ${index + 1}`} src={src} loading={index < 2 ? "eager" : "lazy"}
        draggable={false} /> : null}
      {highlight ? <span className="texyon-preview__highlight" style={{
        left: highlight.hBp * scale,
        top: (highlight.vBp - highlight.heightBp) * scale,
        width: Math.max(4, highlight.widthBp * scale),
        height: Math.max(4, (highlight.heightBp + highlight.depthBp) * scale)
      }} /> : null}
    </div>
  );
});

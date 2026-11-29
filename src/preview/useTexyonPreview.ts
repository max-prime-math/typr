import { useLayoutEffect, useRef, useState } from "react";
import type { TexyonProject } from "../compiler/texyonProject";
import { EMPTY_TEXYON_PREVIEW, TexyonSession, type TexyonPreviewState } from "../compiler/texyonSession";

export function useTexyonPreview(project: TexyonProject | null) {
  const session = useRef<TexyonSession | null>(null);
  const [frame, setFrame] = useState<{ key: string; state: TexyonPreviewState }>();
  const key = project?.key;
  const primary = project?.primary;
  useLayoutEffect(() => {
    if (!key || !primary) return;
    const current = new TexyonSession(primary, (state) => setFrame({ key, state }));
    session.current = current;
    setFrame({ key, state: EMPTY_TEXYON_PREVIEW });
    return () => {
      session.current = null;
      current.dispose();
    };
  }, [key, primary]);

  useLayoutEffect(() => {
    if (project) session.current?.request(project.files);
  }, [project]);

  return {
    session,
    state: key === frame?.key && frame ? frame.state : EMPTY_TEXYON_PREVIEW
  };
}

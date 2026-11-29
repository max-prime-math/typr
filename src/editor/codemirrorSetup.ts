import {
  acceptCompletion,
  autocompletion,
  clearSnippet,
  completionStatus,
  nextSnippetField,
  prevSnippetField,
  type CompletionSource
} from "@codemirror/autocomplete";
import {
  addCursorAbove,
  addCursorBelow,
  defaultKeymap,
  history,
  historyKeymap,
  indentLess
} from "@codemirror/commands";
import {
  bracketMatching,
  foldGutter,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
  syntaxTree
} from "@codemirror/language";
import {
  search as searchExtension,
  searchKeymap,
  selectNextOccurrence,
  selectSelectionMatches
} from "@codemirror/search";
import type { Extension, Range } from "@codemirror/state";
import {
  Compartment,
  EditorSelection,
  EditorState,
  StateEffect,
  StateField
} from "@codemirror/state";
import {
  crosshairCursor,
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLineGutter,
  keymap,
  rectangularSelection,
  scrollPastEnd,
  type Command,
  type ViewUpdate
} from "@codemirror/view";
import { getCM, vim, Vim } from "@replit/codemirror-vim";
import { markdown } from "@codemirror/lang-markdown";
import { latex, latexCompletionSource } from "codemirror-lang-latex";
import type { StyleSpec } from "style-mod";
import { highlightTree, tags } from "@lezer/highlight";
import type { KeybindingMap } from "../app/keybindings";
import { toCodeMirrorKeybinding } from "../app/keybindings";
import type { SourceLanguage } from "../compiler/sourceFileTypes";
import type { CompileDiagnostic } from "../compiler/types";
import { createEditorDiagnosticExtensions } from "./editorDiagnostics";
import {
  getMathDelimiterEdit,
  getSelectedMathDelimiterExit,
  getMathDelimiterTabEdit,
  type MathDelimiterEdit,
  type MathDelimiterKey
} from "./mathActions";
import { toggleTextFormatCommand } from "./textFormatting";
import { latexMathPreview } from "./latexMathPreview";
import { latexEnvironmentCompletionSource } from "./latexEnvironmentCompletion";
import { typstMathPreview } from "./typstMathPreview";
import { smoothCursor } from "./smoothCursor";
import { fullHeightVimCursor } from "./vimCursor";
import { wrappedLineIndent } from "./wrappedLineIndent";
import {
  EDITOR_INDENT,
  getLatexItemNewlineInsertion,
  getSmartNewlineInsertion
} from "./editorWhitespace";
import { typstLanguage } from "./typstLanguage";
import type { ThemeDefinition } from "../theme/themes";
import type { VimLatexPreferences } from "../app/appState";
import { createVimLatexExtension } from "./latexVim";

interface EditorSetupOptions {
  onChange: (update: ViewUpdate) => void;
  onSelectionChange: (update: ViewUpdate) => void;
  onSourceDoubleClick?: (position: { line: number; column: number }) => void;
  readOnly: boolean;
  vimMode: boolean;
  relativeLineNumbers: boolean;
  lineWrap: boolean;
  cursorSmooth: boolean;
  cursorSmear: number;
  constrainMobileScroll: boolean;
  latexMathPreviewEnabled: boolean;
  typstMathPreviewEnabled: boolean;
  editorFontSize: number;
  keybindings: KeybindingMap;
  theme: ThemeDefinition;
  diagnostics: CompileDiagnostic[];
  highlightErrors: boolean;
  language: SourceLanguage;
  snippetSource: CompletionSource;
  latexProjectCompletionSource: CompletionSource;
  texyonCompletionSource?: CompletionSource;
  vimLatex: VimLatexPreferences;
  onVimLatexOpenFile: (reference: string) => void;
  onVimLatexNavigateDiagnostic: (direction: -1 | 1) => void;
  onVimLatexContextHelp: (query: string) => void;
  onSearchRequested: () => void;
  onCompileRequested: () => void;
  onSaveRequested: () => void;
  onFormatRequested: () => void;
  onToggleLineWrap: () => void;
  onCloseRequested: () => void;
  onFocusChange: (focused: boolean) => void;
}

export const diagnosticsCompartment = new Compartment();
export const editorReadOnlyCompartment = new Compartment();
export const lineWrapCompartment = new Compartment();
export const editorAppearanceCompartment = new Compartment();
export const mathPreviewCompartment = new Compartment();
export const mobileScrollCompartment = new Compartment();
export const syntaxHighlightFallbackEffect = StateEffect.define<DecorationSet>();

const syntaxHighlightFallbackField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let nextValue = transaction.docChanged ? Decoration.none : value;
    for (const effect of transaction.effects) {
      if (effect.is(syntaxHighlightFallbackEffect)) {
        nextValue = effect.value;
      }
    }
    return nextValue;
  },
  provide: (field) => EditorView.decorations.from(field)
});

let latestVimCloseRequested: (() => void) | null = null;
let latestVimSaveRequested: (() => void) | null = null;
let vimCloseCommandsRegistered = false;
let vimIpadInsertEscapePolicyRegistered = false;

function isIPadLikePlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }

  return (
    /iPad/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function registerVimIpadInsertEscapePolicy(): void {
  if (vimIpadInsertEscapePolicyRegistered || !isIPadLikePlatform()) {
    return;
  }

  for (const key of ["<C-[>", "<C-c>", "<C-Esc>"]) {
    Vim.unmap(key, "insert");
  }

  vimIpadInsertEscapePolicyRegistered = true;
}

function registerVimFileCommands(
  onSaveRequested: () => void,
  onCloseRequested: () => void
): void {
  latestVimSaveRequested = onSaveRequested;
  latestVimCloseRequested = onCloseRequested;

  if (vimCloseCommandsRegistered) {
    return;
  }

  Vim.defineEx("quit", "q", () => {
    latestVimCloseRequested?.();
  });
  Vim.defineEx("write", "w", () => {
    latestVimSaveRequested?.();
  });
  Vim.defineEx("wq", "wq", () => {
    latestVimSaveRequested?.();
    latestVimCloseRequested?.();
  });
  vimCloseCommandsRegistered = true;
}

const editorHighlightStyle = HighlightStyle.define([
  {
    tag: tags.comment,
    color: "var(--text-muted)",
    fontStyle: "italic"
  },
  {
    tag: [tags.keyword, tags.definitionKeyword, tags.processingInstruction],
    color: "var(--accent)",
    fontWeight: "700"
  },
  {
    tag: tags.heading,
    color: "var(--accent-strong)",
    fontWeight: "700"
  },
  {
    tag: [tags.className, tags.atom, tags.variableName],
    color: "color-mix(in srgb, var(--accent) 84%, var(--editor-foreground))"
  },
  {
    tag: tags.string,
    color: "color-mix(in srgb, var(--accent) 68%, var(--editor-foreground))"
  },
  {
    tag: [tags.labelName, tags.quote, tags.number],
    color: "color-mix(in srgb, var(--accent-strong) 72%, var(--editor-foreground))"
  },
  {
    tag: [tags.meta, tags.monospace],
    color: "color-mix(in srgb, var(--text-muted) 64%, var(--editor-foreground))"
  },
  {
    tag: [tags.operator, tags.bracket, tags.punctuation],
    color: "color-mix(in srgb, var(--text-muted) 76%, var(--editor-foreground))"
  },
  {
    tag: tags.invalid,
    color: "var(--danger)",
    textDecoration: "underline wavy color-mix(in srgb, var(--danger) 60%, transparent)"
  },
  {
    tag: tags.strong,
    fontWeight: "700"
  },
  {
    tag: tags.emphasis,
    fontStyle: "italic"
  }
]);

function createEditorTheme(
  theme: ThemeDefinition,
  cursorSmooth: boolean,
  editorFontSize: number
): Extension {
  const dark = theme.mode === "dark";
  const smoothCursorStyles: Record<string, StyleSpec> = cursorSmooth
    ? {
        ".cm-content": {
          caretColor: "transparent"
        },
        "&.cm-smooth-cursor-active .cm-cursor, &.cm-smooth-cursor-active .cm-dropCursor, &.cm-smooth-cursor-active .cm-fat-cursor": {
          borderLeftColor: "transparent !important",
          borderRightColor: "transparent !important",
          borderTopColor: "transparent !important",
          borderBottomColor: "transparent !important",
          opacity: "0 !important"
        },
        "&.cm-smooth-cursor-active.cm-focused .cm-cursor, &.cm-smooth-cursor-active.cm-focused .cm-dropCursor, &.cm-smooth-cursor-active.cm-focused .cm-fat-cursor": {
          display: "none !important"
        },
        ".cm-fat-cursor-mark": {
          backgroundColor: "transparent !important"
        },
        ".cm-smooth-cursor": {
          position: "absolute",
          top: 0,
          left: 0,
          zIndex: 12,
          pointerEvents: "none",
          borderRadius: "0",
          border: "1px solid transparent",
          boxSizing: "border-box",
          opacity: 0,
          backgroundColor: "var(--accent)",
          contain: "layout style paint",
          backfaceVisibility: "hidden",
          willChange: "transform, width, height, opacity, clip-path",
          transition: "opacity 90ms ease, background-color 90ms ease, border-color 90ms ease"
        },
        ".cm-smooth-cursor--vim-normal": {
          backgroundColor: "color-mix(in srgb, var(--accent) 50%, transparent)"
        },
        ".cm-smooth-cursor--vim-command": {
          borderColor: "#ff9696",
          backgroundColor: "transparent"
        },
        ".cm-smooth-cursor-smear": {
          position: "absolute",
          top: 0,
          left: 0,
          zIndex: 11,
          pointerEvents: "none",
          borderRadius: "0",
          opacity: 0,
          background:
            "linear-gradient(90deg, color-mix(in srgb, var(--accent) 8%, transparent), color-mix(in srgb, var(--accent) 72%, transparent))",
          contain: "layout style paint",
          backfaceVisibility: "hidden",
          willChange: "transform, width, height, opacity, clip-path, background"
        },
        ".cm-smooth-cursor-smear--visible": {
          opacity: 0.28
        },
        ".cm-smooth-cursor--visible": {
          opacity: 1
        }
      }
    : {};

  return EditorView.theme(
    {
      "&": {
        height: "100%",
        color: "var(--editor-foreground)",
        backgroundColor: "var(--editor-background)",
        fontSize: `${editorFontSize}px`
      },
      ".cm-scroller": {
        overflow: "auto",
        fontFamily:
          '"Iosevka Term", "JetBrains Mono", "SFMono-Regular", monospace',
        fontFeatureSettings: '"liga" 0, "calt" 0, "clig" 0, "dlig" 0',
        fontVariantLigatures: "none",
        lineHeight: "1.6"
      },
      ".cm-content, .cm-line": {
        fontFeatureSettings: '"liga" 0, "calt" 0, "clig" 0, "dlig" 0',
        fontVariantLigatures: "none"
      },
      ".cm-content": {
        minHeight: "100%",
        padding: "1rem"
      },
      ".cm-gutters": {
        backgroundColor: "var(--editor-gutter)",
        color: "var(--editor-gutter-foreground)",
        border: "none"
      },
      ".cm-lineNumbers .cm-gutterElement": {
        minWidth: "1ch",
        padding: "0"
      },
      ".cm-activeLineGutter": {
        backgroundColor: "var(--editor-active-line)"
      },
      ".cm-selectionBackground": {
        backgroundColor:
          "color-mix(in srgb, var(--accent) 22%, var(--editor-background)) !important"
      },
      ".cm-fat-cursor": {
        backgroundColor: "rgb(255 150 150 / 50%) !important"
      },
      ".cm-line::selection, .cm-line > span::selection, .cm-content ::selection": {
        backgroundColor: "transparent !important"
      },
      ...smoothCursorStyles
    },
    { dark }
  );
}

export function createEditorState(
  value: string,
  options: EditorSetupOptions
): EditorState {
  return EditorState.create({
    doc: value,
    extensions: createEditorExtensions(options)
  });
}

export function createEditorAppearanceExtensions(
  theme: ThemeDefinition,
  cursorSmooth: boolean,
  editorFontSize: number,
  vimMode: boolean,
  cursorSmear: number
): Extension {
  return [
    createEditorTheme(theme, cursorSmooth, editorFontSize),
    ...(cursorSmooth ? [smoothCursor(vimMode, cursorSmear)] : [])
  ];
}

export function createMathPreviewExtensions(
  language: SourceLanguage,
  latexMathPreviewEnabled: boolean,
  typstMathPreviewEnabled: boolean
): Extension {
  return [
    ...(language === "latex" && latexMathPreviewEnabled ? [latexMathPreview()] : []),
    ...(language === "typst" && typstMathPreviewEnabled ? [typstMathPreview()] : [])
  ];
}

export function createMobileScrollExtensions(constrainMobileScroll: boolean): Extension {
  return constrainMobileScroll ? [createMobileScrollConstraint()] : [];
}

export function createSyntaxHighlightFallback(
  state: EditorState,
  from: number,
  to: number
): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  highlightTree(
    syntaxTree(state),
    editorHighlightStyle,
    (rangeFrom, rangeTo, classes) => {
      ranges.push(Decoration.mark({ class: classes }).range(rangeFrom, rangeTo));
    },
    from,
    to
  );
  return Decoration.set(ranges, true);
}

export function createEditorExtensions({
  onChange,
  onSelectionChange,
  readOnly,
  vimMode,
  relativeLineNumbers,
  lineWrap,
  cursorSmooth,
  cursorSmear,
  constrainMobileScroll,
  latexMathPreviewEnabled,
  typstMathPreviewEnabled,
  editorFontSize,
  keybindings,
  theme,
  diagnostics,
  highlightErrors,
  language,
  snippetSource,
  latexProjectCompletionSource,
  texyonCompletionSource,
  vimLatex,
  onVimLatexOpenFile,
  onVimLatexNavigateDiagnostic,
  onVimLatexContextHelp,
  onSearchRequested,
  onCompileRequested,
  onSaveRequested,
  onFormatRequested,
  onToggleLineWrap,
  onCloseRequested,
  onFocusChange,
  onSourceDoubleClick
}: EditorSetupOptions): Extension[] {
  if (vimMode) {
    registerVimIpadInsertEscapePolicy();
    registerVimFileCommands(onSaveRequested, onCloseRequested);
  }

  const keymaps = [
    { key: toCodeMirrorKeybinding(keybindings.openSearch), run: () => {
      onSearchRequested();
      return true;
    }, scope: "editor" },
    { key: toCodeMirrorKeybinding(keybindings.compile), run: () => {
      onCompileRequested();
      return true;
    }, scope: "editor" },
    { key: toCodeMirrorKeybinding(keybindings.formatDocument), run: () => {
      onFormatRequested();
      return true;
    }, scope: "editor" },
    { key: toCodeMirrorKeybinding(keybindings.toggleLineWrap), run: () => {
      onToggleLineWrap();
      return true;
    }, scope: "editor" },
    { key: "Mod-b", run: toggleTextFormatCommand(language, "bold"), preventDefault: true },
    { key: "Mod-i", run: toggleTextFormatCommand(language, "italic"), preventDefault: true },
    { key: "Mod-u", run: toggleTextFormatCommand(language, "underline"), preventDefault: true },
    { key: toCodeMirrorKeybinding(keybindings.multiCursorAbove), run: addCursorAbove },
    { key: toCodeMirrorKeybinding(keybindings.multiCursorBelow), run: addCursorBelow },
    { key: toCodeMirrorKeybinding(keybindings.multiCursorNextMatch), run: selectNextOccurrence, preventDefault: true },
    { key: toCodeMirrorKeybinding(keybindings.multiCursorAllMatches), run: selectSelectionMatches },
    { key: toCodeMirrorKeybinding(keybindings.multiCursorLineEnds), run: addCursorToSelectedLineEnds },
    ...defaultKeymap.filter(
      (binding) => binding.run !== addCursorAbove && binding.run !== addCursorBelow
    ),
    ...historyKeymap,
    ...searchKeymap.filter(
      (binding) =>
        binding.key !== "Mod-f" &&
        binding.run !== selectNextOccurrence &&
        binding.run !== selectSelectionMatches
    )
  ];
  const tabCommand: Command = (view) => {
    if (applyMathDelimiterTab(view, language, vimMode)) {
      return true;
    }

    if (nextSnippetField(view)) {
      return true;
    }

    if (completionStatus(view.state) !== null) {
      return acceptCompletion(view);
    }

    if (view.state.readOnly) {
      return false;
    }

    view.dispatch({
      ...view.state.replaceSelection(EDITOR_INDENT),
      scrollIntoView: true,
      userEvent: "input"
    });
    return true;
  };
  let pendingSlashSelection: PendingSlashSelection | null = null;
  const selectedBackslashCommand: Command = (view) => {
    if (
      (language !== "latex" && language !== "markdown") ||
      !shouldHandleMathDelimiterShortcut(view, vimMode) ||
      view.state.selection.ranges.every((selection) => selection.from === selection.to)
    ) {
      pendingSlashSelection = null;
      return false;
    }

    const selectedTexts = view.state.selection.ranges.map((selection) =>
      view.state.sliceDoc(selection.from, selection.to)
    );
    const transaction = view.state.changeByRange((selection) => ({
      changes: {
        from: selection.from,
        to: selection.to,
        insert: "\\"
      },
      range: EditorSelection.cursor(selection.from + 1)
    }));
    view.dispatch({
      ...transaction,
      scrollIntoView: true,
      userEvent: "input.type"
    });
    pendingSlashSelection = {
      source: view.state.doc.toString(),
      cursors: view.state.selection.ranges.map((selection) => selection.head),
      selectedTexts
    };
    return true;
  };
  const mathDelimiterCommand = (key: MathDelimiterKey): Command => (view) => {
    if (!shouldHandleMathDelimiterShortcut(view, vimMode)) {
      return false;
    }

    if ((key === "[" || key === "(") && applyPendingSlashSelection(view, key, pendingSlashSelection)) {
      pendingSlashSelection = null;
      return true;
    }
    pendingSlashSelection = null;
    return applyMathDelimiterKey(view, key, language);
  };
  const smartNewlineCommand = createSmartNewlineCommand(language);
  const latexItemNewlineCommand = createLatexItemNewlineCommand(language);

  return [
    editorReadOnlyCompartment.of(EditorState.readOnly.of(readOnly)),
    EditorState.allowMultipleSelections.of(true),
    EditorState.tabSize.of(2),
    indentUnit.of(EDITOR_INDENT),
    EditorView.clickAddsSelectionRange.of((event) => event.altKey),
    EditorView.domEventHandlers({
      dblclick: (event, view) => {
        const position = view.posAtCoords({ x: event.clientX, y: event.clientY });

        if (position === null) {
          return false;
        }

        const line = view.state.doc.lineAt(position);
        onSourceDoubleClick?.({
          line: line.number,
          column: position - line.from
        });
        return false;
      }
    }),
    rectangularSelection({
      eventFilter: isRectangularSelectionGesture
    }),
    crosshairCursor({ key: "Alt" }),
    diagnosticsCompartment.of(
      createEditorDiagnosticExtensions(diagnostics, highlightErrors, relativeLineNumbers)
    ),
    highlightActiveLineGutter(),
    drawSelection(),
    history(),
    indentOnInput(),
    bracketMatching(),
    searchExtension(),
    autocompletion({
      override:
        language === "latex" &&
        vimMode &&
        vimLatex.enabled &&
        (vimLatex.completion || vimLatex.packageIntelligence)
          ? [
              latexProjectCompletionSource,
              ...(texyonCompletionSource ? [texyonCompletionSource] : []),
              ...(vimLatex.completion
                ? [createLatexLanguageCompletionSource(vimLatex.packageIntelligence)]
                : []),
              latexEnvironmentCompletionSource,
              snippetSource
            ]
          : language === "latex"
            ? [...(texyonCompletionSource ? [texyonCompletionSource] : []), latexEnvironmentCompletionSource, snippetSource]
            : [snippetSource]
    }),
    syntaxHighlightFallbackField,
    syntaxHighlighting(editorHighlightStyle, { fallback: true }),
    createLanguageExtension(
      language,
      vimMode && vimLatex.enabled && vimLatex.packageIntelligence
    ),
    ...(language === "latex" && vimMode && vimLatex.enabled && vimLatex.folding
      ? [foldGutter()]
      : []),
    mathPreviewCompartment.of(
      createMathPreviewExtensions(
        language,
        latexMathPreviewEnabled,
        typstMathPreviewEnabled
      )
    ),
    keymap.of([
      {
        any: (_view, event) => {
          if (
            pendingSlashSelection &&
            !(
              (event.key === "[" || event.key === "(") &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey
            )
          ) {
            pendingSlashSelection = null;
          }
          return false;
        }
      },
      { key: "\\", run: selectedBackslashCommand },
      { key: "$", run: mathDelimiterCommand("$") },
      { key: "[", run: mathDelimiterCommand("[") },
      { key: "]", run: mathDelimiterCommand("]") },
      { key: "(", run: mathDelimiterCommand("(") },
      { key: ")", run: mathDelimiterCommand(")") },
      { key: "Shift-Enter", run: latexItemNewlineCommand },
      { key: "Enter", run: smartNewlineCommand },
      { key: "Tab", run: tabCommand },
      { key: "Shift-Tab", run: (view) => prevSnippetField(view) || indentLess(view) },
      { key: "Escape", run: clearSnippet },
      ...keymaps
    ]),
    lineWrapCompartment.of(
      lineWrap ? [EditorView.lineWrapping, wrappedLineIndent()] : []
    ),
    scrollPastEnd(),
    mobileScrollCompartment.of(createMobileScrollExtensions(constrainMobileScroll)),
    editorAppearanceCompartment.of(
      createEditorAppearanceExtensions(
        theme,
        cursorSmooth,
        editorFontSize,
        vimMode,
        cursorSmear
      )
    ),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        onChange(update);
      }

      if (update.selectionSet) {
        onSelectionChange(update);
      }

      if (update.focusChanged) {
        onFocusChange(update.view.hasFocus);
      }
    }),
    ...(vimMode
      ? [
          ...(language === "latex" && vimLatex.enabled
            ? [
                createVimLatexExtension(vimLatex, {
                  onContextHelp: onVimLatexContextHelp,
                  onNavigateDiagnostic: onVimLatexNavigateDiagnostic,
                  onOpenFile: onVimLatexOpenFile
                })
              ]
            : []),
          fullHeightVimCursor(),
          vim()
        ]
      : [])
  ];
}

function createLatexLanguageCompletionSource(
  includePackageCompletions: boolean
): CompletionSource {
  const source = latexCompletionSource(false);

  if (includePackageCompletions) {
    return source;
  }

  return (context) => {
    const before = context.state.sliceDoc(0, context.pos);
    return /\\(?:usepackage|RequirePackage)(?:\s*\[[^\]]*])?\s*\{[^{}]*$/.test(before)
      ? null
      : source(context);
  };
}

export function applyMathDelimiterKey(
  view: EditorView,
  key: MathDelimiterKey,
  language: SourceLanguage
): boolean {
  const source = view.state.doc.toString();
  const edits = view.state.selection.ranges.map((selection) =>
    getMathDelimiterEdit(source, selection, key, language)
  );
  if (edits.every((edit) => edit === null)) {
    return false;
  }

  let rangeIndex = 0;
  const transaction = view.state.changeByRange((selection) => {
    const edit = edits[rangeIndex++];
    if (edit) {
      return mathDelimiterEditToRange(edit);
    }

    return {
      changes: {
        from: selection.from,
        to: selection.to,
        insert: key
      },
      range: EditorSelection.cursor(selection.from + 1)
    };
  });

  view.dispatch({
    ...transaction,
    scrollIntoView: true,
    userEvent: "input.type"
  });
  return true;
}

function applyMathDelimiterTab(
  view: EditorView,
  language: SourceLanguage,
  vimMode: boolean
): boolean {
  if (!shouldHandleMathDelimiterShortcut(view, vimMode)) {
    return false;
  }

  const source = view.state.doc.toString();
  let handled = false;
  const transaction = view.state.changeByRange((selection) => {
    if (selection.from !== selection.to) {
      const exit = getSelectedMathDelimiterExit(source, selection, language);
      if (exit !== null) {
        handled = true;
        return { range: EditorSelection.cursor(exit) };
      }
      return { range: selection };
    }

    const edit = getMathDelimiterTabEdit(source, selection.from, language);
    handled ||= edit !== null;
    return edit ? mathDelimiterEditToRange(edit) : { range: selection };
  });

  if (!handled) {
    return false;
  }

  view.dispatch({
    ...transaction,
    scrollIntoView: true,
    userEvent: "select"
  });
  return true;
}

function mathDelimiterEditToRange(edit: MathDelimiterEdit) {
  return {
    changes: {
      from: edit.from,
      to: edit.to,
      insert: edit.insert
    },
    range: edit.selection
      ? EditorSelection.range(edit.selection.anchor, edit.selection.head)
      : EditorSelection.cursor(edit.cursor)
  };
}

interface PendingSlashSelection {
  source: string;
  cursors: number[];
  selectedTexts: string[];
}

function applyPendingSlashSelection(
  view: EditorView,
  key: "[" | "(",
  pending: PendingSlashSelection | null
): boolean {
  if (
    !pending ||
    pending.source !== view.state.doc.toString() ||
    pending.cursors.length !== view.state.selection.ranges.length ||
    pending.cursors.some((cursor, index) => cursor !== view.state.selection.ranges[index]?.head)
  ) {
    return false;
  }

  const opener = `\\${key}`;
  const closer = key === "[" ? "\\]" : "\\)";
  let rangeIndex = 0;
  const transaction = view.state.changeByRange((selection) => {
    const selectedText = pending.selectedTexts[rangeIndex++] ?? "";
    const start = selection.from - 1;
    return {
      changes: {
        from: start,
        to: selection.to,
        insert: `${opener}${selectedText}${closer}`
      },
      range: EditorSelection.range(start + opener.length, start + opener.length + selectedText.length)
    };
  });

  view.dispatch({
    ...transaction,
    scrollIntoView: true,
    userEvent: "input.type"
  });
  return true;
}

function createSmartNewlineCommand(language: SourceLanguage): Command {
  return (view) => {
    if (view.state.selection.ranges.length !== 1) {
      return false;
    }

    const selection = view.state.selection.main;
    const source = view.state.doc.toString();
    const insertion = getSmartNewlineInsertion(source, selection.from, language);

    if (insertion === null) {
      return false;
    }

    view.dispatch({
      changes: {
        from: selection.from,
        to: selection.to,
        insert: insertion
      },
      selection: EditorSelection.cursor(selection.from + insertion.length),
      scrollIntoView: true,
      userEvent: "input"
    });

    return true;
  };
}

function createLatexItemNewlineCommand(language: SourceLanguage): Command {
  return (view) => {
    if (language !== "latex" || view.state.selection.ranges.length !== 1) {
      return false;
    }

    const selection = view.state.selection.main;
    const insertion = getLatexItemNewlineInsertion(
      view.state.doc.toString(),
      selection.from
    );
    if (insertion === null) {
      return false;
    }

    view.dispatch({
      changes: {
        from: selection.from,
        to: selection.to,
        insert: insertion
      },
      selection: EditorSelection.cursor(selection.from + insertion.length),
      scrollIntoView: true,
      userEvent: "input"
    });
    return true;
  };
}

function createMobileScrollConstraint(): Extension {
  return EditorView.scrollHandler.of((view, range, options) => {
    if (options.y !== "nearest") {
      return false;
    }

    const cursorRect = view.coordsAtPos(range.head);
    if (!cursorRect) {
      return true;
    }

    const scrollRect = view.scrollDOM.getBoundingClientRect();
    const bottomLimit = scrollRect.bottom - 12;

    if (cursorRect.bottom > bottomLimit) {
      view.scrollDOM.scrollTop += Math.ceil(cursorRect.bottom - bottomLimit);
    }

    return true;
  });
}

function createLanguageExtension(
  language: SourceLanguage,
  enableLatexTooltips = false
): Extension {
  if (language === "latex") {
    return latex({
      autoCloseTags: false,
      enableAutocomplete: false,
      enableLinting: false,
      enableTooltips: enableLatexTooltips,
      autoCloseBrackets: false
    });
  }

  if (language === "typst") {
    return typstLanguage();
  }

  if (language === "markdown") {
    return markdown();
  }

  return [];
}

function shouldHandleMathDelimiterShortcut(view: EditorView, vimMode: boolean): boolean {
  if (!vimMode) {
    return true;
  }

  return getCM(view)?.state.vim?.insertMode === true;
}

function isRectangularSelectionGesture(event: MouseEvent): boolean {
  return event.button === 0 && event.altKey && event.shiftKey;
}

const addCursorToSelectedLineEnds: Command = (view) => {
  const lineEnds = new Map<number, number>();

  for (const selection of view.state.selection.ranges) {
    const fromLine = view.state.doc.lineAt(selection.from);
    const toLine = view.state.doc.lineAt(selection.to);

    for (let lineNumber = fromLine.number; lineNumber <= toLine.number; lineNumber += 1) {
      const line = view.state.doc.line(lineNumber);
      lineEnds.set(lineNumber, line.to);
    }
  }

  if (lineEnds.size <= 1 && view.state.selection.ranges.length === 1) {
    return false;
  }

  const ranges = [...lineEnds.values()].map((position) => EditorSelection.cursor(position));
  view.dispatch({
    selection: EditorSelection.create(ranges, ranges.length - 1),
    scrollIntoView: true,
    userEvent: "select.multiple"
  });

  return true;
};

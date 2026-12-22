import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, type TextStyle } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { taskOutputRpc } from "../../shared/file-rpc";
import { HoverPreviewBody, HoverPreviewHeader } from "../ui/hover-preview";
import { PathText } from "../ui/path-text";
import { PreviewLines } from "../ui/preview-lines";
import { SelectableText } from "../ui/prose-text";
import { ToolbarCopyButton } from "../ui/toolbar-button";
import { selectionCodeText } from "./selection-actions";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * Web places every line's number and stripe by measuring it, which holds the
 * page for seconds on a long log. Past this many lines the text is drawn plain.
 */
const MAX_PLACED_LINES = 500;

interface Loaded { text: string; next: number | null; size: number; error?: "missing" | "unavailable" }

const ERRORS = {
  missing: "This output file no longer exists.",
  unavailable: "This output file can't be read on this host.",
};

function sizeLabel(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

type TaskOutput = ReturnType<typeof useTaskOutput>;

/** A task's output file, read when `ready` first asks for it and then on demand to its end. */
function useTaskOutput(path: string) {
  const read = useRpc(taskOutputRpc);
  const readRef = useRef(read);
  readRef.current = read;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const first = useRef<Promise<void> | null>(null);
  const load = useCallback(async (from: Loaded | null) => {
    setLoading(true);
    const result: Loaded = await readRef.current({ path, offset: from?.next ?? 0 })
      .catch(() => ({ text: "", next: null, size: 0, error: "unavailable" as const }));
    // A failed first read is tried again the next time the file is opened.
    if (!from && result.error) first.current = null;
    // A later part that fails keeps what was read, and can be asked for again.
    setLoaded(from ? result.error ? { ...from, error: result.error } : { ...result, text: from.text + result.text } : result);
    setLoading(false);
  }, [path]);
  const ready = useCallback(() => (first.current ??= load(null)), [load]);
  return { loaded, loading, ready, more: loaded && loaded.next !== null ? () => void load(loaded) : undefined };
}

function TaskOutputText({ output, tokens }: { output: TaskOutput; tokens: ExtendedThemeTokens }) {
  const { loaded, loading, more } = output;
  const text = loaded?.text ?? "";
  const lines = useMemo(() => text.replace(/\n+$/, "").split("\n"), [text]);
  const code = useMemo<TextStyle>(() => ({
    fontFamily: tokens.fontMono, fontSize: tokens.typography.mono.size,
    lineHeight: tokens.typography.mono.lineHeight, color: tokens.row.outputText,
  }), [tokens]);
  const quiet: TextStyle = { fontFamily: tokens.fontUi, fontSize: tokens.typography.block.meta.size, color: tokens.foregroundMuted };
  return (
    <>
      {!text ? null : Platform.OS === "web" && lines.length > MAX_PLACED_LINES
        ? <SelectableText {...selectionCodeText} style={code}>{text}</SelectableText>
        : <PreviewLines text={text} lines={lines} style={code} tokens={tokens} />}
      {loaded?.error ? <Text style={quiet}>{ERRORS[loaded.error]}</Text>
        : !text ? <Text style={quiet}>{loading || !loaded ? "Loading…" : "This output file is empty."}</Text> : null}
      {more ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Load more output" disabled={loading} onPress={more}>
          <Text style={[quiet, { color: tokens.accent }]}>
            {loading ? "Loading…" : `Load more (${sizeLabel(loaded!.next!)} of ${sizeLabel(loaded!.size)})`}
          </Text>
        </Pressable>
      ) : null}
    </>
  );
}

function TaskOutputPanel({ path, output, tokens }: { path: string; output: TaskOutput; tokens: ExtendedThemeTokens }) {
  const { ready } = output;
  useEffect(() => void ready(), [ready]);
  return (
    <>
      <HoverPreviewHeader tokens={tokens} icon="FileText" iconLabel={path.slice(path.lastIndexOf("/") + 1)}>
        {/* One child: the header puts any after the first on a row of their own. */}
        <>
          {output.loaded?.text ? <ToolbarCopyButton text={output.loaded.text} tokens={tokens} label="Copy output" /> : null}
          <ToolbarCopyButton text={path} icon="Link" tokens={tokens} label="Copy path" />
        </>
      </HoverPreviewHeader>
      <HoverPreviewBody>
        <TaskOutputText output={output} tokens={tokens} />
      </HoverPreviewBody>
    </>
  );
}

/**
 * A task's output file. Resting on the path previews the file and a press
 * opens it as a window; inside another preview a press unfolds it in place.
 */
export function TaskOutputPath({ path, tokens, compact }: { path: string; tokens: ExtendedThemeTokens; compact?: boolean }) {
  const output = useTaskOutput(path);
  const [unfolded, setUnfolded] = useState(false);
  const onPreview = (open?: () => void) => {
    const read = output.ready();
    if (open) void read.then(open);
    else setUnfolded((value) => !value);
  };
  return (
    <>
      <PathText path={path} tokens={tokens} compact={compact} onPreview={onPreview}
        previewContent={<TaskOutputPanel path={path} output={output} tokens={tokens} />} />
      {unfolded ? <TaskOutputText output={output} tokens={tokens} /> : null}
    </>
  );
}

import { memo, useEffect, useMemo, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ImageOff, RefreshCw, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  extractImageReferences,
  extractMarkdownImageReferences,
  normalizeImageReference,
} from "./chat-utils";

/**
 * Sanitize LLM output for ReactMarkdown.
 * Many models (especially DeepSeek) emit raw HTML tags like
 * <span style="color:red">value</span> which react-markdown escapes
 * into visible angle-bracket text.  Strip the tags but keep their
 * text content so the data is still shown.
 */
export function sanitizeForMarkdown(raw: string): string {
  let s = raw;
  // Fix double-blank-line-separated table rows (common streaming artifact)
  s = s.replace(/\|\n\n\|/g, "|\n|");
  // Remove HTML tags but keep their text content
  s = s.replace(/<\/?[a-z][a-z0-9]*\b[^>]*>/gi, "");
  // Collapse leftover runs of 3+ newlines to 2
  s = s.replace(/\n{3,}/g, "\n\n");
  return s;
}

/** Only http(s) links leave the app, and only to the user's browser. */
export function isWebLink(href: string | undefined): href is string {
  return typeof href === "string" && /^https?:\/\//i.test(href.trim());
}

function openInBrowser(e: MouseEvent, href: string) {
  e.preventDefault();
  openUrl(href).catch((err) => console.error("openUrl failed", err));
}

function WorkspaceImage({
  path,
  snapshot,
  alt,
  caption = true,
  reportMissing = false,
}: {
  path: string;
  /** Id of the copy saved when the answer finished; shown instead of today's file. */
  snapshot?: string;
  alt?: string;
  caption?: boolean;
  /** Show a note when the file can't be loaded (explicit markdown images). */
  reportMissing?: boolean;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    setFailed(false);
    const load = snapshot
      ? invoke<string>("load_image_snapshot", { id: snapshot })
          .catch(() => invoke<string>("load_workspace_image", { path }))
      : invoke<string>("load_workspace_image", { path });
    load
      .then((dataUrl) => {
        if (!cancelled) setSrc(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [path, snapshot, attempt]);

  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expanded]);

  if (failed) {
    if (!reportMissing) return null;
    return (
      <span className="not-prose my-2 inline-flex items-center gap-2 rounded-md border border-border bg-muted/60 px-2 py-1 text-xs text-muted-foreground">
        <ImageOff className="h-3.5 w-3.5" />
        <span className="break-all font-mono">Image not found: {path}</span>
        <button
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
          className="inline-flex items-center gap-1 rounded px-1 hover:bg-secondary"
          title="Try loading the image again"
        >
          <RefreshCw className="h-3 w-3" /> Retry
        </button>
      </span>
    );
  }
  if (!src) return null;

  const previewButton = (
    <button
      type="button"
      onClick={() => setExpanded(true)}
      className={`${caption ? "" : "my-3 "}not-prose block max-w-full cursor-zoom-in rounded-lg border border-border bg-white p-1 shadow-sm transition-opacity hover:opacity-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/50`}
      title="Click to enlarge"
    >
      <img
        src={src}
        alt={alt ?? path}
        className="block max-h-[420px] max-w-full rounded object-contain"
      />
    </button>
  );

  return (
    <>
      {caption ? (
        <figure className="not-prose m-0 w-fit max-w-full">
          {previewButton}
          <figcaption className="mt-1 font-mono text-[11px] text-muted-foreground break-all">
            {path}
          </figcaption>
        </figure>
      ) : (
        previewButton
      )}
      {expanded && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-6 backdrop-blur-sm"
          onClick={() => setExpanded(false)}
          role="dialog"
          aria-modal="true"
          aria-label={`Image preview: ${alt ?? path}`}
        >
          <img
            src={src}
            alt={alt ?? path}
            className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
          />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded(false);
            }}
            className="absolute right-4 top-4 rounded-md bg-black/60 p-2 text-white transition-colors hover:bg-black/80"
            aria-label="Close image preview"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      )}
    </>
  );
}

/**
 * One bot message: markdown plus any workspace images it names.
 * Memoized on its content, so a streamed line in the newest message does not
 * re-render (and re-scan) every older message. Image lookups wait until the
 * message has finished streaming.
 */
export const BotMessageBody = memo(function BotMessageBody({
  content,
  images,
  streaming,
}: {
  content: string;
  /** Saved image copies by path (see Message.images). */
  images?: Record<string, string>;
  streaming: boolean;
}) {
  const sanitized = useMemo(() => sanitizeForMarkdown(content), [content]);
  const workspaceImages = useMemo(() => {
    if (streaming) return [];
    const markdownImages = extractMarkdownImageReferences(content);
    return extractImageReferences(content).filter((path) => !markdownImages.includes(path));
  }, [content, streaming]);

  return (
    <>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          table: ({ node, ...props }) => (
            <div className="my-6 w-full overflow-hidden rounded-xl border border-border shadow-sm bg-card">
              <table className="w-full !m-0 border-0" {...props} />
            </div>
          ),
          thead: ({ node, ...props }) => <thead className="bg-muted" {...props} />,
          th: ({ node, ...props }) => (
            <th className="text-left py-3 px-4 text-xs font-semibold uppercase tracking-wider text-foreground/70 border-b border-border" {...props} />
          ),
          td: ({ node, ...props }) => (
            <td className="py-3 px-4 text-sm text-foreground border-b border-border/40 align-middle" {...props} />
          ),
          // Links in model output must never load in the app window: web
          // links open in the browser, anything else is shown as text.
          a: ({ href, children }) => {
            if (isWebLink(href)) {
              return (
                <a href={href} title={href} onClick={(e) => openInBrowser(e, href)} rel="noreferrer">
                  {children}
                </a>
              );
            }
            return <span className="underline decoration-dotted" title={href}>{children}</span>;
          },
          img: ({ src, alt }) => {
            if (typeof src !== "string" || !src) return null;
            const normalized = normalizeImageReference(src);
            // Remote images stay blocked (CSP): an image URL can carry data
            // out in its query string. Show the address as a link instead.
            if (/^[a-z][a-z0-9+.-]*:/i.test(normalized)) {
              const label = typeof alt === "string" && alt ? alt : normalized;
              return isWebLink(normalized) ? (
                <a href={normalized} title={normalized} onClick={(e) => openInBrowser(e, normalized)} rel="noreferrer">
                  {label}
                </a>
              ) : null;
            }
            if (streaming) return null;
            return (
              <WorkspaceImage
                path={normalized}
                snapshot={images?.[normalized]}
                alt={typeof alt === "string" ? alt : undefined}
                caption={false}
                reportMissing
              />
            );
          },
          code: ({ node, children, className, ...props }) => {
            // Block code (inside <pre>)
            if (className) {
              return <code className={className} {...props}>{children}</code>;
            }
            // Inline code — render without prose backtick pseudo-elements
            return (
              <code className="not-prose bg-muted/80 text-foreground px-1.5 py-0.5 rounded text-[0.85em] font-mono" {...props}>
                {children}
              </code>
            );
          },
        }}
      >
        {sanitized}
      </ReactMarkdown>
      {workspaceImages.length > 0 && (
        <div className="not-prose mt-4 flex flex-col gap-3">
          {workspaceImages.map((path) => (
            <WorkspaceImage key={path} path={path} snapshot={images?.[path]} />
          ))}
        </div>
      )}
    </>
  );
});

import { useEffect, useRef, useState } from "react";
import { loadStoredConversations, type Conversation } from "./chat-utils";
import { pruneImageSnapshots } from "./imageSnapshots";

/** Wait this long after the last change before saving conversations. */
const SAVE_DEBOUNCE_MS = 750;

/**
 * The saved conversations and which one is open. Stored history is parsed
 * once at startup; changes are saved a moment after the last one, and when
 * the window closes.
 */
export function useConversations() {
  const [initialConversations] = useState<Conversation[]>(loadStoredConversations);
  const [conversations, setConversations] = useState<Conversation[]>(initialConversations);
  const [currentConversationId, setCurrentConversationId] = useState<string | null>(
    () => initialConversations[0]?.id ?? null,
  );
  const [storageError, setStorageError] = useState<string | null>(null);
  const pendingSaveRef = useRef<Conversation[] | null>(null);

  // Save conversations a moment after the last change, not on every streamed
  // line. A full store must not take the window down with it.
  const flushConversations = () => {
    const pending = pendingSaveRef.current;
    if (!pending) return;
    pendingSaveRef.current = null;
    try {
      localStorage.setItem("omp-conversations", JSON.stringify(pending));
      setStorageError(null);
    } catch (e) {
      console.error("Saving conversations failed", e);
      setStorageError("Chat history could not be saved: browser storage is full. Delete some old conversations to free space.");
    }
  };

  useEffect(() => {
    pendingSaveRef.current = conversations;
    const timer = setTimeout(flushConversations, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [conversations]);

  // Once per launch, before any new answer can add a copy.
  useEffect(() => {
    pruneImageSnapshots(initialConversations);
  }, []);

  useEffect(() => {
    window.addEventListener("beforeunload", flushConversations);
    return () => {
      window.removeEventListener("beforeunload", flushConversations);
      flushConversations();
    };
  }, []);

  return { conversations, setConversations, currentConversationId, setCurrentConversationId, storageError };
}

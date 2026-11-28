"use client";

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

type ReadingAnchor = {
  id: string;
  offset: number;
  height: number;
  top: number;
};

function readingAnchor(element: HTMLDivElement): ReadingAnchor {
  const top = element.getBoundingClientRect().top;
  const message = Array.from(
    element.querySelectorAll<HTMLElement>("[data-message-id]"),
  ).find((item) => item.getBoundingClientRect().bottom > top + 1);
  return {
    id: message?.dataset.messageId ?? "",
    offset: message ? message.getBoundingClientRect().top - top : 0,
    height: element.scrollHeight,
    top: element.scrollTop,
  };
}

function restoreAnchor(element: HTMLDivElement, anchor: ReadingAnchor) {
  const message = Array.from(
    element.querySelectorAll<HTMLElement>("[data-message-id]"),
  ).find((item) => item.dataset.messageId === anchor.id);
  if (message) {
    element.scrollTop +=
      message.getBoundingClientRect().top -
      element.getBoundingClientRect().top -
      anchor.offset;
  } else {
    element.scrollTop = anchor.top + element.scrollHeight - anchor.height;
  }
}

/** Presentation only: never reads or changes conversation authority. */
export function useChatTranscript(
  conversationKey: string,
  revision: string | number,
) {
  const transcript = useRef<HTMLDivElement>(null);
  const attachTranscript = useCallback((element: HTMLDivElement | null) => {
    transcript.current = element;
  }, []);
  const currentKey = useRef<string | null>(null);
  const following = useRef(true);
  const pendingPrepend = useRef<ReadingAnchor | null>(null);
  const anchor = useRef<ReadingAnchor | null>(null);
  const [showLatest, setShowLatest] = useState(false);

  const onScroll = useCallback(() => {
    const element = transcript.current;
    if (!element) return;
    following.current =
      element.scrollHeight - element.scrollTop - element.clientHeight <= 96;
    anchor.current = readingAnchor(element);
    setShowLatest(!following.current);
  }, []);

  const scrollToLatest = useCallback(() => {
    following.current = true;
    if (transcript.current)
      transcript.current.scrollTop = transcript.current.scrollHeight;
    setShowLatest(false);
  }, []);

  const prepareOlderPage = useCallback(() => {
    if (transcript.current)
      pendingPrepend.current = readingAnchor(transcript.current);
  }, []);
  const cancelOlderPage = useCallback(() => {
    pendingPrepend.current = null;
  }, []);
  const followOwnSend = useCallback(() => {
    following.current = true;
  }, []);

  useLayoutEffect(() => {
    const element = transcript.current;
    if (!element) return;
    if (currentKey.current !== conversationKey) {
      currentKey.current = conversationKey;
      pendingPrepend.current = null;
      anchor.current = null;
      following.current = true;
      element.scrollTop = element.scrollHeight;
    } else if (pendingPrepend.current) {
      restoreAnchor(element, pendingPrepend.current);
      pendingPrepend.current = null;
    } else if (following.current) {
      element.scrollTop = element.scrollHeight;
    } else if (anchor.current) {
      restoreAnchor(element, anchor.current);
    }
    const frame = requestAnimationFrame(onScroll);
    return () => cancelAnimationFrame(frame);
  }, [conversationKey, revision, onScroll]);

  useLayoutEffect(() => {
    const element = transcript.current;
    if (!element) return;
    let frame: number | undefined;
    const observer = new ResizeObserver(() => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (pendingPrepend.current) return;
        if (following.current) element.scrollTop = element.scrollHeight;
        else if (anchor.current) restoreAnchor(element, anchor.current);
        onScroll();
      });
    });
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [conversationKey, onScroll]);

  return {
    attachTranscript,
    onScroll,
    showLatest,
    scrollToLatest,
    prepareOlderPage,
    cancelOlderPage,
    followOwnSend,
  };
}

export function useAutoGrowChatInput(
  input: RefObject<HTMLTextAreaElement | null>,
  value: string,
) {
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    growChatInput(element);
    let width = element.clientWidth;
    let frame: number | undefined;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = undefined;
        width = element.clientWidth;
        growChatInput(element);
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [input, value]);
}

function growChatInput(element: HTMLTextAreaElement) {
  element.style.height = "auto";
  element.style.height = `${element.scrollHeight}px`;
}

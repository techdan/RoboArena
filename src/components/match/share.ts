/** One press to get a link to someone: the share sheet on a tablet, the clipboard on a desk. */

export type ShareResult = "shared" | "copied" | "cancelled" | "failed";

export const usesShareSheet = (): boolean =>
  typeof navigator !== "undefined" &&
  typeof navigator.share === "function" &&
  window.matchMedia("(pointer: coarse)").matches;

export const copyText = async (text: string): Promise<boolean> => {
  try {
    if (navigator.clipboard?.writeText !== undefined) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    // The Clipboard API is missing outside a secure context, such as a plain
    // http:// LAN address during device testing.
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    return copied;
  } catch {
    return false;
  }
};

export const shareLink = async (link: {
  readonly title: string;
  readonly text: string;
  readonly url: string;
}): Promise<ShareResult> => {
  if (usesShareSheet()) {
    try {
      await navigator.share(link);
      return "shared";
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") return "cancelled";
    }
  }
  return (await copyText(link.url)) ? "copied" : "failed";
};

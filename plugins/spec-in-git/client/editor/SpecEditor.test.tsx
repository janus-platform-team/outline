// @vitest-isolate true
import isPropValid from "@emotion/is-prop-valid";
import { JSDOM } from "jsdom";
import { fromBase64, toBase64 } from "lib0/buffer";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { StyleSheetManager, ThemeProvider } from "styled-components";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import Code from "@shared/editor/marks/Code";
import { buildLightTheme } from "@shared/styles/theme";
import { SpecEditor } from "../SpecEditor";

// Use Outline's real editor core, without the workspace stores, uploads and
// menus supplied by the surrounding application.
vi.mock("~/components/Editor", () => import("~/editor"));
vi.mock("~/env", () => ({ default: { isTest: true } }));
vi.mock("~/components/Lightbox", () => ({ default: () => null }));
vi.mock("~/editor/extensions", () => ({
  withUIExtensions: (nodes: unknown) => nodes,
}));
vi.mock("~/hooks/useCurrentUser", () => ({ default: () => undefined }));
vi.mock("~/components/MeasuredContainer", () => ({
  MeasuredContainer: ({ children }: { children: ReactNode }) => children,
}));

it("mounts main without sync and publishes the merged proposal before ready", async () => {
  // In Node codemark uses the CommonJS DecorationSet and Outline uses ESM.
  const codePlugins = vi
    .spyOn(Code.prototype, "plugins", "get")
    .mockReturnValue([]);
  const { window } = new JSDOM("", { url: "http://localhost" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of [
    "window",
    "document",
    "HTMLElement",
    "Node",
    "MutationObserver",
    "getComputedStyle",
    "localStorage",
  ] as const) {
    vi.stubGlobal(key, window[key]);
  }
  const container = window.document.createElement("div");
  window.document.body.appendChild(container);
  const root = createRoot(container);
  const server = new Y.Doc();
  try {
    const sync = vi.fn(async (update: string, vector: string) => {
      Y.applyUpdate(server, fromBase64(update));
      const block = server.getXmlFragment("default").get(0) as Y.XmlElement;
      (block.get(0) as Y.XmlText).insert(7, " merged");
      return {
        update: toBase64(Y.encodeStateAsUpdate(server, fromBase64(vector))),
        vector: toBase64(Y.encodeStateVector(server)),
      };
    });
    const props = {
      sync,
      onReady: vi.fn(),
      onChange: vi.fn(),
      onError: vi.fn(),
    };
    const render = (readOnly: boolean, content = "# REQ-001") =>
      act(async () =>
        root.render(
          <StyleSheetManager shouldForwardProp={isPropValid}>
            <ThemeProvider theme={buildLightTheme({})}>
              <SpecEditor {...props} readOnly={readOnly} content={content} />
            </ThemeProvider>
          </StyleSheetManager>
        )
      );
    await render(true);
    expect(container.querySelector("h1")?.textContent).toBe("REQ-001");
    expect(sync).not.toHaveBeenCalled();
    expect(props.onReady).toHaveBeenCalledTimes(1);
    expect(props.onChange).not.toHaveBeenCalled();
    await render(false);
    await render(false, "# Ignored");
    expect(container.querySelector("h1")?.textContent).toBe("REQ-001 merged");
    expect(sync).toHaveBeenCalledTimes(1);
    expect(props.onReady).toHaveBeenCalledTimes(2);
    expect(props.onChange).toHaveBeenCalledExactlyOnceWith("# REQ-001 merged");
    expect(props.onChange.mock.invocationCallOrder[0]).toBeLessThan(
      props.onReady.mock.invocationCallOrder[1]
    );
    expect(props.onError).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    codePlugins.mockRestore();
    server.destroy();
    vi.unstubAllGlobals();
    window.close();
  }
});

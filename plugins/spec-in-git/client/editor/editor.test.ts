import { JSDOM } from "jsdom";
import { fromBase64, toBase64 } from "lib0/buffer";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";
import * as Y from "yjs";
import type { Sync } from "../../shared/types";
import {
  pollRoom,
  seedDocument,
  SpecMultiplayer,
  type SyncDraft,
} from "./collaboration";
import { parseSpec } from "./markdown";

const source = [
  "\uFEFF---",
  "title: 'Spec: α' # keep",
  "owner: team",
  "---",
  "",
  "Requirements",
  "============",
  "",
  "[REQ-001] First.",
  "",
  "",
  "- __REQ-002__",
  "- [REQ-003] second",
  "",
  "~~~ts",
  "const x = 'REQ-004';",
  "~~~",
  "",
].join("\r\n");

describe("spec Markdown", () => {
  it("round-trips the base through Yjs without marking it dirty", () => {
    const spec = parseSpec(source);
    expect(spec.doc.textContent).not.toContain("owner:");
    const doc = seedDocument(spec.doc);
    const reloaded = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment("default"),
      spec.doc.type.schema
    );
    expect(spec.serialize(reloaded)).toBe(source);
    doc.destroy();
  });

  it("retains YAML, REQ IDs, original line endings and unchanged blocks", () => {
    const spec = parseSpec(source);
    const state = EditorState.create({ doc: spec.doc });
    const end = spec.doc.child(0).nodeSize + spec.doc.child(1).nodeSize - 1;
    const edited = state.tr.insertText(" More.", end).doc;
    expect(spec.serialize(edited)).toBe(
      source.replace("First.", "First. More.")
    );
    expect(spec.serialize(spec.doc)).toBe(source);
  });

  it("realigns unchanged source blocks after an insertion or deletion", () => {
    const original = "## REQ-42 ##\n\n- __one__\n- two";
    const inserted = "Start\n\n" + original;
    expect(parseSpec(original).serialize(parseSpec(inserted).doc)).toBe(
      inserted
    );
    expect(parseSpec(inserted).serialize(parseSpec(original).doc)).toBe(
      original
    );
  });

  it("handles YAML-only files without eating the closing delimiter", () => {
    const yaml = "---\nid: REQ-42\n---";
    expect(parseSpec(yaml).serialize(parseSpec("Hello").doc)).toBe(
      yaml + "\nHello"
    );
  });
});

/** Same diff/acknowledgement contract as an initially empty server room. */
function room() {
  const doc = new Y.Doc();
  const sync: SyncDraft = async (update, vector) => {
    Y.applyUpdate(doc, fromBase64(update));
    return {
      update: toBase64(Y.encodeStateAsUpdate(doc, fromBase64(vector))),
      vector: toBase64(Y.encodeStateVector(doc)),
    };
  };
  return { doc, sync };
}

function text(doc: Y.Doc) {
  const block = doc.getXmlFragment("default").get(0) as Y.XmlElement;
  return block.get(0) as Y.XmlText;
}

describe("spec collaboration", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("binds edits in both directions and undoes only local changes", () => {
    const { window } = new JSDOM();
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", window.document);
    vi.stubGlobal("getComputedStyle", window.getComputedStyle);
    const spec = parseSpec("REQ-001");
    const doc = seedDocument(spec.doc);
    const peer = seedDocument(spec.doc);
    const extension = new SpecMultiplayer({ doc });
    const view = new EditorView(window.document.body, {
      state: EditorState.create({
        schema: spec.doc.type.schema,
        plugins: extension.plugins,
      }),
    });
    try {
      expect(view.state.doc.textContent).toBe("REQ-001");
      view.dispatch(view.state.tr.insertText("local ", 1));
      expect(text(doc).toString()).toBe("local REQ-001");
      text(peer).insert(7, " remote");
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
      expect(view.state.doc.textContent).toBe("local REQ-001 remote");
      extension.keys()["Mod-z"](view.state, view.dispatch);
      expect(view.state.doc.textContent).toBe("REQ-001 remote");
    } finally {
      view.destroy();
      doc.destroy();
      peer.destroy();
      window.close();
    }
  });

  it("merges simultaneous edits without duplicating the base, including for late joiners", async () => {
    vi.useFakeTimers();
    const server = room();
    const base = "REQ-001";
    const [a, b, late] = Array.from({ length: 3 }, () =>
      seedDocument(parseSpec(base).doc)
    );
    expect(a.clientID).not.toBe(b.clientID);
    const ready = vi.fn();
    const error = vi.fn();
    const sync = vi.fn(server.sync);
    const stopA = pollRoom(a, sync, ready, error);
    const stopB = pollRoom(b, sync, ready, error);
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalledTimes(2);
    text(a).insert(0, "A ");
    text(b).insert(base.length, " B");
    await vi.advanceTimersByTimeAsync(1500);
    const stopLate = pollRoom(late, sync, ready, error);
    await vi.advanceTimersByTimeAsync(0);
    for (const doc of [a, b, late, server.doc]) {
      expect(doc.getXmlFragment("default").length).toBe(1);
      expect(text(doc).toString()).toBe("A REQ-001 B");
    }
    expect(ready).toHaveBeenCalledTimes(3);
    expect(error).not.toHaveBeenCalled();
    stopA();
    stopB();
    stopLate();
    [a, b, late, server.doc].forEach((doc) => doc.destroy());
  });

  it("retries unacknowledged updates and only sends diffs after recovery", async () => {
    vi.useFakeTimers();
    const server = room();
    const doc = seedDocument(parseSpec("REQ-001").doc);
    const sync = vi.fn(server.sync).mockRejectedValueOnce(new Error("offline"));
    const ready = vi.fn();
    const error = vi.fn();
    const stop = pollRoom(doc, sync, ready, error);
    await vi.advanceTimersByTimeAsync(0);
    expect(error).toHaveBeenCalledWith("offline");
    expect(ready).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    expect(ready).toHaveBeenCalledOnce();
    expect(sync.mock.calls[1]).toEqual(sync.mock.calls[0]);
    expect(
      Y.decodeUpdate(fromBase64(sync.mock.calls[2][0])).structs
    ).toHaveLength(0);
    stop();
    doc.destroy();
    server.doc.destroy();
  });

  it("does not overlap requests or apply late responses after unmount", async () => {
    vi.useFakeTimers();
    const doc = seedDocument(parseSpec("REQ-001").doc);
    const remote = seedDocument(parseSpec("REQ-001").doc);
    text(remote).insert(0, "remote ");
    const sync = vi.fn(
      () =>
        new Promise<Sync>((resolve) => {
          setTimeout(
            () =>
              resolve({
                update: toBase64(Y.encodeStateAsUpdate(remote)),
                vector: toBase64(Y.encodeStateVector(remote)),
              }),
            6000
          );
        })
    );
    const ready = vi.fn();
    const error = vi.fn();
    const stop = pollRoom(doc, sync, ready, error);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sync).toHaveBeenCalledTimes(1);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(text(doc).toString()).toBe("REQ-001");
    expect(ready).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(sync).toHaveBeenCalledTimes(1);
    doc.destroy();
    remote.destroy();
  });
});

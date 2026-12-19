import { fromBase64, toBase64 } from "lib0/buffer";
import type { Node } from "prosemirror-model";
import { Plugin } from "prosemirror-state";
import {
  prosemirrorToYXmlFragment,
  redo,
  redoCommand,
  undo,
  undoCommand,
  ySyncPlugin,
  ySyncPluginKey,
  yUndoPlugin,
  yUndoPluginKey,
} from "y-prosemirror";
import * as Y from "yjs";
import Extension from "@shared/editor/lib/Extension";
import {
  multiplayerPluginKey,
  type MultiplayerOperations,
} from "@shared/editor/lib/multiplayer";
import type { Sync } from "../../shared/types";

export type SyncDraft = (update: string, vector: string) => Promise<Sync>;

export function seedDocument(initial: Node) {
  const doc = new Y.Doc();
  // A room is keyed by the Git base SHA. Give that immutable snapshot the
  // same Yjs item IDs on every peer, but never reuse them for live edits.
  const client = doc.clientID;
  doc.clientID = 0;
  prosemirrorToYXmlFragment(initial, doc.getXmlFragment("default"));
  doc.clientID = client;
  return doc;
}

/** A single in-flight request keeps acknowledgements ordered. */
export function pollRoom(
  doc: Y.Doc,
  sync: SyncDraft,
  onSynced: () => void,
  onError: (message: string) => void
) {
  let active = true;
  let synced = false;
  let serverVector: Uint8Array | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;

  function localChange(
    _update: Uint8Array,
    _origin: unknown,
    _doc: Y.Doc,
    transaction: Y.Transaction
  ) {
    if (!transaction.local || dirty) {
      return;
    }
    dirty = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = setTimeout(poll, 150);
    }
  }

  async function poll() {
    timer = undefined;
    dirty = false;
    let delay = 1000;
    try {
      const result = await sync(
        toBase64(Y.encodeStateAsUpdate(doc, serverVector)),
        toBase64(Y.encodeStateVector(doc))
      );
      if (!active) {
        return;
      }
      Y.applyUpdate(doc, fromBase64(result.update));
      serverVector = fromBase64(result.vector);
      if (!synced) {
        synced = true;
        onSynced();
      }
    } catch (error) {
      if (active) {
        delay = 3000;
        onError(error instanceof Error ? error.message : String(error));
      }
    }
    if (active) {
      timer = setTimeout(poll, dirty ? 150 : delay);
    }
  }

  doc.on("update", localChange);
  void poll();
  return () => {
    active = false;
    clearTimeout(timer);
    doc.off("update", localChange);
  };
}

/** Outline's collaboration hooks without a document websocket or awareness. */
export class SpecMultiplayer extends Extension<{ doc: Y.Doc }> {
  get name() {
    return "multiplayer";
  }

  get plugins() {
    const multiplayer: MultiplayerOperations = {
      isRemoteTransaction: (tr) => !!tr.getMeta(ySyncPluginKey)?.isChangeOrigin,
      stopCapturing: (state) =>
        yUndoPluginKey.getState(state)?.undoManager?.stopCapturing(),
    };
    return [
      ySyncPlugin(this.options.doc.getXmlFragment("default")),
      yUndoPlugin(),
      new Plugin({ key: multiplayerPluginKey, multiplayer }),
    ];
  }

  commands() {
    return { undo: () => undo, redo: () => redo };
  }

  keys() {
    return {
      "Mod-z": undoCommand,
      "Mod-y": redoCommand,
      "Shift-Mod-z": redoCommand,
    };
  }
}

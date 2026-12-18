import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import CodeWordBreak from "@shared/editor/extensions/CodeWordBreak";
import History from "@shared/editor/extensions/History";
import { richExtensions } from "@shared/editor/nodes";
import Editor from "~/components/Editor";
import { MeasuredContainer } from "~/components/MeasuredContainer";
import type { Editor as SharedEditor } from "~/editor";
import { withUIExtensions } from "~/editor/extensions";
import useCurrentUser from "~/hooks/useCurrentUser";
import {
  pollRoom,
  seedDocument,
  SpecMultiplayer,
  type SyncDraft,
} from "./editor/collaboration";
import { parseSpec } from "./editor/markdown";

type Props = {
  content: string;
  readOnly: boolean;
  onChange: (content: string) => void;
  onError: (message: string) => void;
  sync: SyncDraft;
  onReady: () => void;
};

const extensions = [
  CodeWordBreak,
  ...withUIExtensions(
    richExtensions.filter((extension) => extension !== History)
  ),
];

/** The parent keys this component by file, branch and immutable base SHA. */
export function SpecEditor(props: Props) {
  return <Session key={props.readOnly ? "view" : "edit"} {...props} />;
}

function Session({
  content,
  readOnly,
  onChange,
  onError,
  sync,
  onReady,
}: Props) {
  const [source] = useState(() => {
    try {
      return parseSpec(content);
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  });
  const [multiplayer, setMultiplayer] = useState<SpecMultiplayer>();
  const editor = useRef<SharedEditor | null>(null);
  const initialized = useRef(false);
  const last = useRef(content);
  const user = useCurrentUser({ rejectOnEmpty: false });
  const exchange = useEffectEvent(sync);
  const report = useEffectEvent(onError);

  useLayoutEffect(() => {
    if (source instanceof Error) {
      report(source.message);
      return;
    }
    if (readOnly) {
      return;
    }
    try {
      const doc = seedDocument(source.doc);
      const stop = pollRoom(
        doc,
        exchange,
        () => setMultiplayer(new SpecMultiplayer({ doc })),
        report
      );
      return () => {
        stop();
        doc.destroy();
      };
    } catch (error) {
      report(error instanceof Error ? error.message : String(error));
      return;
    }
  }, [source, readOnly]);

  if (source instanceof Error || (!readOnly && !multiplayer)) {
    return null;
  }

  const publish = () => {
    if (readOnly || !editor.current) {
      return;
    }
    try {
      const markdown = source.serialize(editor.current.view.state.doc);
      if (markdown !== last.current) {
        last.current = markdown;
        onChange(markdown);
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <MeasuredContainer name="document">
      <Editor
        ref={(instance) => {
          editor.current = instance;
          // ySyncPlugin dispatches the initial transaction during view
          // construction, before Outline has assigned the view or its ref.
          if (instance && !initialized.current) {
            initialized.current = true;
            publish();
            onReady();
          }
        }}
        defaultValue={readOnly ? source.doc.toJSON() : undefined}
        extensions={multiplayer ? [...extensions, multiplayer] : extensions}
        userId={user?.id}
        readOnly={readOnly}
        canUpdate={!readOnly}
        uploadFile={undefined}
        embedsDisabled
        onChange={publish}
      />
    </MeasuredContainer>
  );
}

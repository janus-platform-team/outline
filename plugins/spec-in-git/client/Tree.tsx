import { DocumentIcon } from "outline-icons";
import { useMemo } from "react";
import styled from "styled-components";
import { s } from "@shared/styles";

export interface Folder {
  folders: Map<string, Folder>;
  files: string[];
}

interface Props {
  paths: string[];
  selected: string;
  onSelect: (path: string) => void;
}

/** Group virtual files without adding placeholder folders to Outline. */
export function folders(paths: string[]) {
  const tree: Folder = { folders: new Map(), files: [] };
  for (const path of [...paths].sort()) {
    let folder = tree;
    for (const name of path.split("/").slice(1, -1)) {
      const next: Folder = folder.folders.get(name) ?? {
        folders: new Map(),
        files: [],
      };
      folder.folders.set(name, next);
      folder = next;
    }
    folder.files.push(path);
  }
  return tree;
}

/** Derive readable titles without changing Git paths. */
export function fileLabel(path: string) {
  const label =
    path.split("/").at(-1)?.replace(/\.md$/, "").replace(/-/g, " ") ?? "";
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Render only the specs subtree as nested, keyboard-accessible disclosures. */
export function Tree({ paths, selected, onSelect }: Props) {
  const root = useMemo(() => folders(paths), [paths]);

  function entries(folder: Folder) {
    return (
      <>
        {Array.from(folder.folders, ([name, child]) => (
          <details open key={name}>
            <summary>{fileLabel(name)}</summary>
            {entries(child)}
          </details>
        ))}
        {folder.files.map((path) => (
          <button
            type="button"
            key={path}
            title={path}
            aria-current={selected === path ? "page" : undefined}
            onClick={() => onSelect(path)}
          >
            <DocumentIcon size={18} />
            {fileLabel(path)}
          </button>
        ))}
      </>
    );
  }
  return <Files aria-label="Specification files">{entries(root)}</Files>;
}

const Files = styled.nav`
  margin: 12px 0;
  font-size: 14px;
  details {
    padding-left: 12px;
  }
  summary {
    margin-left: -12px;
    padding: 6px 0;
    cursor: pointer;
    font-weight: 500;
  }
  button {
    display: flex;
    align-items: center;
    text-align: left;
    gap: 6px;
    padding: 7px 5px;
    background: transparent;
    border: none;
    border-radius: 5px;
    width: 100%;
    overflow-wrap: anywhere;
    cursor: pointer;
    color: ${s("textSecondary")};
    svg {
      flex-shrink: 0;
    }
    &:hover,
    &[aria-current] {
      background: ${s("listItemHoverBackground")};
      color: ${s("text")};
    }
  }
`;

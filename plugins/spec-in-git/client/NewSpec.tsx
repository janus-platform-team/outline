import { useState } from "react";
import { useTranslation } from "react-i18next";
import styled from "styled-components";
import { s } from "@shared/styles";
import Button from "~/components/Button";
import Input from "~/components/Input";
import Text from "~/components/Text";
import { newSpecDraft, type Impact, type SpecLayer } from "../shared/types";

const segment = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Create a Markdown draft on the current proposal. */
export function NewSpec({
  paths,
  impact,
  disabled,
  onCreate,
}: {
  paths: string[];
  impact: Impact;
  disabled: boolean;
  onCreate: (path: string, content: string, title: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState("");
  const [layer, setLayer] = useState<SpecLayer>("product");
  const [filename, setFilename] = useState<string>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = disabled || saving;
  const { path, slug, content, exists } = newSpecDraft(
    paths,
    title,
    folder,
    layer,
    impact,
    filename
  );
  let problem = "";
  if (folder && !folder.split("/").every((part) => segment.test(part))) {
    problem = t(
      "Use lowercase folder names separated by /, for example mobile/check-in."
    );
  } else if ((title || filename !== undefined) && !segment.test(slug)) {
    problem = t(
      "Enter a file name using lowercase letters, numbers and hyphens, without .md."
    );
  } else if (exists) {
    problem = t("This file already exists. Choose another name.");
  } else if (title && !title.trim()) {
    problem = t("Enter a specification title.");
  }

  return (
    <Form
      onChange={() => setError("")}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || problem || !title.trim()) {
          return;
        }
        setSaving(true);
        setError("");
        try {
          await onCreate(path, content, title.trim());
        } catch (err) {
          setError(
            err instanceof Error && err.message
              ? err.message
              : t("Could not create the specification. Please retry.")
          );
        } finally {
          setSaving(false);
        }
      }}
    >
      <label>
        {t("Specification layer")}{" "}
        <select
          disabled={busy}
          value={layer}
          onChange={(event) =>
            setLayer(
              event.target.value === "engineering" ? "engineering" : "product"
            )
          }
        >
          <option value="product">{t("Product")}</option>
          <option value="engineering">{t("Engineering")}</option>
        </select>
      </label>
      <Text size="small" type="secondary">
        {t("Affected components")}: {impact.components.join(", ")}
      </Text>
      <Input
        label={t("Title")}
        placeholder={t("Appointment reminders")}
        value={title}
        maxLength={200}
        onChange={(event) => setTitle(event.target.value)}
        margin={0}
        disabled={busy}
        autoFocus
        required
      />
      <Input
        label={t("Folder under specs/ (optional)")}
        placeholder="scheduling"
        value={folder}
        maxLength={200}
        onChange={(event) => setFolder(event.target.value)}
        disabled={busy}
        margin={0}
      />
      <Input
        label={t("File name")}
        value={slug}
        maxLength={240}
        onChange={(event) => setFilename(event.target.value)}
        disabled={busy}
        margin={0}
        required
      />
      {slug && (
        <Text size="xsmall" type="secondary" monospace>
          {path}
        </Text>
      )}
      {(problem || error) && <span role="alert">{problem || error}</span>}
      <Button
        fullwidth
        type="submit"
        disabled={busy || !!problem || !title.trim()}
      >
        {saving ? t("Creating…") : t("Create specification")}
      </Button>
    </Form>
  );
}

const Form = styled.form`
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 12px 0;
  overflow-wrap: anywhere;

  [role="alert"] {
    color: ${s("danger")};
    font-size: 13px;
  }
`;

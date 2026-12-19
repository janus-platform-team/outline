import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHistory, useLocation, useParams } from "react-router-dom";
import styled from "styled-components";
import { s } from "@shared/styles";
import Button from "~/components/Button";
import Scene from "~/components/Scene";
import env from "~/env";
import useStores from "~/hooks/useStores";
import type Collection from "~/models/Collection";
import { client } from "~/utils/ApiClient";
import { Specs } from "./Specs";
import { specTarget, specUrl } from "./navigation";

interface Binding {
  collectionId: string | null;
  canBind: boolean;
}

/** Resolve the workspace binding; never adopt a collection just because its name matches. */
export const SpecRoute = observer(function SpecRoute() {
  const { collections } = useStores();
  const { collectionSlug } = useParams<{ collectionSlug?: string }>();
  const history = useHistory();
  const location = useLocation();
  const { t } = useTranslation();
  const [binding, setBinding] = useState<Binding>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [existing, setExisting] = useState("");

  useEffect(() => {
    let active = true;
    async function resolve() {
      const { data } = await client.post<{ data: Binding }>(
        "/spec-in-git.collection",
        {}
      );
      if (data.collectionId) {
        const collection = await collections.fetch(data.collectionId, {
          force: true,
        });
        if (!active) {
          return;
        }
        if (
          !collection.specInGit ||
          !collection.isActive ||
          (collectionSlug &&
            collectionSlug.split("-").pop() !== collection.urlId)
        ) {
          throw new Error(
            t("This collection is not connected to specifications.")
          );
        }
        if (!collectionSlug) {
          history.replace(
            specUrl(collection, { branch: "main", production: true })
          );
          return;
        }
      }
      if (active) {
        setBinding(data);
      }
    }
    void resolve().catch((err: Error) => {
      if (active) {
        setError(err.message);
      }
    });
    return () => {
      active = false;
    };
  }, [collections, history, collectionSlug, t]);

  async function bind() {
    setSaving(true);
    setError("");
    try {
      const { data } = await client.post<{ data: { collectionId: string } }>(
        "/spec-in-git.bind",
        existing ? { collectionId: existing } : {},
        { retry: false }
      );
      const collection = await collections.fetch(data.collectionId, {
        force: true,
      });
      setBinding({ collectionId: collection.id, canBind: false });
      history.replace(
        specUrl(collection, { branch: "main", production: true })
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Unable to connect collection.")
      );
    } finally {
      setSaving(false);
    }
  }

  const collection =
    binding?.collectionId && collections.get(binding.collectionId);
  if (
    collection &&
    collection.specInGit &&
    collection.isActive &&
    collectionSlug?.split("-").pop() === collection.urlId
  ) {
    return (
      <CollectionEditor
        key={`${collection.id}:${location.search}`}
        collection={collection}
      />
    );
  }

  return (
    <Scene title={t("Specifications")}>
      <Setup>
        {error && <p role="alert">{error}</p>}
        {!binding && !error && <p>{t("Loading collection…")}</p>}
        {binding &&
          !binding.collectionId &&
          (binding.canBind ? (
            <>
              <h2>{t("Set up specifications")}</h2>
              <p>
                {t(
                  "Browse published specifications alongside regular Outline documents. Propose changes without altering the published version."
                )}
              </p>
              <strong>
                {env.SPEC_IN_GIT_DEMO
                  ? t("Local Git demo")
                  : "janus-platform-team/onespace-sdd"}{" "}
                / specs
              </strong>
              <label htmlFor="spec-collection">{t("Collection")}</label>
              <select
                id="spec-collection"
                disabled={saving}
                value={existing}
                onChange={(ev) => setExisting(ev.target.value)}
              >
                <option value="">{t("Create onespace-specifications")}</option>
                {collections.allActive.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <Button disabled={saving} onClick={bind}>
                {existing ? t("Connect collection") : t("Create collection")}
              </Button>
            </>
          ) : (
            <p>
              {t(
                "Ask an administrator for access to the specifications collection."
              )}
            </p>
          ))}
        {binding?.collectionId && !error && (
          <p>{t("This collection is unavailable.")}</p>
        )}
      </Setup>
    </Scene>
  );
});

const CollectionEditor = observer(function CollectionEditor({
  collection,
}: {
  collection: Collection;
}) {
  const { ui } = useStores();
  const location = useLocation();
  const history = useHistory();
  useEffect(() => {
    ui.setActiveCollection(collection.id);
    return () => ui.setActiveCollection(undefined);
  }, [ui, collection.id]);

  return (
    <Specs
      collection={collection}
      target={specTarget(location.search)}
      onNavigate={(target) => history.push(specUrl(collection, target))}
    />
  );
});

const Setup = styled.section`
  display: grid;
  gap: 14px;
  margin: 12vh auto;
  max-width: 470px;
  h2,
  p {
    margin: 0;
  }
  p {
    color: ${s("textSecondary")};
  }
  select {
    padding: 10px;
    border-radius: 6px;
    background: ${s("background")};
    color: inherit;
    border: 1px solid ${s("inputBorder")};
  }
`;

export default SpecRoute;

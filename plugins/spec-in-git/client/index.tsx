import i18next from "i18next";
import { createLazyComponent } from "~/components/LazyLoad";
import env from "~/env";
import { Hook, PluginManager } from "~/utils/PluginManager";
import { matchCollectionSlug } from "~/utils/routeHelpers";
import config from "../plugin.json";
import { SpecChildren, SpecOverview, SetupLink } from "./CollectionViews";
import { specUrl } from "./navigation";

const Specs = createLazyComponent(() => import("./SpecRoute"));

if (env.SPEC_IN_GIT_ENABLED) {
  PluginManager.add([
    {
      ...config,
      type: Hook.Route,
      value: {
        path: ["/specs", `/collection/${matchCollectionSlug}/specs/view`],
        exact: true,
        component: Specs,
        enabled: (_, user) => !user.isGuest,
      },
    },
    {
      ...config,
      type: Hook.Collection,
      value: {
        appliesTo: (collection, user) =>
          !!collection.specInGit && !user.isGuest,
        sidebar: SpecChildren,
        overview: SpecOverview,
        setup: SetupLink,
        newItem: (collection) => ({
          label: i18next.t("Specification"),
          to: specUrl(collection, {
            branch: "main",
            create: true,
          }),
        }),
      },
    },
  ]);
}

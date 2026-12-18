import { Op, type Transaction } from "sequelize";
import { CollectionPermission } from "@shared/types";
import { AuthorizationError, ValidationError } from "@server/errors";
import { Collection, Team, type User } from "@server/models";
import { authorize, can } from "@server/policies";
import type { APIContext } from "@server/types";

function collectionsFor(user: User) {
  return Collection.scope([
    "defaultScope",
    { method: ["withMembership", user.id] },
  ]);
}

async function findBinding(user: User, transaction?: Transaction) {
  if (user.isGuest) {
    throw AuthorizationError();
  }

  // Keep the slot reserved while archived or in trash: restoring it must
  // never produce a second binding. Native duplicates copy sourceMetadata.
  const candidates = await collectionsFor(user).findAll({
    where: {
      teamId: user.teamId,
      [Op.or]: [
        { "sourceMetadata.specInGit.teamId": user.teamId },
        { "sourceMetadata.specgit.teamId": user.teamId },
      ],
    },
    paranoid: false,
    transaction,
  });
  return candidates.find(({ id, sourceMetadata }) => {
    const binding = sourceMetadata?.specInGit ?? sourceMetadata?.specgit;
    return binding?.teamId === user.teamId && binding.collectionId === id;
  });
}

export async function collectionInfo(user: User) {
  const collection = await findBinding(user);
  return {
    collectionId:
      collection?.isActive && can(user, "readDocument", collection)
        ? collection.id
        : null,
    canBind:
      !collection && user.isAdmin && !!can(user, "createCollection", user.team),
  };
}

export async function requireCollection(user: User, write: boolean) {
  const collection = await findBinding(user);
  if (!collection?.isActive) {
    throw AuthorizationError();
  }
  authorize(user, "readDocument", collection);
  const canWrite = !user.isViewer && !!can(user, "createDocument", collection);
  if (write && !canWrite) {
    throw AuthorizationError();
  }
  return canWrite;
}

export async function bindCollection(ctx: APIContext, collectionId?: string) {
  const { user } = ctx.state.auth;
  const { transaction } = ctx.state;
  if (!user.isAdmin) {
    throw AuthorizationError();
  }
  authorize(user, "createCollection", user.team);

  // Serialize even the first bind, when there is no collection row to lock.
  await Team.findByPk(user.teamId, {
    attributes: ["id"],
    transaction,
    lock: transaction.LOCK.UPDATE,
    rejectOnEmpty: true,
  });
  const existing = await findBinding(user, transaction);
  if (existing) {
    if (!existing.isActive) {
      throw ValidationError(
        "Restore the bound collection before using spec-in-git."
      );
    }
    authorize(user, "readDocument", existing);
    if (collectionId && existing.id !== collectionId) {
      throw ValidationError(
        "Another collection is already bound to spec-in-git."
      );
    }
    return existing.id;
  }

  let collection: Collection;
  if (collectionId) {
    const target = await collectionsFor(user).findOne({
      where: { id: collectionId, teamId: user.teamId },
      transaction,
      lock: { level: transaction.LOCK.UPDATE, of: Collection },
    });
    if (!target?.isActive) {
      throw AuthorizationError();
    }
    authorize(user, "update", target);
    authorize(user, "readDocument", target);
    collection = target;
  } else {
    collection = Collection.build({
      name: "onespace-specifications",
      teamId: user.teamId,
      createdById: user.id,
      permission: CollectionPermission.ReadWrite,
      sort: Collection.DEFAULT_SORT,
    });
  }
  collection.sourceMetadata = {
    ...collection.sourceMetadata,
    specInGit: { teamId: user.teamId, collectionId: collection.id },
  };
  await collection.saveWithCtx(ctx);
  return collection.id;
}

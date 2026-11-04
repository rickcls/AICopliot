import "server-only";
import type { WorkspaceRole } from "@/generated/prisma/enums";
import { AuthError, requireAdmin, type WorkspaceAccess } from "@/lib/auth-guard";
import { prisma } from "@/lib/db";
import {
  canChangeMember,
  generateInviteToken,
  hashInviteToken,
  inviteExpiry,
  inviteState,
  type MemberChange,
} from "@/lib/workspace/invites";

/**
 * Inviting colleagues and managing who belongs to a workspace.
 *
 * Every function that acts on a workspace takes an already-resolved
 * `WorkspaceAccess`, so membership was checked before any of this runs, and
 * every query constrains on that workspace id (invariant 1). Accepting an
 * invite is the one exception: the person is not a member yet, and the token
 * is what authorises them.
 */

export class InviteError extends Error {
  constructor(
    message: string,
    readonly code: "not_found" | "expired" | "accepted" | "revoked",
    readonly status: 404 | 409 | 410,
  ) {
    super(message);
    this.name = "InviteError";
  }
}

function unusableInvite(state: "expired" | "accepted" | "revoked"): InviteError {
  switch (state) {
    case "expired":
      return new InviteError("This invite link has expired", "expired", 410);
    case "accepted":
      return new InviteError("This invite link has already been used", "accepted", 409);
    case "revoked":
      return new InviteError("This invite link was withdrawn", "revoked", 410);
  }
}

/** The caller already belongs to a workspace with this name. */
export class WorkspaceNameTakenError extends Error {
  constructor() {
    super("You already have a workspace with this name");
    this.name = "WorkspaceNameTakenError";
  }
}

/** The typed name did not match the workspace being deleted. */
export class WorkspaceNameMismatchError extends Error {
  constructor() {
    super("Type the workspace name to confirm");
    this.name = "WorkspaceNameMismatchError";
  }
}

/** What deleting the current workspace would destroy. Owner only. */
export interface WorkspaceDeletionPreview {
  name: string;
  projects: number;
  tasks: number;
  documents: number;
  /** Members other than the owner. */
  otherMembers: number;
}

async function ownWorkspaceNameTaken(userId: string, name: string): Promise<boolean> {
  const taken = await prisma.workspaceMember.findFirst({
    where: { userId, workspace: { name } },
    select: { workspaceId: true },
  });
  return taken !== null;
}

async function requireOwnedWorkspace(access: WorkspaceAccess) {
  const workspace = await prisma.workspace.findFirst({
    where: { id: access.workspaceId },
    select: { name: true, ownerId: true },
  });
  if (!workspace) throw new AuthError("Workspace not found", 404);
  if (workspace.ownerId !== access.userId) {
    throw new AuthError("Only the owner can delete this workspace", 403);
  }
  return workspace;
}

/** Creates a link. The raw token is returned here once and never stored. */
export async function createInvite(
  access: WorkspaceAccess,
  role: WorkspaceRole,
  now: Date = new Date(),
) {
  requireAdmin(access);
  const token = generateInviteToken();
  const invite = await prisma.workspaceInvite.create({
    data: {
      workspaceId: access.workspaceId,
      tokenHash: hashInviteToken(token),
      role,
      createdById: access.userId,
      expiresAt: inviteExpiry(now),
    },
    select: { id: true, role: true, expiresAt: true, createdAt: true },
  });
  return { invite, token };
}

/**
 * Creates a workspace the caller owns, and a single-use invite into it.
 *
 * This runs only when they chose "new workspace" on the invite. It does not
 * change `activeWorkspaceId`: they stay in the workspace they were inviting
 * from, and the new one appears in the switcher. The invitee's role is the
 * one they picked; the caller is the owner and an admin either way.
 */
export async function createWorkspaceInvite(
  userId: string,
  name: string,
  role: WorkspaceRole,
  now: Date = new Date(),
) {
  const trimmed = name.trim();
  if (await ownWorkspaceNameTaken(userId, trimmed)) throw new WorkspaceNameTakenError();

  const token = generateInviteToken();
  const created = await prisma.$transaction(async (tx) => {
    const workspace = await tx.workspace.create({
      data: {
        name: trimmed,
        ownerId: userId,
        members: { create: { userId, role: "admin" } },
      },
      select: { id: true, name: true },
    });
    const invite = await tx.workspaceInvite.create({
      data: {
        workspaceId: workspace.id,
        tokenHash: hashInviteToken(token),
        role,
        createdById: userId,
        expiresAt: inviteExpiry(now),
      },
      select: { id: true, role: true, expiresAt: true, createdAt: true },
    });
    return { workspace, invite };
  });

  return { ...created, token };
}

/**
 * Renames the workspace the caller is acting in. Admins only: the name is
 * what every member sees.
 *
 * Refused when anyone in this workspace already belongs to a different
 * workspace with that name, so nobody's switcher ends up with two identical
 * labels. Saving the current name changes nothing.
 */
export async function renameWorkspace(access: WorkspaceAccess, name: string) {
  requireAdmin(access);
  const trimmed = name.trim();

  const current = await prisma.workspace.findFirst({
    where: { id: access.workspaceId },
    select: { name: true },
  });
  if (!current) throw new AuthError("Workspace not found", 404);
  if (current.name === trimmed) return { id: access.workspaceId, name: trimmed };

  const taken = await prisma.workspaceMember.findFirst({
    where: {
      workspaceId: { not: access.workspaceId },
      workspace: { name: trimmed },
      user: { memberships: { some: { workspaceId: access.workspaceId } } },
    },
    select: { workspaceId: true },
  });
  if (taken) throw new WorkspaceNameTakenError();

  const { count } = await prisma.workspace.updateMany({
    where: { id: access.workspaceId },
    data: { name: trimmed },
  });
  if (count === 0) throw new AuthError("Workspace not found", 404);

  return { id: access.workspaceId, name: trimmed };
}

/**
 * Creates a workspace the caller owns and switches them into it.
 *
 * Unlike an invite to a new workspace, this is for the person themselves:
 * they land in it on the next page. The personal project is still created
 * by the app layout on that first visit. Any member may do this — owning a
 * second workspace does not require being an admin of the one they are in.
 */
export async function createOwnedWorkspace(userId: string, name: string) {
  const trimmed = name.trim();
  if (await ownWorkspaceNameTaken(userId, trimmed)) throw new WorkspaceNameTakenError();

  return prisma.$transaction(async (tx) => {
    const workspace = await tx.workspace.create({
      data: {
        name: trimmed,
        ownerId: userId,
        members: { create: { userId, role: "admin" } },
      },
      select: { id: true, name: true },
    });
    await tx.user.update({
      where: { id: userId },
      data: { activeWorkspaceId: workspace.id },
    });
    return workspace;
  });
}

/**
 * Counts what a delete would remove. Only the owner may see it: the numbers
 * are the confirmation, and a non-owner has no delete to confirm.
 */
export async function workspaceDeletionPreview(
  access: WorkspaceAccess,
): Promise<WorkspaceDeletionPreview> {
  const workspace = await requireOwnedWorkspace(access);
  const where = { workspaceId: access.workspaceId };
  const [projects, tasks, documents, members] = await Promise.all([
    prisma.project.count({ where }),
    prisma.task.count({ where }),
    prisma.document.count({ where }),
    prisma.workspaceMember.count({ where }),
  ]);
  return {
    name: workspace.name,
    projects,
    tasks,
    documents,
    otherMembers: Math.max(0, members - 1),
  };
}

/**
 * Deletes the workspace the caller owns.
 *
 * Files go first, while the rows that name them still exist. The owner's
 * active workspace moves to their earliest other membership, or is cleared
 * so the next request can open a fresh one. Everyone else's active choice
 * is cleared by the foreign key when the row goes. `deleteMany` is conditional
 * on `ownerId`, so a caller who is not the owner deletes nothing.
 */
export async function deleteWorkspace(
  access: WorkspaceAccess,
  name: string,
  options?: { deleteFiles?: (keys: string[]) => Promise<void> },
): Promise<{ nextWorkspaceId: string | null }> {
  const workspace = await requireOwnedWorkspace(access);
  if (workspace.name !== name.trim()) throw new WorkspaceNameMismatchError();

  const documents = await prisma.document.findMany({
    where: { workspaceId: access.workspaceId },
    select: { storageKey: true },
  });
  const keys = documents.map((document) => document.storageKey);
  if (keys.length > 0) await options?.deleteFiles?.(keys);

  const other = await prisma.workspaceMember.findFirst({
    where: { userId: access.userId, workspaceId: { not: access.workspaceId } },
    orderBy: { createdAt: "asc" },
    select: { workspaceId: true },
  });
  const nextWorkspaceId = other?.workspaceId ?? null;

  await prisma.$transaction(async (tx) => {
    await tx.user.updateMany({
      where: { id: access.userId },
      data: { activeWorkspaceId: nextWorkspaceId },
    });
    const { count } = await tx.workspace.deleteMany({
      where: { id: access.workspaceId, ownerId: access.userId },
    });
    if (count === 0) throw new AuthError("Workspace not found", 404);
  });

  return { nextWorkspaceId };
}

/** Links still waiting to be used. Never includes a token: none is stored. */
export async function listPendingInvites(
  access: WorkspaceAccess,
  now: Date = new Date(),
) {
  requireAdmin(access);
  return prisma.workspaceInvite.findMany({
    where: {
      workspaceId: access.workspaceId,
      acceptedAt: null,
      revokedAt: null,
      expiresAt: { gt: now },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, role: true, expiresAt: true, createdAt: true },
  });
}

/** Withdraws a link that has not been used. Returns false if there was none. */
export async function revokeInvite(
  access: WorkspaceAccess,
  inviteId: string,
  now: Date = new Date(),
): Promise<boolean> {
  requireAdmin(access);
  const { count } = await prisma.workspaceInvite.updateMany({
    where: {
      id: inviteId,
      workspaceId: access.workspaceId,
      acceptedAt: null,
      revokedAt: null,
    },
    data: { revokedAt: now },
  });
  return count > 0;
}

/** What the invite page shows before anyone accepts: the workspace and the state. */
export async function describeInvite(token: string, now: Date = new Date()) {
  const invite = await prisma.workspaceInvite.findUnique({
    where: { tokenHash: hashInviteToken(token) },
    select: {
      workspaceId: true,
      role: true,
      expiresAt: true,
      acceptedAt: true,
      revokedAt: true,
      workspace: { select: { name: true } },
    },
  });
  if (!invite) return null;
  return {
    workspaceId: invite.workspaceId,
    workspaceName: invite.workspace.name,
    role: invite.role,
    state: inviteState(invite, now),
  };
}

/**
 * Joins the signed-in person to the invite's workspace and makes it their
 * active one.
 *
 * The link is single-use, and two people opening it at once must not both get
 * in: the invite is claimed with a conditional update inside the same
 * transaction as the membership insert, so only one claim can see count 1.
 * Someone who is already a member just switches to the workspace, and the link
 * stays unused for the person it was meant for.
 */
export async function acceptInvite(
  userId: string,
  token: string,
  now: Date = new Date(),
): Promise<{ workspaceId: string }> {
  const invite = await prisma.workspaceInvite.findUnique({
    where: { tokenHash: hashInviteToken(token) },
    select: {
      id: true,
      workspaceId: true,
      role: true,
      expiresAt: true,
      acceptedAt: true,
      revokedAt: true,
    },
  });
  if (!invite) {
    throw new InviteError("This invite link is not valid", "not_found", 404);
  }

  const existing = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId } },
    select: { userId: true },
  });
  if (existing) {
    await prisma.user.update({
      where: { id: userId },
      data: { activeWorkspaceId: invite.workspaceId },
    });
    return { workspaceId: invite.workspaceId };
  }

  const state = inviteState(invite, now);
  if (state !== "valid") throw unusableInvite(state);

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.workspaceInvite.updateMany({
      where: {
        id: invite.id,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: { acceptedAt: now, acceptedById: userId },
    });
    if (claimed.count === 0) throw unusableInvite("accepted");

    await tx.workspaceMember.create({
      data: { workspaceId: invite.workspaceId, userId, role: invite.role },
    });
    await tx.user.update({
      where: { id: userId },
      data: { activeWorkspaceId: invite.workspaceId },
    });
  });

  return { workspaceId: invite.workspaceId };
}

export async function listMembers(workspaceId: string) {
  const [workspace, members] = await Promise.all([
    prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { ownerId: true },
    }),
    prisma.workspaceMember.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "asc" },
      select: {
        role: true,
        createdAt: true,
        user: { select: { id: true, name: true, email: true } },
      },
    }),
  ]);

  return members.map((member) => ({
    userId: member.user.id,
    name: member.user.name,
    email: member.user.email,
    role: member.role,
    isOwner: member.user.id === workspace.ownerId,
    joinedAt: member.createdAt,
  }));
}

/**
 * Changes a member's role or removes them, after `canChangeMember` agrees.
 *
 * Removing someone hands their personal project in this workspace back to the
 * team as an ordinary project: left as it was, it would be hidden from every
 * remaining member's navigation (only its owner could see it) while still
 * holding work nobody could find.
 */
export async function changeMember(
  access: WorkspaceAccess,
  targetUserId: string,
  change: MemberChange,
) {
  const [target, workspace, adminCount] = await Promise.all([
    prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId: access.workspaceId, userId: targetUserId },
      },
      select: { userId: true, role: true },
    }),
    prisma.workspace.findUniqueOrThrow({
      where: { id: access.workspaceId },
      select: { ownerId: true },
    }),
    prisma.workspaceMember.count({
      where: { workspaceId: access.workspaceId, role: "admin" },
    }),
  ]);
  if (!target) throw new AuthError("Member not found", 404);

  const check = canChangeMember({
    actor: { userId: access.userId, role: access.role },
    target: { ...target, isOwner: target.userId === workspace.ownerId },
    adminCount,
    change,
  });
  if (!check.ok) {
    throw new AuthError(
      check.reason === "not_admin"
        ? "Administrator access required"
        : check.reason === "owner"
          ? "The workspace owner cannot be removed or made a member"
          : "A workspace needs at least one administrator",
      403,
    );
  }

  if (change.kind === "role") {
    await prisma.workspaceMember.update({
      where: {
        workspaceId_userId: { workspaceId: access.workspaceId, userId: targetUserId },
      },
      data: { role: change.role },
    });
    return;
  }

  await prisma.$transaction([
    prisma.workspaceMember.delete({
      where: {
        workspaceId_userId: { workspaceId: access.workspaceId, userId: targetUserId },
      },
    }),
    prisma.project.updateMany({
      where: { workspaceId: access.workspaceId, personalOwnerId: targetUserId },
      data: { personalOwnerId: null },
    }),
    prisma.user.updateMany({
      where: { id: targetUserId, activeWorkspaceId: access.workspaceId },
      data: { activeWorkspaceId: null },
    }),
  ]);
}

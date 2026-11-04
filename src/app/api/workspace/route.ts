import { NextResponse } from "next/server";
import { handleRouteError } from "@/lib/api";
import { requireWorkspace } from "@/lib/auth-guard";
import {
  createWorkspaceSchema,
  deleteWorkspaceSchema,
  renameWorkspaceSchema,
} from "@/lib/schemas";
import { getStorage } from "@/lib/storage";
import {
  createOwnedWorkspace,
  deleteWorkspace,
  renameWorkspace,
  workspaceDeletionPreview,
  WorkspaceNameMismatchError,
  WorkspaceNameTakenError,
} from "@/lib/workspace/service";

function nameTaken(error: unknown) {
  return error instanceof WorkspaceNameTakenError
    ? NextResponse.json({ error: error.message, code: "name_taken" }, { status: 409 })
    : null;
}

/**
 * What deleting the current workspace would remove. Owner only — the counts
 * are the confirmation, and anyone else has nothing to confirm.
 */
export async function GET() {
  try {
    const access = await requireWorkspace();
    const preview = await workspaceDeletionPreview(access);
    return NextResponse.json({ preview });
  } catch (error) {
    return handleRouteError(error, "GET /api/workspace");
  }
}

/**
 * Creates a workspace the caller owns and switches them into it. Any member
 * of the current workspace may do this.
 */
export async function POST(request: Request) {
  try {
    const access = await requireWorkspace();
    const body = await request.json().catch(() => null);
    const parsed = createWorkspaceSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Workspace name is required" }, { status: 400 });
    }

    try {
      const workspace = await createOwnedWorkspace(access.userId, parsed.data.name);
      return NextResponse.json({ workspace }, { status: 201 });
    } catch (error) {
      const taken = nameTaken(error);
      if (taken) return taken;
      throw error;
    }
  } catch (error) {
    return handleRouteError(error, "POST /api/workspace");
  }
}

/**
 * Renames the current workspace. Admins only. The name is shared, so this is
 * not a personal preference.
 */
export async function PATCH(request: Request) {
  try {
    const access = await requireWorkspace();
    const body = await request.json().catch(() => null);
    const parsed = renameWorkspaceSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Workspace name is required" }, { status: 400 });
    }

    try {
      const workspace = await renameWorkspace(access, parsed.data.name);
      return NextResponse.json({ workspace });
    } catch (error) {
      const taken = nameTaken(error);
      if (taken) return taken;
      throw error;
    }
  } catch (error) {
    return handleRouteError(error, "PATCH /api/workspace");
  }
}

/**
 * Deletes the current workspace. Owner only, and only when the body repeats
 * the current name. Stored files are removed first; a file that will not
 * delete is logged and does not keep the workspace.
 */
export async function DELETE(request: Request) {
  try {
    const access = await requireWorkspace();
    const body = await request.json().catch(() => null);
    const parsed = deleteWorkspaceSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Type the workspace name to confirm" }, { status: 400 });
    }

    try {
      const result = await deleteWorkspace(access, parsed.data.name, {
        deleteFiles: async (keys) => {
          const storage = getStorage();
          await Promise.all(
            keys.map(async (key) => {
              try {
                await storage.delete(key);
              } catch (cause) {
                console.error("[DELETE /api/workspace] orphaned file:", key, cause);
              }
            }),
          );
        },
      });
      return NextResponse.json({ ok: true, ...result });
    } catch (error) {
      if (error instanceof WorkspaceNameMismatchError) {
        return NextResponse.json(
          { error: error.message, code: "name_mismatch" },
          { status: 409 },
        );
      }
      throw error;
    }
  } catch (error) {
    return handleRouteError(error, "DELETE /api/workspace");
  }
}

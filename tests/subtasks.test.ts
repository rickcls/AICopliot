import { describe, expect, it } from "vitest";
import { nestSubtasks, subtaskLinkError } from "@/lib/pm/subtasks";

describe("nestSubtasks", () => {
  const task = (id: string, parentTaskId: string | null = null) => ({
    id,
    parentTaskId,
    title: id,
  });

  it("puts subtasks under their parent and leaves everyone else at the top", () => {
    const nested = nestSubtasks([
      task("major"),
      task("step-a", "major"),
      task("step-b", "major"),
      task("other"),
    ]);

    expect(nested.map((row) => row.id)).toEqual(["major", "other"]);
    expect(nested[0]?.subtasks.map((row) => row.id)).toEqual(["step-a", "step-b"]);
    expect(nested[1]?.subtasks).toEqual([]);
  });

  it("promotes a subtask whose parent is not in the list", () => {
    const nested = nestSubtasks([task("step", "missing")]);
    expect(nested.map((row) => row.id)).toEqual(["step"]);
    expect(nested[0]?.subtasks).toEqual([]);
  });

  it("does not treat a self-parent as a child of itself", () => {
    const nested = nestSubtasks([task("loop", "loop")]);
    expect(nested).toHaveLength(1);
    expect(nested[0]?.subtasks).toEqual([]);
  });
});

describe("subtaskLinkError", () => {
  const parent = { id: "major", projectId: "p1", parentTaskId: null };

  it("accepts a task in the same project with no children of its own", () => {
    expect(
      subtaskLinkError({
        taskId: "step",
        taskProjectId: "p1",
        childCount: 0,
        parent,
      }),
    ).toBeNull();
  });

  it("refuses a missing parent, a self link, another project, a nested parent, and a task that already has subtasks", () => {
    expect(
      subtaskLinkError({ taskId: "step", taskProjectId: "p1", childCount: 0, parent: null }),
    ).toBe("missing");
    expect(
      subtaskLinkError({ taskId: "major", taskProjectId: "p1", childCount: 0, parent }),
    ).toBe("self");
    expect(
      subtaskLinkError({ taskId: "step", taskProjectId: "p2", childCount: 0, parent }),
    ).toBe("other_project");
    expect(
      subtaskLinkError({
        taskId: "step",
        taskProjectId: "p1",
        childCount: 0,
        parent: { ...parent, parentTaskId: "higher" },
      }),
    ).toBe("parent_is_subtask");
    expect(
      subtaskLinkError({ taskId: "step", taskProjectId: "p1", childCount: 2, parent }),
    ).toBe("has_children");
  });

  it("does not treat a task being created as a link to itself", () => {
    expect(
      subtaskLinkError({ taskId: null, taskProjectId: "p1", childCount: 0, parent }),
    ).toBeNull();
  });
});

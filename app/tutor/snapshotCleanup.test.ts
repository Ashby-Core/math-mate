import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decodeEvents, encodeEvents, RENDERER_VERSION, replay, type WorkEvent } from "@/lib/work";
import { RETENTION_POLICY } from "./constants";
import { deleteExpiredSnapshots } from "./snapshotCleanup";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const NOW = new Date("2026-06-30T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const policy = { ...RETENTION_POLICY, snapshotDays: 30 };

type Row = {
  id: string;
  seq: number;
  renderer_version: number;
  snapshot_path: string | null;
  created_at: string;
};

const row = (id: string, ageInDays: number): Row => ({
  id,
  seq: 2,
  renderer_version: RENDERER_VERSION,
  snapshot_path: `u1/s1/${id}`,
  created_at: daysAgo(ageInDays),
});

/** An in-memory `checks` table and snapshot bucket. */
function fakeStore(rows: Row[], failingFolders: string[] = []) {
  const objects = new Set(
    rows.flatMap((r) => [`${r.snapshot_path}/0.png`, `${r.snapshot_path}/1.png`]),
  );
  const from = () => ({
    select: () => ({
      not: () => ({
        lte: (_column: string, cutoff: string) => ({
          order: () => ({
            range: async (first: number, last: number) => ({
              data: rows
                .filter((r) => r.snapshot_path !== null && r.created_at <= cutoff)
                .sort((a, b) => a.created_at.localeCompare(b.created_at))
                .slice(first, last + 1)
                .map((r) => ({ id: r.id, snapshot_path: r.snapshot_path })),
              error: null,
            }),
          }),
        }),
      }),
    }),
    update: (values: Partial<Row>) => ({
      in: async (_column: string, ids: string[]) => {
        rows.filter((r) => ids.includes(r.id)).forEach((r) => Object.assign(r, values));
        return { error: null };
      },
    }),
  });
  const bucket = {
    list: async (folder: string) => ({
      data: [...objects]
        .filter((path) => path.startsWith(`${folder}/`))
        .map((path) => ({ name: path.slice(folder.length + 1) })),
      error: null,
    }),
    remove: async (paths: string[]) => {
      if (paths.some((path) => failingFolders.some((folder) => path.startsWith(`${folder}/`)))) {
        return { error: { message: "boom" } };
      }
      paths.forEach((path) => objects.delete(path));
      return { error: null };
    },
  };
  const client = { from, storage: { from: () => bucket } } as unknown as SupabaseClient;
  return { client, rows, objects };
}

const paths = (rows: Row[]) => rows.map((r) => r.snapshot_path);

describe("deleteExpiredSnapshots", () => {
  it("removes only snapshots older than the policy keeps them", async () => {
    const store = fakeStore([row("old", 31), row("edge", 30), row("recent", 29)]);

    expect(await deleteExpiredSnapshots(store.client, policy, NOW)).toEqual({
      deleted: 2,
      failed: 0,
    });
    expect(paths(store.rows)).toEqual([null, null, "u1/s1/recent"]);
    expect([...store.objects]).toEqual(["u1/s1/recent/0.png", "u1/s1/recent/1.png"]);
  });

  it("follows the policy's snapshot days", async () => {
    const store = fakeStore([row("week", 8)]);
    await deleteExpiredSnapshots(store.client, { ...policy, snapshotDays: 7 }, NOW);
    expect(paths(store.rows)).toEqual([null]);
  });

  it("does nothing more when run again", async () => {
    const store = fakeStore([row("old", 31)]);
    await deleteExpiredSnapshots(store.client, policy, NOW);
    expect(await deleteExpiredSnapshots(store.client, policy, NOW)).toEqual({
      deleted: 0,
      failed: 0,
    });
  });

  it("clears the path of a Check whose images are already gone", async () => {
    const store = fakeStore([row("old", 31)]);
    store.objects.clear();
    await deleteExpiredSnapshots(store.client, policy, NOW);
    expect(paths(store.rows)).toEqual([null]);
  });

  it("keeps the path when removal fails, and still handles every later Check", async () => {
    const rows = [row("stuck", 90), ...Array.from({ length: 250 }, (_, i) => row(`c${i}`, 40))];
    const store = fakeStore(rows, ["u1/s1/stuck"]);

    expect(await deleteExpiredSnapshots(store.client, policy, NOW)).toEqual({
      deleted: 250,
      failed: 1,
    });
    expect(paths(store.rows).filter(Boolean)).toEqual(["u1/s1/stuck"]);
  });

  it("leaves a cleaned Check able to replay its Work", async () => {
    const stroke = (id: number) => ({
      id,
      width: 2,
      tool: "pen" as const,
      points: [{ x: id, y: id, t: 0, p: 0.5 }],
    });
    const log: WorkEvent[] = [
      { seq: 1, t: 0, kind: "stroke_added", stroke: stroke(1) },
      { seq: 2, t: 1, kind: "stroke_added", stroke: stroke(2) },
      { seq: 3, t: 2, kind: "cleared" },
    ];
    const stored = JSON.stringify(encodeEvents(log));
    const store = fakeStore([row("old", 31)]);

    await deleteExpiredSnapshots(store.client, policy, NOW);

    const [cleaned] = store.rows;
    expect(cleaned.renderer_version).toBe(RENDERER_VERSION);
    const rebuilt = replay(decodeEvents(JSON.parse(stored)), cleaned.seq);
    expect(rebuilt.map((item) => item.id)).toEqual([1, 2]);
  });
});

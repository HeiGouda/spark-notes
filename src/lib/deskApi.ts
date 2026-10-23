import { Channel, invoke } from "@tauri-apps/api/core";

export interface DeskBook {
  id: string;
  name: string;
  size: number;
  addedMs: number;
  origin: string;
}

export interface DeskCloudBook {
  rel: string;
  name: string;
  ext: string;
  size: number;
  modified: string;
  localId: string | null;
  readable: boolean;
}

export interface ReadPoint {
  cfi: string;
  fraction: number;
  updatedMs: number;
  section?: number | null;
  charOffset?: number | null;
}

export interface SyncedPoint {
  point: ReadPoint | null;
  fromCloud: boolean;
}

export interface UploadOutcome {
  done: boolean;
  name: string;
  size: number;
  modified: string;
}

export interface CloudAuth {
  root: string;
  url: string;
  username: string;
  remoteDir: string;
}

export const deskApi = {
  list: () => invoke<DeskBook[]>("desk_shelf_list"),
  importPaths: (paths: string[]) => invoke<DeskBook[]>("desk_shelf_import", { paths }),
  importBytes: (name: string, data: Uint8Array) => invoke<DeskBook>("desk_shelf_import_bytes", { name, data: Array.from(data) }),
  remove: (id: string) => invoke<void>("desk_shelf_remove", { id }),
  bookFile: (id: string) => invoke<{ path: string; name: string }>("desk_shelf_book_file", { id }),
  covers: () => invoke<Record<string, string>>("desk_shelf_covers"),
  coverSave: (id: string, data: Uint8Array) => invoke<void>("desk_shelf_cover_save", { id, data: Array.from(data) }),
  progress: () => invoke<Record<string, number>>("desk_shelf_progress"),
  readPoint: (id: string) => invoke<ReadPoint | null>("desk_shelf_read_point", { id }),
  savePoint: (id: string, point: ReadPoint) => invoke<void>("desk_shelf_save_point", { id, point }),
  cloud: (auth: CloudAuth) => invoke<DeskCloudBook[]>("desk_shelf_cloud", { root: auth.root, url: auth.url, username: auth.username, remoteDir: auth.remoteDir }),
  upload: (auth: CloudAuth, id: string, mode: "check" | "overwrite" | "rename") =>
    invoke<UploadOutcome>("desk_shelf_upload", { root: auth.root, url: auth.url, username: auth.username, remoteDir: auth.remoteDir, id, mode }),
  download: (auth: CloudAuth, rel: string, onProgress: (p: { done: number; total: number | null }) => void) => {
    const channel = new Channel<{ done: number; total: number | null }>();
    channel.onmessage = onProgress;
    return invoke<DeskBook>("desk_shelf_download", { root: auth.root, url: auth.url, username: auth.username, remoteDir: auth.remoteDir, rel, onProgress: channel });
  },
  deleteCloud: (auth: CloudAuth, rel: string) => invoke<void>("desk_shelf_delete_cloud", { root: auth.root, url: auth.url, username: auth.username, remoteDir: auth.remoteDir, rel }),
  pullPoint: (auth: CloudAuth, id: string) => invoke<SyncedPoint>("desk_shelf_pull_point", { root: auth.root, url: auth.url, username: auth.username, remoteDir: auth.remoteDir, id }),
  pushPoint: (auth: CloudAuth, id: string) => invoke<void>("desk_shelf_push_point", { root: auth.root, url: auth.url, username: auth.username, remoteDir: auth.remoteDir, id }),
};

import type { DownloadEngine, DownloadTask } from './types';

/** Folder of the volume roots that holds the files of every Streamybox profile but the adopting one. */
export const PROFILES_FOLDER = 'profiles';

/**
 * The engine as one Streamybox profile sees it: its files live under `profiles/<scope>/` (the adopting profile keeps
 * the volume root), and tasks of other profiles never show up, so no profile sweeps another one's downloads.
 */
export function scopeDownloadEngine(
  engine: DownloadEngine,
  options: { scope: string | null; separated: boolean }
): DownloadEngine {
  if (!options.separated || !engine.isSupported) return engine;
  const prefix = options.scope ? `${PROFILES_FOLDER}/${options.scope}/` : '';
  const own = (path: string) =>
    prefix ? path.startsWith(prefix) : !path.startsWith(`${PROFILES_FOLDER}/`);
  const inside = (path: string) => `${prefix}${path}`;
  const ids = new Set<string>();
  const outside = (task: DownloadTask): DownloadTask => {
    ids.add(task.id);
    return { ...task, relativePath: task.relativePath.slice(prefix.length) };
  };
  const mine = (task: DownloadTask | null) =>
    task && own(task.relativePath) ? outside(task) : null;
  return {
    ...engine,
    rootUri: engine.rootUri === null ? null : `${engine.rootUri}${prefix}`,
    clock: () => engine.clock(),
    start: async (spec) =>
      outside(await engine.start({ ...spec, relativePath: inside(spec.relativePath) })),
    list: async () => (await engine.list()).filter((task) => own(task.relativePath)).map(outside),
    get: async (id) => mine(await engine.get(id)),
    addProgressListener: (listener) =>
      engine.addProgressListener((event) => {
        if (ids.has(event.id)) listener(event);
      }),
    addStateListener: (listener) =>
      engine.addStateListener((event) => {
        if (own(event.task.relativePath)) listener({ ...event, task: outside(event.task) });
      }),
    uriFor: (path, volumeId) => engine.uriFor(inside(path), volumeId),
    contentUriFor: (path, options) => engine.contentUriFor(inside(path), options),
    exists: (path, volumeId) => engine.exists(inside(path), volumeId),
    fileSize: (path, volumeId) => engine.fileSize(inside(path), volumeId),
    deletePath: (path, volumeId) => engine.deletePath(inside(path), volumeId),
    move: (from, to, volumeId) => engine.move(inside(from), inside(to), volumeId),
    sha256: (path, volumeId) => engine.sha256(inside(path), volumeId),
  };
}

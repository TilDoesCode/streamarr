import { createFakeDownloadEngine, type FakeDownloadEngine } from '@/downloads/engine/fake';
import { PROFILES_FOLDER, scopeDownloadEngine } from '@/downloads/engine/profile-scope';

import { createTestDownloads, TEST_ACCOUNT_KEY } from '../../../jest/downloads';
import type { DownloadManager } from '../manager';

const GB = 1024 ** 3;
const MOVIE = 'tmdb-movie-603';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

async function settle(rounds = 10) {
  for (let round = 0; round < rounds; round += 1) await new Promise((r) => setTimeout(r, 0));
}

const detachers: (() => void)[] = [];
function attach(manager: DownloadManager) {
  detachers.push(manager.attach());
  return manager;
}
afterEach(() => detachers.splice(0).forEach((detach) => detach()));

function view(engine: FakeDownloadEngine, scope: string | null): FakeDownloadEngine {
  return { ...scopeDownloadEngine(engine, { scope, separated: true }), controls: engine.controls };
}

describe('downloads per Streamybox profile (one native engine)', () => {
  it('leaves the engine untouched without profiles', () => {
    const engine = createFakeDownloadEngine();
    expect(scopeDownloadEngine(engine, { scope: null, separated: false })).toBe(engine);
  });

  it('keeps each profile’s files and tasks apart, also across launches', async () => {
    const engine = createFakeDownloadEngine();
    const a = createTestDownloads({ engine: view(engine, null) });
    const b = createTestDownloads({ engine: view(engine, B) });
    attach(a.manager);
    const [ofA] = await a.manager.start(TEST_ACCOUNT_KEY, [{ workId: MOVIE, releaseId: 'r' }]);
    await settle();
    engine.controls.progress(ofA!.id, GB / 4);

    // Profile B launches: A's running task is not an orphan to sweep.
    attach(b.manager);
    await settle();
    expect(b.store.all()).toEqual([]);
    expect(engine.controls.tasks().map((task) => task.id)).toEqual([ofA!.id]);

    const [ofB] = await b.manager.start(TEST_ACCOUNT_KEY, [{ workId: MOVIE, releaseId: 'r' }]);
    await settle();
    const paths = engine.controls.tasks().map((task) => task.relativePath);
    expect(paths.filter((path) => path.startsWith(`${PROFILES_FOLDER}/${B}/`))).toHaveLength(1);
    expect(paths.filter((path) => !path.startsWith(`${PROFILES_FOLDER}/`))).toHaveLength(1);

    engine.controls.progress(ofB!.id, GB / 2);
    expect(a.store.get(ofA!.id)!.bytesWritten).toBe(GB / 4);
    expect(a.store.get(ofB!.id)).toBeUndefined();
    expect(b.store.get(ofB!.id)!.bytesWritten).toBe(GB / 2);

    // Both relaunch (the reload after a switch): nothing of the other profile is swept or adopted.
    detachers.splice(0).forEach((detach) => detach());
    const relaunchedA = attach(a.restart());
    const relaunchedB = attach(b.restart());
    await settle();
    expect(
      engine.controls
        .tasks()
        .map((task) => task.id)
        .sort()
    ).toEqual([ofA!.id, ofB!.id].sort());
    expect(relaunchedA.store.all().map((download) => download.id)).toEqual([ofA!.id]);
    expect(relaunchedB.store.all().map((download) => download.id)).toEqual([ofB!.id]);

    engine.controls.complete(ofB!.id);
    await settle();
    expect(relaunchedB.store.get(ofB!.id)!.state).toBe('done');
    const files = Object.keys(engine.controls.files());
    expect(files.some((file) => file.includes(`${PROFILES_FOLDER}/${B}/`))).toBe(true);
    expect(await view(engine, B).exists(relaunchedB.store.get(ofB!.id)!.relativePath!)).toBe(true);
    expect(await view(engine, null).exists(relaunchedB.store.get(ofB!.id)!.relativePath!)).toBe(
      false
    );
  });
});

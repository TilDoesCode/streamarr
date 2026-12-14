const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

type StorageModule = typeof import('@/lib/storage');

// One MMKV file per id that survives the module reloads, like the device does across JS reloads.
const files = new Map<string, Map<string, string>>();
const fakeMMKV = {
  createMMKV: ({ id }: { id: string }) => {
    if (!files.has(id)) files.set(id, new Map());
    const values = files.get(id)!;
    return {
      id,
      getString: (key: string) => values.get(key),
      set: (key: string, value: string) => void values.set(key, value),
    };
  },
};

function load(profile: unknown): StorageModule {
  let loaded: StorageModule | undefined;
  jest.isolateModules(() => {
    jest.doMock('@modules/host-system', () => ({
      ...jest.requireActual('@modules/host-system'),
      hostProfile: jest.requireActual('@modules/host-system').parseHostProfile(profile),
    }));
    jest.doMock('react-native-mmkv', () => fakeMMKV);
    loaded = jest.requireActual<StorageModule>('@/lib/storage');
  });
  return loaded!;
}

afterEach(() => {
  jest.dontMock('@modules/host-system');
  jest.dontMock('react-native-mmkv');
  files.clear();
});

describe('profile storage', () => {
  it('uses the device store and plain ids without Streamybox', () => {
    const storage = load(undefined);
    expect(storage.profileSettings).toBe(storage.deviceSettings);
    expect(storage.scopedStorageId('streamarr.accounts')).toBe('streamarr.accounts');
  });

  it('keeps the adopting profile on the existing stores and gives the next one its own', () => {
    const first = load({ state: 'ok', profileId: A });
    first.profileSettings.set('i18n.language', 'de');
    expect(first.profileSettings).toBe(first.deviceSettings);
    expect(files.get('streamarr.device')!.get('streamybox.legacyProfile')).toBe(A);

    const second = load({ state: 'ok', profileId: B });
    expect(second.scopedStorageId('streamarr.accounts')).toBe(`streamarr.accounts.p-${B}`);
    expect(second.profileSettings).not.toBe(second.deviceSettings);
    expect(second.profileSettings.getString('i18n.language')).toBeUndefined();
    second.profileSettings.set('i18n.language', 'en');

    const back = load({ state: 'ok', profileId: A });
    expect(back.profileSettings.getString('i18n.language')).toBe('de');
    expect(back.scopedStorageId('streamarr.accounts')).toBe('streamarr.accounts');
  });

  it('rejects malformed profile ids from the native side', () => {
    const storage = load({ state: 'ok', profileId: '../etc' });
    expect(storage.profileScope.separated).toBe(false);
  });
});

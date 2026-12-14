import AppLayout from '@/app/(app)/_layout';
import MovieRoute from '@/app/(app)/(tabs)/(home,search,movies,series,mylist)/movie/[id]';
import SeriesRoute from '@/app/(app)/(tabs)/(home,search,movies,series,mylist)/series/[id]/index';
import SeasonRoute from '@/app/(app)/(tabs)/(home,search,movies,series,mylist)/series/[id]/season/[n]';
import HomeLayout, { unstable_settings as homeSettings } from '@/app/(app)/(tabs)/(home)/_layout';
import HomeRoute from '@/app/(app)/(tabs)/(home)/index';
import SearchLayout, {
  unstable_settings as searchSettings,
} from '@/app/(app)/(tabs)/(search)/_layout';
import SearchRoute from '@/app/(app)/(tabs)/(search)/search';
import MoviesLayout, {
  unstable_settings as moviesSettings,
} from '@/app/(app)/(tabs)/(movies)/_layout';
import MoviesRoute from '@/app/(app)/(tabs)/(movies)/movies';
import SeriesLayout, {
  unstable_settings as seriesSettings,
} from '@/app/(app)/(tabs)/(series)/_layout';
import SeriesTabRoute from '@/app/(app)/(tabs)/(series)/series';
import MyListLayout, {
  unstable_settings as myListSettings,
} from '@/app/(app)/(tabs)/(mylist)/_layout';
import MyListRoute from '@/app/(app)/(tabs)/(mylist)/mylist';
import DownloadsLayout, {
  unstable_settings as downloadsSettings,
} from '@/app/(app)/(tabs)/(downloads)/_layout';
import DownloadsTabRoute from '@/app/(app)/(tabs)/(downloads)/downloads';
import DownloadRoute from '@/app/(app)/download/[workId]';
import SettingsLayout, {
  unstable_settings as settingsSettings,
} from '@/app/(app)/(tabs)/(settings)/_layout';
import SettingsRoute from '@/app/(app)/(tabs)/(settings)/settings';
import CapabilitiesRoute from '@/app/(app)/(tabs)/(settings)/capabilities';
import ConnectionRoute from '@/app/(app)/(tabs)/(settings)/connection';
import SettingsAccountRoute from '@/app/(app)/(tabs)/(settings)/settings/account';
import SettingsProfileRoute from '@/app/(app)/(tabs)/(settings)/settings/profile';
import SettingsPasswordRoute from '@/app/(app)/(tabs)/(settings)/settings/password';
import SettingsEmailRoute from '@/app/(app)/(tabs)/(settings)/settings/email';
import SettingsTwoFactorRoute from '@/app/(app)/(tabs)/(settings)/settings/two-factor';
import SettingsDevicesRoute from '@/app/(app)/(tabs)/(settings)/settings/devices';
import SettingsPlaybackRoute from '@/app/(app)/(tabs)/(settings)/settings/playback';
import SettingsDownloadsRoute from '@/app/(app)/(tabs)/(settings)/settings/downloads';
import SettingsAppRoute from '@/app/(app)/(tabs)/(settings)/settings/app';
import SettingsAboutRoute from '@/app/(app)/(tabs)/(settings)/settings/about';
import ChangePasswordRoute from '@/app/(onboarding)/sign-in/change-password';
import EmailCodeRoute from '@/app/(onboarding)/sign-in/email-code';
import SignInRoute from '@/app/(onboarding)/sign-in/index';
import SecondFactorRoute from '@/app/(onboarding)/sign-in/second-factor';
import VerifyCodeRoute from '@/app/(onboarding)/sign-in/verify-code';
import ProfilesRoute from '@/app/(onboarding)/profiles';
import VersionsRoute from '@/app/(app)/versions/[workId]';
import AboutRoute from '@/app/(app)/about/[kind]/[id]';
import OfflineRoute from '@/app/(app)/offline';
import DevDownloadsRoute from '@/app/(app)/dev/downloads';
import ServerRoute from '@/app/(onboarding)/server';
import LocalServerRoute from '@/app/(onboarding)/server/local';
import { LargeShell } from '@/navigation/large-shell';

// Unit tests render the headless large-screen shell (the jest window is tablet-sized): NativeTabs needs the native tab host.
export const appRoutes = {
  '(app)/_layout': AppLayout,
  '(app)/(tabs)/_layout': LargeShell,
  '(app)/(tabs)/(home)/_layout': { default: HomeLayout, unstable_settings: homeSettings },
  '(app)/(tabs)/(home)/index': HomeRoute,
  '(app)/(tabs)/(search)/_layout': { default: SearchLayout, unstable_settings: searchSettings },
  '(app)/(tabs)/(search)/search': SearchRoute,
  '(app)/(tabs)/(movies)/_layout': { default: MoviesLayout, unstable_settings: moviesSettings },
  '(app)/(tabs)/(movies)/movies': MoviesRoute,
  '(app)/(tabs)/(series)/_layout': { default: SeriesLayout, unstable_settings: seriesSettings },
  '(app)/(tabs)/(series)/series': SeriesTabRoute,
  '(app)/(tabs)/(mylist)/_layout': { default: MyListLayout, unstable_settings: myListSettings },
  '(app)/(tabs)/(mylist)/mylist': MyListRoute,
  '(app)/(tabs)/(downloads)/_layout': {
    default: DownloadsLayout,
    unstable_settings: downloadsSettings,
  },
  '(app)/(tabs)/(downloads)/downloads': DownloadsTabRoute,
  '(app)/(tabs)/(settings)/_layout': {
    default: SettingsLayout,
    unstable_settings: settingsSettings,
  },
  '(app)/(tabs)/(settings)/settings': SettingsRoute,
  '(app)/(tabs)/(settings)/capabilities': CapabilitiesRoute,
  '(app)/(tabs)/(settings)/connection': ConnectionRoute,
  '(app)/(tabs)/(settings)/settings/account': SettingsAccountRoute,
  '(app)/(tabs)/(settings)/settings/profile': SettingsProfileRoute,
  '(app)/(tabs)/(settings)/settings/password': SettingsPasswordRoute,
  '(app)/(tabs)/(settings)/settings/email': SettingsEmailRoute,
  '(app)/(tabs)/(settings)/settings/two-factor': SettingsTwoFactorRoute,
  '(app)/(tabs)/(settings)/settings/devices': SettingsDevicesRoute,
  '(app)/(tabs)/(settings)/settings/playback': SettingsPlaybackRoute,
  '(app)/(tabs)/(settings)/settings/downloads': SettingsDownloadsRoute,
  '(app)/(tabs)/(settings)/settings/app': SettingsAppRoute,
  '(app)/(tabs)/(settings)/settings/about': SettingsAboutRoute,
  '(app)/(tabs)/(home,search,movies,series,mylist)/movie/[id]': MovieRoute,
  '(app)/(tabs)/(home,search,movies,series,mylist)/series/[id]/index': SeriesRoute,
  '(app)/(tabs)/(home,search,movies,series,mylist)/series/[id]/season/[n]': SeasonRoute,
  // The player needs native video modules; tests check the route and its params.
  '(app)/play/[playbackId]': () => null,
  // The player lab needs native video modules; tests only need the route to exist.
  '(app)/dev/player': () => null,
  '(app)/offline': OfflineRoute,
  '(app)/dev/downloads': DevDownloadsRoute,
  '(app)/versions/[workId]': VersionsRoute,
  '(app)/download/[workId]': DownloadRoute,
  '(app)/about/[kind]/[id]': AboutRoute,
  '(onboarding)/server': ServerRoute,
  '(onboarding)/server/local': LocalServerRoute,
  '(onboarding)/profiles': ProfilesRoute,
  '(onboarding)/sign-in/index': SignInRoute,
  '(onboarding)/sign-in/second-factor': SecondFactorRoute,
  '(onboarding)/sign-in/change-password': ChangePasswordRoute,
  '(onboarding)/sign-in/email-code': EmailCodeRoute,
  '(onboarding)/sign-in/verify-code': VerifyCodeRoute,
};

import os from 'node:os';
import path from 'node:path';
import { DEFAULT_UI_THEME_ID } from '../shared/themes';
import { Prefs, SIDEBAR_WIDTH_PX } from '../shared/types';
import { Store } from './store';

export function defaultPrefs(testing: boolean): Prefs {
  const downloadsDir = path.join(os.homedir(), 'Downloads');
  return {
    // General
    webmail: 'none',
    confirmQuit: false,
    downloadsDir,
    downloadsAsk: false,
    downloadsAlwaysButton: false,
    downloadsOpening: 'popover',

    // Appearance & Window
    look: 'system',
    uiTheme: DEFAULT_UI_THEME_ID,
    duskEnabled: false,
    duskMode: 'colours',
    sidebar: !testing,
    sidePosition: 'left',
    sidebarWidth: 'medium',
    columnWidth: SIDEBAR_WIDTH_PX.medium,
    iconColumn: false,
    sidebarAutoHide: false,
    sidebarFloatingAnimate: true,
    folded: false,
    foldMakesIcons: false,
    foldLoadingLine: true,
    showWindowControls: true,
    useSystemTitlebar: false,
    cardEdge: true,
    keepCardInFullScreen: false,
    compactStrip: false,
    navigationLeft: false,
    doorsUp: false,
    addressLine: true,
    addressPlace: 'sidebar',
    fadeScrollbars: false,
    roomyTabs: false,
    highContrastTabs: false,
    glyph: 'icons',
    bookmarksBar: false,
    bookmarksBarInSidebar: false,
    bookmarksBarIconsOnly: false,
    bookmarksBarNewTabOnly: false,
    reduceAnimations: false,
    animateDownloads: false,

    // Themes
    homeTheme: 'off',
    homeColor: '#f5f5f4',
    homeGradient: ['#e0ecff', '#f3e8ff'],
    homeImagePath: null,
    homeTiles: false,

    // Tabs
    newTabPlace: 'next',
    keepWindowOnLastClose: false,
    switchToPreviousOnClose: false,
    lazyBackgroundTabs: true,
    sleepPace: 'normal',
    dimSleepingTabs: false,
    tabLife: 0,
    showTabNumbers: false,
    showAddressOnActiveTab: true,
    clickTabKeepsName: false,
    clickTabRenames: false,
    splitView: true,
    splitControls: true,
    switcherLeavesOutPins: false,
    switcherBehindFirst: false,

    // Browsing
    engine: 'google',
    customEngine: '',
    customSuggest: '',
    shiftEngine: 'none',
    searchOnType: true,
    engineSuggest: false,
    returnTakesTopSuggestion: false,
    siteShortcuts: true,
    peekChoice: 'shift',
    peekStaysWithTab: false,
    altClickSplits: false,
    videosWaitForClick: false,
    videoKeys: true,
    readerFollowsLook: true,
    defaultZoom: 1,
    fullscreenEscapeTwice: false,
    copyCapturesOnly: false,

    // Spaces & Pins
    usesSpaces: false,
    showsSpaceButtons: false,
    spacesOnCommand: false,
    spaceDifferentiator: true,
    usesTabGroups: true,
    pinsGoHome: true,
    pinsPeek: false,
    pinLinksOpenTabs: false,
    addressCommands: true,
    fieldHidesPage: false,
    fieldHigh: false,
    freshWindow: false,
    keepAwakeHosts: [],

    // Passwords
    passwordsSave: true,
    passwordsFill: true,
    neverSaveHosts: [],

    // Privacy
    shieldEnabled: true,
    // Search's "Prevent cross-site tracking" is off by default (keepsSignIns
    // true): sign-ins must survive redirects. Turning it on opts into the
    // stricter third-party cookie handling.
    keepsSignIns: true,
    stripClickIds: true,
    sendGpc: true,
    httpsFirst: true,
    notificationsAsk: true,

    // Keyboard & Mouse
    backspaceGoesBack: false,
    autoscroll: false,
    smoothWheel: true,
    shortcuts: {},

    // Developer / About
    developerModeLocal: false,
    benchEnabled: false,
    showUpdateNotice: true,
  };
}

export class PrefsStore {
  private prefs: Prefs;

  constructor(private readonly store: Store) {
    const defaults = defaultPrefs(store.testing);
    const saved = store.readJson<Partial<Prefs>>('prefs.json', {});
    this.prefs = {
      ...defaults,
      ...saved,
      shortcuts: { ...defaults.shortcuts, ...(saved.shortcuts ?? {}) },
    };
    if (!('sidebarWidth' in saved)) {
      this.prefs.sidebarWidth = 'medium';
      this.prefs.columnWidth = SIDEBAR_WIDTH_PX.medium;
    }
  }

  get current(): Prefs {
    return this.prefs;
  }

  update(patch: Partial<Prefs>): Prefs {
    this.prefs = { ...this.prefs, ...patch };
    this.store.writeJson('prefs.json', this.prefs);
    return this.prefs;
  }
}

import os from 'node:os';
import path from 'node:path';
import { Prefs } from '../shared/types';
import { Store } from './store';

export function defaultPrefs(testing: boolean): Prefs {
  const downloadsDir = path.join(os.homedir(), 'Downloads');
  return {
    look: 'system',
    sidebar: !testing,
    sidePosition: 'left',
    columnWidth: 236,
    compactStrip: false,
    folded: false,
    narrowStrip: false,
    iconColumn: false,
    doorsUp: false,
    toolbar: false,
    addressLine: false,
    glyph: 'icons',
    roomyTabs: false,
    usesSpaces: false,
    showsSpaceButtons: false,
    usesTabGroups: false,
    splitView: true,
    splitControls: false,
    bookmarksBar: false,
    bookmarksBarNewTabOnly: false,
    bookmarksBarIconsOnly: false,
    engine: 'google',
    customEngine: '',
    customSuggest: '',
    engineSuggest: false,
    searchOnType: true,
    addressCommands: true,
    fieldHidesPage: false,
    fieldHigh: false,
    returnTakesTopSuggestion: false,
    newTabPlace: 'next',
    tabLife: 0,
    freshWindow: false,
    keepWindowOnLastClose: false,
    switchToPreviousOnClose: false,
    shieldEnabled: true,
    httpsFirst: true,
    keepsSignIns: false,
    duskEnabled: false,
    duskMode: 'colours',
    videosWaitForClick: false,
    backspaceGoesBack: false,
    homeTheme: 'off',
    homeColor: '#f5f5f4',
    homeGradient: ['#e0ecff', '#f3e8ff'],
    homeImagePath: null,
    homeTiles: false,
    downloadsDir,
    downloadsOpening: 'popover',
    cardEdge: true,
    keepAwakeHosts: [],
    shortcuts: {},
  };
}

export class PrefsStore {
  private prefs: Prefs;

  constructor(private readonly store: Store) {
    const defaults = defaultPrefs(store.testing);
    const saved = store.readJson<Partial<Prefs>>('prefs.json', {});
    this.prefs = { ...defaults, ...saved };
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

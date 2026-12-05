import crypto from 'node:crypto';
import { Profile, Space } from '../shared/types';
import { Store } from './store';

export const FIRST_SPACE_ID = '00000000-0000-0000-0000-000000000001';
export const PERSONAL_PROFILE_ID = '00000000-0000-0000-0000-0000000000A1';

export const SPACE_COLORS = [
  '#737885', // none
  '#4285f5', // blue
  '#33a873', // green
  '#f59e33', // orange
  '#e65466', // red
  '#9e66e6', // violet
];

export const SPACE_ICONS = [
  'home', 'briefcase', 'terminal', 'code', 'sparkles', 'book', 'music', 'globe', 'folder', 'heart',
];

export class SpacesAndProfiles {
  private profiles: Profile[] = [];
  private spaces: Space[] = [];

  constructor(private readonly store: Store) {
    const savedProfiles = store.readJson<Profile[]>('profiles.json', []);
    if (savedProfiles.length > 0) {
      this.profiles = savedProfiles;
    } else {
      this.profiles = [{ id: PERSONAL_PROFILE_ID, name: 'Personal', home: FIRST_SPACE_ID }];
    }

    const savedSpaces = store.readJson<Space[]>('spaces.json', []);
    if (savedSpaces.length > 0) {
      this.spaces = savedSpaces;
    } else {
      this.spaces = [
        {
          id: FIRST_SPACE_ID,
          name: 'Personal',
          colour: 0,
          icon: 'home',
          sharesSignIns: false,
          downloads: null,
          profile: PERSONAL_PROFILE_ID,
          gradient: null,
          strength: 'subtle',
        },
      ];
    }
  }

  allProfiles(): Profile[] {
    return this.profiles;
  }

  getProfile(id: string): Profile {
    return this.profiles.find((p) => p.id === id) ?? this.profiles[0];
  }

  allSpaces(profileId?: string): Space[] {
    if (!profileId) return this.spaces;
    return this.spaces.filter((s) => s.profile === profileId);
  }

  getSpace(id: string): Space {
    return this.spaces.find((s) => s.id === id) ?? this.spaces[0];
  }

  createSpace(opts: { name: string; colour?: number; icon?: string; sharesSignIns?: boolean; profileId?: string }): Space {
    const space: Space = {
      id: crypto.randomUUID(),
      name: opts.name.trim() || 'Space',
      colour: opts.colour ?? 1,
      icon: opts.icon ?? 'briefcase',
      sharesSignIns: opts.sharesSignIns ?? false,
      downloads: null,
      profile: opts.profileId ?? PERSONAL_PROFILE_ID,
      gradient: null,
      strength: 'subtle',
    };
    this.spaces.push(space);
    this.saveSpaces();
    return space;
  }

  updateSpace(id: string, patch: Partial<Space>): Space | null {
    const idx = this.spaces.findIndex((s) => s.id === id);
    if (idx < 0) return null;
    this.spaces[idx] = { ...this.spaces[idx], ...patch, id };
    this.saveSpaces();
    return this.spaces[idx];
  }

  deleteSpace(id: string): boolean {
    if (id === FIRST_SPACE_ID || this.spaces.length <= 1) return false;
    this.spaces = this.spaces.filter((s) => s.id !== id);
    this.saveSpaces();
    this.store.removeFile(`session-${id}.json`);
    return true;
  }

  moveSpace(id: string, delta: -1 | 1): boolean {
    const idx = this.spaces.findIndex((s) => s.id === id);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= this.spaces.length) return false;
    [this.spaces[idx], this.spaces[nextIdx]] = [this.spaces[nextIdx], this.spaces[idx]];
    this.saveSpaces();
    return true;
  }

  createProfile(name: string): Profile {
    const profileId = crypto.randomUUID();
    const homeSpaceId = crypto.randomUUID();
    const profile: Profile = { id: profileId, name: name.trim() || 'Work', home: homeSpaceId };
    this.profiles.push(profile);
    this.spaces.push({
      id: homeSpaceId,
      name: profile.name,
      colour: 1,
      icon: 'briefcase',
      sharesSignIns: false,
      downloads: null,
      profile: profileId,
      gradient: null,
      strength: 'subtle',
    });
    this.saveProfiles();
    this.saveSpaces();
    return profile;
  }

  private saveSpaces(): void {
    this.store.writeJson('spaces.json', this.spaces);
  }

  private saveProfiles(): void {
    this.store.writeJson('profiles.json', this.profiles);
  }
}

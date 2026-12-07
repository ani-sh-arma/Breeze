import { TabGroup } from '../shared/types';
import { NavEntry } from './nav-stack';
import { FIRST_SPACE_ID } from './spaces';
import { Store } from './store';

export interface SessionEntry {
  url: string;
  title: string;
  pin: string | null;
  pinID: string | null;
  listed: boolean;
  everywhere: boolean;
  home: string | null;
  name: string | null;
  groupID: string | null;
  muted: boolean;
  touched: number;
  scrollY: number;
  navStack?: NavEntry[];
  navIndex?: number;
}

export interface SessionShape {
  tabs: SessionEntry[];
  active: number;
  groups: TabGroup[];
  splits: Array<{
    tabs: number[];
    axis: 'horizontal' | 'vertical';
    sizes: number[];
    focused?: number;
  }>;
}

export interface ArchivedTab {
  url: string;
  title: string;
  archivedAt: number;
}

export class SessionStore {
  constructor(private readonly store: Store) {}

  private fileName(spaceId: string): string {
    return spaceId === FIRST_SPACE_ID ? 'session.json' : `session-${spaceId}.json`;
  }

  read(spaceId: string): SessionShape {
    return this.store.readJson<SessionShape>(this.fileName(spaceId), {
      tabs: [],
      active: 0,
      groups: [],
      splits: [],
    });
  }

  write(spaceId: string, shape: SessionShape): void {
    this.store.writeJson(this.fileName(spaceId), shape);
  }

  startFresh(spaceIds: string[]): void {
    for (const spaceId of spaceIds) {
      const shape = this.read(spaceId);
      const groupIds = new Set(shape.groups.map((g) => g.id));
      const places = new Map<number, number>();
      const keptTabs: SessionEntry[] = [];
      shape.tabs.forEach((entry, idx) => {
        const keep = Boolean(entry.pin || entry.name || (entry.groupID && groupIds.has(entry.groupID)));
        if (!keep) return;
        places.set(idx, keptTabs.length);
        keptTabs.push(entry);
      });
      const keptGroups = shape.groups.filter((g) => keptTabs.some((t) => t.groupID === g.id));
      const keptSplits = shape.splits
        .map((s) => {
          const moved = s.tabs.map((i) => places.get(i)).filter((i): i is number => i !== undefined);
          if (moved.length !== s.tabs.length) return null;
          return {
            ...s,
            tabs: moved,
            focused: s.focused !== undefined ? places.get(s.focused) : undefined,
          };
        })
        .filter((s): s is NonNullable<typeof s> => s !== null);

      this.write(spaceId, {
        tabs: keptTabs,
        active: -1,
        groups: keptGroups,
        splits: keptSplits,
      });
    }
  }

  readArchived(): ArchivedTab[] {
    return this.store.readJson<ArchivedTab[]>('archived-tabs.json', []);
  }

  archiveTab(entry: ArchivedTab): void {
    const list = [entry, ...this.readArchived()].slice(0, 200);
    this.store.writeJson('archived-tabs.json', list);
  }

  clearArchived(): void {
    this.store.writeJson('archived-tabs.json', []);
  }
}

'use client';

import { create } from 'zustand';

const FAVORITES_KEY = 'imhax-effect-favorites';
const RECENT_KEY = 'imhax-recent-effects';
const MAX_RECENT = 8;

interface UseEffectFavoritesReturn {
  favorites: Set<string>;
  recentlyUsed: string[];
  isFavorite: (effectId: string) => boolean;
  toggleFavorite: (effectId: string) => void;
  addToRecent: (effectId: string) => void;
  clearRecent: () => void;
  clearFavorites: () => void;
}

function readIds(key: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function saveIds(key: string, ids: Iterable<string>) {
  try {
    localStorage.setItem(key, JSON.stringify([...ids]));
  } catch (error) {
    console.warn('Could not persist effect preferences:', error);
  }
}

// The desktop panel stays mounted while the mobile drawer is open.
export const useEffectFavorites = create<UseEffectFavoritesReturn>((set, get) => ({
  favorites: new Set(readIds(FAVORITES_KEY)),
  recentlyUsed: readIds(RECENT_KEY).slice(0, MAX_RECENT),
  isFavorite: effectId => get().favorites.has(effectId),
  toggleFavorite(effectId) {
    const favorites = new Set(get().favorites);
    if (!favorites.delete(effectId)) favorites.add(effectId);
    set({ favorites });
  },
  addToRecent(effectId) {
    const others = get().recentlyUsed.filter(id => id !== effectId);
    set({ recentlyUsed: [effectId, ...others].slice(0, MAX_RECENT) });
  },
  clearRecent: () => set({ recentlyUsed: [] }),
  clearFavorites: () => set({ favorites: new Set() }),
}));

useEffectFavorites.subscribe((next, prev) => {
  if (next.favorites !== prev.favorites) saveIds(FAVORITES_KEY, next.favorites);
  if (next.recentlyUsed !== prev.recentlyUsed) saveIds(RECENT_KEY, next.recentlyUsed);
});

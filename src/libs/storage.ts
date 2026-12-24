/** `localStorage`, except that a browser that blocks it doesn't break the page. */
export const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // The choice lasts until the page is reloaded
    }
  },
};

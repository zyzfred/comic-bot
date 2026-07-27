import type { StaticComicDesktopApi } from "../shared/desktop-api";

declare global {
  interface Window {
    staticComic: StaticComicDesktopApi;
  }
}

export {};

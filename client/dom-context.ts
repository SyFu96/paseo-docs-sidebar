/** Minimal DOM types for the web-only context menu listeners. */
export interface WebContextEvent {
  preventDefault(): void;
  clientX: number;
  clientY: number;
  target:
    | {
        closest(selector: string): { getAttribute(name: string): string | null } | null;
      }
    | null;
}

export interface WebContextNode {
  addEventListener(type: "contextmenu", listener: (event: WebContextEvent) => void): void;
  removeEventListener(type: "contextmenu", listener: (event: WebContextEvent) => void): void;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
}

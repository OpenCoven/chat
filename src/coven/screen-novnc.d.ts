declare module '*novnc/core/util/logging.js' {
  export function initLogging(level: 'none'): void;
}

declare module '*novnc/core/util/events.js' {
  export function setCapture(target: HTMLElement): void;
  export function forgetCapture(target: HTMLElement): void;
  export function releaseCapture(): void;
}

import type { CapturedExchange } from './types';

/** Message contract for DevTools bridge -> Background / Side Panel communication. */
export type RuntimeMessage =
  | { type: 'RD_CAPTURE_FROM_DEVTOOLS'; payload: CapturedExchange }
  | { type: 'RD_CAPTURE_STORED'; slot: 'A' | 'B' }
  | { type: 'RD_PING' };

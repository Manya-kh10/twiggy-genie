import { EventEmitter } from "node:events";

export type UserEvent =
  | { type: "order_status"; order_id: string; status: string; restaurant: string }
  | { type: "cart_changed"; by: string };

/** In-process fan-out to open browser tabs. Several server instances would need Postgres LISTEN/NOTIFY or Redis here. */
const emitter = new EventEmitter().setMaxListeners(0);

export const publish = (userId: string, event: UserEvent) => emitter.emit(userId, event);

export function subscribe(userId: string, listener: (event: UserEvent) => void) {
  emitter.on(userId, listener);
  return () => void emitter.off(userId, listener);
}

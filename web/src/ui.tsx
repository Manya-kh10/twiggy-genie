import { useEffect, useRef, type ReactNode } from "react";

export const Logo = () => (
  <span className="logo">
    <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M7 25C6 12 14 6 27 6c0 13-7 20-18 18m0 0c2-6 6-10 11-12" /></svg>
    twiggy
  </span>
);

/** The mark that Indian food packets carry: a green dot for veg, a brown triangle for non-veg. */
export function VegMark({ type }: { type: string }) {
  const label = type === "veg" ? "Vegetarian" : type === "egg" ? "Contains egg" : "Non-vegetarian";
  return (
    <svg className={`mark ${type}`} viewBox="0 0 16 16" role="img" aria-label={label}>
      <rect x="1" y="1" width="14" height="14" rx="2" />
      {type === "nonveg" ? <path d="M8 4l4 7.5H4z" /> : <circle cx="8" cy="8" r="3.4" />}
    </svg>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => void ref.current?.showModal(), []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title} onClick={(e) => e.target === ref.current && ref.current.close()}>
      <div className="dialog-body">
        <header><h2>{title}</h2><button className="quiet" onClick={() => ref.current?.close()}>Close</button></header>
        {children}
      </div>
    </dialog>
  );
}

export const STATUS_TEXT: Record<string, string> = {
  PLACED: "Order placed", ACCEPTED: "Accepted by the restaurant", PREPARING: "Being prepared", OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered", CANCELLED: "Cancelled",
};
